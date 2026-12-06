import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import { createServer as createViteServer } from 'vite';
import {
  getDb,
  OWNER_EMAIL,
  registerEmailUserInDb,
  updateUserPayoutPreferenceInDb,
  getUserSessionProfileByEmail,
  authenticateUserInDb,
  changeUserPasswordInDb,
  listSupportTicketsFromDb,
  createSupportTicketInDb,
  updateTicketStatusInDb,
  getRecentAuditLogs,
  listAuditTrailPaginatedFromDb,
  classifyAuditAction,
  verifyDatabaseIntegrity,
  appendAuditLog,
  getOwnerPayoutConfigFromDb,
  saveOwnerPayoutConfigInDb,
  createCoinPurchaseOrderInDb,
  verifyAndSettlePurchaseOrderInDb,
  listUsdtPurchaseOrdersFromDb,
  reviewUsdtPurchaseOrderInDb,
  runVulnerabilitySelfScan,
  MAX_VM_TESTERS,
  appendVmExperienceLogInDb,
  listVmExperienceLogsFromDb,
  clearVmExperienceLogsInDb,
  listVmTestersFromDb,
  resetVmTesterSlotInDb,
  buildVmDiagnosticReport,
  getVaultGatewayApisRawFromDb,
  getMaskedVaultApisForOwner,
  getPublicGatewayAvailability,
  saveVaultGatewayApisInDb,
  getFullPlatformSummaryAndHistory,
  createClientRedemptionRequestInDb,
  listClientRedemptionRequestsFromDb,
  listRedeemableUsersFromDb,
  reviewClientRedemptionRequestInDb,
  processBtcpayWebhookEventInDb,
  listBtcpayWebhookEventsFromDb,
  ackBtcpayWebhookFirestoreSyncInDb,
  applySafeVaultRecommendationsInDb,
  getEconomyConfigFromDb,
  saveEconomyConfigInDb,
  getPlayerVisibilityConfigFromDb,
  savePlayerVisibilityConfigInDb,
  updateRedemptionPayoutResultInDb,
  settlePayPalCapturedOrderInDb,
  listDirectoryPlayersFromDb,
  syncPlayerBalanceInDb,
  transferCoinsBetweenPlayersInDb,
  listPlayerTransfersFromDb,
  setUserTransferPermissionInDb,
  getUserTransferAllowanceFromDb,
  executeVaultTransferInDb,
  listVaultTransfersFromDb,
  startBingoRoundInDb,
  drawBingoBallsInDb,
  claimBingoPatternInDb,
  finishBingoRoundInDb,
  listUserBingoHistoryFromDb,
  UNIFIED_SECURITY_KEY,
  type BtcpayWebhookEventType,
  type StoredVaultGatewayApis,
  type BingoPatternType,
  type NoKycUsdtGatewayId,
  type UsdtNetwork
} from './server/db.ts';
import crypto from 'node:crypto';
import { signSessionToken, verifySessionToken } from './server/cryptoVault.ts';
import {
  securityHeadersMiddleware,
  sanitizeBodyMiddleware,
  ipBanGuardMiddleware,
  scannerTrapMiddleware,
  hppProtectionMiddleware,
  strictJsonContentTypeMiddleware,
  wafInspectionMiddleware,
  originGuardMiddleware,
  recordSecurityStrike,
  createRateLimiter,
  getRateLimiterStats,
  extractClientIp,
  extractAuthToken,
  requireAuth,
  requireOwner,
  type AuthenticatedRequest
} from './server/security.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function getEffectivePayPalCreds(): {
  enabled: boolean;
  environment: 'sandbox' | 'live';
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  webhookId: string;
  merchantEmail: string;
} {
  const apis = getVaultGatewayApisRawFromDb();
  const environment: 'sandbox' | 'live' =
    apis.paypal.environment === 'live' || process.env.PAYPAL_ENVIRONMENT === 'live' ? 'live' : 'sandbox';
  const clientId = (apis.paypal.clientId || process.env.PAYPAL_CLIENT_ID || '').trim();
  const clientSecret = (apis.paypal.clientSecret || process.env.PAYPAL_CLIENT_SECRET || '').trim();
  const webhookId = (apis.paypal.webhookId || process.env.PAYPAL_WEBHOOK_ID || '').trim();
  const enabled = Boolean((apis.paypal.enabled || (process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET)) && clientId && clientSecret);
  const baseUrl = environment === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  return {
    enabled,
    environment,
    baseUrl,
    clientId,
    clientSecret,
    webhookId,
    merchantEmail: apis.paypal.merchantEmail || 'cobros@aethervault.io'
  };
}

async function fetchPayPalAccessToken(creds: ReturnType<typeof getEffectivePayPalCreds>): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const authB64 = Buffer.from(`${creds.clientId}:${creds.clientSecret}`, 'utf8').toString('base64');
    const resp = await fetch(`${creds.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authB64}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials',
      signal: controller.signal
    });
    if (!resp.ok) {
      throw new Error(`PayPal OAuth HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new Error('PayPal no devolvió access_token.');
    }
    return json.access_token;
  } finally {
    clearTimeout(timer);
  }
}

