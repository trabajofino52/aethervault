import type { Request, Response, NextFunction } from 'express';
import { verifySessionToken, type SessionPayload } from './cryptoVault.ts';
import { OWNER_EMAIL, appendAuditLog } from './db.ts';

export interface AuthenticatedRequest extends Request {
  sessionUser?: SessionPayload;
  clientIp?: string;
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

/**
 * HTTP Security Headers Middleware
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Origin-Agent-Cluster', '?1');

  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }

  // CSP compatible with React/Vite SPA + iframe preview
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self' https: wss: ws:; object-src 'none'; base-uri 'self';"
  );

  next();
}

/**
 * Anti-Prototype-Pollution & Payload Sanitizer
 */
function cleanObject(obj: unknown, depth: number = 0): unknown {
  if (depth > 6) return null;
  if (typeof obj === 'string') {
    return obj.slice(0, 10000);
  }
  if (Array.isArray(obj)) {
    return obj.slice(0, 200).map(item => cleanObject(item, depth + 1));
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = cleanObject(v, depth + 1);
    }
    return out;
  }
  return obj;
}

export function sanitizeBodyMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object') {
    req.body = cleanObject(req.body);
  }
  next();
}

/**
 * In-Memory Sliding Window Rate Limiter + Progressive IP Auto-Ban + WAF + CSRF Telemetry
 */
interface Bucket {
  timestamps: number[];
  lastSeen: number;
}

interface IpStrikeEntry {
  strikes: number;
  lastStrikeAt: number;
  bannedUntil: number;
  reason: string;
}

const rateBuckets = new Map<string, Bucket>();
const ipStrikes = new Map<string, IpStrikeEntry>();
let blockedRequestsCount = 0;
let wafBlockedCount = 0;
let csrfBlockedCount = 0;
let scannersBlockedCount = 0;
let bannedIpsTotalCount = 0;
let limiterOpCounter = 0;

const STRIKE_BAN_THRESHOLD = 8;
const STRIKE_WINDOW_MS = 10 * 60 * 1000;
const AUTO_BAN_DURATION_MS = 15 * 60 * 1000;

function pruneSecurityMaps(now: number): void {
  if (rateBuckets.size > 400) {
    for (const [k, b] of rateBuckets.entries()) {
      if (now - b.lastSeen > 20 * 60 * 1000 || b.timestamps.length === 0) {
        rateBuckets.delete(k);
      }
    }
  }
  if (ipStrikes.size > 400) {
    for (const [ip, entry] of ipStrikes.entries()) {
      if (entry.bannedUntil < now && now - entry.lastStrikeAt > STRIKE_WINDOW_MS) {
        ipStrikes.delete(ip);
      }
    }
  }
}

export function recordSecurityStrike(ip: string, reason: string, weight: number = 1): { banned: boolean; strikes: number } {
  const cleanIp = (ip || '127.0.0.1').trim();
  const now = Date.now();
  const prev = ipStrikes.get(cleanIp);
  const withinWindow = prev && now - prev.lastStrikeAt <= STRIKE_WINDOW_MS;
  const nextStrikes = (withinWindow ? prev.strikes : 0) + Math.max(1, weight);
  let bannedUntil = withinWindow ? prev.bannedUntil : 0;
  let newlyBanned = false;

  if (nextStrikes >= STRIKE_BAN_THRESHOLD && bannedUntil <= now) {
    bannedUntil = now + AUTO_BAN_DURATION_MS;
    bannedIpsTotalCount += 1;
    newlyBanned = true;
  }

  ipStrikes.set(cleanIp, {
    strikes: nextStrikes,
    lastStrikeAt: now,
    bannedUntil,
    reason
  });

  if (newlyBanned) {
    try {
      appendAuditLog(
        'FIREWALL_BAN',
        cleanIp,
        'IP_AUTO_BANNED',
        'CRITICAL',
        `IP ${cleanIp} bloqueada automáticamente por 15 min tras ${nextStrikes} ofensas (${reason}).`
      );
    } catch {
      // ignore logging error
    }
  }

  pruneSecurityMaps(now);
  return { banned: bannedUntil > now, strikes: nextStrikes };
}