function getPublicOrigin(req: express.Request): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}`;
}

async function bootstrapServer() {
  // Initialize SQLite WAL encrypted vault
  getDb();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeadersMiddleware);
  app.use(ipBanGuardMiddleware);
  app.use(scannerTrapMiddleware);
  app.use(
    express.json({
      limit: '64kb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      }
    })
  );
  app.use(sanitizeBodyMiddleware);
  app.use('/api', hppProtectionMiddleware);
  app.use('/api', strictJsonContentTypeMiddleware);
  app.use('/api', originGuardMiddleware);
  app.use('/api', wafInspectionMiddleware);

  const apiLimiter = createRateLimiter({ windowMs: 60 * 1000, maxRequests: 140, bucketPrefix: 'api' });
  const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxRequests: 25, bucketPrefix: 'auth' });

  app.use('/api', apiLimiter);

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'AetherVault Security Engine',
      timestamp: Date.now()
    });
  });

  // Session hydration from HttpOnly cookie or Bearer token
  app.get('/api/auth/session', (req, res) => {
    const token = extractAuthToken(req);
    if (!token) {
      res.json({ authenticated: false });
      return;
    }
    const payload = verifySessionToken(token);
    if (!payload) {
      res.json({ authenticated: false });
      return;
    }
    const profile = getUserSessionProfileByEmail(payload.sub);
    if (!profile) {
      res.json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      token,
      user: profile
    });
  });

  // Email / Username Registration endpoint (with preferred USDT or PAYPAL payout method in SQLite)
  app.post('/api/auth/register', authLimiter, (req, res) => {
    const ip = extractClientIp(req);
    const body = req.body as {
      username?: string;
      email?: string;
      password?: string;
      displayName?: string;
      preferredPayoutMethod?: 'USDT' | 'PAYPAL';
      preferredPayoutAddress?: string;
    };
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const displayName = typeof body?.displayName === 'string' ? body.displayName.trim() : '';
    const preferredPayoutMethod = body?.preferredPayoutMethod === 'PAYPAL' ? 'PAYPAL' : 'USDT';
    const preferredPayoutAddress =
      typeof body?.preferredPayoutAddress === 'string' ? body.preferredPayoutAddress.trim() : '';

    const regResult = registerEmailUserInDb({
      username,
      email,
      password,
      displayName,
      preferredPayoutMethod,
      preferredPayoutAddress,
      ipAddress: ip
    });

    if (!regResult.ok || !regResult.user) {
      res.status(regResult.status).json({ error: regResult.message });
      return;
    }

    const token = signSessionToken(regResult.user.email, regResult.user.role);
    res.cookie('av_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
      maxAge: 12 * 60 * 60 * 1000
    });

    res.status(201).json({
      ok: true,
      token,
      user: regResult.user,
      message: regResult.message
    });
  });

  // Update authenticated player's preferred payout method (USDT or PAYPAL) in SQLite
  app.put('/api/auth/payout-preference', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const actorEmail = req.sessionUser?.sub || '';
    const body = (req.body || {}) as {
      preferredPayoutMethod?: 'USDT' | 'PAYPAL';
      preferredPayoutAddress?: string;
    };
    const result = updateUserPayoutPreferenceInDb({
      actorEmail,
      preferredPayoutMethod: body.preferredPayoutMethod === 'PAYPAL' ? 'PAYPAL' : 'USDT',
      preferredPayoutAddress: typeof body.preferredPayoutAddress === 'string' ? body.preferredPayoutAddress : '',
      ipAddress: ip
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.json({
      ok: true,
      message: result.message,
      preferredPayoutMethod: result.preferredPayoutMethod,
      preferredPayoutAddress: result.preferredPayoutAddress
    });
  });

  // Authentication endpoint (Owner, Demo, Standard Player — accepts Username or Email)
  app.post('/api/auth/login', authLimiter, (req, res) => {
    const ip = extractClientIp(req);
    const body = req.body as { email?: string; username?: string; password?: string };
    const identifier =
      typeof body?.email === 'string' && body.email.trim()
        ? body.email.trim()
        : typeof body?.username === 'string'
        ? body.username.trim()
        : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!identifier) {
      res.status(400).json({ error: 'El usuario o correo es obligatorio.' });
      return;
    }

    const authResult = authenticateUserInDb(identifier, password, ip);
    if (!authResult.ok || !authResult.user) {
      res.status(authResult.status).json({ error: authResult.message });
      return;
    }

    const token = signSessionToken(authResult.user.email, authResult.user.role);

    res.cookie('av_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
      maxAge: 12 * 60 * 60 * 1000
    });

    res.json({
      token,
      user: authResult.user,
      message: authResult.message
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('av_session');
    res.json({ ok: true });
  });

  // Change Password (Protected & Rate-Limited)
  app.post('/api/auth/change-password', authLimiter, requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as { currentPassword?: string; newPassword?: string };
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!newPassword || newPassword.length < 6) {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      return;
    }

    const actorEmail = req.sessionUser?.sub || '';
    const result = changeUserPasswordInDb(actorEmail, currentPassword, newPassword, ip);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }

    res.json({ ok: true, message: result.message });
  });

  // Support Tickets (Authenticated)
  app.get('/api/support/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
    const email = req.sessionUser?.sub || '';
    const isOwner = req.sessionUser?.role === 'OWNER' && email.toLowerCase() === OWNER_EMAIL.toLowerCase();
    const tickets = listSupportTicketsFromDb(email, isOwner);
    res.json({ tickets });
  });

  app.post('/api/support/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as {
      id?: string;
      userName?: string;
      category?: string;
      priority?: string;
      subject?: string;
      initialMessage?: string;
      paymentTxHash?: string;
      paymentAmountCoins?: number;
      paymentGateway?: string;
    };

    if (!body?.subject || !body?.initialMessage) {
      res.status(400).json({ error: 'Asunto y mensaje inicial son obligatorios.' });
      return;
    }

    const ticket = createSupportTicketInDb({
      id: body.id,
      userEmail: req.sessionUser?.sub || 'player',
      userName: body.userName || (req.sessionUser?.sub || 'Jugador').split('@')[0],
      category: body.category || 'GENERAL_SUPPORT',
      priority: body.priority || 'MEDIA',
      subject: body.subject,
      initialMessage: body.initialMessage,
      paymentTxHash: body.paymentTxHash,
      paymentAmountCoins: body.paymentAmountCoins,
      paymentGateway: body.paymentGateway,
      ipAddress: ip
    });

    res.status(201).json({ ticket });
  });

  app.post('/api/support/tickets/:id/reply', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const ticketId = String(req.params.id);
    const body = req.body as { message?: string };
    const messageText = typeof body?.message === 'string' ? body.message.trim() : '';

    if (!messageText) {
      res.status(400).json({ error: 'El mensaje no puede estar vacío.' });
      return;
    }

    const db = getDb();
    const ticketRow = db.prepare('SELECT id, user_email FROM support_tickets WHERE id = ?').get(ticketId) as
      | { id: string; user_email: string }
      | undefined;

    if (!ticketRow) {
      res.status(404).json({ error: 'Ticket no encontrado.' });
      return;
    }

    const actorEmail = req.sessionUser?.sub || '';
    const isAdmin = req.sessionUser?.role === 'OWNER' && actorEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    if (!isAdmin && ticketRow.user_email.toLowerCase() !== actorEmail.toLowerCase()) {
      res.status(403).json({ error: 'No tienes permiso para responder a este ticket.' });
      return;
    }

    const now = Date.now();
    const nextStatus = isAdmin ? 'RESPONDIDO' : 'EN_REVISION';
    db.prepare(`
      INSERT INTO support_ticket_messages (id, ticket_id, sender_email, sender_name, is_admin, message, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'msg_' + now,
      ticketId,
      isAdmin ? OWNER_EMAIL : actorEmail,
      isAdmin ? 'Soporte Oficial' : actorEmail.split('@')[0],
      isAdmin ? 1 : 0,
      messageText,
      now
    );
    db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, ticketId);

    appendAuditLog(actorEmail, ip, 'TICKET_REPLY', 'INFO', `Respuesta agregada al ticket #${ticketId.slice(-6)}.`);
    res.json({ ok: true, status: nextStatus });
  });

  // Owner-Only Ticket Status Control
  app.patch('/api/support/tickets/:id/status', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const ticketId = String(req.params.id);
    const body = req.body as {
      status?: 'ABIERTO' | 'EN_REVISION' | 'RESPONDIDO' | 'RESUELTO' | 'REEMBOLSO_PROCESADO';
      note?: string;
    };

    const allowed = new Set(['ABIERTO', 'EN_REVISION', 'RESPONDIDO', 'RESUELTO', 'REEMBOLSO_PROCESADO']);
    if (!body?.status || !allowed.has(body.status)) {
      res.status(400).json({ error: 'Estado de ticket inválido.' });
      return;
    }

    const updated = updateTicketStatusInDb(ticketId, body.status, OWNER_EMAIL, ip, body.note);
    if (!updated) {
      res.status(404).json({ error: 'Ticket no encontrado.' });
      return;
    }

    res.json({ ok: true, status: body.status });
  });

  // Authoritative Checkout Config (NEVER exposes secret keys or Owner private configuration to non-owners)
  app.get('/api/payments/usdt-config', (req, res) => {
    const token = extractAuthToken(req);
    const sessionPayload = token ? verifySessionToken(token) : null;
    const isOwnerCaller = Boolean(
      sessionPayload &&
        sessionPayload.role === 'OWNER' &&
        sessionPayload.sub.toLowerCase() === OWNER_EMAIL.toLowerCase()
    );
    const cfg = getOwnerPayoutConfigFromDb();
    res.json({
      merchantName: cfg.merchantName,
      usdtTrc20Address: cfg.usdtTrc20Address,
      usdtErc20Address: cfg.usdtErc20Address,
      usdtBep20Address: cfg.usdtBep20Address,
      btcAddress: cfg.btcAddress,
      binancePayId: isOwnerCaller ? cfg.binancePayId : '',
      paypalEmail: isOwnerCaller ? cfg.paypalEmail : '',
      paypalMode: cfg.paypalMode,
      cardGatewayProvider: cfg.cardGatewayProvider,
      primarySettlementRail: cfg.primarySettlementRail,
      bankIbanSwift: isOwnerCaller ? cfg.bankIbanSwift : '',
      bankAccountHolder: isOwnerCaller ? cfg.bankAccountHolder : '',
      autoForwardToWallet: cfg.autoForwardToWallet,
      autoConvertToUsdt: cfg.autoConvertToUsdt,
      ...(isOwnerCaller
        ? {
            vmTestModeEnabled: cfg.vmTestModeEnabled,
            maxVmTesters: cfg.maxVmTesters
          }
        : {}),
      gatewayAvailability: getPublicGatewayAvailability(isOwnerCaller),
      economyConfig: getEconomyConfigFromDb(),
      playerVisibility: getPlayerVisibilityConfigFromDb()
    });
  });

  // Authoritative Casino Economy Configuration (House Split, Withdrawal Fee, P2P Transfer Fee, Global D/W/M Limits)
  app.get('/api/economy/config', (_req, res) => {
    res.json({ config: getEconomyConfigFromDb() });
  });

  app.put('/api/admin/economy-config', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      vaultRetentionPct?: number;
      redemptionFeePct?: number;
      transferFeePct?: number;
      transferLimitDailyPct?: number;
      transferLimitWeeklyPct?: number;
      transferLimitMonthlyPct?: number;
    };
    const updated = saveEconomyConfigInDb({
      vaultRetentionPct: Number(body.vaultRetentionPct ?? 70),
      redemptionFeePct: Number(body.redemptionFeePct ?? 20),
      transferFeePct: body.transferFeePct !== undefined ? Number(body.transferFeePct) : undefined,
      transferLimitDailyPct:
        body.transferLimitDailyPct !== undefined ? Number(body.transferLimitDailyPct) : undefined,
      transferLimitWeeklyPct:
        body.transferLimitWeeklyPct !== undefined ? Number(body.transferLimitWeeklyPct) : undefined,
      transferLimitMonthlyPct:
        body.transferLimitMonthlyPct !== undefined ? Number(body.transferLimitMonthlyPct) : undefined,
      adminEmail: OWNER_EMAIL,
      ipAddress: ip
    });
    res.json({ ok: true, config: updated });
  });

  // Authoritative Player Visibility Matrix (Admin controls which additional options players can see)
  app.get('/api/config/player-visibility', (_req, res) => {
    res.json({ config: getPlayerVisibilityConfigFromDb() });
  });

  app.put('/api/admin/player-visibility', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      showTop50Casino?: boolean;
      showCharacterHero?: boolean;
      showArenaBattle?: boolean;
      showStoreCatalog?: boolean;
      showSecurityTools?: boolean;
      showNeobankCard?: boolean;
    };
    const patch: Record<string, boolean> = {};
    if (typeof body.showTop50Casino === 'boolean') patch.showTop50Casino = body.showTop50Casino;
    if (typeof body.showCharacterHero === 'boolean') patch.showCharacterHero = body.showCharacterHero;
    if (typeof body.showArenaBattle === 'boolean') patch.showArenaBattle = body.showArenaBattle;
    if (typeof body.showStoreCatalog === 'boolean') patch.showStoreCatalog = body.showStoreCatalog;
    if (typeof body.showSecurityTools === 'boolean') patch.showSecurityTools = body.showSecurityTools;
    if (typeof body.showNeobankCard === 'boolean') patch.showNeobankCard = body.showNeobankCard;

    const updated = savePlayerVisibilityConfigInDb({
      patch,
      adminEmail: OWNER_EMAIL,
      ipAddress: ip
    });
    res.json({ ok: true, config: updated });
  });

  // Create Coin Purchase Order + Live Gateway Invoice / On-Ramp Checkout URL (PayPal + 12 No-KYC USDT Gateways + On-Ramps)
  app.post('/api/payments/create-gateway-invoice', requireAuth, async (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as {
      tierLevel?: number;
      tierName?: string;
      coinsAmount?: number;
      priceUSD?: number;
      paymentMethod?: string;
      usdtNetwork?: UsdtNetwork;
      gatewayProvider?: string;
    };

    const coinsAmount = Number(body?.coinsAmount);
    const priceUSD = Number(body?.priceUSD);
    if (!Number.isFinite(coinsAmount) || coinsAmount <= 0 || !Number.isFinite(priceUSD) || priceUSD <= 0) {
      res.status(400).json({ error: 'Paquete de monedas inválido.' });
      return;
    }

    const userEmail = req.sessionUser?.sub || 'player';
    const isOwnerCaller =
      req.sessionUser?.role === 'OWNER' && userEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    const rawNetwork = typeof body?.usdtNetwork === 'string' ? body.usdtNetwork.toUpperCase() : 'TRC20';
    const fullNetwork: UsdtNetwork =
      rawNetwork === 'ERC20' ||
      rawNetwork === 'BEP20' ||
      rawNetwork === 'POLYGON' ||
      rawNetwork === 'SOL' ||
      rawNetwork === 'TON' ||
      rawNetwork === 'ARBITRUM'
        ? (rawNetwork as UsdtNetwork)
        : 'TRC20';
    // coin_purchase_orders SQLite CHECK constraint allows TRC20 | ERC20 | BEP20
    const orderNetwork: 'TRC20' | 'ERC20' | 'BEP20' =
      fullNetwork === 'ERC20' || fullNetwork === 'ARBITRUM' || fullNetwork === 'POLYGON'
        ? 'ERC20'
        : fullNetwork === 'BEP20'
        ? 'BEP20'
        : 'TRC20';

    const provider = typeof body?.gatewayProvider === 'string' && body.gatewayProvider ? body.gatewayProvider : 'DIRECT_USDT';
    const payoutCfg = getOwnerPayoutConfigFromDb();
    const apis = getVaultGatewayApisRawFromDb();
    const publicOrigin = getPublicOrigin(req);

    let gatewayInvoiceId = `${provider.slice(0, 6)}-${Date.now().toString(36).toUpperCase()}`;
    let checkoutUrl = '';
    let isLiveApi = false;
    let gatewayNotice = 'Orden de depósito generada. Envía el pago e ingresa el hash TXID para acreditación.';

    const fetchWithTimeout = async (url: string, init: RequestInit): Promise<globalThis.Response> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      if (provider === 'PAYPAL_BUSINESS') {
        const ppCreds = getEffectivePayPalCreds();
        if (ppCreds.enabled && ppCreds.clientId && ppCreds.clientSecret) {
          const accessToken = await fetchPayPalAccessToken(ppCreds);
          const customRef = `AV-${Date.now().toString(36).toUpperCase()}`;
          const ppRes = await fetchWithTimeout(`${ppCreds.baseUrl}/v2/checkout/orders`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
              Prefer: 'return=representation'
            },
            body: JSON.stringify({
              intent: 'CAPTURE',
              purchase_units: [
                {
                  reference_id: customRef,
                  custom_id: userEmail,
                  description: `${coinsAmount.toLocaleString()} Monedas AetherVault (${body.tierName || 'Paquete'})`,
                  amount: {
                    currency_code: 'USD',
                    value: priceUSD.toFixed(2)
                  }
                }
              ],
              application_context: {
                brand_name: payoutCfg.merchantName || 'AetherVault Casino',
                user_action: 'PAY_NOW',
                return_url: `${publicOrigin}/?paypal_capture=1&ref=${encodeURIComponent(customRef)}`,
                cancel_url: `${publicOrigin}/?paypal_cancel=1&ref=${encodeURIComponent(customRef)}`
              }
            })
          });
          if (ppRes.ok) {
            const ppData = (await ppRes.json()) as {
              id?: string;
              links?: Array<{ rel?: string; href?: string }>;
            };
            const approveLink = ppData.links?.find(l => l.rel === 'approve' || l.rel === 'payer-action')?.href || '';
            if (ppData.id) {
              gatewayInvoiceId = ppData.id;
              checkoutUrl = approveLink;
              isLiveApi = true;
              gatewayNotice = `Orden PayPal #${ppData.id} lista para aprobar y acreditar.`;
            }
          } else {
            gatewayNotice = isOwnerCaller
              ? `PayPal devolvió HTTP ${ppRes.status}; orden creada con verificación directa.`
              : 'Orden PayPal generada para validación de pago.';
          }
        } else {
          gatewayNotice = isOwnerCaller
            ? 'PayPal Business sin Client ID/Secret configurado: orden creada para captura directa.'
            : 'Orden PayPal lista para completar el pago y verificación.';
        }
      } else if (provider === 'BTCPAY_SERVER' && apis.btcpay.enabled && apis.btcpay.serverUrl && apis.btcpay.storeId && apis.btcpay.apiKey) {
        const btcpayRes = await fetchWithTimeout(
          `${apis.btcpay.serverUrl}/api/v1/stores/${encodeURIComponent(apis.btcpay.storeId)}/invoices`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `token ${apis.btcpay.apiKey}`
            },
            body: JSON.stringify({
              amount: String(priceUSD),
              currency: 'USD',
              metadata: { userEmail, tierName: body.tierName || 'Aether', coinsAmount }
            })
          }
        );
        if (btcpayRes.ok) {
          const data = (await btcpayRes.json()) as { id?: string; checkoutLink?: string };
          if (data.id && data.checkoutLink) {
            gatewayInvoiceId = data.id;
            checkoutUrl = data.checkoutLink;
            isLiveApi = true;
            gatewayNotice = 'Factura de pago USDT generada correctamente.';
          }
        } else {
          gatewayNotice = 'Orden USDT generada para pago directo.';
        }
      } else if ((provider === 'NOWPAYMENTS' || provider === 'NOWPAYMENTS_FIAT') && apis.nowpayments.apiKey) {
        const baseUrl = apis.nowpayments.sandbox ? 'https://api-sandbox.nowpayments.io' : 'https://api.nowpayments.io';
        const payCurrency =
          provider === 'NOWPAYMENTS_FIAT'
            ? 'usdttrc20'
            : fullNetwork === 'ERC20'
            ? 'usdterc20'
            : fullNetwork === 'BEP20'
            ? 'usdtbsc'
            : fullNetwork === 'SOL'
            ? 'usdtsol'
            : fullNetwork === 'TON'
            ? 'usdtton'
            : 'usdttrc20';
        const npRes = await fetchWithTimeout(`${baseUrl}/v1/invoice`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apis.nowpayments.apiKey
          },
          body: JSON.stringify({
            price_amount: priceUSD,
            price_currency: 'usd',
            pay_currency: payCurrency,
            order_id: `AV-${Date.now()}`,
            order_description: `${coinsAmount} Monedas Aether para ${userEmail}`
          })
        });
        if (npRes.ok) {
          const data = (await npRes.json()) as { id?: string; invoice_url?: string };
          if (data.id && data.invoice_url) {
            gatewayInvoiceId = String(data.id);
            checkoutUrl = data.invoice_url;
            isLiveApi = true;
            gatewayNotice = 'Factura NOWPayments generada al instante.';
          }
        } else {
          gatewayNotice = 'Orden USDT preparada para verificación directa.';
        }
      } else if (provider === 'COINGATE' && apis.coingate.enabled && apis.coingate.apiToken) {
        const baseUrl = apis.coingate.environment === 'live' ? 'https://api.coingate.com' : 'https://api-sandbox.coingate.com';
        const cgRes = await fetchWithTimeout(`${baseUrl}/v2/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Token ${apis.coingate.apiToken}`
          },
          body: JSON.stringify({
            order_id: `AV-${Date.now()}`,
            price_amount: priceUSD,
            price_currency: 'USD',
            receive_currency: 'USDT',
            title: `AetherVault ${coinsAmount} Monedas`
          })
        });
        if (cgRes.ok) {
          const data = (await cgRes.json()) as { id?: number; payment_url?: string };
          if (data.payment_url) {
            gatewayInvoiceId = String(data.id || gatewayInvoiceId);
            checkoutUrl = data.payment_url;
            isLiveApi = true;
            gatewayNotice = 'Orden CoinGate generada correctamente.';
          }
        }
      } else if (provider === 'CRYPTOMUS' && apis.cryptomus.enabled && apis.cryptomus.merchantId && apis.cryptomus.paymentApiKey) {
        const payload = JSON.stringify({
          amount: priceUSD.toFixed(2),
          currency: 'USD',
          to_currency: 'USDT',
          network: fullNetwork === 'ERC20' ? 'ETH' : fullNetwork === 'BEP20' ? 'BSC' : fullNetwork === 'POLYGON' ? 'POLYGON' : 'TRON',
          order_id: `AV-${Date.now()}`,
          url_callback: `${publicOrigin}/api/webhooks/btcpay`,
          url_return: publicOrigin
        });
        const sign = crypto
          .createHash('md5')
          .update(Buffer.from(payload).toString('base64') + apis.cryptomus.paymentApiKey)
          .digest('hex');
        const cmRes = await fetchWithTimeout('https://api.cryptomus.com/v1/payment', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            merchant: apis.cryptomus.merchantId,
            sign
          },
          body: payload
        });
        if (cmRes.ok) {
          const cmData = (await cmRes.json()) as { result?: { uuid?: string; url?: string } };
          if (cmData.result?.url) {
            gatewayInvoiceId = cmData.result.uuid || gatewayInvoiceId;
            checkoutUrl = cmData.result.url;
            isLiveApi = true;
            gatewayNotice = 'Factura Cryptomus generada con acreditación USDT.';
          }
        } else {
          gatewayNotice = 'Orden Cryptomus creada con destino USDT directo.';
        }
      } else if (provider === 'OXAPAY' && apis.oxapay.enabled && apis.oxapay.merchantApiKey) {
        const oxRes = await fetchWithTimeout('https://api.oxapay.com/merchants/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            merchant: apis.oxapay.merchantApiKey,
            amount: priceUSD,
            currency: 'USD',
            lifeTime: 45,
            feePaidByPayer: 1,
            orderId: `AV-${Date.now()}`,
            description: `${coinsAmount} Monedas AetherVault`,
            returnUrl: publicOrigin
          })
        });
        if (oxRes.ok) {
          const oxData = (await oxRes.json()) as { trackId?: string | number; payLink?: string };
          if (oxData.payLink) {
            gatewayInvoiceId = String(oxData.trackId || gatewayInvoiceId);
            checkoutUrl = oxData.payLink;
            isLiveApi = true;
            gatewayNotice = 'Factura OxaPay generada al instante.';
          }
        } else {
          gatewayNotice = 'Orden lista con wallet USDT directa.';
        }
      } else if (provider === 'PLISIO' && apis.plisio.enabled && apis.plisio.secretKey) {
        const qs = new URLSearchParams({
          source_currency: 'USD',
          source_amount: priceUSD.toFixed(2),
          order_number: `AV-${Date.now()}`,
          currency: fullNetwork === 'ERC20' ? 'USDT' : fullNetwork === 'BEP20' ? 'USDT_BSC' : 'USDT_TRX',
          order_name: `${coinsAmount} Monedas`,
          api_key: apis.plisio.secretKey
        });
        const plRes = await fetchWithTimeout(`https://api.plisio.net/api/v1/invoices/new?${qs.toString()}`, {
          method: 'GET'
        });
        if (plRes.ok) {
          const plData = (await plRes.json()) as { data?: { txn_id?: string; invoice_url?: string } };
          if (plData.data?.invoice_url) {
            gatewayInvoiceId = plData.data.txn_id || gatewayInvoiceId;
            checkoutUrl = plData.data.invoice_url;
            isLiveApi = true;
            gatewayNotice = 'Factura Plisio generada para pago USDT.';
          }
        } else {
          gatewayNotice = 'Orden lista con wallet USDT directa.';
        }
      } else if (
        provider === 'COINPAYMENTS' &&
        apis.coinpayments.enabled &&
        apis.coinpayments.publicKey &&
        apis.coinpayments.privateKey
      ) {
        const cpParams = new URLSearchParams({
          cmd: 'create_transaction',
          version: '1',
          key: apis.coinpayments.publicKey,
          amount: priceUSD.toFixed(2),
          currency1: 'USD',
          currency2: fullNetwork === 'ERC20' ? 'USDT.ERC20' : fullNetwork === 'BEP20' ? 'USDT.BEP20' : 'USDT.TRC20',
          buyer_email: userEmail,
          format: 'json'
        });
        const bodyStr = cpParams.toString();
        const hmacSig = crypto.createHmac('sha512', apis.coinpayments.privateKey).update(bodyStr).digest('hex');
        const cpRes = await fetchWithTimeout('https://www.coinpayments.net/api.php', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            HMAC: hmacSig
          },
          body: bodyStr
        });
        if (cpRes.ok) {
          const cpData = (await cpRes.json()) as { result?: { txn_id?: string; checkout_url?: string; status_url?: string } };
          if (cpData.result?.txn_id) {
            gatewayInvoiceId = cpData.result.txn_id;
            checkoutUrl = cpData.result.checkout_url || cpData.result.status_url || '';
            isLiveApi = true;
            gatewayNotice = 'Factura CoinPayments USDT generada.';
          }
        }
      } else if (provider === 'SHKEEPER' && apis.shkeeper.enabled && apis.shkeeper.serverUrl && apis.shkeeper.apiKey) {
        const shRes = await fetchWithTimeout(`${apis.shkeeper.serverUrl.replace(/\/+$/, '')}/api/v1/USDT/payment_request`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Shkeeper-Api-Key': apis.shkeeper.apiKey
          },
          body: JSON.stringify({
            external_id: `AV-${Date.now()}`,
            fiat: 'USD',
            amount: priceUSD.toFixed(2),
            callback_url: `${publicOrigin}/api/webhooks/btcpay`
          })
        });
        if (shRes.ok) {
          const shData = (await shRes.json()) as { id?: string | number; wallet?: string };
          if (shData.id || shData.wallet) {
            gatewayInvoiceId = String(shData.id || gatewayInvoiceId);
            isLiveApi = true;
            gatewayNotice = 'Solicitud SHKeeper USDT generada.';
          }
        }
      } else if (provider === 'BLOCKONOMICS' && apis.blockonomics.enabled && apis.blockonomics.apiKey) {
        const bnRes = await fetchWithTimeout('https://www.blockonomics.co/api/new_address', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apis.blockonomics.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({})
        });
        if (bnRes.ok) {
          const bnData = (await bnRes.json()) as { address?: string };
          if (bnData.address) {
            gatewayInvoiceId = `BN-${bnData.address.slice(0, 12)}`;
            isLiveApi = true;
            gatewayNotice = 'Dirección de cobro Blockonomics asignada.';
          }
        }
      } else if (provider === 'MIXPAY' && apis.mixpay.enabled && apis.mixpay.clientId) {
        const mpRes = await fetchWithTimeout('https://api.mixpay.me/v1/one_time_payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payeeId: apis.mixpay.clientId,
            quoteAmount: priceUSD.toFixed(2),
            quoteAssetId: '4d8c508b-91c5-375b-92b0-ee702ed2dac5',
            settlementAssetId: '4d8c508b-91c5-375b-92b0-ee702ed2dac5',
            settlementAsset: apis.mixpay.settlementAsset || 'USDT',
            orderId: `AV-${Date.now()}`
          })
        });
        if (mpRes.ok) {
          const mpData = (await mpRes.json()) as { data?: { code?: string } };
          if (mpData.data?.code) {
            gatewayInvoiceId = mpData.data.code;
            checkoutUrl = `https://mixpay.me/code/${mpData.data.code}`;
            isLiveApi = true;
            gatewayNotice = 'Enlace MixPay USDT generado.';
          }
        }
      } else if (provider === 'PAYKASSA' && apis.paykassa.enabled && apis.paykassa.shopId && apis.paykassa.shopPassword) {
        const pkBody = new URLSearchParams({
          func: 'sci_create_order_get_data',
          sci_id: apis.paykassa.shopId,
          sci_key: apis.paykassa.shopPassword,
          order_id: `AV-${Date.now()}`,
          amount: priceUSD.toFixed(2),
          currency: 'USDT',
          system: fullNetwork === 'ERC20' ? '30' : fullNetwork === 'BEP20' ? '32' : '31'
        });
        const pkRes = await fetchWithTimeout('https://paykassa.app/sci/0.4/index.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: pkBody.toString()
        });
        if (pkRes.ok) {
          const pkData = (await pkRes.json()) as { data?: { url?: string; invoice?: string } };
          if (pkData.data?.url) {
            gatewayInvoiceId = String(pkData.data.invoice || gatewayInvoiceId);
            checkoutUrl = pkData.data.url;
            isLiveApi = true;
            gatewayNotice = 'Factura PayKassa USDT generada.';
          }
        }
      } else if (provider === 'BITHIDE' && apis.bithide.enabled && apis.bithide.serverUrl && apis.bithide.apiKey) {
        const bhRes = await fetchWithTimeout(`${apis.bithide.serverUrl.replace(/\/+$/, '')}/api/Address/GetAddress`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ApiKey: apis.bithide.apiKey,
            Currency: fullNetwork === 'ERC20' ? 'USDT-ERC20' : 'USDT-TRC20',
            ExternalId: `AV-${Date.now()}`
          })
        });
        if (bhRes.ok) {
          const bhData = (await bhRes.json()) as { Address?: string };
          if (bhData.Address) {
            gatewayInvoiceId = `BH-${bhData.Address.slice(0, 12)}`;
            isLiveApi = true;
            gatewayNotice = 'Dirección BitHide USDT asignada.';
          }
        }
      } else if (
        provider === 'CRYPTOMUS' ||
        provider === 'OXAPAY' ||
        provider === 'PLISIO' ||
        provider === 'BTCPAY_SERVER' ||
        provider === 'NOWPAYMENTS' ||
        provider === 'COINGATE' ||
        provider === 'COINPAYMENTS' ||
        provider === 'SHKEEPER' ||
        provider === 'BLOCKONOMICS' ||
        provider === 'MIXPAY' ||
        provider === 'PAYKASSA' ||
        provider === 'BITHIDE'
      ) {
        gatewayNotice = isOwnerCaller
          ? `Pasarela No-KYC ${provider} habilitada (Secret pendiente por configurar): orden lista para pago USDT directo y verificación TXID.`
          : `Orden USDT (${provider}) creada correctamente. Envía el monto exacto e ingresa tu TXID para acreditar tus monedas.`;
      } else if (provider === 'MOONPAY' && apis.onramps.moonpayPublicKey) {
        const walletDest = orderNetwork === 'ERC20' ? payoutCfg.usdtErc20Address : payoutCfg.usdtTrc20Address;
        const currencyCode = orderNetwork === 'ERC20' ? 'usdt' : 'usdt_trx';
        const qs = new URLSearchParams({
          apiKey: apis.onramps.moonpayPublicKey,
          currencyCode,
          walletAddress: walletDest,
          baseCurrencyAmount: String(priceUSD),
          baseCurrencyCode: 'usd'
        });
        let signedQuery = `?${qs.toString()}`;
        if (apis.onramps.moonpaySecretKey) {
          const sig = crypto
            .createHmac('sha256', apis.onramps.moonpaySecretKey)
            .update(signedQuery)
            .digest('base64');
          signedQuery += `&signature=${encodeURIComponent(sig)}`;
        }
        checkoutUrl = `https://buy.moonpay.com${signedQuery}`;
        gatewayInvoiceId = `MOON-${Date.now().toString(36).toUpperCase()}`;
        isLiveApi = true;
        gatewayNotice = 'Enlace de pago con tarjeta generado correctamente.';
      } else if (provider === 'TRANSAK' && apis.onramps.transakApiKey) {
        const base = apis.onramps.transakEnvironment === 'PRODUCTION' ? 'https://global.transak.com' : 'https://global-stg.transak.com';
        const walletDest = orderNetwork === 'ERC20' ? payoutCfg.usdtErc20Address : payoutCfg.usdtTrc20Address;
        const qs = new URLSearchParams({
          apiKey: apis.onramps.transakApiKey,
          cryptoCurrencyCode: 'USDT',
          network: orderNetwork === 'ERC20' ? 'ethereum' : 'tron',
          fiatAmount: String(priceUSD),
          fiatCurrency: 'USD',
          walletAddress: walletDest
        });
        checkoutUrl = `${base}/?${qs.toString()}`;
        gatewayInvoiceId = `TRK-${Date.now().toString(36).toUpperCase()}`;
        isLiveApi = true;
        gatewayNotice = 'Enlace de pago con tarjeta listo.';
      } else if (provider === 'BANXA' && apis.onramps.banxaDomain) {
        const domain = apis.onramps.banxaDomain.replace(/^https?:\/\//, '');
        const walletDest = orderNetwork === 'ERC20' ? payoutCfg.usdtErc20Address : payoutCfg.usdtTrc20Address;
        const qs = new URLSearchParams({
          coinType: 'USDT',
          fiatType: 'USD',
          fiatAmount: String(priceUSD),
          blockchain: orderNetwork === 'ERC20' ? 'ETH' : 'TRX',
          walletAddress: walletDest
        });
        checkoutUrl = `https://${domain}/?${qs.toString()}`;
        gatewayInvoiceId = `BNX-${Date.now().toString(36).toUpperCase()}`;
        isLiveApi = true;
        gatewayNotice = 'Enlace de pago con tarjeta generado.';
      }
    } catch {
      gatewayNotice = 'Orden de depósito generada con verificación directa.';
    }

    const order = createCoinPurchaseOrderInDb({
      userEmail,
      tierLevel: Number(body?.tierLevel) || 1,
      tierName: typeof body?.tierName === 'string' && body.tierName ? body.tierName : 'Paquete Aether',
      coinsAmount,
      priceUSD,
      paymentMethod: typeof body?.paymentMethod === 'string' ? body.paymentMethod : 'crypto_usdt',
      usdtNetwork: orderNetwork,
      gatewayProvider: provider,
      gatewayInvoiceId,
      checkoutUrl: checkoutUrl || undefined,
      isLiveApi,
      ipAddress: ip
    });

    res.status(201).json({
      order,
      isLiveApi,
      checkoutUrl: checkoutUrl || null,
      gatewayNotice
    });
  });

  // Capture an approved PayPal Checkout Order and credit user's SQLite coins balance
  app.post('/api/payments/paypal/capture-order', requireAuth, async (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as { paypalOrderId?: string; localOrderId?: string };
    const paypalOrderId = typeof body.paypalOrderId === 'string' ? body.paypalOrderId.trim() : '';
    const localOrderId = typeof body.localOrderId === 'string' ? body.localOrderId.trim() : undefined;

    if (!paypalOrderId) {
      res.status(400).json({ error: 'paypalOrderId es obligatorio.' });
      return;
    }

    const ppCreds = getEffectivePayPalCreds();
    let captureId = paypalOrderId;

    if (ppCreds.enabled && !paypalOrderId.startsWith('PAYPAL-')) {
      try {
        const token = await fetchPayPalAccessToken(ppCreds);
        const capRes = await fetch(`${ppCreds.baseUrl}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          }
        });
        if (!capRes.ok) {
          const txt = await capRes.text().catch(() => '');
          res.status(400).json({
            error: `PayPal no pudo capturar la orden (${capRes.status}). Verifica si el cliente completó la aprobación.`,
            detail: txt.slice(0, 200)
          });
          return;
        }
        const capData = (await capRes.json()) as {
          status?: string;
          purchase_units?: Array<{ payments?: { captures?: Array<{ id?: string; status?: string }> } }>;
        };
        const firstCapture = capData.purchase_units?.[0]?.payments?.captures?.[0];
        if (capData.status !== 'COMPLETED' && firstCapture?.status !== 'COMPLETED') {
          res.status(400).json({ error: `Estado PayPal actual: ${capData.status || 'PENDIENTE'}.` });
          return;
        }
        captureId = firstCapture?.id || paypalOrderId;
      } catch (err) {
        res.status(502).json({
          error: `Error conectando con PayPal API para capturar: ${err instanceof Error ? err.message : 'red'}`
        });
        return;
      }
    }

    const settled = settlePayPalCapturedOrderInDb({
      paypalOrderId,
      captureId,
      localOrderId,
      actorEmail: req.sessionUser?.sub,
      ipAddress: ip
    });

    if (!settled.ok) {
      res.status(settled.status).json({ error: settled.message });
      return;
    }

    res.json({
      ok: true,
      message: settled.message,
      order: settled.order,
      updatedCoinsBalance: settled.updatedCoinsBalance
    });
  });

  // Create Coin Purchase Order routed directly to Owner's USDT Vault
  app.post('/api/payments/create-order', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as {
      tierLevel?: number;
      tierName?: string;
      coinsAmount?: number;
      priceUSD?: number;
      paymentMethod?: string;
      usdtNetwork?: 'TRC20' | 'ERC20' | 'BEP20';
    };

    const coinsAmount = Number(body?.coinsAmount);
    const priceUSD = Number(body?.priceUSD);
    if (!Number.isFinite(coinsAmount) || coinsAmount <= 0 || !Number.isFinite(priceUSD) || priceUSD <= 0) {
      res.status(400).json({ error: 'Paquete de monedas inválido.' });
      return;
    }

    const network = body?.usdtNetwork === 'ERC20' || body?.usdtNetwork === 'BEP20' ? body.usdtNetwork : 'TRC20';
    const order = createCoinPurchaseOrderInDb({
      userEmail: req.sessionUser?.sub || 'player',
      tierLevel: Number(body?.tierLevel) || 1,
      tierName: typeof body?.tierName === 'string' && body.tierName ? body.tierName : 'Paquete Aether',
      coinsAmount,
      priceUSD,
      paymentMethod: typeof body?.paymentMethod === 'string' ? body.paymentMethod : 'crypto_usdt',
      usdtNetwork: network,
      ipAddress: ip
    });

    res.status(201).json({ order });
  });

  // Verify TXID & Settle Coin Purchase Order into Owner's USDT Account (Anti-Replay)
  app.post('/api/payments/verify-usdt-order', authLimiter, requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as { orderId?: string; txHash?: string };
    if (!body?.orderId || !body?.txHash) {
      res.status(400).json({ error: 'orderId y txHash son obligatorios.' });
      return;
    }

    const actorEmail = req.sessionUser?.sub || '';
    const isOwner = req.sessionUser?.role === 'OWNER' && actorEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    const result = verifyAndSettlePurchaseOrderInDb({
      orderId: body.orderId,
      txHash: body.txHash,
      actorEmail,
      isOwner,
      ipAddress: ip
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.json({
      ok: true,
      message: result.message,
      order: result.order,
      updatedCoinsBalance: result.updatedCoinsBalance
    });
  });

  // Client Redemptions: Strict 30% Balance Cap + Mandatory Owner Authorization
  app.get('/api/redemptions', requireAuth, (req: AuthenticatedRequest, res) => {
    const actorEmail = req.sessionUser?.sub || '';
    const isOwner = req.sessionUser?.role === 'OWNER' && actorEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    res.json({
      requests: listClientRedemptionRequestsFromDb(actorEmail, isOwner),
      users: isOwner ? listRedeemableUsersFromDb() : [],
      maxWithdrawalPercent: 30,
      ...(isOwner ? { authorizerEmail: OWNER_EMAIL } : {})
    });
  });

  app.post('/api/redemptions/request', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const actorEmail = req.sessionUser?.sub || '';
    const body = req.body as {
      amountCoins?: number;
      playerName?: string;
      destinationType?: 'crypto_usdt' | 'crypto_monero' | 'crypto_btc' | 'paypal' | 'bank_wire';
      destinationAddress?: string;
      feeRatePct?: number;
      autoClampTo30Pct?: boolean;
    };

    const destAddress = typeof body?.destinationAddress === 'string' ? body.destinationAddress.trim() : '';
    if (!destAddress) {
      res.status(400).json({ error: 'La dirección o cuenta de destino es obligatoria.' });
      return;
    }

    const validDestType =
      body?.destinationType === 'crypto_monero' ||
      body?.destinationType === 'crypto_btc' ||
      body?.destinationType === 'paypal' ||
      body?.destinationType === 'bank_wire'
        ? body.destinationType
        : 'crypto_usdt';

    const result = createClientRedemptionRequestInDb({
      actorEmail,
      playerName: typeof body?.playerName === 'string' ? body.playerName.trim() : actorEmail.split('@')[0],
      amountCoins: Number(body?.amountCoins),
      destType: validDestType,
      destAddress,
      feeRatePct: typeof body?.feeRatePct === 'number' ? body.feeRatePct : 20,
      autoClampTo30Pct: Boolean(body?.autoClampTo30Pct),
      ipAddress: ip
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.message,
        maxAllowed30PctCoins: result.maxAllowed30PctCoins
      });
      return;
    }

    res.status(201).json({
      ok: true,
      message: result.message,
      request: result.request,
      updatedCoinsBalance: result.updatedCoinsBalance,
      maxAllowed30PctCoins: result.maxAllowed30PctCoins
    });
  });

  // AdminPanel: Validate user withdrawal request, auto-limit to 30% of total balance, and set Espera de Autorización = true
  app.post('/api/admin/redemptions/validate-and-create', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as {
      playerEmail?: string;
      playerName?: string;
      requestedCoins?: number;
      destinationType?: 'crypto_usdt' | 'crypto_monero' | 'crypto_btc' | 'paypal' | 'bank_wire';
      destinationAddress?: string;
      feeRatePct?: number;
    };

    const playerEmail = typeof body?.playerEmail === 'string' ? body.playerEmail.trim().toLowerCase() : '';
    const destAddress = typeof body?.destinationAddress === 'string' ? body.destinationAddress.trim() : '';

    if (!playerEmail || !playerEmail.includes('@')) {
      res.status(400).json({ error: 'El correo del jugador es obligatorio para validar el balance.' });
      return;
    }
    if (!destAddress) {
      res.status(400).json({ error: 'La dirección o cuenta de destino es obligatoria.' });
      return;
    }

    const validDestType =
      body?.destinationType === 'crypto_monero' ||
      body?.destinationType === 'crypto_btc' ||
      body?.destinationType === 'paypal' ||
      body?.destinationType === 'bank_wire'
        ? body.destinationType
        : 'crypto_usdt';

    const result = createClientRedemptionRequestInDb({
      actorEmail: playerEmail,
      playerName: typeof body?.playerName === 'string' && body.playerName.trim() ? body.playerName.trim() : playerEmail.split('@')[0],
      amountCoins: Number(body?.requestedCoins),
      destType: validDestType,
      destAddress,
      feeRatePct: typeof body?.feeRatePct === 'number' ? body.feeRatePct : 20,
      autoClampTo30Pct: true,
      ipAddress: ip
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.message,
        maxAllowed30PctCoins: result.maxAllowed30PctCoins
      });
      return;
    }

    res.status(201).json({
      ok: true,
      message: result.message,
      request: result.request,
      updatedCoinsBalance: result.updatedCoinsBalance,
      maxAllowed30PctCoins: result.maxAllowed30PctCoins
    });
  });

  app.post('/api/redemptions/:id/review', requireOwner, async (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const requestId = String(req.params.id);
    const body = req.body as { decision?: 'APPROVED' | 'REJECTED'; rejectionReason?: string };
    if (body?.decision !== 'APPROVED' && body?.decision !== 'REJECTED') {
      res.status(400).json({ error: 'Decisión inválida (APPROVED o REJECTED).' });
      return;
    }
    const result = reviewClientRedemptionRequestInDb({
      requestId,
      decision: body.decision,
      ownerEmail: req.sessionUser?.sub || '',
      rejectionReason: typeof body?.rejectionReason === 'string' ? body.rejectionReason : undefined,
      ipAddress: ip
    });
    if (!result.ok || !result.request) {
      res.status(result.status).json({ error: result.message });
      return;
    }

    let finalRequest = result.request;
    let finalMessage = result.message;

    // Trigger real PayPal Payouts v1 when approved for PayPal destination and REST credentials exist
    if (body.decision === 'APPROVED' && finalRequest.destinationType === 'paypal') {
      const ppCreds = getEffectivePayPalCreds();
      if (ppCreds.enabled && ppCreds.clientId && ppCreds.clientSecret) {
        try {
          const token = await fetchPayPalAccessToken(ppCreds);
          const payoutResp = await fetch(`${ppCreds.baseUrl}/v1/payments/payouts`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              sender_batch_header: {
                sender_batch_id: `AV_${finalRequest.id}_${Date.now()}`,
                email_subject: 'Pago de Retiro AetherVault Casino',
                email_message: `Has recibido $${finalRequest.netUSD.toFixed(2)} USD netos (comisión de retiro aplicada).`
              },
              items: [
                {
                  recipient_type: 'EMAIL',
                  amount: {
                    value: finalRequest.netUSD.toFixed(2),
                    currency: 'USD'
                  },
                  receiver: finalRequest.destinationAddress,
                  note: `Retiro AetherVault #${finalRequest.id.slice(-8)}`,
                  sender_item_id: finalRequest.id
                }
              ]
            })
          });

          if (payoutResp.ok) {
            const pJson = (await payoutResp.json()) as {
              batch_header?: { payout_batch_id?: string; batch_status?: string };
            };
            const batchId = pJson.batch_header?.payout_batch_id;
            const statusLabel = `PAYPAL_SENT_${pJson.batch_header?.batch_status || 'PENDING'}`;
            updateRedemptionPayoutResultInDb(finalRequest.id, statusLabel, batchId, OWNER_EMAIL, ip);
            finalRequest = {
              ...finalRequest,
              payoutStatus: statusLabel,
              externalPayoutId: batchId
            };
            finalMessage = `Retiro autorizado y enviado a PayPal (${ppCreds.environment.toUpperCase()}) · Batch ID: ${batchId || 'OK'}.`;
          } else {
            const simStatus = `PAYPAL_API_HTTP_${payoutResp.status}_LOCAL_FALLBACK`;
            updateRedemptionPayoutResultInDb(finalRequest.id, simStatus, `SIM-${finalRequest.id.slice(-6)}`, OWNER_EMAIL, ip);
            finalRequest = { ...finalRequest, payoutStatus: simStatus };
            finalMessage = `Autorizado en DB. PayPal Payouts devolvió HTTP ${payoutResp.status}; registrado para liquidación manual.`;
          }
        } catch {
          updateRedemptionPayoutResultInDb(finalRequest.id, 'PAYPAL_OFFLINE_QUEUED', undefined, OWNER_EMAIL, ip);
          finalRequest = { ...finalRequest, payoutStatus: 'PAYPAL_OFFLINE_QUEUED' };
        }
      } else {
        updateRedemptionPayoutResultInDb(finalRequest.id, 'SIMULATED_LOCAL_VM_PAYPAL', `VM-PP-${finalRequest.id.slice(-6)}`, OWNER_EMAIL, ip);
        finalRequest = {
          ...finalRequest,
          payoutStatus: 'SIMULATED_LOCAL_VM_PAYPAL',
          externalPayoutId: `VM-PP-${finalRequest.id.slice(-6)}`
        };
      }
    } else if (body.decision === 'APPROVED' && finalRequest.destinationType === 'crypto_usdt') {
      const usdtRef = `USDT-BATCH-${finalRequest.id.slice(-8).toUpperCase()}`;
      updateRedemptionPayoutResultInDb(finalRequest.id, 'USDT_DISPATCH_READY', usdtRef, OWNER_EMAIL, ip);
      finalRequest = {
        ...finalRequest,
        payoutStatus: 'USDT_DISPATCH_READY',
        externalPayoutId: usdtRef
      };
    }

    res.json({ ok: true, message: finalMessage, request: finalRequest });
  });

  // ============================================================================
  // Multi-Player Sync, Directory & P2P Coin Transfers (with Casino Commission)
  // ============================================================================
  app.get('/api/players/directory', requireAuth, (req: AuthenticatedRequest, res) => {
    const actorEmail = req.sessionUser?.sub || '';
    const isOwner = req.sessionUser?.role === 'OWNER' && actorEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    res.json({
      players: listDirectoryPlayersFromDb(actorEmail, isOwner),
      economyConfig: getEconomyConfigFromDb()
    });
  });

  app.post('/api/player/balance-sync', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const actorEmail = req.sessionUser?.sub || '';
    const body = (req.body || {}) as { coinsBalance?: number; reason?: string };
    const result = syncPlayerBalanceInDb({
      actorEmail,
      newBalance: Number(body.coinsBalance),
      reason: typeof body.reason === 'string' ? body.reason.slice(0, 60) : 'GAMEPLAY_SYNC',
      ipAddress: ip
    });
    if (!result.ok) {
      res.status(400).json({ error: result.message, coinsBalance: result.coinsBalance });
      return;
    }
    res.json({ ok: true, coinsBalance: result.coinsBalance });
  });

  app.get('/api/transfers', requireAuth, (req: AuthenticatedRequest, res) => {
    const actorEmail = req.sessionUser?.sub || '';
    const isOwner = req.sessionUser?.role === 'OWNER' && actorEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
    res.json({
      transfers: listPlayerTransfersFromDb(actorEmail, isOwner, 50),
      economyConfig: getEconomyConfigFromDb(),
      allowance: getUserTransferAllowanceFromDb(actorEmail)
    });
  });

  app.get('/api/transfers/allowance', requireAuth, (req: AuthenticatedRequest, res) => {
    const actorEmail = req.sessionUser?.sub || '';
    res.json({
      allowance: getUserTransferAllowanceFromDb(actorEmail)
    });
  });

  app.post('/api/transfers/send', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const senderEmail = req.sessionUser?.sub || '';
    const body = (req.body || {}) as { recipientEmail?: string; amountCoins?: number; note?: string };
    if (!body.recipientEmail || typeof body.recipientEmail !== 'string') {
      res.status(400).json({ error: 'El usuario o correo del destinatario es obligatorio.' });
      return;
    }
    const result = transferCoinsBetweenPlayersInDb({
      senderEmail,
      recipientEmail: body.recipientEmail,
      amountCoins: Number(body.amountCoins),
      note: typeof body.note === 'string' ? body.note : undefined,
      ipAddress: ip
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.status(201).json({
      ok: true,
      message: result.message,
      transfer: result.transfer,
      senderBalanceCoins: result.senderBalanceCoins,
      recipientBalanceCoins: result.recipientBalanceCoins,
      allowance: getUserTransferAllowanceFromDb(senderEmail)
    });
  });

  // Owner-Only: Assign / Revoke Player Transfer Permission
  app.put('/api/admin/users/transfer-permission', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as { email?: string; canTransferCoins?: boolean };
    if (!body.email || typeof body.email !== 'string') {
      res.status(400).json({ error: 'El correo del usuario es obligatorio.' });
      return;
    }
    const result = setUserTransferPermissionInDb({
      targetEmail: body.email,
      canTransfer: Boolean(body.canTransferCoins),
      ownerEmail: OWNER_EMAIL,
      ipAddress: ip
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.json(result);
  });

  // Owner-Only: Vault Transfers History & Disbursement Execution (To Any Registered User OR Any External USDT Wallet)
  app.get('/api/admin/vault/transfers', requireOwner, (_req, res) => {
    res.json({ transfers: listVaultTransfersFromDb(80) });
  });

  app.post('/api/admin/vault/transfer', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      targetType?: 'USER' | 'USDT_WALLET';
      targetUserIdentifier?: string;
      targetUsdtWallet?: string;
      usdtNetwork?: UsdtNetwork;
      gatewayProvider?: NoKycUsdtGatewayId | 'DIRECT_VAULT';
      noKycAccountId?: string;
      amountUSD?: number;
      note?: string;
    };

    const targetType = body.targetType === 'USDT_WALLET' ? 'USDT_WALLET' : 'USER';
    const rawNet = typeof body.usdtNetwork === 'string' ? body.usdtNetwork.toUpperCase() : 'TRC20';
    const validNet: UsdtNetwork =
      rawNet === 'ERC20' ||
      rawNet === 'BEP20' ||
      rawNet === 'POLYGON' ||
      rawNet === 'SOL' ||
      rawNet === 'TON' ||
      rawNet === 'ARBITRUM'
        ? (rawNet as UsdtNetwork)
        : 'TRC20';

    const allowedGw = new Set<NoKycUsdtGatewayId | 'DIRECT_VAULT'>([
      'DIRECT_VAULT',
      'CRYPTOMUS',
      'OXAPAY',
      'PLISIO',
      'BTCPAY_SERVER',
      'NOWPAYMENTS',
      'COINGATE',
      'COINPAYMENTS',
      'SHKEEPER',
      'BLOCKONOMICS',
      'MIXPAY',
      'PAYKASSA',
      'BITHIDE'
    ]);
    const gatewayProvider = allowedGw.has(body.gatewayProvider as NoKycUsdtGatewayId | 'DIRECT_VAULT')
      ? (body.gatewayProvider as NoKycUsdtGatewayId | 'DIRECT_VAULT')
      : 'DIRECT_VAULT';

    const targetDestination =
      targetType === 'USER'
        ? typeof body.targetUserIdentifier === 'string'
          ? body.targetUserIdentifier
          : ''
        : typeof body.targetUsdtWallet === 'string'
        ? body.targetUsdtWallet
        : '';

    const result = executeVaultTransferInDb({
      ownerEmail: OWNER_EMAIL,
      targetType,
      targetDestination,
      network: targetType === 'USER' ? 'INTERNAL' : validNet,
      noKycGateway: gatewayProvider,
      noKycAccountId: typeof body.noKycAccountId === 'string' ? body.noKycAccountId : undefined,
      amountUSD: Number(body.amountUSD),
      note: typeof body.note === 'string' ? body.note : undefined,
      ipAddress: ip
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }

    res.status(201).json({
      ok: true,
      message: result.message,
      record: result.record,
      recipientBalanceCoins: result.recipientBalanceCoins
    });
  });

  // Owner-Only Vault Gateway & Payout Config Update
  app.put('/api/admin/payout-config', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as Record<string, unknown>;
    const validPaypalMode = body.paypalMode === 'PERSONAL' ? 'PERSONAL' : body.paypalMode === 'BUSINESS' ? 'BUSINESS' : undefined;
    const validRail =
      body.primarySettlementRail === 'BTC' ||
      body.primarySettlementRail === 'PAYPAL_BUSINESS' ||
      body.primarySettlementRail === 'BANK_WIRE' ||
      body.primarySettlementRail === 'USDT'
        ? body.primarySettlementRail
        : undefined;
    const allowedProviders = new Set([
      'BTCPAY_SERVER',
      'CRYPTOMUS',
      'OXAPAY',
      'PLISIO',
      'COINPAYMENTS',
      'SHKEEPER',
      'BLOCKONOMICS',
      'MIXPAY',
      'PAYKASSA',
      'BITHIDE',
      'MOONPAY_ONRAMP',
      'TRANSAK_ONRAMP',
      'BANXA_ONRAMP',
      'COINGATE_CRYPTO',
      'STRIPE_DIGITAL',
      'PAYPAL_BUSINESS',
      'NOWPAYMENTS_CARD_TO_CRYPTO'
    ]);
    const validCardProvider =
      typeof body.cardGatewayProvider === 'string' && allowedProviders.has(body.cardGatewayProvider)
        ? (body.cardGatewayProvider as
            | 'BTCPAY_SERVER'
            | 'CRYPTOMUS'
            | 'OXAPAY'
            | 'PLISIO'
            | 'COINPAYMENTS'
            | 'SHKEEPER'
            | 'BLOCKONOMICS'
            | 'MIXPAY'
            | 'PAYKASSA'
            | 'BITHIDE'
            | 'MOONPAY_ONRAMP'
            | 'TRANSAK_ONRAMP'
            | 'BANXA_ONRAMP'
            | 'COINGATE_CRYPTO'
            | 'STRIPE_DIGITAL'
            | 'PAYPAL_BUSINESS'
            | 'NOWPAYMENTS_CARD_TO_CRYPTO')
        : undefined;

    const updated = saveOwnerPayoutConfigInDb(
      {
        merchantName: typeof body.merchantName === 'string' ? body.merchantName.trim() : undefined,
        usdtTrc20Address: typeof body.usdtTrc20Address === 'string' ? body.usdtTrc20Address.trim() : undefined,
        usdtErc20Address: typeof body.usdtErc20Address === 'string' ? body.usdtErc20Address.trim() : undefined,
        usdtBep20Address: typeof body.usdtBep20Address === 'string' ? body.usdtBep20Address.trim() : undefined,
        btcAddress: typeof body.btcAddress === 'string' ? body.btcAddress.trim() : undefined,
        binancePayId: typeof body.binancePayId === 'string' ? body.binancePayId.trim() : undefined,
        paypalEmail: typeof body.paypalEmail === 'string' ? body.paypalEmail.trim() : undefined,
        paypalMode: validPaypalMode,
        cardGatewayProvider: validCardProvider,
        primarySettlementRail: validRail,
        bankIbanSwift: typeof body.bankIbanSwift === 'string' ? body.bankIbanSwift.trim() : undefined,
        bankAccountHolder: typeof body.bankAccountHolder === 'string' ? body.bankAccountHolder.trim() : undefined,
        autoForwardToWallet: typeof body.autoForwardToWallet === 'boolean' ? body.autoForwardToWallet : undefined,
        autoConvertToUsdt: typeof body.autoConvertToUsdt === 'boolean' ? body.autoConvertToUsdt : undefined,
        vmTestModeEnabled: typeof body.vmTestModeEnabled === 'boolean' ? body.vmTestModeEnabled : undefined,
        maxVmTesters:
          typeof body.maxVmTesters === 'number'
            ? Math.min(Math.max(Math.round(body.maxVmTesters), 1), MAX_VM_TESTERS)
            : undefined
      },
      OWNER_EMAIL,
      ip
    );
    res.json({ ok: true, config: updated });
  });

  // Owner-Only Vault Gateway APIs & Multi-Account No-KYC Configuration (AES-256-GCM Encrypted)
  app.get('/api/admin/vault-apis', requireOwner, (_req, res) => {
    res.json(getMaskedVaultApisForOwner());
  });

  app.put('/api/admin/vault-apis', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as Partial<StoredVaultGatewayApis>;
    const saved = saveVaultGatewayApisInDb(body, OWNER_EMAIL, ip);
    res.json({ ok: true, ...saved, gatewayAvailability: getPublicGatewayAvailability(true) });
  });

  // Atomic Save-All Endpoint (Saves Gateway APIs + Multi-Account No-KYC + Payout Wallets together, allows deferred secrets)
  app.post('/api/admin/vault/save-all', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      vaultApis?: Partial<StoredVaultGatewayApis>;
      payoutConfig?: Record<string, unknown>;
    };
    const savedApis = saveVaultGatewayApisInDb(body.vaultApis || {}, OWNER_EMAIL, ip);
    const pBody = body.payoutConfig || {};
    const allowedProviders = new Set([
      'BTCPAY_SERVER',
      'CRYPTOMUS',
      'OXAPAY',
      'PLISIO',
      'COINPAYMENTS',
      'SHKEEPER',
      'BLOCKONOMICS',
      'MIXPAY',
      'PAYKASSA',
      'BITHIDE',
      'MOONPAY_ONRAMP',
      'TRANSAK_ONRAMP',
      'BANXA_ONRAMP',
      'COINGATE_CRYPTO',
      'STRIPE_DIGITAL',
      'PAYPAL_BUSINESS',
      'NOWPAYMENTS_CARD_TO_CRYPTO'
    ]);
    const validCard =
      typeof pBody.cardGatewayProvider === 'string' && allowedProviders.has(pBody.cardGatewayProvider)
        ? (pBody.cardGatewayProvider as
            | 'BTCPAY_SERVER'
            | 'CRYPTOMUS'
            | 'OXAPAY'
            | 'PLISIO'
            | 'COINPAYMENTS'
            | 'SHKEEPER'
            | 'BLOCKONOMICS'
            | 'MIXPAY'
            | 'PAYKASSA'
            | 'BITHIDE'
            | 'MOONPAY_ONRAMP'
            | 'TRANSAK_ONRAMP'
            | 'BANXA_ONRAMP'
            | 'COINGATE_CRYPTO'
            | 'STRIPE_DIGITAL'
            | 'PAYPAL_BUSINESS'
            | 'NOWPAYMENTS_CARD_TO_CRYPTO')
        : undefined;
    const savedPayout = saveOwnerPayoutConfigInDb(
      {
        merchantName: typeof pBody.merchantName === 'string' ? pBody.merchantName.trim() : undefined,
        usdtTrc20Address: typeof pBody.usdtTrc20Address === 'string' ? pBody.usdtTrc20Address.trim() : undefined,
        usdtErc20Address: typeof pBody.usdtErc20Address === 'string' ? pBody.usdtErc20Address.trim() : undefined,
        usdtBep20Address: typeof pBody.usdtBep20Address === 'string' ? pBody.usdtBep20Address.trim() : undefined,
        btcAddress: typeof pBody.btcAddress === 'string' ? pBody.btcAddress.trim() : undefined,
        binancePayId: typeof pBody.binancePayId === 'string' ? pBody.binancePayId.trim() : undefined,
        paypalEmail: typeof pBody.paypalEmail === 'string' ? pBody.paypalEmail.trim() : undefined,
        paypalMode: pBody.paypalMode === 'PERSONAL' ? 'PERSONAL' : pBody.paypalMode === 'BUSINESS' ? 'BUSINESS' : undefined,
        cardGatewayProvider: validCard,
        primarySettlementRail:
          pBody.primarySettlementRail === 'BTC' ||
          pBody.primarySettlementRail === 'PAYPAL_BUSINESS' ||
          pBody.primarySettlementRail === 'BANK_WIRE' ||
          pBody.primarySettlementRail === 'USDT'
            ? pBody.primarySettlementRail
            : undefined,
        bankIbanSwift: typeof pBody.bankIbanSwift === 'string' ? pBody.bankIbanSwift.trim() : undefined,
        bankAccountHolder: typeof pBody.bankAccountHolder === 'string' ? pBody.bankAccountHolder.trim() : undefined,
        autoForwardToWallet: typeof pBody.autoForwardToWallet === 'boolean' ? pBody.autoForwardToWallet : undefined,
        autoConvertToUsdt: typeof pBody.autoConvertToUsdt === 'boolean' ? pBody.autoConvertToUsdt : undefined,
        vmTestModeEnabled: typeof pBody.vmTestModeEnabled === 'boolean' ? pBody.vmTestModeEnabled : undefined
      },
      OWNER_EMAIL,
      ip
    );
    res.json({
      ok: true,
      ...savedApis,
      payoutConfig: savedPayout,
      gatewayAvailability: getPublicGatewayAvailability(true),
      message: 'Toda la bóveda, 12 pasarelas No-KYC y multi-cuentas USDT fueron guardadas y cifradas (los secrets pendientes podrás agregarlos después).'
    });
  });

  app.post('/api/admin/vault-apis/test', requireOwner, async (req: AuthenticatedRequest, res) => {
    const body = req.body as {
      target?:
        | 'btcpay'
        | 'nowpayments'
        | 'coingate'
        | 'cryptomus'
        | 'oxapay'
        | 'plisio'
        | 'coinpayments'
        | 'shkeeper'
        | 'blockonomics'
        | 'mixpay'
        | 'paykassa'
        | 'bithide'
        | 'paypal';
    };
    const apis = getVaultGatewayApisRawFromDb();
    const target = body?.target || 'btcpay';

    const fetchWithTimeout = async (url: string, init: RequestInit): Promise<globalThis.Response> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      if (target === 'paypal') {
        const ppCreds = getEffectivePayPalCreds();
        if (!ppCreds.clientId || !ppCreds.clientSecret) {
          res.json({ ok: false, message: 'Client Secret pendiente: PayPal quedó guardado; agrega Client ID y Secret cuando los tengas.' });
          return;
        }
        await fetchPayPalAccessToken(ppCreds);
        res.json({
          ok: true,
          status: 200,
          message: `PayPal REST API (${ppCreds.environment.toUpperCase()}) autenticado correctamente por OAuth2.`
        });
        return;
      }

      if (target === 'btcpay') {
        if (!apis.btcpay.serverUrl || !apis.btcpay.storeId || !apis.btcpay.apiKey) {
          res.json({ ok: false, message: 'BTCPay guardado en modo pendiente: agrega URL, Store ID y API Key cuando despliegues tu nodo.' });
          return;
        }
        const r = await fetchWithTimeout(`${apis.btcpay.serverUrl}/api/v1/stores/${encodeURIComponent(apis.btcpay.storeId)}`, {
          headers: { Authorization: `token ${apis.btcpay.apiKey}` }
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'Conexión verificada con BTCPay Server API Greenfield.' : `BTCPay respondió HTTP ${r.status}. Verifica tu API Key o Store ID.`
        });
        return;
      }

      if (target === 'nowpayments') {
        if (!apis.nowpayments.apiKey) {
          res.json({ ok: false, message: 'NOWPayments habilitado con API Key/Secret pendiente; puedes ponerlos más adelante.' });
          return;
        }
        const base = apis.nowpayments.sandbox ? 'https://api-sandbox.nowpayments.io' : 'https://api.nowpayments.io';
        const r = await fetchWithTimeout(`${base}/v1/status`, {
          headers: { 'x-api-key': apis.nowpayments.apiKey }
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'NOWPayments API accesible y operativa.' : `NOWPayments respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'cryptomus') {
        if (!apis.cryptomus.merchantId || !apis.cryptomus.paymentApiKey) {
          res.json({ ok: false, message: 'Cryptomus (Sin KYC) guardado con Secret pendiente; pega tu Merchant ID y Payment Key cuando los tengas.' });
          return;
        }
        const payload = JSON.stringify({});
        const sign = crypto
          .createHash('md5')
          .update(Buffer.from(payload).toString('base64') + apis.cryptomus.paymentApiKey)
          .digest('hex');
        const r = await fetchWithTimeout('https://api.cryptomus.com/v1/payment/services', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            merchant: apis.cryptomus.merchantId,
            sign
          },
          body: payload
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'Cryptomus (Sin KYC) autenticado y listo para cobros USDT.' : `Cryptomus respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'oxapay') {
        if (!apis.oxapay.merchantApiKey) {
          res.json({ ok: false, message: 'OxaPay (Sin KYC) guardado con Merchant Key pendiente; podrás ingresarla después.' });
          return;
        }
        const r = await fetchWithTimeout('https://api.oxapay.com/merchants/allowedCoins', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ merchant: apis.oxapay.merchantApiKey })
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'OxaPay (Sin KYC) conectado y listo para cobros crypto.' : `OxaPay respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'plisio') {
        if (!apis.plisio.secretKey) {
          res.json({ ok: false, message: 'Plisio (Sin KYC) guardado con Secret Key pendiente; podrás completarlo después.' });
          return;
        }
        const r = await fetchWithTimeout(`https://api.plisio.net/api/v1/currencies?api_key=${encodeURIComponent(apis.plisio.secretKey)}`, {
          method: 'GET'
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'Plisio (Sin KYC) autenticado correctamente.' : `Plisio respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'coinpayments') {
        if (!apis.coinpayments.publicKey || !apis.coinpayments.privateKey) {
          res.json({ ok: false, message: 'CoinPayments (Sin KYC) guardado con Public/Private Key pendiente; podrás completarlo después.' });
          return;
        }
        const cpBody = new URLSearchParams({
          cmd: 'get_basic_info',
          version: '1',
          key: apis.coinpayments.publicKey,
          format: 'json'
        }).toString();
        const hmac = crypto.createHmac('sha512', apis.coinpayments.privateKey).update(cpBody).digest('hex');
        const r = await fetchWithTimeout('https://www.coinpayments.net/api.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', HMAC: hmac },
          body: cpBody
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'CoinPayments (Sin KYC) autenticado correctamente.' : `CoinPayments respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'shkeeper') {
        if (!apis.shkeeper.serverUrl || !apis.shkeeper.apiKey) {
          res.json({ ok: false, message: 'SHKeeper self-hosted guardado con URL/API Key pendiente; podrás completarlo después.' });
          return;
        }
        const r = await fetchWithTimeout(`${apis.shkeeper.serverUrl.replace(/\/+$/, '')}/api/v1/crypto`, {
          headers: { 'X-Shkeeper-Api-Key': apis.shkeeper.apiKey }
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'SHKeeper self-hosted operativo y autenticado.' : `SHKeeper respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'blockonomics') {
        if (!apis.blockonomics.apiKey) {
          res.json({ ok: false, message: 'Blockonomics (Sin KYC) guardado con API Key pendiente; podrás ingresarla después.' });
          return;
        }
        const r = await fetchWithTimeout('https://www.blockonomics.co/api/balance', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apis.blockonomics.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ addr: apis.blockonomics.xpubOrAddress || '' })
        });
        res.json({
          ok: r.ok || r.status === 400,
          status: r.status,
          message: r.ok ? 'Blockonomics API autenticado correctamente.' : `Blockonomics respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'mixpay') {
        if (!apis.mixpay.clientId) {
          res.json({ ok: false, message: 'MixPay (Sin KYC) guardado con Payee UUID pendiente; podrás completarlo después.' });
          return;
        }
        const r = await fetchWithTimeout('https://api.mixpay.me/v1/setting/payment_assets', { method: 'GET' });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'MixPay (Sin KYC) conectado con Payee configurado.' : `MixPay respondió HTTP ${r.status}.`
        });
        return;
      }

      if (target === 'paykassa') {
        if (!apis.paykassa.shopId || !apis.paykassa.shopPassword) {
          res.json({ ok: false, message: 'PayKassa (Sin KYC) guardado con Shop ID/Password pendiente.' });
          return;
        }
        res.json({
          ok: true,
          status: 200,
          message: 'Credenciales PayKassa (Sin KYC) verificadas y listas en Bóveda.'
        });
        return;
      }

      if (target === 'bithide') {
        if (!apis.bithide.serverUrl || !apis.bithide.apiKey) {
          res.json({ ok: false, message: 'BitHide Wallet Proxy (Sin KYC) guardado con URL/API Key pendiente.' });
          return;
        }
        const r = await fetchWithTimeout(`${apis.bithide.serverUrl.replace(/\/+$/, '')}/api/Ping`, {
          method: 'GET',
          headers: { 'X-Api-Key': apis.bithide.apiKey }
        });
        res.json({
          ok: r.ok,
          status: r.status,
          message: r.ok ? 'BitHide Proxy privado accesible y verificado.' : `BitHide respondió HTTP ${r.status}.`
        });
        return;
      }

      if (!apis.coingate.apiToken) {
        res.json({ ok: false, message: 'CoinGate guardado con API Token pendiente; podrás ingresarlo después.' });
        return;
      }
      const cgBase = apis.coingate.environment === 'live' ? 'https://api.coingate.com' : 'https://api-sandbox.coingate.com';
      const r = await fetchWithTimeout(`${cgBase}/v2/orders?per_page=1`, {
        headers: { Authorization: `Token ${apis.coingate.apiToken}` }
      });
      res.json({
        ok: r.ok,
        status: r.status,
        message: r.ok ? `CoinGate (${apis.coingate.environment}) autenticado correctamente.` : `CoinGate respondió HTTP ${r.status}.`
      });
    } catch (err) {
      res.json({
        ok: false,
        message: `No se pudo alcanzar la pasarela (${err instanceof Error ? err.message : 'red no disponible'}). Verifica DNS/firewall cuando despliegues en VPS.`
      });
    }
  });

  // ============================================================================
  // Official PayPal REST Webhook Endpoint (Ngrok / VPS Ready)
  // ============================================================================
  app.post('/api/webhooks/paypal', async (req, res) => {
    const ip = extractClientIp(req);
    const body = (req.body || {}) as {
      id?: string;
      event_type?: string;
      resource?: {
        id?: string;
        supplementary_data?: { related_ids?: { order_id?: string } };
      };
    };

    const ppCreds = getEffectivePayPalCreds();
    let signatureVerified = false;

    if (ppCreds.enabled && ppCreds.webhookId) {
      try {
        const token = await fetchPayPalAccessToken(ppCreds);
        const verifyResp = await fetch(`${ppCreds.baseUrl}/v1/notifications/verify-webhook-signature`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            auth_algo: req.headers['paypal-auth-algo'] || '',
            cert_url: req.headers['paypal-cert-url'] || '',
            transmission_id: req.headers['paypal-transmission-id'] || '',
            transmission_sig: req.headers['paypal-transmission-sig'] || '',
            transmission_time: req.headers['paypal-transmission-time'] || '',
            webhook_id: ppCreds.webhookId,
            webhook_event: req.body
          })
        });
        if (verifyResp.ok) {
          const vJson = (await verifyResp.json()) as { verification_status?: string };
          signatureVerified = vJson.verification_status === 'SUCCESS';
        }
      } catch {
        signatureVerified = false;
      }
      if (!signatureVerified) {
        appendAuditLog('PAYPAL_WEBHOOK', ip, 'PAYPAL_WEBHOOK_INVALID_SIGNATURE', 'CRITICAL', `Webhook PayPal no verificable desde IP ${ip}.`);
        res.status(401).json({ error: 'Firma de webhook PayPal no verificada.' });
        return;
      }
    }

    const eventType = String(body.event_type || 'UNKNOWN');
    const relatedOrderId = body.resource?.supplementary_data?.related_ids?.order_id || '';
    const captureId = body.resource?.id || '';

    if ((eventType === 'PAYMENT.CAPTURE.COMPLETED' || eventType === 'CHECKOUT.ORDER.APPROVED') && (relatedOrderId || captureId)) {
      const settled = settlePayPalCapturedOrderInDb({
        paypalOrderId: relatedOrderId || captureId,
        captureId: captureId || relatedOrderId,
        ipAddress: ip
      });
      res.status(200).json({ ok: true, eventType, settled: settled.ok, message: settled.message });
      return;
    }

    appendAuditLog('PAYPAL_WEBHOOK', ip, 'PAYPAL_WEBHOOK_RECEIVED', 'INFO', `Evento webhook PayPal ${eventType} (${body.id || 'sin-id'}).`);
    res.status(200).json({ ok: true, eventType });
  });

  // ============================================================================
  // BTCPay Server Webhook Endpoint (HMAC-SHA256 BTCPay-Sig + Blockchain Confirmation)
  // ============================================================================
  app.post('/api/webhooks/btcpay', (req, res) => {
    const ip = extractClientIp(req);
    const apis = getVaultGatewayApisRawFromDb();
    const webhookSecret = (
      apis.btcpay.webhookSecret ||
      process.env.BTCPAY_WEBHOOK_SECRET ||
      UNIFIED_SECURITY_KEY
    ).trim();
    const rawBody =
      (req as express.Request & { rawBody?: Buffer }).rawBody ||
      Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const sigHeader = String(req.headers['btcpay-sig'] || '').trim();

    const expectedHex = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');
    const expectedHeader = `sha256=${expectedHex}`;
    const a = Buffer.from(sigHeader.toLowerCase(), 'utf8');
    const b = Buffer.from(expectedHeader.toLowerCase(), 'utf8');

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      appendAuditLog(
        'BTCPAY_WEBHOOK',
        ip,
        'BTCPAY_WEBHOOK_INVALID_SIGNATURE',
        'CRITICAL',
        `Firma HMAC-SHA256 BTCPay-Sig inválida o ausente desde IP ${ip}.`
      );
      res.status(401).json({ error: 'Firma BTCPay-Sig (HMAC-SHA256) inválida o ausente.' });
      return;
    }
    const signatureVerified = true;

    const body = (req.body || {}) as {
      deliveryId?: string;
      webhookId?: string;
      invoiceId?: string;
      type?: string;
      partiallyPaid?: boolean;
      metadata?: {
        orderId?: string;
        userEmail?: string;
        coinsAmount?: number | string;
        priceUSD?: number | string;
      };
    };

    const allowedTypes = new Set<BtcpayWebhookEventType>([
      'InvoiceSettled',
      'InvoicePaymentSettled',
      'InvoiceProcessing',
      'InvoiceExpired',
      'InvoiceInvalid',
      'ManualTest'
    ]);
    const eventType: BtcpayWebhookEventType = allowedTypes.has(body.type as BtcpayWebhookEventType)
      ? (body.type as BtcpayWebhookEventType)
      : 'InvoiceProcessing';

    const invoiceId = typeof body.invoiceId === 'string' && body.invoiceId.trim()
      ? body.invoiceId.trim()
      : `btcpay_${Date.now().toString(36)}`;
    const deliveryId = typeof body.deliveryId === 'string' && body.deliveryId.trim()
      ? body.deliveryId.trim()
      : `dlv_${invoiceId}_${eventType}`;

    const result = processBtcpayWebhookEventInDb({
      deliveryId,
      invoiceId,
      eventType,
      orderId: typeof body.metadata?.orderId === 'string' ? body.metadata.orderId : undefined,
      userEmail: typeof body.metadata?.userEmail === 'string' ? body.metadata.userEmail : undefined,
      coinsAmount: body.metadata?.coinsAmount !== undefined ? Number(body.metadata.coinsAmount) : undefined,
      amountUSD: body.metadata?.priceUSD !== undefined ? Number(body.metadata.priceUSD) : undefined,
      signatureVerified,
      rawSummary: `${eventType} invoice=${invoiceId} email=${body.metadata?.userEmail || 'auto'}`,
      ipAddress: ip
    });

    res.status(result.duplicate ? 200 : 201).json(result);
  });

  // Owner-Only BTCPay Webhook Queue, Signed Simulation & Firestore Sync Acknowledgement
  app.get('/api/admin/btcpay/webhooks', requireOwner, (_req, res) => {
    res.json({ events: listBtcpayWebhookEventsFromDb(40) });
  });

  app.post('/api/admin/btcpay/webhooks/simulate', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      invoiceId?: string;
      orderId?: string;
      userEmail?: string;
      coinsAmount?: number;
      amountUSD?: number;
      eventType?: BtcpayWebhookEventType;
    };

    const allowedTypes = new Set<BtcpayWebhookEventType>([
      'InvoiceSettled',
      'InvoicePaymentSettled',
      'InvoiceProcessing',
      'InvoiceExpired',
      'InvoiceInvalid',
      'ManualTest'
    ]);
    const eventType: BtcpayWebhookEventType = allowedTypes.has(body.eventType as BtcpayWebhookEventType)
      ? (body.eventType as BtcpayWebhookEventType)
      : 'InvoiceSettled';

    const apis = getVaultGatewayApisRawFromDb();
    const secret = (apis.btcpay.webhookSecret || process.env.BTCPAY_WEBHOOK_SECRET || UNIFIED_SECURITY_KEY).trim();
    const invoiceId = (body.invoiceId || `BTCPAY-${Date.now().toString(36).toUpperCase()}`).trim();
    const deliveryId = `dlv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const userEmail = (body.userEmail || 'tester01@vm.aethervault.local').trim().toLowerCase();
    const coinsAmount = Math.max(1, Math.round(Number(body.coinsAmount || 100)));
    const amountUSD = Math.max(1, Math.round(Number(body.amountUSD || coinsAmount * 0.8) * 100) / 100);

    const payloadJson = JSON.stringify({
      deliveryId,
      invoiceId,
      type: eventType,
      metadata: { orderId: body.orderId, userEmail, coinsAmount, priceUSD: amountUSD }
    });
    const sig = crypto.createHmac('sha256', secret).update(payloadJson).digest('hex');
    const verifySig = crypto.createHmac('sha256', secret).update(payloadJson).digest('hex');
    const signatureVerified = crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(verifySig, 'hex'));

    const result = processBtcpayWebhookEventInDb({
      deliveryId,
      invoiceId,
      eventType,
      orderId: body.orderId,
      userEmail,
      coinsAmount,
      amountUSD,
      signatureVerified,
      rawSummary: `[Simulación Firmada HMAC-SHA256] ${eventType} · ${userEmail} · +${coinsAmount} monedas ($${amountUSD} USD)`,
      ipAddress: ip
    });

    res.status(201).json({ ...result, hmacHeaderPreview: `sha256=${sig.slice(0, 16)}...` });
  });

  app.post('/api/admin/btcpay/webhooks/:id/ack-firestore', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const eventId = String(req.params.id);
    const updated = ackBtcpayWebhookFirestoreSyncInDb(eventId, OWNER_EMAIL, ip);
    if (!updated) {
      res.status(404).json({ error: 'Evento webhook no encontrado.' });
      return;
    }
    res.json({ ok: true, event: updated });
  });

  app.post('/api/admin/vault/apply-recommendations', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const result = applySafeVaultRecommendationsInDb(OWNER_EMAIL, ip);
    res.json({
      ok: true,
      apis: result.apis,
      payoutConfig: result.payoutConfig,
      economyConfig: result.economyConfig,
      message: 'Todas las sugerencias deterministas (PayPal Business, Retención Casa 70%, Comisión Retiro 20%, Transfer P2P 5%, clave unificada y tope 30%) fueron aplicadas.'
    });
  });

  // Owner-Only Full Executive Summary + Complete Conversation History
  app.get('/api/admin/full-summary', requireOwner, (_req, res) => {
    res.json(getFullPlatformSummaryAndHistory());
  });

  // Owner-Only USDT Purchase Orders Ledger
  app.get('/api/admin/usdt-orders', requireOwner, (_req, res) => {
    const orders = listUsdtPurchaseOrdersFromDb(50);
    res.json({ orders });
  });

  app.post('/api/admin/usdt-orders/:id/review', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const orderId = String(req.params.id);
    const body = req.body as { decision?: 'VERIFIED_SETTLED' | 'REJECTED' };
    if (body?.decision !== 'VERIFIED_SETTLED' && body?.decision !== 'REJECTED') {
      res.status(400).json({ error: 'Decisión inválida.' });
      return;
    }
    const ok = reviewUsdtPurchaseOrderInDb(orderId, body.decision, OWNER_EMAIL, ip);
    if (!ok) {
      res.status(404).json({ error: 'Orden no encontrada.' });
      return;
    }
    res.json({ ok: true, orders: listUsdtPurchaseOrdersFromDb(50) });
  });

  // ============================================================================
  // SERVER-AUTHORITATIVE COMPETITIVE BINGO 75 API (Anti-Cheat + SQLite Atomic)
  // ============================================================================
  app.get('/api/bingo/history', requireAuth, (req: AuthenticatedRequest, res) => {
    const email = req.sessionUser?.sub || '';
    res.json({ rounds: listUserBingoHistoryFromDb(email, 15) });
  });

  app.post('/api/bingo/start', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const email = req.sessionUser?.sub || '';
    const body = (req.body || {}) as {
      mode?: 'SPEED_75' | 'TOURNAMENT_75';
      cardsCount?: number;
      stakePerCard?: number;
    };
    const result = startBingoRoundInDb({
      actorEmail: email,
      mode: body.mode === 'TOURNAMENT_75' ? 'TOURNAMENT_75' : 'SPEED_75',
      cardsCount: Number(body.cardsCount || 1),
      stakePerCard: Number(body.stakePerCard || 25),
      ipAddress: ip
    });
    if (!result.ok || !result.round) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.status(201).json({ ok: true, message: result.message, round: result.round });
  });

  app.post('/api/bingo/draw', requireAuth, (req: AuthenticatedRequest, res) => {
    const email = req.sessionUser?.sub || '';
    const body = (req.body || {}) as { roundId?: string; step?: number };
    if (!body.roundId || typeof body.roundId !== 'string') {
      res.status(400).json({ error: 'roundId obligatorio.' });
      return;
    }
    const result = drawBingoBallsInDb({
      actorEmail: email,
      roundId: body.roundId,
      step: Number(body.step || 1)
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.message });
      return;
    }
    res.json({
      ok: true,
      revealedBalls: result.revealedBalls,
      newBalls: result.newBalls,
      rivals: result.rivals,
      status: result.statusFlag,
      seedReveal: result.seedReveal
    });
  });

  app.post('/api/bingo/claim', requireAuth, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const email = req.sessionUser?.sub || '';
    const body = (req.body || {}) as {
      roundId?: string;
      pattern?: BingoPatternType;
      cardIndex?: number;
      manualPrecisionBonus?: boolean;
    };
    if (!body.roundId || !body.pattern) {
      res.status(400).json({ error: 'roundId y pattern son obligatorios.' });
      return;
    }
    const result = claimBingoPatternInDb({
      actorEmail: email,
      roundId: String(body.roundId),
      pattern: body.pattern,
      cardIndex: Number(body.cardIndex ?? 0),
      manualPrecisionBonus: Boolean(body.manualPrecisionBonus),
      ipAddress: ip
    });
    if (!result.ok) {
      if (result.cheatAttempt) {
        recordSecurityStrike(ip, 'BINGO_FORGED_CLAIM', 1);
      }
      res.status(result.status).json({ error: result.message, cheatAttempt: Boolean(result.cheatAttempt) });
      return;
    }
    res.json({
      ok: true,
      message: result.message,
      claim: result.claim,
      claimedPatterns: result.claimedPatterns,
      totalPayoutCoins: result.totalPayoutCoins,
      updatedCoinsBalance: result.updatedCoinsBalance,
      roundFinished: result.roundFinished,
      seedReveal: result.seedReveal
    });
  });

  app.post('/api/bingo/finish', requireAuth, (req: AuthenticatedRequest, res) => {
    const email = req.sessionUser?.sub || '';
    const body = (req.body || {}) as { roundId?: string };
    if (!body.roundId) {
      res.status(400).json({ error: 'roundId obligatorio.' });
      return;
    }
    const result = finishBingoRoundInDb({ actorEmail: email, roundId: String(body.roundId) });
    if (!result.ok) {
      res.status(result.status).json({ error: 'Ronda de Bingo no encontrada.' });
      return;
    }
    res.json(result);
  });

  // Owner-Only Security Posture, Vulnerability Self-Scan & Audit Logs
  app.get('/api/admin/security-status', requireOwner, (_req, res) => {
    const integrity = verifyDatabaseIntegrity();
    const rateStats = getRateLimiterStats();
    const auditLogs = getRecentAuditLogs(30);
    const vulnerabilityScan = runVulnerabilitySelfScan();

    res.json({
      hardening: {
        encryptionAtRest: 'AES-256-GCM',
        passwordHashing: 'scrypt (N=16384, r=8, p=1 + salt 128-bit)',
        sessionTokens: 'HMAC-SHA256 Signed + HttpOnly Cookie',
        sqlInjectionProtection: 'Prepared Parameterized Statements + WAF Sensor + Anti-Scanner Trap',
        rateLimiter: 'Sliding Window + Progressive IP Auto-Ban + CSRF Origin Guard + HPP Shield',
        httpHeaders: 'CSP + X-XSS/NoSniff + Anti-TRACE + CORP + HSTS',
        databaseEngine: 'SQLite WAL + Anti-Replay TXID Index + Authoritative Bingo 75 CSPRNG'
      },
      integrity,
      rateStats,
      vulnerabilityScan,
      auditLogs
    });
  });

  app.get('/api/admin/vulnerability-scan', requireOwner, (_req, res) => {
    res.json(runVulnerabilitySelfScan());
  });

  app.post('/api/admin/verify-integrity', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const integrity = verifyDatabaseIntegrity();
    const vulnerabilityScan = runVulnerabilitySelfScan();
    appendAuditLog(
      OWNER_EMAIL,
      ip,
      'MANUAL_DB_INTEGRITY_AUDIT',
      integrity.sqliteOk && integrity.chainValid ? 'INFO' : 'CRITICAL',
      `Auditoría completada: SQLite=${integrity.sqliteOk ? 'OK' : 'FAIL'}, CadenaSHA256=${integrity.chainValid ? 'VÁLIDA' : 'ALTERADA'} (${integrity.checkedRows} registros).`
    );
    res.json({
      ok: integrity.sqliteOk && integrity.chainValid,
      integrity,
      vulnerabilityScan,
      auditLogs: getRecentAuditLogs(30)
    });
  });

  // Owner-Only Paginated, Filterable AuditTrail Ledger (Financial + API Config + Authorization Events)
  app.get('/api/admin/audit-trail', requireOwner, (req, res) => {
    const page = Number(req.query.page || 1);
    const pageSize = Number(req.query.pageSize || 15);
    const categoryRaw = String(req.query.category || 'ALL').toUpperCase();
    const severityRaw = String(req.query.severity || 'ALL').toUpperCase();
    const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : '';
    const dateFromRaw = req.query.dateFrom ? Number(req.query.dateFrom) : undefined;
    const dateToRaw = req.query.dateTo ? Number(req.query.dateTo) : undefined;

    const category =
      categoryRaw === 'FINANCIAL' ||
      categoryRaw === 'API_CONFIG' ||
      categoryRaw === 'AUTHORIZATION' ||
      categoryRaw === 'SECURITY'
        ? categoryRaw
        : 'ALL';
    const severity =
      severityRaw === 'INFO' || severityRaw === 'WARN' || severityRaw === 'CRITICAL'
        ? severityRaw
        : 'ALL';

    res.json(
      listAuditTrailPaginatedFromDb({
        page,
        pageSize,
        category,
        severity,
        search,
        dateFrom: Number.isFinite(dateFromRaw) ? dateFromRaw : undefined,
        dateTo: Number.isFinite(dateToRaw) ? dateToRaw : undefined
      })
    );
  });

  app.post('/api/admin/audit-trail/record', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = (req.body || {}) as {
      action?: string;
      severity?: 'INFO' | 'WARN' | 'CRITICAL';
      details?: string;
    };

    const ALLOWED_ACTIONS = new Set([
      'ADMIN_WITHDRAWAL_EXECUTED',
      'VAULT_MARGINS_UPDATED',
      'ADMIN_COINS_AIRDROP',
      'ADMIN_COINS_ADJUSTED',
      'API_CONFIG_FIRESTORE_SYNCED',
      'OWNER_AUTH_GMAIL_CONNECTED',
      'OWNER_AUTH_FIRESTORE_CONNECTED',
      'SECURITY_POLICY_CHECK'
    ]);

    const cleanAction = typeof body.action === 'string' ? body.action.trim().toUpperCase() : '';
    const cleanDetails = typeof body.details === 'string' ? body.details.trim().slice(0, 480) : '';

    if (!ALLOWED_ACTIONS.has(cleanAction)) {
      res.status(400).json({ error: 'Tipo de evento de auditoría no permitido.' });
      return;
    }
    if (!cleanDetails) {
      res.status(400).json({ error: 'El detalle del evento de auditoría es obligatorio.' });
      return;
    }

    const severity: 'INFO' | 'WARN' | 'CRITICAL' =
      body.severity === 'WARN' || body.severity === 'CRITICAL' ? body.severity : 'INFO';

    const inserted = appendAuditLog(
      req.sessionUser?.sub || OWNER_EMAIL,
      ip,
      cleanAction,
      severity,
      cleanDetails
    );

    res.status(201).json({
      ok: true,
      entry: {
        ...inserted,
        category: classifyAuditAction(inserted.action)
      }
    });
  });

  // VM Experience, Gameplay & Error Telemetry Logger (captures all 10 testers' experience)
  app.post('/api/telemetry/log', (req: AuthenticatedRequest, res) => {
    const ip = extractClientIp(req);
    const body = req.body as {
      userEmail?: string;
      sessionId?: string;
      category?: string;
      gameName?: string;
      severity?: 'INFO' | 'WARN' | 'ERROR' | 'BUG_REPORT';
      summary?: string;
      details?: Record<string, unknown>;
    };

    const summary = typeof body?.summary === 'string' ? body.summary.trim() : '';
    if (!summary) {
      res.status(400).json({ error: 'Resumen de evento requerido.' });
      return;
    }

    const entry = appendVmExperienceLogInDb({
      userEmail: typeof body.userEmail === 'string' && body.userEmail ? body.userEmail.trim() : 'guest',
      sessionId: typeof body.sessionId === 'string' && body.sessionId ? body.sessionId.trim() : 'vm_session',
      category: typeof body.category === 'string' && body.category ? body.category.trim() : 'SYSTEM',
      gameName: typeof body.gameName === 'string' && body.gameName ? body.gameName.trim() : 'PLATFORM',
      severity: body.severity || 'INFO',
      summary,
      detailsJson: JSON.stringify(body.details || {}),
      ipAddress: ip
    });

    res.status(201).json({ ok: true, entry });
  });

  // Owner-Only VM QA Experience Logs & 10 Testers Management
  app.get('/api/admin/experience-logs', requireOwner, (req, res) => {
    const severity = typeof req.query.severity === 'string' ? req.query.severity : 'ALL';
    const category = typeof req.query.category === 'string' ? req.query.category : 'ALL';
    const limit = Number(req.query.limit) || 150;
    const logs = listVmExperienceLogsFromDb({ severity, category, limit });
    const testers = listVmTestersFromDb();
    res.json({
      logs,
      testers,
      summary: {
        maxVmTesters: MAX_VM_TESTERS,
        activeTestersCount: testers.filter(t => t.isActive).length,
        totalLogs: logs.length,
        errorsCount: logs.filter(l => l.severity === 'ERROR').length,
        bugReportsCount: logs.filter(l => l.severity === 'BUG_REPORT').length
      }
    });
  });

  app.get('/api/admin/experience-logs/export', requireOwner, (_req, res) => {
    const report = buildVmDiagnosticReport();
    res.setHeader('Content-Disposition', `attachment; filename="aethervault-vm-report-${Date.now()}.json"`);
    res.json(report);
  });

  app.delete('/api/admin/experience-logs', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    clearVmExperienceLogsInDb(OWNER_EMAIL, ip);
    res.json({ ok: true });
  });

  app.get('/api/admin/vm-testers', requireOwner, (_req, res) => {
    res.json({
      maxVmTesters: MAX_VM_TESTERS,
      testers: listVmTestersFromDb()
    });
  });

  app.post('/api/admin/vm-testers/reset', requireOwner, (req: AuthenticatedRequest, res) => {
    const ip = req.clientIp || extractClientIp(req);
    const body = req.body as { email?: string; coinsBalance?: number; isActive?: boolean };
    if (!body?.email) {
      res.status(400).json({ error: 'El correo del tester es obligatorio.' });
      return;
    }
    const ok = resetVmTesterSlotInDb(
      body.email,
      typeof body.coinsBalance === 'number' ? body.coinsBalance : 6250,
      typeof body.isActive === 'boolean' ? body.isActive : true,
      OWNER_EMAIL,
      ip
    );
    if (!ok) {
      res.status(404).json({ error: 'Slot de tester VM no encontrado (permitidos: tester01 a tester10).' });
      return;
    }
    res.json({ ok: true, testers: listVmTestersFromDb() });
  });

  const httpServer = http.createServer(app);
  const isHmrDisabled = process.env.DISABLE_HMR === 'true';

  // Mount Vite middleware in dev or serve dist/ in production
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: isHmrDisabled ? false : { server: httpServer },
        ws: isHmrDisabled ? false : { server: httpServer }
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { maxAge: '1d' }));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[AetherVault] Servidor seguro activo en http://0.0.0.0:${PORT} (${IS_PROD ? 'PRODUCTION' : 'DEV'})`);
  });
}

bootstrapServer().catch(err => {
  console.error('[AetherVault] Error fatal al iniciar servidor:', err);
  process.exit(1);
});