export function getRateLimiterStats(): {
  activeBuckets: number;
  blockedRequestsCount: number;
  wafBlockedCount: number;
  csrfBlockedCount: number;
  scannersBlockedCount: number;
  activeBannedIpsCount: number;
  bannedIpsTotalCount: number;
} {
  const now = Date.now();
  let activeBanned = 0;
  for (const entry of ipStrikes.values()) {
    if (entry.bannedUntil > now) activeBanned += 1;
  }
  return {
    activeBuckets: rateBuckets.size,
    blockedRequestsCount,
    wafBlockedCount,
    csrfBlockedCount,
    scannersBlockedCount,
    activeBannedIpsCount: activeBanned,
    bannedIpsTotalCount
  };
}

/**
 * Progressive IP Ban Guard
 */
export function ipBanGuardMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ip = extractClientIp(req);
  const entry = ipStrikes.get(ip);
  const now = Date.now();
  if (entry && entry.bannedUntil > now) {
    const retrySec = Math.max(1, Math.ceil((entry.bannedUntil - now) / 1000));
    res.setHeader('Retry-After', String(retrySec));
    if (req.path.startsWith('/api')) {
      res.status(403).json({
        error: `Dirección IP suspendida temporalmente (${retrySec}s) por actividad maliciosa detectada.`
      });
    } else {
      res.status(403).type('text/plain').send('Acceso bloqueado por protección anti-intrusión AetherVault.');
    }
    return;
  }
  next();
}

const SCANNER_PATH_PATTERNS: RegExp[] = [
  /^\/\.env(\.|$)/i,
  /^\/\.git(\/|$)/i,
  /^\/\.htaccess$/i,
  /^\/\.htpasswd$/i,
  /^\/(wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php)/i,
  /^\/(phpmyadmin|pma|adminer|myadmin)/i,
  /^\/(cgi-bin|actuator|jmx-console|manager\/html|solr)/i,
  /^\/vendor\/phpunit/i,
  /\.(php|asp|aspx|jsp|cgi|sql|bak|old|swp)$/i,
  /\/etc\/(passwd|shadow)/i,
  /\/proc\/self/i
];

const BAD_BOT_UA_PATTERN = /(sqlmap|nikto|nessus|nmap|dirbuster|gobuster|masscan|zgrab|acunetix|w3af|havij|hydra)/i;

/**
 * Anti-Hacker Scanner & Vulnerability Probe Honeypot
 */
export function scannerTrapMiddleware(req: Request, res: Response, next: NextFunction): void {
  const pathLower = (req.path || '/').toLowerCase();
  const ua = String(req.headers['user-agent'] || '');

  const pathMatched = SCANNER_PATH_PATTERNS.some(rx => rx.test(pathLower));
  const uaMatched = BAD_BOT_UA_PATTERN.test(ua);

  if (pathMatched || uaMatched) {
    scannersBlockedCount += 1;
    wafBlockedCount += 1;
    const ip = extractClientIp(req);
    recordSecurityStrike(ip, uaMatched ? 'SCANNER_UA' : 'PROBE_PATH', 2);
    try {
      appendAuditLog(
        'WAF_SENSOR',
        ip,
        'WAF_BLOCKED_SCANNER',
        'CRITICAL',
        `Sonda/escáner automatizado bloqueado en ${req.method} ${req.path.slice(0, 120)} (UA=${ua.slice(0, 60)}).`
      );
    } catch {
      // ignore logging error
    }
    if (req.path.startsWith('/api')) {
      res.status(403).json({ error: 'Escaneo o sonda no autorizada bloqueada por seguridad.' });
    } else {
      res.status(403).type('text/plain').send('Forbidden');
    }
    return;
  }

  next();
}

const WAF_PATTERNS: RegExp[] = [
  /<script\b[^>]*>/i,
  /javascript\s*:/i,
  /\bon(error|load|click|mouseover|focus)\s*=/i,
  /(\.\.\/|\.\.\\)/,
  /\0/,
  /\bunion\s+(all\s+)?select\b/i,
  /\b(drop|truncate|alter)\s+table\b/i,
  /(['"`])\s*or\s+\1?\s*1\s*=\s*1/i,
  /\$\{jndi\s*:/i,
  /\b(sleep|benchmark)\s*\(\s*\d+/i,
  /;\s*waitfor\s+delay\b/i,
  /\{\{.*(__class__|__mro__|__globals__|config\.items).*\}\}/i
];

function containsWafThreat(value: unknown, depth: number = 0): string | null {
  if (depth > 6) return null;
  if (typeof value === 'string') {
    for (const pattern of WAF_PATTERNS) {
      if (pattern.test(value)) {
        return pattern.source;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsWafThreat(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      const hit = containsWafThreat(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * HTTP Parameter Pollution Guard on /api/* query strings
 */
export function hppProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.query && typeof req.query === 'object') {
    for (const val of Object.values(req.query)) {
      if (Array.isArray(val)) {
        wafBlockedCount += 1;
        const ip = extractClientIp(req);
        recordSecurityStrike(ip, 'HPP_ARRAY_PARAM', 1);
        res.status(400).json({ error: 'Parámetros de consulta duplicados no permitidos.' });
        return;
      }
    }
  }
  next();
}

/**
 * Strict JSON Content-Type Guard for API mutations carrying a body
 */
export function strictJsonContentTypeMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || req.method === 'DELETE') {
    next();
    return;
  }
  if (req.path.startsWith('/webhooks/')) {
    next();
    return;
  }
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > 0) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      wafBlockedCount += 1;
      res.status(415).json({ error: 'Content-Type debe ser application/json.' });
      return;
    }
  }
  next();
}

/**
 * Lightweight Application WAF Middleware (SQLi, XSS, SSTI, Log4Shell, Path Traversal & HTTP Method Shield)
 */
export function wafInspectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'TRACE' || req.method === 'TRACK' || req.method === 'DEBUG') {
    wafBlockedCount += 1;
    const ip = extractClientIp(req);
    recordSecurityStrike(ip, `METHOD_${req.method}`, 2);
    res.status(405).json({ error: 'Método HTTP no permitido por política de seguridad.' });
    return;
  }

  const rawTarget = `${req.path} ${JSON.stringify(req.query || {})}`;
  const urlHit = containsWafThreat(rawTarget);
  const bodyHit = req.body ? containsWafThreat(req.body) : null;
  const hit = urlHit || bodyHit;

  if (hit) {
    wafBlockedCount += 1;
    const ip = extractClientIp(req);
    recordSecurityStrike(ip, 'WAF_PAYLOAD', 2);
    try {
      appendAuditLog(
        'WAF_SENSOR',
        ip,
        'WAF_BLOCKED_PAYLOAD',
        'CRITICAL',
        `Patrón malicioso bloqueado en ${req.method} ${req.path} (firma detectada).`
      );
    } catch {
      // ignore logging error
    }
    res.status(403).json({
      error: 'Solicitud bloqueada por el cortafuegos de aplicación (WAF).'
    });
    return;
  }

  next();
}

function isAllowedOriginHost(originUrl: string, requestHost: string | undefined): boolean {
  try {
    const parsed = new URL(originUrl);
    const originHost = parsed.host.toLowerCase();
    const reqHost = (requestHost || '').toLowerCase();
    if (reqHost && originHost === reqHost) return true;

    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'bingo3030.com' ||
      hostname === 'www.bingo3030.com' ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
      hostname.endsWith('.run.app') ||
      hostname.endsWith('.ngrok-free.app') ||
      hostname.endsWith('.ngrok-free.dev') ||
      hostname.endsWith('.ngrok.app') ||
      hostname.endsWith('.ngrok.io')
    ) {
      return true;
    }

    const extraAllowed = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    if (extraAllowed.includes(originUrl.toLowerCase()) || extraAllowed.includes(hostname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * CSRF / Cross-Origin State-Changing Request Guard
 */
export function originGuardMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  // External payment webhooks (BTCPay, PayPal) verify requests cryptographically instead of browser Origin
  if (req.path.startsWith('/api/webhooks/') || req.path.startsWith('/webhooks/')) {
    next();
    return;
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    if (!isAllowedOriginHost(origin, req.headers.host)) {
      csrfBlockedCount += 1;
      const ip = extractClientIp(req);
      recordSecurityStrike(ip, 'CSRF_ORIGIN', 2);
      try {
        appendAuditLog(
          'CSRF_GUARD',
          ip,
          'CSRF_ORIGIN_BLOCKED',
          'CRITICAL',
          `Origen cruzado no autorizado (${origin}) bloqueado en ${req.method} ${req.path}.`
        );
      } catch {
        // ignore
      }
      res.status(403).json({ error: 'Origen de petición no autorizado (Protección CSRF).' });
      return;
    }
  }

  next();
}

export function createRateLimiter(options: { windowMs: number; maxRequests: number; bucketPrefix: string }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = extractClientIp(req);
    const key = `${options.bucketPrefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    limiterOpCounter += 1;
    if (limiterOpCounter % 100 === 0) {
      pruneSecurityMaps(now);
    }

    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [], lastSeen: now };
      rateBuckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter(ts => ts > cutoff);
    bucket.lastSeen = now;

    if (bucket.timestamps.length >= options.maxRequests) {
      blockedRequestsCount += 1;
      res.setHeader('Retry-After', String(Math.ceil(options.windowMs / 1000)));
      if (options.bucketPrefix === 'auth') {
        recordSecurityStrike(ip, 'AUTH_RATE_LIMIT', 2);
        try {
          appendAuditLog(
            String((req.body as Record<string, unknown>)?.email || 'UNKNOWN'),
            ip,
            'RATE_LIMIT_AUTH_BLOCKED',
            'CRITICAL',
            `Bloqueo por exceso de peticiones en ${req.path} (${options.maxRequests} máx / ventana).`
          );
        } catch {
          // ignore
        }
      }
      res.status(429).json({
        error: 'Demasiadas solicitudes desde esta dirección IP. Espera unos minutos por seguridad.'
      });
      return;
    }

    bucket.timestamps.push(now);
    next();
  };
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > -1) {
      const key = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function extractAuthToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.av_session) {
    return cookies.av_session;
  }
  return null;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractAuthToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sesión no autenticada.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Token de sesión inválido o expirado.' });
    return;
  }
  req.sessionUser = payload;
  req.clientIp = extractClientIp(req);
  next();
}

export function requireOwner(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (
      !req.sessionUser ||
      req.sessionUser.role !== 'OWNER' ||
      req.sessionUser.sub.toLowerCase() !== OWNER_EMAIL.toLowerCase()
    ) {
      const ip = extractClientIp(req);
      recordSecurityStrike(ip, 'UNAUTHORIZED_OWNER_ROUTE', 2);
      appendAuditLog(
        req.sessionUser?.sub || 'ANONYMOUS',
        ip,
        'UNAUTHORIZED_OWNER_ACCESS_ATTEMPT',
        'CRITICAL',
        `Intento de acceso a ruta exclusiva de Propietario (${req.path}).`
      );
      res.status(403).json({ error: `Acceso denegado: Se requieren privilegios de Propietario (${OWNER_EMAIL}).` });
      return;
    }
    next();
  });
}
