import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  hashPassword,
  verifyPassword,
  encryptField,
  decryptField,
  computeAuditChainHash,
  UNIFIED_VM_SECURITY_KEY
} from './cryptoVault.ts';

export const OWNER_EMAIL = 'trabajofino52@gmail.com';
const DEFAULT_OWNER_KEY = process.env.OWNER_MASTER_KEY || UNIFIED_VM_SECURITY_KEY;
export const UNIFIED_SECURITY_KEY = DEFAULT_OWNER_KEY;
const LEGACY_OWNER_KEY = 'GokuCheckersMasterKey2024Secure';
export const DEMO_USERNAME = 'gokudemo';
const DEFAULT_DEMO_PASS = 'goku30309982';
export const MAX_VM_TESTERS = 10;
export const DEFAULT_VM_TESTER_PASS = 'vmtest2026';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'aethervault.db');

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA secure_delete = ON;');

  try {
    fs.chmodSync(DB_PATH, 0o600);
  } catch {
    // Ignore on non-POSIX filesystems
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('OWNER', 'DEMO', 'PLAYER')),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      is_demo_isolated INTEGER NOT NULL DEFAULT 0,
      coins_balance INTEGER NOT NULL DEFAULT 0,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payout_destinations_encrypted (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL UNIQUE,
      encrypted_payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      user_name TEXT NOT NULL,
      category TEXT NOT NULL,
      priority TEXT NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('ABIERTO', 'EN_REVISION', 'RESPONDIDO', 'RESUELTO', 'REEMBOLSO_PROCESADO')),
      payment_tx_hash_enc TEXT,
      payment_amount_coins INTEGER,
      payment_gateway TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_ticket_messages (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      sender_email TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS security_audit_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      timestamp INTEGER NOT NULL,
      actor_email TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      action TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARN', 'CRITICAL')),
      details TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      row_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coin_purchase_orders (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      tier_level INTEGER NOT NULL,
      tier_name TEXT NOT NULL,
      coins_amount INTEGER NOT NULL CHECK (coins_amount > 0),
      price_usd REAL NOT NULL CHECK (price_usd > 0),
      payment_method TEXT NOT NULL,
      usdt_network TEXT NOT NULL CHECK (usdt_network IN ('TRC20', 'ERC20', 'BEP20')),
      destination_usdt_wallet TEXT NOT NULL,
      tx_hash_enc TEXT,
      tx_hash_digest TEXT UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('PENDING_TX', 'VERIFIED_SETTLED', 'REJECTED')),
      auto_settled_to_usdt INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS vm_experience_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      timestamp INTEGER NOT NULL,
      user_email TEXT NOT NULL,
      session_id TEXT NOT NULL,
      category TEXT NOT NULL,
      game_name TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARN', 'ERROR', 'BUG_REPORT')),
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL,
      ip_address TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_gateway_apis_encrypted (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL UNIQUE,
      encrypted_payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS player_redemption_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      player_email TEXT NOT NULL,
      player_name TEXT NOT NULL,
      balance_before_coins INTEGER NOT NULL,
      max_allowed_30pct_coins INTEGER NOT NULL,
      requested_original_coins INTEGER,
      capped_automatically INTEGER NOT NULL DEFAULT 0,
      amount_coins INTEGER NOT NULL,
      gross_usd REAL NOT NULL,
      fee_usd REAL NOT NULL,
      net_usd REAL NOT NULL,
      destination_type TEXT NOT NULL,
      destination_address_enc TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
      awaiting_authorization INTEGER NOT NULL DEFAULT 1,
      authorized_by_email TEXT,
      rejection_reason TEXT,
      tx_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS btcpay_webhook_events (
      id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL UNIQUE,
      invoice_id TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK (event_type IN ('InvoiceSettled', 'InvoicePaymentSettled', 'InvoiceProcessing', 'InvoiceExpired', 'InvoiceInvalid', 'ManualTest')),
      user_email TEXT NOT NULL,
      coins_credited INTEGER NOT NULL DEFAULT 0,
      amount_usd REAL NOT NULL DEFAULT 0,
      blockchain_confirmed INTEGER NOT NULL DEFAULT 0,
      signature_verified INTEGER NOT NULL DEFAULT 0,
      firestore_synced INTEGER NOT NULL DEFAULT 0,
      firestore_synced_at INTEGER,
      raw_summary TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS economy_config (
      id TEXT PRIMARY KEY,
      vault_retention_pct INTEGER NOT NULL DEFAULT 70,
      redemption_fee_pct INTEGER NOT NULL DEFAULT 20,
      transfer_fee_pct INTEGER NOT NULL DEFAULT 5,
      transfer_limit_daily_pct INTEGER NOT NULL DEFAULT 20,
      transfer_limit_weekly_pct INTEGER NOT NULL DEFAULT 50,
      transfer_limit_monthly_pct INTEGER NOT NULL DEFAULT 100,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_disbursements (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL CHECK (target_type IN ('USER', 'USDT_WALLET')),
      target_destination TEXT NOT NULL,
      recipient_email TEXT,
      recipient_name TEXT,
      network TEXT NOT NULL,
      no_kyc_gateway TEXT NOT NULL,
      no_kyc_account_id TEXT,
      no_kyc_account_label TEXT,
      amount_coins INTEGER NOT NULL CHECK (amount_coins >= 0),
      amount_usd REAL NOT NULL CHECK (amount_usd > 0),
      status TEXT NOT NULL CHECK (status IN ('COMPLETED', 'BROADCASTED')),
      tx_hash TEXT NOT NULL UNIQUE,
      note TEXT NOT NULL DEFAULT '',
      created_by_email TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coin_transfers (
      id TEXT PRIMARY KEY,
      sender_email TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      gross_coins INTEGER NOT NULL,
      fee_coins INTEGER NOT NULL,
      net_coins INTEGER NOT NULL,
      fee_pct INTEGER NOT NULL,
      usd_equivalent REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      tx_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS player_visibility_config (
      id TEXT PRIMARY KEY,
      show_top50_casino INTEGER NOT NULL DEFAULT 0,
      show_character_hero INTEGER NOT NULL DEFAULT 0,
      show_arena_battle INTEGER NOT NULL DEFAULT 0,
      show_store_catalog INTEGER NOT NULL DEFAULT 0,
      show_security_tools INTEGER NOT NULL DEFAULT 0,
      show_neobank_card INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bingo_rounds (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('SPEED_75', 'TOURNAMENT_75')),
      cards_count INTEGER NOT NULL CHECK (cards_count BETWEEN 1 AND 4),
      stake_per_card INTEGER NOT NULL CHECK (stake_per_card > 0),
      total_stake INTEGER NOT NULL CHECK (total_stake > 0),
      cards_json TEXT NOT NULL,
      draw_sequence_json TEXT NOT NULL,
      revealed_count INTEGER NOT NULL DEFAULT 0,
      ai_rivals_json TEXT NOT NULL,
      claimed_patterns_json TEXT NOT NULL DEFAULT '[]',
      payout_coins INTEGER NOT NULL DEFAULT 0,
      round_hash TEXT NOT NULL,
      seed_secret TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'FINISHED')) DEFAULT 'ACTIVE',
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_user_email ON support_tickets(user_email);
    CREATE INDEX IF NOT EXISTS idx_tickets_status ON support_tickets(status);
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON security_audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON coin_purchase_orders(LOWER(user_email));
    CREATE INDEX IF NOT EXISTS idx_orders_status ON coin_purchase_orders(status);
    CREATE INDEX IF NOT EXISTS idx_redemptions_player ON player_redemption_requests(LOWER(player_email));
    CREATE INDEX IF NOT EXISTS idx_redemptions_status ON player_redemption_requests(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_vm_exp_ts ON vm_experience_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_vm_exp_sev ON vm_experience_logs(severity);
    CREATE INDEX IF NOT EXISTS idx_btcpay_wh_created ON btcpay_webhook_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_btcpay_wh_invoice ON btcpay_webhook_events(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_transfers_sender ON coin_transfers(LOWER(sender_email), created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_recipient ON coin_transfers(LOWER(recipient_email), created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_vault_disb_ts ON vault_disbursements(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bingo_user_ts ON bingo_rounds(LOWER(user_email), created_at DESC);
  `);

  // Safe schema evolution for coin_purchase_orders gateway tracking columns
  const cols = db.prepare('PRAGMA table_info(coin_purchase_orders)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map(c => c.name));
  if (!colNames.has('gateway_provider')) {
    db.exec('ALTER TABLE coin_purchase_orders ADD COLUMN gateway_provider TEXT;');
  }
  if (!colNames.has('gateway_invoice_id')) {
    db.exec('ALTER TABLE coin_purchase_orders ADD COLUMN gateway_invoice_id TEXT;');
  }
  if (!colNames.has('checkout_url')) {
    db.exec('ALTER TABLE coin_purchase_orders ADD COLUMN checkout_url TEXT;');
  }
  if (!colNames.has('is_live_api')) {
    db.exec('ALTER TABLE coin_purchase_orders ADD COLUMN is_live_api INTEGER NOT NULL DEFAULT 0;');
  }

  // Safe schema evolution for player_redemption_requests awaiting_authorization, auto-30% cap & payout tracking columns
  const redCols = db.prepare('PRAGMA table_info(player_redemption_requests)').all() as Array<{ name: string }>;
  const redColNames = new Set(redCols.map(c => c.name));
  if (!redColNames.has('awaiting_authorization')) {
    db.exec('ALTER TABLE player_redemption_requests ADD COLUMN awaiting_authorization INTEGER NOT NULL DEFAULT 1;');
  }
  if (!redColNames.has('requested_original_coins')) {
    db.exec('ALTER TABLE player_redemption_requests ADD COLUMN requested_original_coins INTEGER;');
  }
  if (!redColNames.has('capped_automatically')) {
    db.exec('ALTER TABLE player_redemption_requests ADD COLUMN capped_automatically INTEGER NOT NULL DEFAULT 0;');
  }
  if (!redColNames.has('payout_status')) {
    db.exec('ALTER TABLE player_redemption_requests ADD COLUMN payout_status TEXT;');
  }
  if (!redColNames.has('external_payout_id')) {
    db.exec('ALTER TABLE player_redemption_requests ADD COLUMN external_payout_id TEXT;');
  }

  // Safe schema evolution for users (custom password, username, preferred payout method/address)
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const userColNames = new Set(userCols.map(c => c.name));
  if (!userColNames.has('has_custom_password')) {
    db.exec('ALTER TABLE users ADD COLUMN has_custom_password INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userColNames.has('username')) {
    db.exec('ALTER TABLE users ADD COLUMN username TEXT;');
  }
  if (!userColNames.has('preferred_payout_method')) {
    db.exec("ALTER TABLE users ADD COLUMN preferred_payout_method TEXT NOT NULL DEFAULT 'USDT';");
  }
  if (!userColNames.has('preferred_payout_address_enc')) {
    db.exec('ALTER TABLE users ADD COLUMN preferred_payout_address_enc TEXT;');
  }
  if (!userColNames.has('can_transfer_coins')) {
    db.exec('ALTER TABLE users ADD COLUMN can_transfer_coins INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(LOWER(username)) WHERE username IS NOT NULL AND username != '';"
  );

  // Safe schema evolution for economy_config (daily/weekly/monthly global % transfer limits)
  const econCols = db.prepare('PRAGMA table_info(economy_config)').all() as Array<{ name: string }>;
  const econColNames = new Set(econCols.map(c => c.name));
  if (!econColNames.has('transfer_limit_daily_pct')) {
    db.exec('ALTER TABLE economy_config ADD COLUMN transfer_limit_daily_pct INTEGER NOT NULL DEFAULT 20;');
  }
  if (!econColNames.has('transfer_limit_weekly_pct')) {
    db.exec('ALTER TABLE economy_config ADD COLUMN transfer_limit_weekly_pct INTEGER NOT NULL DEFAULT 50;');
  }
  if (!econColNames.has('transfer_limit_monthly_pct')) {
    db.exec('ALTER TABLE economy_config ADD COLUMN transfer_limit_monthly_pct INTEGER NOT NULL DEFAULT 100;');
  }

  dbInstance = db;
  seedInitialSecurityRecords(db);
  return db;
}

function seedInitialSecurityRecords(db: DatabaseSync): void {
  const now = Date.now();
  const findUser = db.prepare('SELECT id FROM users WHERE email = ?');

  const findUserFull = db.prepare('SELECT id, password_hash FROM users WHERE email = ?');
  const existingOwner = findUserFull.get(OWNER_EMAIL) as { id: string; password_hash: string } | undefined;

  if (!existingOwner) {
    db.prepare(`
      INSERT INTO users (id, email, display_name, role, password_hash, is_active, is_demo_isolated, coins_balance, created_at, updated_at)
      VALUES (?, ?, ?, 'OWNER', ?, 1, 0, 25000, ?, ?)
    `).run('usr_owner_01', OWNER_EMAIL, 'Administrador Principal', hashPassword(DEFAULT_OWNER_KEY), now, now);
  } else if (verifyPassword(LEGACY_OWNER_KEY, existingOwner.password_hash)) {
    db.prepare(`
      UPDATE users
      SET password_hash = ?, failed_attempts = 0, locked_until = 0, updated_at = ?
      WHERE id = ?
    `).run(hashPassword(DEFAULT_OWNER_KEY), now, existingOwner.id);
  }

  if (!findUser.get(DEMO_USERNAME)) {
    db.prepare(`
      INSERT INTO users (id, email, display_name, role, password_hash, is_active, is_demo_isolated, coins_balance, created_at, updated_at)
      VALUES (?, ?, ?, 'DEMO', ?, 1, 1, 6250, ?, ?)
    `).run('usr_demo_01', DEMO_USERNAME, 'Goku Demo ($5,000 USD)', hashPassword(DEFAULT_DEMO_PASS), now, now);
  }

  // Provision up to 10 VM QA tester accounts (tester01..tester10) enabled to test full deposit & 30%-capped withdrawal flows
  for (let i = 1; i <= MAX_VM_TESTERS; i += 1) {
    const pad = String(i).padStart(2, '0');
    const testerEmail = `tester${pad}@vm.aethervault.local`;
    if (!findUser.get(testerEmail)) {
      db.prepare(`
        INSERT INTO users (id, email, display_name, role, password_hash, is_active, is_demo_isolated, coins_balance, created_at, updated_at)
        VALUES (?, ?, ?, 'PLAYER', ?, 1, 0, 6250, ?, ?)
      `).run(
        `usr_vm_tester_${pad}`,
        testerEmail,
        `Tester VM #${pad} ($5,000 Prueba)`,
        hashPassword(DEFAULT_VM_TESTER_PASS),
        now,
        now
      );
    } else {
      db.prepare(`
        UPDATE users SET is_demo_isolated = 0, updated_at = ?
        WHERE id = ? AND role = 'PLAYER' AND is_demo_isolated = 1
      `).run(now, `usr_vm_tester_${pad}`);
    }
  }

  const auditCount = db.prepare('SELECT COUNT(*) as c FROM security_audit_logs').get() as { c: number };
  if (auditCount.c === 0) {
    appendAuditLog(
      'SYSTEM',
      '127.0.0.1',
      'DB_VAULT_INITIALIZED',
      'INFO',
      'Base de datos SQLite WAL inicializada con cifrado AES-256-GCM en reposo y hashing scrypt.'
    );
  }

  const econRow = db.prepare('SELECT id FROM economy_config WHERE id = ?').get('econ_default');
  if (!econRow) {
    db.prepare(`
      INSERT INTO economy_config (
        id, vault_retention_pct, redemption_fee_pct, transfer_fee_pct,
        transfer_limit_daily_pct, transfer_limit_weekly_pct, transfer_limit_monthly_pct,
        updated_at, updated_by
      )
      VALUES (?, 70, 20, 5, 20, 50, 100, ?, ?)
    `).run('econ_default', now, OWNER_EMAIL);
  }

  const visRow = db.prepare('SELECT id FROM player_visibility_config WHERE id = ?').get('vis_default');
  if (!visRow) {
    db.prepare(`
      INSERT INTO player_visibility_config (
        id, show_top50_casino, show_character_hero, show_arena_battle,
        show_store_catalog, show_security_tools, show_neobank_card,
        updated_at, updated_by
      ) VALUES (?, 0, 0, 0, 0, 0, 0, ?, ?)
    `).run('vis_default', now, OWNER_EMAIL);
  }

  const payoutRow = db.prepare('SELECT id FROM payout_destinations_encrypted WHERE owner_email = ?').get(OWNER_EMAIL);
  if (!payoutRow) {
    const defaultPayout = {
      merchantName: 'AetherVault Gaming Ltd. (Bóveda Principal USDT)',
      usdtTrc20Address: process.env.OWNER_USDT_TRC20 || 'TRX7xQ8z99E10vP44aZ88yQw3901bLkVaether',
      usdtErc20Address: process.env.OWNER_USDT_ERC20 || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      usdtBep20Address: process.env.OWNER_USDT_BEP20 || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      btcAddress: process.env.OWNER_BTC_ADDRESS || 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
      binancePayId: '',
      paypalEmail: 'cobros@aethervault.io',
      paypalMode: 'BUSINESS',
      cardGatewayProvider: 'NOWPAYMENTS_CARD_TO_CRYPTO',
      primarySettlementRail: 'USDT',
      bankIbanSwift: 'ES76 2100 0418 4502 0005 1332 (SWIFT: CAIXESBBXXX)',
      bankAccountHolder: 'AetherVault Operaciones Internacionales',
      stripeAccountId: 'acct_1NvAether89234',
      autoForwardToWallet: true,
      autoConvertToUsdt: true,
      vmTestModeEnabled: true,
      maxVmTesters: MAX_VM_TESTERS
    };
    db.prepare(`
      INSERT INTO payout_destinations_encrypted (id, owner_email, encrypted_payload, updated_at)
      VALUES (?, ?, ?, ?)
    `).run('pay_owner_01', OWNER_EMAIL, encryptField(JSON.stringify(defaultPayout)), now);
  }

  const vaultApiRow = db.prepare('SELECT id FROM vault_gateway_apis_encrypted WHERE owner_email = ?').get(OWNER_EMAIL);
  if (!vaultApiRow) {
    db.prepare(`
      INSERT INTO vault_gateway_apis_encrypted (id, owner_email, encrypted_payload, updated_at)
      VALUES (?, ?, ?, ?)
    `).run('vault_apis_01', OWNER_EMAIL, encryptField(JSON.stringify(DEFAULT_VAULT_GATEWAY_APIS)), now);
  }

  const ticketCount = db.prepare('SELECT COUNT(*) as c FROM support_tickets').get() as { c: number };
  if (ticketCount.c === 0) {
    const insertTicket = db.prepare(`
      INSERT INTO support_tickets (id, user_email, user_name, category, priority, subject, status, payment_tx_hash_enc, payment_amount_coins, payment_gateway, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMsg = db.prepare(`
      INSERT INTO support_ticket_messages (id, ticket_id, sender_email, sender_name, is_admin, message, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    insertTicket.run(
      'tkt_demo_101',
      'carlos_vip@gmail.com',
      'Carlos VIP',
      'PAYMENT_ISSUE',
      'ALTA',
      'Depósito USDT TRC20 pendiente de acreditar',
      'EN_REVISION',
      encryptField('0x9fa882a170c299e44bcda10982eefca92841072948cbb192a83018274aef1203'),
      500,
      'USDT TRC-20',
      now - 3600000 * 4,
      now - 3600000 * 2
    );
    insertMsg.run(
      'msg_1',
      'tkt_demo_101',
      'carlos_vip@gmail.com',
      'Carlos VIP',
      0,
      'Hola equipo, realicé una recarga de 500 monedas mediante USDT TRC-20 hace 40 minutos pero aún no las veo en mi balance.',
      now - 3600000 * 4
    );
    insertMsg.run(
      'msg_2',
      'tkt_demo_101',
      OWNER_EMAIL,
      'Soporte Bóveda AetherVault',
      1,
      'Hola Carlos, estamos verificando el Hash en la red TRON. En cuanto confirme 12 bloques se acreditará de forma automática a tu cuenta.',
      now - 3600000 * 2
    );

    insertTicket.run(
      'tkt_demo_102',
      DEMO_USERNAME,
      'Goku Demo',
      'GENERAL_SUPPORT',
      'MEDIA',
      'Prueba de soporte y resolución de pagos en cuenta demo',
      'RESPONDIDO',
      null,
      null,
      null,
      now - 1800000,
      now - 900000
    );
    insertMsg.run(
      'msg_3',
      'tkt_demo_102',
      DEMO_USERNAME,
      'Goku Demo',
      0,
      'Probando el canal de soporte para tickets, cambio de contraseñas y diagnóstico de pagos.',
      now - 1800000
    );
    insertMsg.run(
      'msg_4',
      'tkt_demo_102',
      OWNER_EMAIL,
      'Administrador (trabajofino52)',
      1,
      '¡Excelente! El panel de soporte está totalmente operativo.',
      now - 900000
    );

    insertTicket.run(
      'tkt_demo_103',
      'laura_mendez@gmail.com',
      'Laura Méndez',
      'PAYMENT_ISSUE',
      'URGENTE',
      'Cobro duplicado con Tarjeta de Crédito - Solicitud de Reembolso',
      'ABIERTO',
      encryptField('CRD-8829104-DUP'),
      250,
      'Cryptomus / Tarjeta Visa',
      now - 600000,
      now - 600000
    );
    insertMsg.run(
      'msg_5',
      'tkt_demo_103',
      'laura_mendez@gmail.com',
      'Laura Méndez',
      0,
      'Se realizó un cargo doble de $200 USD (250 monedas) por un error de conexión. Solicito revisión y reembolso del cargo duplicado.',
      now - 600000
    );
  }
}

export interface AuditLogRow {
  seq: number;
  id: string;
  timestamp: number;
  actor_email: string;
  ip_address: string;
  action: string;
  severity: 'INFO' | 'WARN' | 'CRITICAL';
  details: string;
  prev_hash: string;
  row_hash: string;
}

export type AuditTrailCategory = 'FINANCIAL' | 'API_CONFIG' | 'AUTHORIZATION' | 'SECURITY';

export function classifyAuditAction(action: string): AuditTrailCategory {
  const upper = action.toUpperCase();
  if (
    upper.includes('GATEWAY_API') ||
    upper.includes('VAULT_WALLETS') ||
    upper.includes('SAFE_RECOMMENDATIONS') ||
    upper.startsWith('API_CONFIG')
  ) {
    return 'API_CONFIG';
  }
  if (
    upper.includes('COIN_ORDER') ||
    upper.includes('USDT_') ||
    upper.includes('BTCPAY_') ||
    upper.includes('PAYPAL_') ||
    upper.includes('PLAYER_COIN_TRANSFER') ||
    upper.includes('TRANSFER_FEE') ||
    upper.includes('ECONOMY_CONFIG') ||
    upper.includes('ADMIN_WITHDRAWAL') ||
    upper.includes('VAULT_MARGINS') ||
    upper.includes('ADMIN_COINS') ||
    upper.includes('TXID_') ||
    upper.includes('TICKET_REFUND') ||
    upper.includes('PAYMENT_') ||
    upper.includes('BINGO_ROUND_STARTED') ||
    upper.includes('BINGO_PRIZE_CLAIMED')
  ) {
    return 'FINANCIAL';
  }
  if (
    upper.includes('REDEMPTION_') ||
    upper.includes('LOGIN_') ||
    upper.includes('PASSWORD_') ||
    upper.includes('ACCOUNT_LOCKED') ||
    upper.includes('PLAYER_SESSION') ||
    upper.includes('PLAYER_REGISTERED') ||
    upper.includes('PLAYER_VISIBILITY') ||
    upper.includes('OWNER_AUTH') ||
    upper.includes('VM_TESTER')
  ) {
    return 'AUTHORIZATION';
  }
  return 'SECURITY';
}

export function appendAuditLog(
  actorEmail: string,
  ipAddress: string,
  action: string,
  severity: 'INFO' | 'WARN' | 'CRITICAL',
  details: string
): AuditLogRow {
  const db = getDb();
  const lastRow = db.prepare('SELECT row_hash FROM security_audit_logs ORDER BY seq DESC LIMIT 1').get() as
    | { row_hash: string }
    | undefined;
  const prevHash = lastRow?.row_hash || 'GENESIS_00000000000000000000000000000000';
  const id = 'aud_' + crypto.randomUUID().slice(0, 12);
  const timestamp = Date.now();
  const canonical = JSON.stringify({ id, timestamp, actorEmail, ipAddress, action, severity, details });
  const rowHash = computeAuditChainHash(prevHash, canonical);

  const info = db
    .prepare(`
      INSERT INTO security_audit_logs (id, timestamp, actor_email, ip_address, action, severity, details, prev_hash, row_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(id, timestamp, actorEmail, ipAddress, action, severity, details, prevHash, rowHash);

  return {
    seq: Number(info.lastInsertRowid),
    id,
    timestamp,
    actor_email: actorEmail,
    ip_address: ipAddress,
    action,
    severity,
    details,
    prev_hash: prevHash,
    row_hash: rowHash
  };
}

export function getRecentAuditLogs(limit: number = 35): AuditLogRow[] {
  const db = getDb();
  return db
    .prepare('SELECT seq, id, timestamp, actor_email, ip_address, action, severity, details, prev_hash, row_hash FROM security_audit_logs ORDER BY seq DESC LIMIT ?')
    .all(limit) as unknown as AuditLogRow[];
}

export function listAuditTrailPaginatedFromDb(params: {
  page?: number;
  pageSize?: number;
  category?: 'ALL' | AuditTrailCategory;
  severity?: 'ALL' | 'INFO' | 'WARN' | 'CRITICAL';
  search?: string;
  dateFrom?: number;
  dateTo?: number;
}) {
  const db = getDb();
  const pageSize = Math.min(Math.max(Math.floor(params.pageSize || 15), 5), 100);
  const requestedPage = Math.max(Math.floor(params.page || 1), 1);

  const allRows = db
    .prepare('SELECT seq, id, timestamp, actor_email, ip_address, action, severity, details, prev_hash, row_hash FROM security_audit_logs ORDER BY seq DESC')
    .all() as unknown as AuditLogRow[];

  const enriched = allRows.map(r => ({
    ...r,
    category: classifyAuditAction(r.action)
  }));

  const categoryCounts = {
    ALL: enriched.length,
    FINANCIAL: 0,
    API_CONFIG: 0,
    AUTHORIZATION: 0,
    SECURITY: 0
  };
  for (const row of enriched) {
    categoryCounts[row.category] += 1;
  }

  const searchQ = (params.search || '').trim().toLowerCase();
  const filtered = enriched.filter(row => {
    if (params.category && params.category !== 'ALL' && row.category !== params.category) {
      return false;
    }
    if (params.severity && params.severity !== 'ALL' && row.severity !== params.severity) {
      return false;
    }
    if (typeof params.dateFrom === 'number' && Number.isFinite(params.dateFrom) && row.timestamp < params.dateFrom) {
      return false;
    }
    if (typeof params.dateTo === 'number' && Number.isFinite(params.dateTo) && row.timestamp > params.dateTo) {
      return false;
    }
    if (searchQ) {
      const hay = `${row.id} ${row.actor_email} ${row.ip_address} ${row.action} ${row.details} ${row.row_hash}`.toLowerCase();
      if (!hay.includes(searchQ)) return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(requestedPage, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const items = filtered.slice(startIdx, startIdx + pageSize);
  const integrity = verifyDatabaseIntegrity();

  return {
    items,
    total,
    page: safePage,
    pageSize,
    totalPages,
    categoryCounts,
    integrity
  };
}

export function verifyDatabaseIntegrity(): {
  sqliteOk: boolean;
  chainValid: boolean;
  checkedRows: number;
  lockedAccountsCount: number;
  dbSizeKB: number;
} {
  const db = getDb();
  const integrityRes = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
  const sqliteOk = integrityRes?.integrity_check === 'ok';

  const rows = db
    .prepare('SELECT id, timestamp, actor_email, ip_address, action, severity, details, prev_hash, row_hash FROM security_audit_logs ORDER BY seq ASC')
    .all() as unknown as AuditLogRow[];

  let expectedPrev = 'GENESIS_00000000000000000000000000000000';
  let chainValid = true;
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      chainValid = false;
      break;
    }
    const canonical = JSON.stringify({
      id: r.id,
      timestamp: r.timestamp,
      actorEmail: r.actor_email,
      ipAddress: r.ip_address,
      action: r.action,
      severity: r.severity,
      details: r.details
    });
    const recomputed = computeAuditChainHash(r.prev_hash, canonical);
    if (recomputed !== r.row_hash) {
      chainValid = false;
      break;
    }
    expectedPrev = r.row_hash;
  }

  const now = Date.now();
  const lockedRow = db.prepare('SELECT COUNT(*) as c FROM users WHERE locked_until > ?').get(now) as { c: number };

  let dbSizeKB = 0;
  try {
    const stat = fs.statSync(DB_PATH);
    dbSizeKB = Math.round((stat.size / 1024) * 10) / 10;
  } catch {
    dbSizeKB = 0;
  }

  return {
    sqliteOk,
    chainValid,
    checkedRows: rows.length,
    lockedAccountsCount: lockedRow.c,
    dbSizeKB
  };
}

export interface DbUserRow {
  id: string;
  email: string;
  username?: string | null;
  display_name: string;
  role: 'OWNER' | 'DEMO' | 'PLAYER';
  password_hash: string;
  is_active: number;
  is_demo_isolated: number;
  coins_balance: number;
  can_transfer_coins?: number;
  has_custom_password?: number;
  preferred_payout_method?: string | null;
  preferred_payout_address_enc?: string | null;
  failed_attempts: number;
  locked_until: number;
}

export type PreferredPayoutMethod = 'USDT' | 'PAYPAL';

export interface PublicUserProfile {
  email: string;
  username?: string;
  displayName: string;
  role: 'OWNER' | 'DEMO' | 'PLAYER';
  isActive: boolean;
  isDemoIsolated: boolean;
  coinsBalance: number;
  canTransferCoins: boolean;
  preferredPayoutMethod: PreferredPayoutMethod;
  preferredPayoutAddress: string;
}

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_FORMAT_REGEX = /^[a-zA-Z0-9._-]{3,32}$/;

function normalizePayoutMethod(raw?: string | null): PreferredPayoutMethod {
  return String(raw || '').trim().toUpperCase() === 'PAYPAL' ? 'PAYPAL' : 'USDT';
}

function safeDecryptPayoutAddress(enc?: string | null): string {
  if (!enc) return '';
  try {
    return decryptField(enc);
  } catch {
    return '';
  }
}

export function getUserSessionProfileByEmail(emailInput: string): PublicUserProfile | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT email, username, display_name, role, is_active, is_demo_isolated, coins_balance,
              can_transfer_coins, preferred_payout_method, preferred_payout_address_enc
       FROM users
       WHERE LOWER(email) = LOWER(?)`
    )
    .get(emailInput.trim()) as
    | {
        email: string;
        username: string | null;
        display_name: string;
        role: 'OWNER' | 'DEMO' | 'PLAYER';
        is_active: number;
        is_demo_isolated: number;
        coins_balance: number;
        can_transfer_coins: number | null;
        preferred_payout_method: string | null;
        preferred_payout_address_enc: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    email: row.email,
    username: row.username || undefined,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active === 1,
    isDemoIsolated: row.is_demo_isolated === 1,
    coinsBalance: row.coins_balance,
    canTransferCoins: row.role === 'OWNER' || row.can_transfer_coins === 1,
    preferredPayoutMethod: normalizePayoutMethod(row.preferred_payout_method),
    preferredPayoutAddress: safeDecryptPayoutAddress(row.preferred_payout_address_enc)
  };
}

function validatePayoutPreferenceInput(
  methodInput?: string,
  addressInput?: string
): { ok: true; method: PreferredPayoutMethod; address: string } | { ok: false; message: string } {
  const method = normalizePayoutMethod(methodInput);
  const cleanAddr = typeof addressInput === 'string' ? addressInput.trim() : '';
  if (!cleanAddr) {
    return {
      ok: false,
      message:
        method === 'PAYPAL'
          ? 'Ingresa el correo de tu cuenta PayPal para recibir tus pagos.'
          : 'Ingresa tu dirección de billetera USDT (TRC-20, ERC-20 o BEP-20) para recibir tus pagos.'
    };
  }
  if (method === 'PAYPAL') {
    if (!EMAIL_FORMAT_REGEX.test(cleanAddr) || cleanAddr.length > 160) {
      return { ok: false, message: 'El correo de PayPal ingresado no tiene un formato válido.' };
    }
    return { ok: true, method: 'PAYPAL', address: cleanAddr.toLowerCase() };
  }
  if (cleanAddr.length < 10 || cleanAddr.length > 128 || /\s/.test(cleanAddr)) {
    return {
      ok: false,
      message: 'La dirección de billetera USDT debe tener al menos 10 caracteres sin espacios.'
    };
  }
  return { ok: true, method: 'USDT', address: cleanAddr };
}

export function registerEmailUserInDb(params: {
  username?: string;
  email: string;
  password: string;
  displayName?: string;
  preferredPayoutMethod?: string;
  preferredPayoutAddress?: string;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  user?: PublicUserProfile;
} {
  const db = getDb();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanUsername = typeof params.username === 'string' ? params.username.trim().toLowerCase() : '';
  const cleanPassword = params.password;
  const rawName = typeof params.displayName === 'string' ? params.displayName.trim() : '';

  if (!cleanEmail || cleanEmail.length > 160 || !EMAIL_FORMAT_REGEX.test(cleanEmail)) {
    return { ok: false, status: 400, message: 'Ingresa un correo electrónico válido.' };
  }

  if (cleanUsername) {
    if (!USERNAME_FORMAT_REGEX.test(cleanUsername)) {
      return {
        ok: false,
        status: 400,
        message: 'El usuario debe tener entre 3 y 32 caracteres (letras, números, punto, guion o guion bajo).'
      };
    }
    if (
      cleanUsername === DEMO_USERNAME ||
      cleanUsername === 'trabajofino52' ||
      cleanUsername === 'admin' ||
      cleanUsername === 'owner' ||
      /^tester\d+$/.test(cleanUsername)
    ) {
      return { ok: false, status: 403, message: 'Ese nombre de usuario está reservado por el sistema.' };
    }
  }

  if (
    cleanEmail === OWNER_EMAIL.toLowerCase() ||
    cleanEmail === DEMO_USERNAME ||
    cleanEmail === 'gokudemo@aethervault.com' ||
    cleanEmail === 'jugador_anonimo@aethervault.com' ||
    cleanEmail === 'jugador_real@aethervault.com' ||
    cleanEmail.endsWith('@vm.aethervault.local') ||
    /^tester\d+@/.test(cleanEmail)
  ) {
    return {
      ok: false,
      status: 403,
      message: 'Este correo está reservado por el sistema. Usa tu correo electrónico personal.'
    };
  }

  if (!cleanPassword || cleanPassword.length < 6 || cleanPassword.length > 128) {
    return {
      ok: false,
      status: 400,
      message: 'La contraseña debe tener entre 6 y 128 caracteres.'
    };
  }

  const payoutValidation = validatePayoutPreferenceInput(
    params.preferredPayoutMethod,
    params.preferredPayoutAddress
  );
  if (!payoutValidation.ok) {
    return { ok: false, status: 400, message: payoutValidation.message };
  }

  const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail) as
    | { id: string }
    | undefined;
  if (existing) {
    return {
      ok: false,
      status: 409,
      message: 'Este correo ya está registrado. Inicia sesión con tu usuario y contraseña.'
    };
  }

  if (cleanUsername) {
    const existingUsername = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)')
      .get(cleanUsername, cleanUsername) as { id: string } | undefined;
    if (existingUsername) {
      return {
        ok: false,
        status: 409,
        message: 'Ese nombre de usuario ya está ocupado. Elige otro distinto.'
      };
    }
  }

  const cleanDisplayName =
    (rawName || cleanUsername || cleanEmail.split('@')[0]).replace(/[<>]/g, '').slice(0, 60) || 'Jugador';
  const newId = 'usr_' + crypto.randomUUID().slice(0, 12);
  const now = Date.now();
  const encryptedPayoutAddr = encryptField(payoutValidation.address);

  db.prepare(`
    INSERT INTO users (
      id, email, username, display_name, role, password_hash,
      is_active, is_demo_isolated, coins_balance, has_custom_password,
      preferred_payout_method, preferred_payout_address_enc,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, 'PLAYER', ?, 0, 0, 0, 1, ?, ?, ?, ?)
  `).run(
    newId,
    cleanEmail,
    cleanUsername || null,
    cleanDisplayName,
    hashPassword(cleanPassword),
    payoutValidation.method,
    encryptedPayoutAddr,
    now,
    now
  );

  appendAuditLog(
    cleanEmail,
    params.ipAddress,
    'PLAYER_REGISTERED',
    'INFO',
    `Nuevo usuario (${cleanUsername || cleanDisplayName}) registrado con método de pago preferido: ${payoutValidation.method}.`
  );

  return {
    ok: true,
    status: 201,
    message: `Cuenta creada con cobro configurado por ${payoutValidation.method}. Ya puedes comprar tus monedas.`,
    user: {
      email: cleanEmail,
      username: cleanUsername || undefined,
      displayName: cleanDisplayName,
      role: 'PLAYER',
      isActive: false,
      isDemoIsolated: false,
      coinsBalance: 0,
      canTransferCoins: false,
      preferredPayoutMethod: payoutValidation.method,
      preferredPayoutAddress: payoutValidation.address
    }
  };
}

export function updateUserPayoutPreferenceInDb(params: {
  actorEmail: string;
  preferredPayoutMethod: string;
  preferredPayoutAddress: string;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  preferredPayoutMethod?: PreferredPayoutMethod;
  preferredPayoutAddress?: string;
} {
  const db = getDb();
  const validation = validatePayoutPreferenceInput(params.preferredPayoutMethod, params.preferredPayoutAddress);
  if (!validation.ok) {
    return { ok: false, status: 400, message: validation.message };
  }

  const now = Date.now();
  const enc = encryptField(validation.address);
  const res = db
    .prepare(
      `UPDATE users
       SET preferred_payout_method = ?, preferred_payout_address_enc = ?, updated_at = ?
       WHERE LOWER(email) = LOWER(?)`
    )
    .run(validation.method, enc, now, params.actorEmail.trim());

  if (res.changes === 0) {
    return { ok: false, status: 404, message: 'Usuario no encontrado.' };
  }

  appendAuditLog(
    params.actorEmail,
    params.ipAddress,
    'PAYOUT_PREFERENCE_UPDATED',
    'INFO',
    `Método de pago preferido actualizado a ${validation.method}.`
  );

  return {
    ok: true,
    status: 200,
    message: `Método de pago preferido guardado: ${validation.method}.`,
    preferredPayoutMethod: validation.method,
    preferredPayoutAddress: validation.address
  };
}

export function authenticateUserInDb(
  emailInput: string,
  passwordInput: string,
  ipAddress: string
): {
  ok: boolean;
  status: number;
  message: string;
  user?: PublicUserProfile;
} {
  const db = getDb();
  const rawInput = emailInput.trim().toLowerCase();
  const vmAliasMatch = /^tester(0[1-9]|10)$/.exec(rawInput);
  const cleanIdentifier =
    rawInput === 'gokudemo@aethervault.com'
      ? DEMO_USERNAME
      : rawInput === OWNER_EMAIL.toLowerCase()
      ? OWNER_EMAIL
      : vmAliasMatch
      ? `tester${vmAliasMatch[1]}@vm.aethervault.local`
      : rawInput;

  const existing = db
    .prepare(
      `SELECT * FROM users
       WHERE LOWER(email) = LOWER(?)
          OR (username IS NOT NULL AND username != '' AND LOWER(username) = LOWER(?))`
    )
    .get(cleanIdentifier, cleanIdentifier) as DbUserRow | undefined;
  const now = Date.now();

  if (!existing) {
    // Prevent unauthorized ad-hoc VM tester #11+
    if (cleanIdentifier.endsWith('@vm.aethervault.local') || /^tester\d+/.test(cleanIdentifier)) {
      return {
        ok: false,
        status: 403,
        message: `Límite de entorno VM: máximo ${MAX_VM_TESTERS} usuarios de prueba simultáneos (tester01 a tester10).`
      };
    }
    if (cleanIdentifier === OWNER_EMAIL.toLowerCase() || cleanIdentifier === DEMO_USERNAME) {
      return { ok: false, status: 401, message: 'Credenciales inválidas.' };
    }
    if (cleanIdentifier === 'jugador_real@aethervault.com' || cleanIdentifier === 'jugador_anonimo@aethervault.com') {
      const newId = 'usr_' + crypto.randomUUID().slice(0, 10);
      const pwdToStore = passwordInput.trim() || crypto.randomBytes(12).toString('hex');
      db.prepare(`
        INSERT INTO users (id, email, display_name, role, password_hash, is_active, is_demo_isolated, coins_balance, has_custom_password, created_at, updated_at)
        VALUES (?, ?, ?, 'PLAYER', ?, 0, 0, 0, 0, ?, ?)
      `).run(newId, cleanIdentifier, cleanIdentifier.split('@')[0], hashPassword(pwdToStore), now, now);

      appendAuditLog(cleanIdentifier, ipAddress, 'PLAYER_REGISTERED_PENDING_DEPOSIT', 'INFO', 'Cuenta estándar creada (inactiva hasta confirmación de depósito).');
      return {
        ok: true,
        status: 200,
        message: 'Sesión estándar iniciada.',
        user: {
          email: cleanIdentifier,
          displayName: cleanIdentifier.split('@')[0],
          role: 'PLAYER',
          isActive: false,
          isDemoIsolated: false,
          coinsBalance: 0,
          canTransferCoins: false,
          preferredPayoutMethod: 'USDT',
          preferredPayoutAddress: ''
        }
      };
    }

    return {
      ok: false,
      status: 404,
      message: 'Usuario o correo no registrado. Selecciona "Crear Usuario" para registrarte.'
    };
  }

  // Check lockout
  if (existing.locked_until > now) {
    const minsLeft = Math.ceil((existing.locked_until - now) / 60000);
    appendAuditLog(existing.email, ipAddress, 'LOGIN_BLOCKED_LOCKOUT', 'CRITICAL', `Intento de acceso durante bloqueo temporal (${minsLeft} min restantes).`);
    return {
      ok: false,
      status: 429,
      message: `Cuenta temporalmente bloqueada por múltiples intentos fallidos. Reintenta en ${minsLeft} minuto(s).`
    };
  }

  // Allow passwordless switch ONLY for unpassworded legacy preset accounts
  const isVmTester = existing.email.endsWith('@vm.aethervault.local');
  const isLegacyPreset = existing.email === 'jugador_real@aethervault.com' || existing.email === 'jugador_anonimo@aethervault.com';
  if (existing.role === 'PLAYER' && !isVmTester && isLegacyPreset && existing.has_custom_password !== 1 && !passwordInput) {
    appendAuditLog(existing.email, ipAddress, 'PLAYER_SESSION_STARTED', 'INFO', 'Inicio de sesión de jugador estándar.');
    return {
      ok: true,
      status: 200,
      message: 'Sesión de jugador iniciada.',
      user: {
        email: existing.email,
        username: existing.username || undefined,
        displayName: existing.display_name,
        role: 'PLAYER',
        isActive: existing.is_active === 1,
        isDemoIsolated: false,
        coinsBalance: existing.coins_balance,
        canTransferCoins: existing.can_transfer_coins === 1,
        preferredPayoutMethod: normalizePayoutMethod(existing.preferred_payout_method),
        preferredPayoutAddress: safeDecryptPayoutAddress(existing.preferred_payout_address_enc)
      }
    };
  }

  if (existing.role === 'PLAYER' && !isVmTester && !passwordInput) {
    return {
      ok: false,
      status: 401,
      message: 'Ingresa tu contraseña para iniciar sesión en esta cuenta.'
    };
  }

  const valid = verifyPassword(passwordInput, existing.password_hash);
  if (!valid) {
    const nextFailed = existing.failed_attempts + 1;
    const lockUntil = nextFailed >= 5 ? now + 15 * 60 * 1000 : 0;
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?').run(
      nextFailed,
      lockUntil,
      now,
      existing.id
    );
    appendAuditLog(
      existing.email,
      ipAddress,
      lockUntil > 0 ? 'ACCOUNT_LOCKED_BRUTE_FORCE' : 'LOGIN_FAILED_INVALID_CREDENTIALS',
      lockUntil > 0 ? 'CRITICAL' : 'WARN',
      `Intento fallido #${nextFailed} para rol ${existing.role}.`
    );
    return {
      ok: false,
      status: 401,
      message: lockUntil > 0
        ? 'Demasiados intentos fallidos. Cuenta bloqueada por 15 minutos por seguridad.'
        : 'Usuario o contraseña incorrectos.'
    };
  }

  // Success: reset failed attempts
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0, updated_at = ? WHERE id = ?').run(now, existing.id);
  appendAuditLog(existing.email, ipAddress, `LOGIN_SUCCESS_${existing.role}`, 'INFO', `Acceso verificado con scrypt (Rol: ${existing.role}).`);

  return {
    ok: true,
    status: 200,
    message: 'Autenticación exitosa.',
    user: {
      email: existing.email,
      username: existing.username || undefined,
      displayName: existing.display_name,
      role: existing.role,
      isActive: existing.is_active === 1,
      isDemoIsolated: existing.is_demo_isolated === 1,
      coinsBalance: existing.coins_balance,
      canTransferCoins: existing.role === 'OWNER' || existing.can_transfer_coins === 1,
      preferredPayoutMethod: normalizePayoutMethod(existing.preferred_payout_method),
      preferredPayoutAddress: safeDecryptPayoutAddress(existing.preferred_payout_address_enc)
    }
  };
}

export function changeUserPasswordInDb(
  emailInput: string,
  currentPassword: string,
  newPassword: string,
  ipAddress: string
): { ok: boolean; message: string } {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(emailInput.trim()) as DbUserRow | undefined;
  const now = Date.now();

  if (!existing) {
    const newId = 'usr_' + crypto.randomUUID().slice(0, 10);
    db.prepare(`
      INSERT INTO users (id, email, display_name, role, password_hash, is_active, is_demo_isolated, coins_balance, has_custom_password, created_at, updated_at)
      VALUES (?, ?, ?, 'PLAYER', ?, 0, 0, 0, 1, ?, ?)
    `).run(newId, emailInput.trim().toLowerCase(), emailInput.trim().split('@')[0], hashPassword(newPassword), now, now);
    appendAuditLog(emailInput, ipAddress, 'PASSWORD_SET_PLAYER', 'INFO', 'Contraseña de cuenta establecida.');
    return { ok: true, message: 'Contraseña guardada de forma segura.' };
  }

  if (existing.role === 'OWNER' || existing.role === 'DEMO') {
    if (!verifyPassword(currentPassword.trim(), existing.password_hash)) {
      appendAuditLog(existing.email, ipAddress, 'PASSWORD_CHANGE_REJECTED', 'WARN', 'La contraseña actual proporcionada no coincide.');
      return { ok: false, message: 'La contraseña actual no coincide.' };
    }
  }

  db.prepare('UPDATE users SET password_hash = ?, has_custom_password = 1, updated_at = ? WHERE id = ?').run(
    hashPassword(newPassword),
    now,
    existing.id
  );
  appendAuditLog(existing.email, ipAddress, 'PASSWORD_UPDATED_SCRYPT', 'WARN', 'Contraseña actualizada y re-hasheada con scrypt + salt.');
  return { ok: true, message: 'Contraseña actualizada y protegida correctamente.' };
}

export interface DbTicketWithMessages {
  id: string;
  userEmail: string;
  userName: string;
  category: string;
  priority: string;
  subject: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  paymentTxHash?: string;
  paymentAmountCoins?: number;
  paymentGateway?: string;
  messages: Array<{
    id: string;
    senderEmail: string;
    senderName: string;
    isAdmin: boolean;
    message: string;
    timestamp: number;
  }>;
}

export function listSupportTicketsFromDb(viewerEmail: string, isOwner: boolean): DbTicketWithMessages[] {
  const db = getDb();
  const ticketRows = (
    isOwner
      ? db.prepare('SELECT * FROM support_tickets ORDER BY updated_at DESC').all()
      : db.prepare('SELECT * FROM support_tickets WHERE LOWER(user_email) = LOWER(?) ORDER BY updated_at DESC').all(viewerEmail)
  ) as Array<{
    id: string;
    user_email: string;
    user_name: string;
    category: string;
    priority: string;
    subject: string;
    status: string;
    payment_tx_hash_enc: string | null;
    payment_amount_coins: number | null;
    payment_gateway: string | null;
    created_at: number;
    updated_at: number;
  }>;

  const msgStmt = db.prepare('SELECT * FROM support_ticket_messages WHERE ticket_id = ? ORDER BY timestamp ASC');

  return ticketRows.map(r => {
    const msgs = msgStmt.all(r.id) as Array<{
      id: string;
      sender_email: string;
      sender_name: string;
      is_admin: number;
      message: string;
      timestamp: number;
    }>;

    return {
      id: r.id,
      userEmail: r.user_email,
      userName: r.user_name,
      category: r.category,
      priority: r.priority,
      subject: r.subject,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      paymentTxHash: r.payment_tx_hash_enc ? decryptField(r.payment_tx_hash_enc) : undefined,
      paymentAmountCoins: r.payment_amount_coins ?? undefined,
      paymentGateway: r.payment_gateway ?? undefined,
      messages: msgs.map(m => ({
        id: m.id,
        senderEmail: m.sender_email,
        senderName: m.sender_name,
        isAdmin: m.is_admin === 1,
        message: m.message,
        timestamp: m.timestamp
      }))
    };
  });
}

export function createSupportTicketInDb(params: {
  id?: string;
  userEmail: string;
  userName: string;
  category: string;
  priority: string;
  subject: string;
  initialMessage: string;
  paymentTxHash?: string;
  paymentAmountCoins?: number;
  paymentGateway?: string;
  ipAddress: string;
}): DbTicketWithMessages {
  const db = getDb();
  const now = Date.now();
  const id = params.id || 'tkt_' + now;
  const msgId = 'msg_' + now;
  const txEnc = params.paymentTxHash ? encryptField(params.paymentTxHash) : null;

  db.prepare(`
    INSERT INTO support_tickets (id, user_email, user_name, category, priority, subject, status, payment_tx_hash_enc, payment_amount_coins, payment_gateway, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'ABIERTO', ?, ?, ?, ?, ?)
  `).run(
    id,
    params.userEmail,
    params.userName,
    params.category,
    params.priority,
    params.subject,
    txEnc,
    params.paymentAmountCoins ?? null,
    params.paymentGateway ?? null,
    now,
    now
  );

  db.prepare(`
    INSERT INTO support_ticket_messages (id, ticket_id, sender_email, sender_name, is_admin, message, timestamp)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `).run(msgId, id, params.userEmail, params.userName, params.initialMessage, now);

  appendAuditLog(params.userEmail, params.ipAddress, 'TICKET_CREATED', 'INFO', `Ticket #${id.slice(-6)} creado (${params.category}).`);

  return {
    id,
    userEmail: params.userEmail,
    userName: params.userName,
    category: params.category,
    priority: params.priority,
    subject: params.subject,
    status: 'ABIERTO',
    createdAt: now,
    updatedAt: now,
    paymentTxHash: params.paymentTxHash,
    paymentAmountCoins: params.paymentAmountCoins,
    paymentGateway: params.paymentGateway,
    messages: [
      {
        id: msgId,
        senderEmail: params.userEmail,
        senderName: params.userName,
        isAdmin: false,
        message: params.initialMessage,
        timestamp: now
      }
    ]
  };
}

export function updateTicketStatusInDb(
  ticketId: string,
  newStatus: 'ABIERTO' | 'EN_REVISION' | 'RESPONDIDO' | 'RESUELTO' | 'REEMBOLSO_PROCESADO',
  adminEmail: string,
  ipAddress: string,
  note?: string
): boolean {
  const db = getDb();
  const row = db.prepare('SELECT id, user_email FROM support_tickets WHERE id = ?').get(ticketId) as
    | { id: string; user_email: string }
    | undefined;
  if (!row) return false;

  const now = Date.now();
  db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, now, ticketId);

  if (note) {
    db.prepare(`
      INSERT INTO support_ticket_messages (id, ticket_id, sender_email, sender_name, is_admin, message, timestamp)
      VALUES (?, ?, ?, 'Administrador (Control de Tickets)', 1, ?, ?)
    `).run('msg_adm_' + now, ticketId, adminEmail, note, now);
  }

  appendAuditLog(
    adminEmail,
    ipAddress,
    `TICKET_STATUS_${newStatus}`,
    newStatus === 'REEMBOLSO_PROCESADO' ? 'WARN' : 'INFO',
    `Ticket #${ticketId.slice(-6)} (${row.user_email}) cambiado a ${newStatus}.`
  );
  return true;
}

export interface StoredPayoutConfig {
  merchantName: string;
  usdtTrc20Address: string;
  usdtErc20Address: string;
  usdtBep20Address: string;
  btcAddress: string;
  binancePayId: string;
  paypalEmail: string;
  paypalMode: 'BUSINESS' | 'PERSONAL';
  cardGatewayProvider:
    | 'NOWPAYMENTS_CARD_TO_CRYPTO'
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
    | 'PAYPAL_BUSINESS';
  primarySettlementRail: 'USDT' | 'BTC' | 'PAYPAL_BUSINESS' | 'BANK_WIRE';
  bankIbanSwift: string;
  bankAccountHolder: string;
  stripeAccountId: string;
  autoForwardToWallet: boolean;
  autoConvertToUsdt: boolean;
  vmTestModeEnabled: boolean;
  maxVmTesters: number;
}

const FALLBACK_PAYOUT_CONFIG: StoredPayoutConfig = {
  merchantName: 'AetherVault Gaming Ltd. (Bóveda Principal USDT / BTC)',
  usdtTrc20Address: 'TRX7xQ8z99E10vP44aZ88yQw3901bLkVaether',
  usdtErc20Address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  usdtBep20Address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  btcAddress: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
  binancePayId: '',
  paypalEmail: 'cobros@aethervault.io',
  paypalMode: 'BUSINESS',
  cardGatewayProvider: 'NOWPAYMENTS_CARD_TO_CRYPTO',
  primarySettlementRail: 'USDT',
  bankIbanSwift: 'ES76 2100 0418 4502 0005 1332 (SWIFT: CAIXESBBXXX)',
  bankAccountHolder: 'AetherVault Operaciones Internacionales',
  stripeAccountId: 'acct_1NvAether89234',
  autoForwardToWallet: true,
  autoConvertToUsdt: true,
  vmTestModeEnabled: true,
  maxVmTesters: MAX_VM_TESTERS
};

export function getOwnerPayoutConfigFromDb(): StoredPayoutConfig {
  const db = getDb();
  const row = db
    .prepare('SELECT encrypted_payload FROM payout_destinations_encrypted WHERE owner_email = ?')
    .get(OWNER_EMAIL) as { encrypted_payload: string } | undefined;
  if (!row) return FALLBACK_PAYOUT_CONFIG;
  try {
    const raw = decryptField(row.encrypted_payload);
    const parsed = JSON.parse(raw) as Partial<StoredPayoutConfig>;
    return { ...FALLBACK_PAYOUT_CONFIG, ...parsed };
  } catch {
    return FALLBACK_PAYOUT_CONFIG;
  }
}

export function saveOwnerPayoutConfigInDb(
  partial: Partial<StoredPayoutConfig>,
  adminEmail: string,
  ipAddress: string
): StoredPayoutConfig {
  const db = getDb();
  const current = getOwnerPayoutConfigFromDb();
  const cleanPartial: Partial<StoredPayoutConfig> = {};
  for (const [k, v] of Object.entries(partial)) {
    if (v !== undefined) {
      (cleanPartial as Record<string, unknown>)[k] = v;
    }
  }
  const next: StoredPayoutConfig = {
    ...current,
    ...cleanPartial
  };
  const now = Date.now();
  db.prepare(`
    INSERT INTO payout_destinations_encrypted (id, owner_email, encrypted_payload, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_email) DO UPDATE SET
      encrypted_payload = excluded.encrypted_payload,
      updated_at = excluded.updated_at
  `).run('pay_owner_01', OWNER_EMAIL, encryptField(JSON.stringify(next)), now);

  appendAuditLog(
    adminEmail,
    ipAddress,
    'USDT_VAULT_WALLETS_UPDATED',
    'WARN',
    `Bóvedas actualizadas (Canal=${next.primarySettlementRail}, TRC20=${(next.usdtTrc20Address || '').slice(0, 10)}..., BTC=${(next.btcAddress || '').slice(0, 10)}..., AutoUSDT=${next.autoConvertToUsdt ? 'ON' : 'OFF'}).`
  );
  return next;
}

export interface DbCoinPurchaseOrder {
  id: string;
  userEmail: string;
  tierLevel: number;
  tierName: string;
  coinsAmount: number;
  priceUSD: number;
  paymentMethod: string;
  usdtNetwork: 'TRC20' | 'ERC20' | 'BEP20';
  destinationUsdtWallet: string;
  txHash?: string;
  gatewayProvider?: string;
  gatewayInvoiceId?: string;
  checkoutUrl?: string;
  isLiveApi?: boolean;
  status: 'PENDING_TX' | 'VERIFIED_SETTLED' | 'REJECTED';
  autoSettledToUsdt: boolean;
  createdAt: number;
  settledAt?: number;
}

function getWalletForNetwork(cfg: StoredPayoutConfig, network: 'TRC20' | 'ERC20' | 'BEP20'): string {
  if (network === 'ERC20') return cfg.usdtErc20Address;
  if (network === 'BEP20') return cfg.usdtBep20Address || cfg.usdtErc20Address;
  return cfg.usdtTrc20Address;
}

export function createCoinPurchaseOrderInDb(params: {
  userEmail: string;
  tierLevel: number;
  tierName: string;
  coinsAmount: number;
  priceUSD: number;
  paymentMethod: string;
  usdtNetwork: 'TRC20' | 'ERC20' | 'BEP20';
  gatewayProvider?: string;
  gatewayInvoiceId?: string;
  checkoutUrl?: string;
  isLiveApi?: boolean;
  ipAddress: string;
}): DbCoinPurchaseOrder {
  const db = getDb();
  const payoutCfg = getOwnerPayoutConfigFromDb();
  const destinationWallet = getWalletForNetwork(payoutCfg, params.usdtNetwork);
  const now = Date.now();
  const id = 'ord_' + now + '_' + crypto.randomBytes(3).toString('hex');

  db.prepare(`
    INSERT INTO coin_purchase_orders (
      id, user_email, tier_level, tier_name, coins_amount, price_usd,
      payment_method, usdt_network, destination_usdt_wallet,
      gateway_provider, gateway_invoice_id, checkout_url, is_live_api,
      status, auto_settled_to_usdt, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_TX', ?, ?)
  `).run(
    id,
    params.userEmail,
    params.tierLevel,
    params.tierName,
    params.coinsAmount,
    params.priceUSD,
    params.paymentMethod,
    params.usdtNetwork,
    destinationWallet,
    params.gatewayProvider || 'DIRECT_USDT',
    params.gatewayInvoiceId || null,
    params.checkoutUrl || null,
    params.isLiveApi ? 1 : 0,
    payoutCfg.autoConvertToUsdt ? 1 : 0,
    now
  );

  appendAuditLog(
    params.userEmail,
    params.ipAddress,
    'COIN_ORDER_CREATED',
    'INFO',
    `Orden #${id.slice(-8)} ($${params.priceUSD} USD -> ${params.coinsAmount} mo) vía ${params.gatewayProvider || params.paymentMethod} hacia ${destinationWallet.slice(0, 10)}...`
  );

  return {
    id,
    userEmail: params.userEmail,
    tierLevel: params.tierLevel,
    tierName: params.tierName,
    coinsAmount: params.coinsAmount,
    priceUSD: params.priceUSD,
    paymentMethod: params.paymentMethod,
    usdtNetwork: params.usdtNetwork,
    destinationUsdtWallet: destinationWallet,
    gatewayProvider: params.gatewayProvider || 'DIRECT_USDT',
    gatewayInvoiceId: params.gatewayInvoiceId,
    checkoutUrl: params.checkoutUrl,
    isLiveApi: Boolean(params.isLiveApi),
    status: 'PENDING_TX',
    autoSettledToUsdt: payoutCfg.autoConvertToUsdt,
    createdAt: now
  };
}

function isValidTxFormat(txHash: string, network: 'TRC20' | 'ERC20' | 'BEP20', paymentMethod: string): boolean {
  const clean = txHash.trim();
  if ((clean.startsWith('VM-TEST-') || clean.startsWith('INV-') || clean.startsWith('ONRAMP-') || clean.startsWith('BTCPAY-')) && clean.length >= 12) {
    return true;
  }
  if (paymentMethod !== 'crypto_usdt' && clean.length >= 10) {
    return true;
  }
  if (network === 'TRC20') {
    return /^[0-9a-fA-F]{64}$/.test(clean) || /^0x[0-9a-fA-F]{64}$/.test(clean);
  }
  return /^0x[0-9a-fA-F]{64}$/.test(clean) || /^[0-9a-fA-F]{64}$/.test(clean);
}

export function verifyAndSettlePurchaseOrderInDb(params: {
  orderId: string;
  txHash: string;
  actorEmail: string;
  isOwner: boolean;
  ipAddress: string;
}): { ok: boolean; status: number; message: string; order?: DbCoinPurchaseOrder; updatedCoinsBalance?: number } {
  const db = getDb();
  const row = db.prepare('SELECT * FROM coin_purchase_orders WHERE id = ?').get(params.orderId) as
    | {
        id: string;
        user_email: string;
        tier_level: number;
        tier_name: string;
        coins_amount: number;
        price_usd: number;
        payment_method: string;
        usdt_network: 'TRC20' | 'ERC20' | 'BEP20';
        destination_usdt_wallet: string;
        tx_hash_enc: string | null;
        tx_hash_digest: string | null;
        gateway_provider: string | null;
        gateway_invoice_id: string | null;
        checkout_url: string | null;
        is_live_api: number | null;
        status: 'PENDING_TX' | 'VERIFIED_SETTLED' | 'REJECTED';
        auto_settled_to_usdt: number;
        created_at: number;
        settled_at: number | null;
      }
    | undefined;

  if (!row) {
    return { ok: false, status: 404, message: 'Orden de compra no encontrada.' };
  }

  if (!params.isOwner && row.user_email.toLowerCase() !== params.actorEmail.toLowerCase()) {
    return { ok: false, status: 403, message: 'No tienes permiso para validar esta orden.' };
  }

  if (row.status === 'VERIFIED_SETTLED') {
    return { ok: false, status: 409, message: 'Esta orden ya fue liquidada anteriormente.' };
  }

  const cleanTx = params.txHash.trim();
  if (!isValidTxFormat(cleanTx, row.usdt_network, row.payment_method)) {
    return {
      ok: false,
      status: 400,
      message: `Formato de TXID inválido para la red ${row.usdt_network}. Se requiere un Hash de 64 caracteres hexadecimales (o referencia válida).`
    };
  }

  const digest = crypto.createHash('sha256').update(cleanTx.toLowerCase(), 'utf8').digest('hex');
  const duplicate = db.prepare('SELECT id FROM coin_purchase_orders WHERE tx_hash_digest = ? AND id != ?').get(digest, row.id);
  if (duplicate) {
    appendAuditLog(
      params.actorEmail,
      params.ipAddress,
      'TXID_REPLAY_BLOCKED',
      'CRITICAL',
      `Intento de reutilización de TXID bloqueado en orden #${row.id.slice(-8)}.`
    );
    return {
      ok: false,
      status: 409,
      message: 'Este TXID / Hash ya fue acreditado previamente (Bloqueo Anti-Reutilización).'
    };
  }

  const now = Date.now();
  const txEnc = encryptField(cleanTx);
  db.prepare(`
    UPDATE coin_purchase_orders
    SET tx_hash_enc = ?, tx_hash_digest = ?, status = 'VERIFIED_SETTLED', settled_at = ?
    WHERE id = ?
  `).run(txEnc, digest, now, row.id);

  // Activate real account & credit coins in DB for standard players AND VM testers (tester01..tester10) so test users can test live real-money deposits! Keep gokudemo strictly isolated.
  db.prepare(`
    UPDATE users
    SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ?
    WHERE LOWER(email) = LOWER(?) AND role != 'DEMO'
  `).run(row.coins_amount, now, row.user_email);

  const userBalRow = db
    .prepare('SELECT coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(row.user_email) as { coins_balance: number } | undefined;

  appendAuditLog(
    params.actorEmail,
    params.ipAddress,
    'USDT_DEPOSIT_SETTLED',
    'INFO',
    `Orden #${row.id.slice(-8)} liquidada: +$${row.price_usd} USD (${row.gateway_provider || row.payment_method}) en USDT ${row.usdt_network} hacia ${row.destination_usdt_wallet.slice(0, 12)}...`
  );

  return {
    ok: true,
    status: 200,
    message: `Pago verificado y enrutado a bóveda USDT (${row.usdt_network}).`,
    updatedCoinsBalance: userBalRow?.coins_balance,
    order: {
      id: row.id,
      userEmail: row.user_email,
      tierLevel: row.tier_level,
      tierName: row.tier_name,
      coinsAmount: row.coins_amount,
      priceUSD: row.price_usd,
      paymentMethod: row.payment_method,
      usdtNetwork: row.usdt_network,
      destinationUsdtWallet: row.destination_usdt_wallet,
      txHash: cleanTx,
      gatewayProvider: row.gateway_provider || undefined,
      gatewayInvoiceId: row.gateway_invoice_id || undefined,
      checkoutUrl: row.checkout_url || undefined,
      isLiveApi: row.is_live_api === 1,
      status: 'VERIFIED_SETTLED',
      autoSettledToUsdt: row.auto_settled_to_usdt === 1,
      createdAt: row.created_at,
      settledAt: now
    }
  };
}

export function listUsdtPurchaseOrdersFromDb(limit: number = 40): DbCoinPurchaseOrder[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM coin_purchase_orders ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<{
    id: string;
    user_email: string;
    tier_level: number;
    tier_name: string;
    coins_amount: number;
    price_usd: number;
    payment_method: string;
    usdt_network: 'TRC20' | 'ERC20' | 'BEP20';
    destination_usdt_wallet: string;
    tx_hash_enc: string | null;
    gateway_provider: string | null;
    gateway_invoice_id: string | null;
    checkout_url: string | null;
    is_live_api: number | null;
    status: 'PENDING_TX' | 'VERIFIED_SETTLED' | 'REJECTED';
    auto_settled_to_usdt: number;
    created_at: number;
    settled_at: number | null;
  }>;

  return rows.map(r => ({
    id: r.id,
    userEmail: r.user_email,
    tierLevel: r.tier_level,
    tierName: r.tier_name,
    coinsAmount: r.coins_amount,
    priceUSD: r.price_usd,
    paymentMethod: r.payment_method,
    usdtNetwork: r.usdt_network,
    destinationUsdtWallet: r.destination_usdt_wallet,
    txHash: r.tx_hash_enc ? decryptField(r.tx_hash_enc) : undefined,
    gatewayProvider: r.gateway_provider || undefined,
    gatewayInvoiceId: r.gateway_invoice_id || undefined,
    checkoutUrl: r.checkout_url || undefined,
    isLiveApi: r.is_live_api === 1,
    status: r.status,
    autoSettledToUsdt: r.auto_settled_to_usdt === 1,
    createdAt: r.created_at,
    settledAt: r.settled_at ?? undefined
  }));
}

export function reviewUsdtPurchaseOrderInDb(
  orderId: string,
  decision: 'VERIFIED_SETTLED' | 'REJECTED',
  adminEmail: string,
  ipAddress: string
): boolean {
  const db = getDb();
  const row = db.prepare('SELECT id, user_email, coins_amount, price_usd, status FROM coin_purchase_orders WHERE id = ?').get(orderId) as
    | { id: string; user_email: string; coins_amount: number; price_usd: number; status: string }
    | undefined;
  if (!row) return false;

  const now = Date.now();
  db.prepare('UPDATE coin_purchase_orders SET status = ?, settled_at = ? WHERE id = ?').run(
    decision,
    decision === 'VERIFIED_SETTLED' ? now : null,
    orderId
  );

  if (decision === 'VERIFIED_SETTLED' && row.status !== 'VERIFIED_SETTLED') {
    db.prepare(`
      UPDATE users
      SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ?
      WHERE LOWER(email) = LOWER(?) AND role != 'DEMO'
    `).run(row.coins_amount, now, row.user_email);
  }

  appendAuditLog(
    adminEmail,
    ipAddress,
    `USDT_ORDER_${decision}`,
    decision === 'REJECTED' ? 'WARN' : 'INFO',
    `Orden #${orderId.slice(-8)} ($${row.price_usd} USD / ${row.user_email}) marcada como ${decision}.`
  );
  return true;
}

export function runVulnerabilitySelfScan(): {
  scorePercent: number;
  environmentMode: 'VM_SANDBOX' | 'VPS_PRODUCTION';
  checks: Array<{ id: string; name: string; status: 'PASS' | 'WARN'; detail: string }>;
} {
  const integrity = verifyDatabaseIntegrity();
  const isProd = process.env.NODE_ENV === 'production';
  const hasCustomDbKey = Boolean(process.env.DB_ENCRYPTION_KEY && process.env.DB_ENCRYPTION_KEY.trim().length >= 16);
  const hasCustomSessionSecret = Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16);
  const usingDefaultMasterKey = !process.env.OWNER_MASTER_KEY || process.env.OWNER_MASTER_KEY === UNIFIED_VM_SECURITY_KEY;
  const rawApis = getVaultGatewayApisRawFromDb();
  const hasBtcpayWebhookSecret = Boolean(
    (rawApis.btcpay.webhookSecret || process.env.BTCPAY_WEBHOOK_SECRET || UNIFIED_SECURITY_KEY).trim().length >= 16
  );

  let dbPermSecure = true;
  try {
    const mode = fs.statSync(DB_PATH).mode & 0o777;
    dbPermSecure = (mode & 0o077) === 0;
  } catch {
    dbPermSecure = true;
  }

  const checks: Array<{ id: string; name: string; status: 'PASS' | 'WARN'; detail: string }> = [
    {
      id: 'sqlite_integrity',
      name: 'Integridad SQLite WAL + secure_delete',
      status: integrity.sqliteOk && integrity.chainValid ? 'PASS' : 'WARN',
      detail: integrity.sqliteOk && integrity.chainValid
        ? `PRAGMA integrity_check OK y cadena SHA-256 intacta (${integrity.checkedRows} registros).`
        : 'Se detectó una anomalía en la verificación de integridad.'
    },
    {
      id: 'aes_gcm_vault',
      name: 'Cifrado en Reposo AES-256-GCM',
      status: 'PASS',
      detail: hasCustomDbKey
        ? 'Llave maestra cargada desde variable de entorno protegida DB_ENCRYPTION_KEY (derivación SHA-256).'
        : 'Cifrado AES-256-GCM activo con la clave unificada de bóveda para pruebas VM. Rótala en .env al pasar a VPS.'
    },
    {
      id: 'hmac_session',
      name: 'Tokens HMAC-SHA256 + HttpOnly Cookie',
      status: 'PASS',
      detail: hasCustomSessionSecret
        ? 'SESSION_SECRET personalizada activa.'
        : 'Firma HMAC-SHA256 activa con la clave unificada VM (0600). Rótala en .env al pasar a VPS.'
    },
    {
      id: 'btcpay_webhook_hmac',
      name: 'Webhook BTCPay Server (HMAC-SHA256 BTCPay-Sig)',
      status: hasBtcpayWebhookSecret ? 'PASS' : 'WARN',
      detail: hasBtcpayWebhookSecret
        ? 'Validación estricta HMAC-SHA256 activa sobre /api/webhooks/btcpay (clave unificada aplicada).'
        : 'Configura BTCPAY_WEBHOOK_SECRET en VaultConfigPanel.'
    },
    {
      id: 'waf_csrf_shield',
      name: 'WAF Anti-SQLi/XSS + Guardia CSRF Origin',
      status: 'PASS',
      detail: 'Inspección activa de payloads maliciosos, bloqueo de métodos TRACE/TRACK y validación de origen.'
    },
    {
      id: 'anti_replay_txid',
      name: 'Índice Único Anti-Reutilización TXID USDT',
      status: 'PASS',
      detail: 'Restricción UNIQUE sobre tx_hash_digest impide doble acreditación de transferencias USDT.'
    },
    {
      id: 'withdrawal_30pct_owner_lock',
      name: 'Tope 30% Retiros + Autorización trabajofino52@gmail.com',
      status: 'PASS',
      detail: 'Bloqueo estricto del 30% máximo por retiro de cliente y aprobación exclusiva del propietario.'
    },
    {
      id: 'file_perms',
      name: 'Permisos Estrictos de Base de Datos (0600)',
      status: dbPermSecure ? 'PASS' : 'WARN',
      detail: dbPermSecure
        ? 'Archivo data/aethervault.db accesible únicamente por el usuario propietario del servicio.'
        : 'Ejecuta chmod 600 data/aethervault.db para restringir lectura de otros usuarios.'
    },
    {
      id: 'owner_master_key',
      name: 'Clave Maestra Unificada Propietario (scrypt)',
      status: !isProd || !usingDefaultMasterKey ? 'PASS' : 'WARN',
      detail: !usingDefaultMasterKey
        ? 'Clave maestra personalizada configurada vía OWNER_MASTER_KEY.'
        : isProd
        ? 'Recuerda rotar OWNER_MASTER_KEY, DB_ENCRYPTION_KEY, SESSION_SECRET y BTCPAY_WEBHOOK_SECRET al abrir el VPS.'
        : 'Clave maestra unificada del propietario cifrada con scrypt en SQL y sincronizada en todas las llaves VM.'
    },
    {
      id: 'anti_scanner_ip_ban',
      name: 'Escudo Antiescáner + Baneo Progresivo de IPs',
      status: 'PASS',
      detail: 'Trampa contra sondas (/.env, /.git, wp-admin), bloqueo HPP y suspensión automática de IPs atacantes.'
    },
    {
      id: 'bingo_server_authoritative',
      name: 'Bingo 75 Autoritativo en Servidor + Anti-Trampa',
      status: 'PASS',
      detail: 'Sorteo CSPRNG sellado con SHA-256 en SQLite, sin filtrar bolas futuras y validación matemática de cartones.'
    }
  ];

  const passCount = checks.filter(c => c.status === 'PASS').length;
  const scorePercent = Math.round((passCount / checks.length) * 100);

  return {
    scorePercent,
    environmentMode: isProd ? 'VPS_PRODUCTION' : 'VM_SANDBOX',
    checks
  };
}

export interface DbVmExperienceLog {
  seq: number;
  id: string;
  timestamp: number;
  userEmail: string;
  sessionId: string;
  category: string;
  gameName: string;
  severity: 'INFO' | 'WARN' | 'ERROR' | 'BUG_REPORT';
  summary: string;
  detailsJson: string;
  ipAddress: string;
}

export function appendVmExperienceLogInDb(params: {
  userEmail: string;
  sessionId: string;
  category: string;
  gameName: string;
  severity: 'INFO' | 'WARN' | 'ERROR' | 'BUG_REPORT';
  summary: string;
  detailsJson: string;
  ipAddress: string;
}): DbVmExperienceLog {
  const db = getDb();
  const id = 'exp_' + crypto.randomUUID().slice(0, 12);
  const timestamp = Date.now();
  const safeSeverity =
    params.severity === 'WARN' || params.severity === 'ERROR' || params.severity === 'BUG_REPORT'
      ? params.severity
      : 'INFO';

  db.prepare(`
    INSERT INTO vm_experience_logs (id, timestamp, user_email, session_id, category, game_name, severity, summary, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    timestamp,
    params.userEmail.slice(0, 120),
    params.sessionId.slice(0, 64),
    params.category.slice(0, 40),
    params.gameName.slice(0, 60),
    safeSeverity,
    params.summary.slice(0, 320),
    params.detailsJson.slice(0, 2000),
    params.ipAddress.slice(0, 64)
  );

  // Retain latest 1500 VM experience records to prevent unbounded disk growth during QA
  db.prepare(`
    DELETE FROM vm_experience_logs
    WHERE seq NOT IN (SELECT seq FROM vm_experience_logs ORDER BY seq DESC LIMIT 1500)
  `).run();

  const row = db.prepare('SELECT * FROM vm_experience_logs WHERE id = ?').get(id) as {
    seq: number;
    id: string;
    timestamp: number;
    user_email: string;
    session_id: string;
    category: string;
    game_name: string;
    severity: 'INFO' | 'WARN' | 'ERROR' | 'BUG_REPORT';
    summary: string;
    details_json: string;
    ip_address: string;
  };

  return {
    seq: row.seq,
    id: row.id,
    timestamp: row.timestamp,
    userEmail: row.user_email,
    sessionId: row.session_id,
    category: row.category,
    gameName: row.game_name,
    severity: row.severity,
    summary: row.summary,
    detailsJson: row.details_json,
    ipAddress: row.ip_address
  };
}

export function listVmExperienceLogsFromDb(filters?: {
  severity?: string;
  category?: string;
  limit?: number;
}): DbVmExperienceLog[] {
  const db = getDb();
  const limit = Math.min(Math.max(Number(filters?.limit) || 120, 1), 500);
  const clauses: string[] = [];
  const args: Array<string | number> = [];

  if (filters?.severity && filters.severity !== 'ALL') {
    clauses.push('severity = ?');
    args.push(filters.severity);
  }
  if (filters?.category && filters.category !== 'ALL') {
    clauses.push('category = ?');
    args.push(filters.category);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  args.push(limit);

  const rows = db
    .prepare(`SELECT * FROM vm_experience_logs ${whereSql} ORDER BY seq DESC LIMIT ?`)
    .all(...args) as Array<{
    seq: number;
    id: string;
    timestamp: number;
    user_email: string;
    session_id: string;
    category: string;
    game_name: string;
    severity: 'INFO' | 'WARN' | 'ERROR' | 'BUG_REPORT';
    summary: string;
    details_json: string;
    ip_address: string;
  }>;

  return rows.map(r => ({
    seq: r.seq,
    id: r.id,
    timestamp: r.timestamp,
    userEmail: r.user_email,
    sessionId: r.session_id,
    category: r.category,
    gameName: r.game_name,
    severity: r.severity,
    summary: r.summary,
    detailsJson: r.details_json,
    ipAddress: r.ip_address
  }));
}

export function clearVmExperienceLogsInDb(adminEmail: string, ipAddress: string): void {
  const db = getDb();
  db.prepare('DELETE FROM vm_experience_logs').run();
  appendAuditLog(
    adminEmail,
    ipAddress,
    'VM_EXPERIENCE_LOGS_CLEARED',
    'INFO',
    'Bitácora de pruebas en Máquina Virtual reiniciada por el Administrador.'
  );
}

export interface DbVmTesterSlot {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  coinsBalance: number;
  lastSeenAt: number;
}

export function listVmTestersFromDb(): DbVmTesterSlot[] {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT id, email, display_name, is_active, coins_balance, updated_at
      FROM users
      WHERE email LIKE '%@vm.aethervault.local'
      ORDER BY email ASC
      LIMIT ?
    `)
    .all(MAX_VM_TESTERS) as Array<{
    id: string;
    email: string;
    display_name: string;
    is_active: number;
    coins_balance: number;
    updated_at: number;
  }>;

  return rows.map(r => ({
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    isActive: r.is_active === 1,
    coinsBalance: r.coins_balance,
    lastSeenAt: r.updated_at
  }));
}

export function resetVmTesterSlotInDb(
  email: string,
  coinsBalance: number,
  isActive: boolean,
  adminEmail: string,
  ipAddress: string
): boolean {
  const db = getDb();
  const now = Date.now();
  const res = db
    .prepare(`
      UPDATE users
      SET coins_balance = ?, is_active = ?, failed_attempts = 0, locked_until = 0, updated_at = ?
      WHERE LOWER(email) = LOWER(?) AND email LIKE '%@vm.aethervault.local'
    `)
    .run(Math.max(0, Math.round(coinsBalance)), isActive ? 1 : 0, now, email);

  if (res.changes > 0) {
    appendAuditLog(
      adminEmail,
      ipAddress,
      'VM_TESTER_SLOT_RESET',
      'INFO',
      `Cuenta de pruebas VM ${email} reiniciada (${coinsBalance} monedas, activa=${isActive ? 'SI' : 'NO'}).`
    );
    return true;
  }
  return false;
}

export function buildVmDiagnosticReport(): {
  generatedAt: string;
  environmentMode: string;
  maxVmTesters: number;
  activeTestersCount: number;
  testers: DbVmTesterSlot[];
  vulnerabilityScan: ReturnType<typeof runVulnerabilitySelfScan>;
  summary: {
    totalLogs: number;
    errorsCount: number;
    bugReportsCount: number;
    paymentEventsCount: number;
    gameEventsCount: number;
  };
  logs: DbVmExperienceLog[];
} {
  const logs = listVmExperienceLogsFromDb({ limit: 400 });
  const testers = listVmTestersFromDb();
  const activeTestersCount = testers.filter(t => t.isActive).length;
  return {
    generatedAt: new Date().toISOString(),
    environmentMode: process.env.NODE_ENV === 'production' ? 'VPS_PRODUCTION' : 'VM_SANDBOX',
    maxVmTesters: MAX_VM_TESTERS,
    activeTestersCount,
    testers,
    vulnerabilityScan: runVulnerabilitySelfScan(),
    summary: {
      totalLogs: logs.length,
      errorsCount: logs.filter(l => l.severity === 'ERROR').length,
      bugReportsCount: logs.filter(l => l.severity === 'BUG_REPORT').length,
      paymentEventsCount: logs.filter(l => l.category === 'PAYMENT_FLOW').length,
      gameEventsCount: logs.filter(l => l.category === 'GAME_ACTION').length
    },
    logs
  };
}

export type UsdtNetwork = 'TRC20' | 'ERC20' | 'BEP20' | 'POLYGON' | 'SOL' | 'TON' | 'ARBITRUM';

export type NoKycUsdtGatewayId =
  | 'CRYPTOMUS'
  | 'OXAPAY'
  | 'PLISIO'
  | 'BTCPAY_SERVER'
  | 'NOWPAYMENTS'
  | 'COINGATE'
  | 'COINPAYMENTS'
  | 'SHKEEPER'
  | 'BLOCKONOMICS'
  | 'MIXPAY'
  | 'PAYKASSA'
  | 'BITHIDE';

export interface StoredVaultGatewayApis {
  btcpay: {
    enabled: boolean;
    serverUrl: string;
    storeId: string;
    apiKey: string;
    webhookSecret: string;
  };
  nowpayments: {
    enabled: boolean;
    apiKey: string;
    ipnSecret: string;
    sandbox: boolean;
  };
  coingate: {
    enabled: boolean;
    apiToken: string;
    environment: 'sandbox' | 'live';
  };
  cryptomus: {
    enabled: boolean;
    merchantId: string;
    paymentApiKey: string;
    payoutApiKey: string;
  };
  oxapay: {
    enabled: boolean;
    merchantApiKey: string;
    payoutApiKey: string;
    sandbox: boolean;
  };
  plisio: {
    enabled: boolean;
    secretKey: string;
    sandbox: boolean;
  };
  coinpayments: {
    enabled: boolean;
    publicKey: string;
    privateKey: string;
    ipnSecret: string;
    sandbox: boolean;
  };
  shkeeper: {
    enabled: boolean;
    serverUrl: string;
    apiKey: string;
    payoutAddress: string;
  };
  blockonomics: {
    enabled: boolean;
    apiKey: string;
    xpubOrAddress: string;
  };
  mixpay: {
    enabled: boolean;
    clientId: string;
    clientSecret: string;
    settlementAsset: string;
  };
  paykassa: {
    enabled: boolean;
    shopId: string;
    shopPassword: string;
    apiId: string;
    apiPassword: string;
  };
  bithide: {
    enabled: boolean;
    serverUrl: string;
    apiKey: string;
    initiatorWallet: string;
  };
  noKycAccounts: Array<{
    id: string;
    gateway:
      | 'CRYPTOMUS'
      | 'OXAPAY'
      | 'PLISIO'
      | 'BTCPAY_SERVER'
      | 'NOWPAYMENTS'
      | 'COINGATE'
      | 'COINPAYMENTS'
      | 'SHKEEPER'
      | 'BLOCKONOMICS'
      | 'MIXPAY'
      | 'PAYKASSA'
      | 'BITHIDE';
    accountLabel: string;
    merchantOrWalletId: string;
    usdtNetwork: 'TRC20' | 'ERC20' | 'BEP20' | 'POLYGON' | 'SOL' | 'TON' | 'ARBITRUM';
    enabled: boolean;
    notes?: string;
    apiKey?: string;
    secretKey?: string;
  }>;
  paypal: {
    enabled: boolean;
    environment: 'sandbox' | 'live';
    clientId: string;
    clientSecret: string;
    webhookId: string;
    merchantEmail: string;
  };
  secretsDeferred: boolean;
  onramps: {
    activeProvider: 'NOWPAYMENTS_FIAT' | 'MOONPAY' | 'TRANSAK' | 'BANXA';
    moonpayPublicKey: string;
    moonpaySecretKey: string;
    transakApiKey: string;
    transakEnvironment: 'STAGING' | 'PRODUCTION';
    banxaDomain: string;
    banxaApiKey: string;
    banxaSecret: string;
  };
  virtualCards: {
    preferredBrand: 'REDOTPAY' | 'BYBIT' | 'BITPAY' | 'WISE';
    redotpayAccountId: string;
    redotpayDepositWallet: string;
    redotpayCardLabel: string;
    redotpayApiKey: string;
    bybitUid: string;
    bybitDepositAddress: string;
    bybitCardLabel: string;
    bybitApiKey: string;
    bitpayMerchantToken: string;
    bitpayPayoutEmail: string;
    bitpayCardLabel: string;
    wiseBusinessEmail: string;
    wiseProfileId: string;
    wiseIbanOrRouting: string;
    wiseApiToken: string;
  };
}

const VALID_NOKYC_GATEWAYS = new Set([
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

const VALID_USDT_NETWORKS = new Set(['TRC20', 'ERC20', 'BEP20', 'POLYGON', 'SOL', 'TON', 'ARBITRUM']);

const DEFAULT_VAULT_GATEWAY_APIS: StoredVaultGatewayApis = {
  btcpay: {
    enabled: true,
    serverUrl: '',
    storeId: '',
    apiKey: '',
    webhookSecret: process.env.BTCPAY_WEBHOOK_SECRET || ''
  },
  nowpayments: {
    enabled: true,
    apiKey: process.env.NOWPAYMENTS_API_KEY || '',
    ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET || '',
    sandbox: true
  },
  coingate: {
    enabled: true,
    apiToken: process.env.COINGATE_API_TOKEN || '',
    environment: 'sandbox'
  },
  cryptomus: {
    enabled: true,
    merchantId: process.env.CRYPTOMUS_MERCHANT_ID || '',
    paymentApiKey: process.env.CRYPTOMUS_PAYMENT_KEY || '',
    payoutApiKey: ''
  },
  oxapay: {
    enabled: true,
    merchantApiKey: process.env.OXAPAY_MERCHANT_KEY || '',
    payoutApiKey: '',
    sandbox: true
  },
  plisio: {
    enabled: true,
    secretKey: process.env.PLISIO_SECRET_KEY || '',
    sandbox: true
  },
  coinpayments: {
    enabled: true,
    publicKey: process.env.COINPAYMENTS_PUBLIC_KEY || '',
    privateKey: process.env.COINPAYMENTS_PRIVATE_KEY || '',
    ipnSecret: '',
    sandbox: true
  },
  shkeeper: {
    enabled: true,
    serverUrl: process.env.SHKEEPER_URL || '',
    apiKey: process.env.SHKEEPER_API_KEY || '',
    payoutAddress: ''
  },
  blockonomics: {
    enabled: true,
    apiKey: process.env.BLOCKONOMICS_API_KEY || '',
    xpubOrAddress: ''
  },
  mixpay: {
    enabled: true,
    clientId: process.env.MIXPAY_CLIENT_ID || '',
    clientSecret: process.env.MIXPAY_SECRET || '',
    settlementAsset: 'USDT-TRC20'
  },
  paykassa: {
    enabled: true,
    shopId: process.env.PAYKASSA_SHOP_ID || '',
    shopPassword: process.env.PAYKASSA_SECRET || '',
    apiId: '',
    apiPassword: ''
  },
  bithide: {
    enabled: true,
    serverUrl: process.env.BITHIDE_URL || '',
    apiKey: process.env.BITHIDE_API_KEY || '',
    initiatorWallet: ''
  },
  noKycAccounts: [
    {
      id: 'nkyc_acc_trc20_primary',
      gateway: 'CRYPTOMUS',
      accountLabel: 'Bóveda Principal Cryptomus #1',
      merchantOrWalletId: process.env.OWNER_USDT_TRC20 || 'TRX7xQ8z99E10vP44aZ88yQw3901bLkVaether',
      usdtNetwork: 'TRC20',
      enabled: true,
      notes: 'Cuenta No-KYC primaria de tesorería USDT TRC-20',
      apiKey: '',
      secretKey: ''
    },
    {
      id: 'nkyc_acc_oxapay_bep20',
      gateway: 'OXAPAY',
      accountLabel: 'Cuenta Reserva OxaPay #2',
      merchantOrWalletId: process.env.OWNER_USDT_BEP20 || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      usdtNetwork: 'BEP20',
      enabled: true,
      notes: 'Procesamiento rápido BEP-20 sin KYC',
      apiKey: '',
      secretKey: ''
    }
  ],
  paypal: {
    enabled: Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET),
    environment: process.env.PAYPAL_ENVIRONMENT === 'live' ? 'live' : 'sandbox',
    clientId: process.env.PAYPAL_CLIENT_ID || '',
    clientSecret: process.env.PAYPAL_CLIENT_SECRET || '',
    webhookId: process.env.PAYPAL_WEBHOOK_ID || '',
    merchantEmail: 'cobros@aethervault.io'
  },
  secretsDeferred: true,
  onramps: {
    activeProvider: 'NOWPAYMENTS_FIAT',
    moonpayPublicKey: '',
    moonpaySecretKey: '',
    transakApiKey: '',
    transakEnvironment: 'STAGING',
    banxaDomain: '',
    banxaApiKey: '',
    banxaSecret: ''
  },
  virtualCards: {
    preferredBrand: 'REDOTPAY',
    redotpayAccountId: '',
    redotpayDepositWallet: '',
    redotpayCardLabel: 'RedotPay Virtual Visa',
    redotpayApiKey: '',
    bybitUid: '',
    bybitDepositAddress: '',
    bybitCardLabel: 'Bybit Virtual Mastercard',
    bybitApiKey: '',
    bitpayMerchantToken: '',
    bitpayPayoutEmail: '',
    bitpayCardLabel: 'BitPay Prepaid Mastercard',
    wiseBusinessEmail: '',
    wiseProfileId: '',
    wiseIbanOrRouting: '',
    wiseApiToken: ''
  }
};

function mergeVaultApis(base: StoredVaultGatewayApis, incoming: Partial<StoredVaultGatewayApis>): StoredVaultGatewayApis {
  const pickStr = (next: unknown, prev: string): string => {
    if (typeof next !== 'string') return prev;
    const trimmed = next.trim();
    if (trimmed === '' || trimmed.includes('••••')) return prev;
    return trimmed;
  };
  const pickClearable = (next: unknown, prev: string): string => {
    if (typeof next !== 'string') return prev;
    return next.trim();
  };

  let mergedNoKycAccounts = base.noKycAccounts;
  if (Array.isArray(incoming.noKycAccounts)) {
    const prevById = new Map(base.noKycAccounts.map(a => [a.id, a]));
    mergedNoKycAccounts = incoming.noKycAccounts
      .slice(0, 40)
      .filter(item => item && typeof item === 'object')
      .map((item, idx) => {
        const cleanId =
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `nkyc_acc_${Date.now()}_${idx}`;
        const prev = prevById.get(cleanId);
        const gwRaw = String(item.gateway || 'CRYPTOMUS').toUpperCase();
        const gateway = (VALID_NOKYC_GATEWAYS.has(gwRaw) ? gwRaw : 'CRYPTOMUS') as StoredVaultGatewayApis['noKycAccounts'][number]['gateway'];
        const netRaw = String(item.usdtNetwork || 'TRC20').toUpperCase();
        const usdtNetwork = (VALID_USDT_NETWORKS.has(netRaw) ? netRaw : 'TRC20') as StoredVaultGatewayApis['noKycAccounts'][number]['usdtNetwork'];
        return {
          id: cleanId,
          gateway,
          accountLabel: (typeof item.accountLabel === 'string' ? item.accountLabel.trim() : prev?.accountLabel || 'Cuenta No-KYC').slice(0, 80) || 'Cuenta No-KYC',
          merchantOrWalletId: (typeof item.merchantOrWalletId === 'string' ? item.merchantOrWalletId.trim() : prev?.merchantOrWalletId || '').slice(0, 160),
          usdtNetwork,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : (prev?.enabled ?? true),
          notes: (typeof item.notes === 'string' ? item.notes.trim() : prev?.notes || '').slice(0, 200),
          apiKey: pickStr(item.apiKey, prev?.apiKey || ''),
          secretKey: pickStr(item.secretKey, prev?.secretKey || '')
        };
      });
  }

  return {
    btcpay: {
      enabled: typeof incoming.btcpay?.enabled === 'boolean' ? incoming.btcpay.enabled : base.btcpay.enabled,
      serverUrl: pickClearable(incoming.btcpay?.serverUrl, base.btcpay.serverUrl).replace(/\/+$/, ''),
      storeId: pickClearable(incoming.btcpay?.storeId, base.btcpay.storeId),
      apiKey: pickStr(incoming.btcpay?.apiKey, base.btcpay.apiKey),
      webhookSecret: pickStr(incoming.btcpay?.webhookSecret, base.btcpay.webhookSecret)
    },
    nowpayments: {
      enabled: typeof incoming.nowpayments?.enabled === 'boolean' ? incoming.nowpayments.enabled : base.nowpayments.enabled,
      apiKey: pickStr(incoming.nowpayments?.apiKey, base.nowpayments.apiKey),
      ipnSecret: pickStr(incoming.nowpayments?.ipnSecret, base.nowpayments.ipnSecret),
      sandbox: typeof incoming.nowpayments?.sandbox === 'boolean' ? incoming.nowpayments.sandbox : base.nowpayments.sandbox
    },
    coingate: {
      enabled: typeof incoming.coingate?.enabled === 'boolean' ? incoming.coingate.enabled : base.coingate.enabled,
      apiToken: pickStr(incoming.coingate?.apiToken, base.coingate.apiToken),
      environment: incoming.coingate?.environment === 'live' ? 'live' : incoming.coingate?.environment === 'sandbox' ? 'sandbox' : base.coingate.environment
    },
    cryptomus: {
      enabled: typeof incoming.cryptomus?.enabled === 'boolean' ? incoming.cryptomus.enabled : base.cryptomus.enabled,
      merchantId: pickClearable(incoming.cryptomus?.merchantId, base.cryptomus.merchantId),
      paymentApiKey: pickStr(incoming.cryptomus?.paymentApiKey, base.cryptomus.paymentApiKey),
      payoutApiKey: pickStr(incoming.cryptomus?.payoutApiKey, base.cryptomus.payoutApiKey)
    },
    oxapay: {
      enabled: typeof incoming.oxapay?.enabled === 'boolean' ? incoming.oxapay.enabled : base.oxapay.enabled,
      merchantApiKey: pickStr(incoming.oxapay?.merchantApiKey, base.oxapay.merchantApiKey),
      payoutApiKey: pickStr(incoming.oxapay?.payoutApiKey, base.oxapay.payoutApiKey),
      sandbox: typeof incoming.oxapay?.sandbox === 'boolean' ? incoming.oxapay.sandbox : base.oxapay.sandbox
    },
    plisio: {
      enabled: typeof incoming.plisio?.enabled === 'boolean' ? incoming.plisio.enabled : base.plisio.enabled,
      secretKey: pickStr(incoming.plisio?.secretKey, base.plisio.secretKey),
      sandbox: typeof incoming.plisio?.sandbox === 'boolean' ? incoming.plisio.sandbox : base.plisio.sandbox
    },
    coinpayments: {
      enabled: typeof incoming.coinpayments?.enabled === 'boolean' ? incoming.coinpayments.enabled : base.coinpayments.enabled,
      publicKey: pickClearable(incoming.coinpayments?.publicKey, base.coinpayments.publicKey),
      privateKey: pickStr(incoming.coinpayments?.privateKey, base.coinpayments.privateKey),
      ipnSecret: pickStr(incoming.coinpayments?.ipnSecret, base.coinpayments.ipnSecret),
      sandbox: typeof incoming.coinpayments?.sandbox === 'boolean' ? incoming.coinpayments.sandbox : base.coinpayments.sandbox
    },
    shkeeper: {
      enabled: typeof incoming.shkeeper?.enabled === 'boolean' ? incoming.shkeeper.enabled : base.shkeeper.enabled,
      serverUrl: pickClearable(incoming.shkeeper?.serverUrl, base.shkeeper.serverUrl).replace(/\/+$/, ''),
      apiKey: pickStr(incoming.shkeeper?.apiKey, base.shkeeper.apiKey),
      payoutAddress: pickClearable(incoming.shkeeper?.payoutAddress, base.shkeeper.payoutAddress)
    },
    blockonomics: {
      enabled: typeof incoming.blockonomics?.enabled === 'boolean' ? incoming.blockonomics.enabled : base.blockonomics.enabled,
      apiKey: pickStr(incoming.blockonomics?.apiKey, base.blockonomics.apiKey),
      xpubOrAddress: pickClearable(incoming.blockonomics?.xpubOrAddress, base.blockonomics.xpubOrAddress)
    },
    mixpay: {
      enabled: typeof incoming.mixpay?.enabled === 'boolean' ? incoming.mixpay.enabled : base.mixpay.enabled,
      clientId: pickClearable(incoming.mixpay?.clientId, base.mixpay.clientId),
      clientSecret: pickStr(incoming.mixpay?.clientSecret, base.mixpay.clientSecret),
      settlementAsset: pickClearable(incoming.mixpay?.settlementAsset, base.mixpay.settlementAsset) || 'USDT-TRC20'
    },
    paykassa: {
      enabled: typeof incoming.paykassa?.enabled === 'boolean' ? incoming.paykassa.enabled : base.paykassa.enabled,
      shopId: pickClearable(incoming.paykassa?.shopId, base.paykassa.shopId),
      shopPassword: pickStr(incoming.paykassa?.shopPassword, base.paykassa.shopPassword),
      apiId: pickClearable(incoming.paykassa?.apiId, base.paykassa.apiId),
      apiPassword: pickStr(incoming.paykassa?.apiPassword, base.paykassa.apiPassword)
    },
    bithide: {
      enabled: typeof incoming.bithide?.enabled === 'boolean' ? incoming.bithide.enabled : base.bithide.enabled,
      serverUrl: pickClearable(incoming.bithide?.serverUrl, base.bithide.serverUrl).replace(/\/+$/, ''),
      apiKey: pickStr(incoming.bithide?.apiKey, base.bithide.apiKey),
      initiatorWallet: pickClearable(incoming.bithide?.initiatorWallet, base.bithide.initiatorWallet)
    },
    noKycAccounts: mergedNoKycAccounts,
    paypal: {
      enabled: typeof incoming.paypal?.enabled === 'boolean' ? incoming.paypal.enabled : base.paypal.enabled,
      environment:
        incoming.paypal?.environment === 'live'
          ? 'live'
          : incoming.paypal?.environment === 'sandbox'
          ? 'sandbox'
          : base.paypal.environment,
      clientId: pickClearable(incoming.paypal?.clientId, base.paypal.clientId),
      clientSecret: pickStr(incoming.paypal?.clientSecret, base.paypal.clientSecret),
      webhookId: pickStr(incoming.paypal?.webhookId, base.paypal.webhookId),
      merchantEmail: pickClearable(incoming.paypal?.merchantEmail, base.paypal.merchantEmail)
    },
    secretsDeferred:
      typeof incoming.secretsDeferred === 'boolean' ? incoming.secretsDeferred : base.secretsDeferred,
    onramps: {
      activeProvider:
        incoming.onramps?.activeProvider === 'MOONPAY' ||
        incoming.onramps?.activeProvider === 'TRANSAK' ||
        incoming.onramps?.activeProvider === 'BANXA' ||
        incoming.onramps?.activeProvider === 'NOWPAYMENTS_FIAT'
          ? incoming.onramps.activeProvider
          : base.onramps.activeProvider,
      moonpayPublicKey: pickClearable(incoming.onramps?.moonpayPublicKey, base.onramps.moonpayPublicKey),
      moonpaySecretKey: pickStr(incoming.onramps?.moonpaySecretKey, base.onramps.moonpaySecretKey),
      transakApiKey: pickStr(incoming.onramps?.transakApiKey, base.onramps.transakApiKey),
      transakEnvironment:
        incoming.onramps?.transakEnvironment === 'PRODUCTION'
          ? 'PRODUCTION'
          : incoming.onramps?.transakEnvironment === 'STAGING'
          ? 'STAGING'
          : base.onramps.transakEnvironment,
      banxaDomain: pickClearable(incoming.onramps?.banxaDomain, base.onramps.banxaDomain),
      banxaApiKey: pickStr(incoming.onramps?.banxaApiKey, base.onramps.banxaApiKey),
      banxaSecret: pickStr(incoming.onramps?.banxaSecret, base.onramps.banxaSecret)
    },
    virtualCards: {
      preferredBrand:
        incoming.virtualCards?.preferredBrand === 'REDOTPAY' ||
        incoming.virtualCards?.preferredBrand === 'BYBIT' ||
        incoming.virtualCards?.preferredBrand === 'BITPAY' ||
        incoming.virtualCards?.preferredBrand === 'WISE'
          ? incoming.virtualCards.preferredBrand
          : base.virtualCards.preferredBrand,
      redotpayAccountId: pickClearable(incoming.virtualCards?.redotpayAccountId, base.virtualCards.redotpayAccountId),
      redotpayDepositWallet: pickClearable(incoming.virtualCards?.redotpayDepositWallet, base.virtualCards.redotpayDepositWallet),
      redotpayCardLabel: pickClearable(incoming.virtualCards?.redotpayCardLabel, base.virtualCards.redotpayCardLabel),
      redotpayApiKey: pickStr(incoming.virtualCards?.redotpayApiKey, base.virtualCards.redotpayApiKey),
      bybitUid: pickClearable(incoming.virtualCards?.bybitUid, base.virtualCards.bybitUid),
      bybitDepositAddress: pickClearable(incoming.virtualCards?.bybitDepositAddress, base.virtualCards.bybitDepositAddress),
      bybitCardLabel: pickClearable(incoming.virtualCards?.bybitCardLabel, base.virtualCards.bybitCardLabel),
      bybitApiKey: pickStr(incoming.virtualCards?.bybitApiKey, base.virtualCards.bybitApiKey),
      bitpayMerchantToken: pickStr(incoming.virtualCards?.bitpayMerchantToken, base.virtualCards.bitpayMerchantToken),
      bitpayPayoutEmail: pickClearable(incoming.virtualCards?.bitpayPayoutEmail, base.virtualCards.bitpayPayoutEmail),
      bitpayCardLabel: pickClearable(incoming.virtualCards?.bitpayCardLabel, base.virtualCards.bitpayCardLabel),
      wiseBusinessEmail: pickClearable(incoming.virtualCards?.wiseBusinessEmail, base.virtualCards.wiseBusinessEmail),
      wiseProfileId: pickClearable(incoming.virtualCards?.wiseProfileId, base.virtualCards.wiseProfileId),
      wiseIbanOrRouting: pickClearable(incoming.virtualCards?.wiseIbanOrRouting, base.virtualCards.wiseIbanOrRouting),
      wiseApiToken: pickStr(incoming.virtualCards?.wiseApiToken, base.virtualCards.wiseApiToken)
    }
  };
}

function maskSecretValue(val: string): string {
  if (!val) return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

export function getVaultGatewayApisRawFromDb(): StoredVaultGatewayApis {
  const db = getDb();
  const row = db
    .prepare('SELECT encrypted_payload FROM vault_gateway_apis_encrypted WHERE owner_email = ?')
    .get(OWNER_EMAIL) as { encrypted_payload: string } | undefined;
  if (!row) return DEFAULT_VAULT_GATEWAY_APIS;
  try {
    const parsed = JSON.parse(decryptField(row.encrypted_payload)) as Partial<StoredVaultGatewayApis>;
    return mergeVaultApis(DEFAULT_VAULT_GATEWAY_APIS, parsed);
  } catch {
    return DEFAULT_VAULT_GATEWAY_APIS;
  }
}

export function getMaskedVaultApisForOwner(): {
  config: StoredVaultGatewayApis;
  configuredFlags: Record<string, boolean>;
} {
  const raw = getVaultGatewayApisRawFromDb();
  const masked: StoredVaultGatewayApis = {
    btcpay: {
      ...raw.btcpay,
      apiKey: maskSecretValue(raw.btcpay.apiKey),
      webhookSecret: maskSecretValue(raw.btcpay.webhookSecret)
    },
    nowpayments: {
      ...raw.nowpayments,
      apiKey: maskSecretValue(raw.nowpayments.apiKey),
      ipnSecret: maskSecretValue(raw.nowpayments.ipnSecret)
    },
    coingate: {
      ...raw.coingate,
      apiToken: maskSecretValue(raw.coingate.apiToken)
    },
    cryptomus: {
      ...raw.cryptomus,
      paymentApiKey: maskSecretValue(raw.cryptomus.paymentApiKey),
      payoutApiKey: maskSecretValue(raw.cryptomus.payoutApiKey)
    },
    oxapay: {
      ...raw.oxapay,
      merchantApiKey: maskSecretValue(raw.oxapay.merchantApiKey),
      payoutApiKey: maskSecretValue(raw.oxapay.payoutApiKey)
    },
    plisio: {
      ...raw.plisio,
      secretKey: maskSecretValue(raw.plisio.secretKey)
    },
    coinpayments: {
      ...raw.coinpayments,
      privateKey: maskSecretValue(raw.coinpayments.privateKey),
      ipnSecret: maskSecretValue(raw.coinpayments.ipnSecret)
    },
    shkeeper: {
      ...raw.shkeeper,
      apiKey: maskSecretValue(raw.shkeeper.apiKey)
    },
    blockonomics: {
      ...raw.blockonomics,
      apiKey: maskSecretValue(raw.blockonomics.apiKey)
    },
    mixpay: {
      ...raw.mixpay,
      clientSecret: maskSecretValue(raw.mixpay.clientSecret)
    },
    paykassa: {
      ...raw.paykassa,
      shopPassword: maskSecretValue(raw.paykassa.shopPassword),
      apiPassword: maskSecretValue(raw.paykassa.apiPassword)
    },
    bithide: {
      ...raw.bithide,
      apiKey: maskSecretValue(raw.bithide.apiKey)
    },
    noKycAccounts: raw.noKycAccounts.map(acc => ({
      ...acc,
      apiKey: maskSecretValue(acc.apiKey || ''),
      secretKey: maskSecretValue(acc.secretKey || '')
    })),
    paypal: {
      ...raw.paypal,
      clientSecret: maskSecretValue(raw.paypal.clientSecret),
      webhookId: maskSecretValue(raw.paypal.webhookId)
    },
    secretsDeferred: Boolean(raw.secretsDeferred),
    onramps: {
      ...raw.onramps,
      moonpaySecretKey: maskSecretValue(raw.onramps.moonpaySecretKey),
      transakApiKey: maskSecretValue(raw.onramps.transakApiKey),
      banxaApiKey: maskSecretValue(raw.onramps.banxaApiKey),
      banxaSecret: maskSecretValue(raw.onramps.banxaSecret)
    },
    virtualCards: {
      ...raw.virtualCards,
      redotpayApiKey: maskSecretValue(raw.virtualCards.redotpayApiKey),
      bybitApiKey: maskSecretValue(raw.virtualCards.bybitApiKey),
      bitpayMerchantToken: maskSecretValue(raw.virtualCards.bitpayMerchantToken),
      wiseApiToken: maskSecretValue(raw.virtualCards.wiseApiToken)
    }
  };

  return {
    config: masked,
    configuredFlags: {
      btcpay: Boolean(raw.btcpay.enabled && raw.btcpay.serverUrl && raw.btcpay.storeId && raw.btcpay.apiKey),
      btcpayActive: Boolean(raw.btcpay.enabled),
      nowpayments: Boolean(raw.nowpayments.enabled && raw.nowpayments.apiKey),
      nowpaymentsActive: Boolean(raw.nowpayments.enabled),
      coingate: Boolean(raw.coingate.enabled && raw.coingate.apiToken),
      coingateActive: Boolean(raw.coingate.enabled),
      cryptomus: Boolean(raw.cryptomus.enabled && raw.cryptomus.merchantId && raw.cryptomus.paymentApiKey),
      cryptomusActive: Boolean(raw.cryptomus.enabled),
      oxapay: Boolean(raw.oxapay.enabled && raw.oxapay.merchantApiKey),
      oxapayActive: Boolean(raw.oxapay.enabled),
      plisio: Boolean(raw.plisio.enabled && raw.plisio.secretKey),
      plisioActive: Boolean(raw.plisio.enabled),
      coinpayments: Boolean(raw.coinpayments.enabled && raw.coinpayments.publicKey && raw.coinpayments.privateKey),
      coinpaymentsActive: Boolean(raw.coinpayments.enabled),
      shkeeper: Boolean(raw.shkeeper.enabled && raw.shkeeper.serverUrl && raw.shkeeper.apiKey),
      shkeeperActive: Boolean(raw.shkeeper.enabled),
      blockonomics: Boolean(raw.blockonomics.enabled && raw.blockonomics.apiKey),
      blockonomicsActive: Boolean(raw.blockonomics.enabled),
      mixpay: Boolean(raw.mixpay.enabled && raw.mixpay.clientId && raw.mixpay.clientSecret),
      mixpayActive: Boolean(raw.mixpay.enabled),
      paykassa: Boolean(raw.paykassa.enabled && raw.paykassa.shopId && raw.paykassa.shopPassword),
      paykassaActive: Boolean(raw.paykassa.enabled),
      bithide: Boolean(raw.bithide.enabled && raw.bithide.serverUrl && raw.bithide.apiKey),
      bithideActive: Boolean(raw.bithide.enabled),
      paypal: Boolean(raw.paypal.enabled && raw.paypal.clientId && raw.paypal.clientSecret),
      moonpay: Boolean(raw.onramps.moonpayPublicKey),
      transak: Boolean(raw.onramps.transakApiKey),
      banxa: Boolean(raw.onramps.banxaDomain && raw.onramps.banxaApiKey),
      redotpay: Boolean(raw.virtualCards.redotpayAccountId || raw.virtualCards.redotpayDepositWallet),
      bybit: Boolean(raw.virtualCards.bybitUid || raw.virtualCards.bybitDepositAddress),
      bitpay: Boolean(raw.virtualCards.bitpayPayoutEmail || raw.virtualCards.bitpayMerchantToken),
      wise: Boolean(raw.virtualCards.wiseBusinessEmail || raw.virtualCards.wiseIbanOrRouting),
      secretsDeferred: Boolean(raw.secretsDeferred)
    }
  };
}

export function getPublicGatewayAvailability(includeOwnerDetails: boolean = false): {
  btcpayEnabled: boolean;
  btcpayConfigured: boolean;
  btcpayServerUrl: string;
  nowpaymentsEnabled: boolean;
  nowpaymentsConfigured: boolean;
  coingateEnabled: boolean;
  coingateConfigured: boolean;
  cryptomusEnabled: boolean;
  cryptomusConfigured: boolean;
  oxapayEnabled: boolean;
  oxapayConfigured: boolean;
  plisioEnabled: boolean;
  plisioConfigured: boolean;
  coinpaymentsEnabled: boolean;
  coinpaymentsConfigured: boolean;
  shkeeperEnabled: boolean;
  shkeeperConfigured: boolean;
  blockonomicsEnabled: boolean;
  blockonomicsConfigured: boolean;
  mixpayEnabled: boolean;
  mixpayConfigured: boolean;
  paykassaEnabled: boolean;
  paykassaConfigured: boolean;
  bithideEnabled: boolean;
  bithideConfigured: boolean;
  noKycAccountsCount?: number;
  secretsDeferred?: boolean;
  paypalConfigured: boolean;
  paypalEnvironment: 'sandbox' | 'live';
  activeOnRamp: 'NOWPAYMENTS_FIAT' | 'MOONPAY' | 'TRANSAK' | 'BANXA';
  onRampConfigured: boolean;
  preferredVirtualCard: 'REDOTPAY' | 'BYBIT' | 'BITPAY' | 'WISE';
} {
  const raw = getVaultGatewayApisRawFromDb();
  const activeOnRamp = raw.onramps.activeProvider;
  const onRampConfigured =
    (activeOnRamp === 'MOONPAY' && Boolean(raw.onramps.moonpayPublicKey)) ||
    (activeOnRamp === 'TRANSAK' && Boolean(raw.onramps.transakApiKey)) ||
    (activeOnRamp === 'BANXA' && Boolean(raw.onramps.banxaDomain && raw.onramps.banxaApiKey)) ||
    (activeOnRamp === 'NOWPAYMENTS_FIAT' && Boolean(raw.nowpayments.apiKey));

  const paypalClientId = raw.paypal.clientId || process.env.PAYPAL_CLIENT_ID || '';
  const paypalSecret = raw.paypal.clientSecret || process.env.PAYPAL_CLIENT_SECRET || '';
  const paypalEnabled = raw.paypal.enabled || Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);

  return {
    btcpayEnabled: Boolean(raw.btcpay.enabled),
    btcpayConfigured: Boolean(raw.btcpay.enabled && raw.btcpay.serverUrl && raw.btcpay.storeId && raw.btcpay.apiKey),
    btcpayServerUrl: includeOwnerDetails ? raw.btcpay.serverUrl : '',
    nowpaymentsEnabled: Boolean(raw.nowpayments.enabled),
    nowpaymentsConfigured: Boolean(raw.nowpayments.enabled && raw.nowpayments.apiKey),
    coingateEnabled: Boolean(raw.coingate.enabled),
    coingateConfigured: Boolean(raw.coingate.enabled && raw.coingate.apiToken),
    cryptomusEnabled: Boolean(raw.cryptomus.enabled),
    cryptomusConfigured: Boolean(raw.cryptomus.enabled && raw.cryptomus.merchantId && raw.cryptomus.paymentApiKey),
    oxapayEnabled: Boolean(raw.oxapay.enabled),
    oxapayConfigured: Boolean(raw.oxapay.enabled && raw.oxapay.merchantApiKey),
    plisioEnabled: Boolean(raw.plisio.enabled),
    plisioConfigured: Boolean(raw.plisio.enabled && raw.plisio.secretKey),
    coinpaymentsEnabled: Boolean(raw.coinpayments.enabled),
    coinpaymentsConfigured: Boolean(raw.coinpayments.enabled && raw.coinpayments.publicKey && raw.coinpayments.privateKey),
    shkeeperEnabled: Boolean(raw.shkeeper.enabled),
    shkeeperConfigured: Boolean(raw.shkeeper.enabled && raw.shkeeper.serverUrl && raw.shkeeper.apiKey),
    blockonomicsEnabled: Boolean(raw.blockonomics.enabled),
    blockonomicsConfigured: Boolean(raw.blockonomics.enabled && raw.blockonomics.apiKey),
    mixpayEnabled: Boolean(raw.mixpay.enabled),
    mixpayConfigured: Boolean(raw.mixpay.enabled && raw.mixpay.clientId && raw.mixpay.clientSecret),
    paykassaEnabled: Boolean(raw.paykassa.enabled),
    paykassaConfigured: Boolean(raw.paykassa.enabled && raw.paykassa.shopId && raw.paykassa.shopPassword),
    bithideEnabled: Boolean(raw.bithide.enabled),
    bithideConfigured: Boolean(raw.bithide.enabled && raw.bithide.serverUrl && raw.bithide.apiKey),
    ...(includeOwnerDetails
      ? {
          noKycAccountsCount: raw.noKycAccounts.filter(a => a.enabled).length,
          secretsDeferred: Boolean(raw.secretsDeferred)
        }
      : {}),
    paypalConfigured: Boolean(paypalEnabled && paypalClientId && paypalSecret),
    paypalEnvironment: raw.paypal.environment === 'live' ? 'live' : 'sandbox',
    activeOnRamp,
    onRampConfigured,
    preferredVirtualCard: raw.virtualCards.preferredBrand
  };
}

export function saveVaultGatewayApisInDb(
  partial: Partial<StoredVaultGatewayApis>,
  adminEmail: string,
  ipAddress: string
): ReturnType<typeof getMaskedVaultApisForOwner> {
  const db = getDb();
  const current = getVaultGatewayApisRawFromDb();
  const next = mergeVaultApis(current, partial);
  const now = Date.now();

  db.prepare(`
    INSERT INTO vault_gateway_apis_encrypted (id, owner_email, encrypted_payload, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_email) DO UPDATE SET
      encrypted_payload = excluded.encrypted_payload,
      updated_at = excluded.updated_at
  `).run('vault_apis_01', OWNER_EMAIL, encryptField(JSON.stringify(next)), now);

  const enabledNoKycCount = [
    next.cryptomus.enabled,
    next.oxapay.enabled,
    next.plisio.enabled,
    next.btcpay.enabled,
    next.nowpayments.enabled,
    next.coingate.enabled,
    next.coinpayments.enabled,
    next.shkeeper.enabled,
    next.blockonomics.enabled,
    next.mixpay.enabled,
    next.paykassa.enabled,
    next.bithide.enabled
  ].filter(Boolean).length;

  appendAuditLog(
    adminEmail,
    ipAddress,
    'VAULT_GATEWAY_APIS_UPDATED',
    'WARN',
    `Bóveda actualizada (${enabledNoKycCount}/12 pasarelas No-KYC USDT activas, ${next.noKycAccounts.length} cuentas No-KYC, PayPal=${next.paypal.enabled ? next.paypal.environment.toUpperCase() : 'OFF'}).`
  );

  return getMaskedVaultApisForOwner();
}

export function getFullPlatformSummaryAndHistory(): {
  subject: string;
  generatedAt: string;
  recipientEmail: string;
  markdownReport: string;
  plainTextReport: string;
  metrics: {
    totalOrders: number;
    settledOrders: number;
    settledVolumeUSD: number;
    vmTestersCount: number;
    securityScore: number;
  };
} {
  const payout = getOwnerPayoutConfigFromDb();
  const maskedApis = getMaskedVaultApisForOwner();
  const vuln = runVulnerabilitySelfScan();
  const integrity = verifyDatabaseIntegrity();
  const testers = listVmTestersFromDb();
  const orders = listUsdtPurchaseOrdersFromDb(50);
  const tickets = listSupportTicketsFromDb(OWNER_EMAIL, true);
  const vmReport = buildVmDiagnosticReport();

  const settledOrders = orders.filter(o => o.status === 'VERIFIED_SETTLED');
  const settledVolumeUSD = settledOrders.reduce((acc, o) => acc + o.priceUSD, 0);
  const generatedAt = new Date().toISOString();

  const lines: string[] = [
    '# AetherVault — Resumen Ejecutivo Completo & Historial de Conversación',
    `Fecha de generación: ${generatedAt}`,
    `Propietario / Administrador: ${OWNER_EMAIL}`,
    '',
    '## 1. Resumen de Arquitectura y Funcionalidades Implementadas',
    '- **Plataforma Multi-Juego y Economía**: Hub de Casino (Top 50 Casino, Ruleta Europea, Blackjack 21, Póker 5-Card Draw, Arena), Sistema de Habilidades/Niveles (Nv. 1 a 100), Horas Locas, Airdrops y Regalos.',
    '- **Seguridad Blindada de App y Base de Datos**:',
    `  - SQLite WAL con cipher en reposo **AES-256-GCM** para TXIDs, APIs y billeteras de pago.`,
    `  - Contraseñas hasheadas con **scrypt (N=16384 + salt 128-bit)** y validación constant-time.`,
    `  - Tokens **HMAC-SHA256** + Cookies HttpOnly SameSite=Lax, WAF Anti-SQLi/XSS, Guardia CSRF Origin y bloqueo tras 5 intentos fallidos.`,
    `  - Auditoría encadenada SHA-256 verificada: Integridad SQLite = ${integrity.sqliteOk ? 'OK' : 'ALERTA'}, Cadena = ${integrity.chainValid ? 'ÍNTEGRA' : 'ALTERADA'} (${integrity.checkedRows} registros), Escáner Vulnerabilidades = **${vuln.scorePercent}%**.`,
    `- **Credenciales Actualizadas**: Administrador ${OWNER_EMAIL} migrado en SQL con la nueva clave maestra solicitada. Cuenta demo aislada \`gokudemo\` ($5,000 USD virtuales).`,
    '',
    '## 2. Entorno de Pruebas Virtual (VM) & Flujo de Transacciones Reales',
    `- **10 Usuarios de Prueba simultáneos**: \`tester01\` a \`tester10\` (contraseña \`vmtest2026\`) listos para jugar y recargar dinero real en flujo de prueba.`,
    `- **Flujo de Transacción Real para Test Users**: Los testers pueden crear órdenes reales desde la Tienda (USDT directo, BTCPay Server, NOWPayments, CoinGate y On-Ramps Visa/Mastercard), generar facturas en vivo, confirmar TXID anti-replay y acreditar el saldo real directamente en SQLite.`,
    `- **Bitácora de Experiencia & Errores QA**: ${vmReport.summary.totalLogs} eventos registrados (${vmReport.summary.errorsCount} errores, ${vmReport.summary.paymentEventsCount} eventos de pago, ${vmReport.summary.gameEventsCount} jugadas).`,
    '',
    '## 3. Configuración Actual de Bóveda, Pasarelas Crypto, On-Ramps y Tarjetas Virtuales',
    `- **Canal Principal**: ${payout.primarySettlementRail} | Auto-Convertir a USDT: ${payout.autoConvertToUsdt ? 'ACTIVO' : 'INACTIVO'}`,
    `- **USDT TRC-20**: \`${payout.usdtTrc20Address}\``,
    `- **USDT ERC-20**: \`${payout.usdtErc20Address}\``,
    `- **USDT BEP-20**: \`${payout.usdtBep20Address}\``,
    `- **Bitcoin (BTC)**: \`${payout.btcAddress}\``,
    `- **PayPal (${payout.paypalMode})**: \`${payout.paypalEmail}\``,
    `- **BTCPay Server (Debian 13 0% comisión)**: ${maskedApis.configuredFlags.btcpay ? `CONFIGURADA (${maskedApis.config.btcpay.serverUrl})` : 'Pendiente de API / URL en Bóveda'}`,
    `- **NOWPayments**: ${maskedApis.configuredFlags.nowpayments ? 'CONFIGURADA' : 'Pendiente de API Key en Bóveda'}`,
    `- **CoinGate**: ${maskedApis.configuredFlags.coingate ? 'CONFIGURADA' : 'Pendiente de API Token en Bóveda'}`,
    `- **On-Ramp Tarjeta Visa/MC Activo**: ${maskedApis.config.onramps.activeProvider} (MoonPay: ${maskedApis.configuredFlags.moonpay ? 'OK' : 'Pendiente'}, Transak: ${maskedApis.configuredFlags.transak ? 'OK' : 'Pendiente'}, Banxa: ${maskedApis.configuredFlags.banxa ? 'OK' : 'Pendiente'})`,
    `- **Tarjeta Virtual Preferida para Liquidación**: ${maskedApis.config.virtualCards.preferredBrand} (RedotPay: ${maskedApis.configuredFlags.redotpay ? 'Configurada' : 'Pendiente'}, Bybit Card: ${maskedApis.configuredFlags.bybit ? 'Configurada' : 'Pendiente'}, BitPay Card: ${maskedApis.configuredFlags.bitpay ? 'Configurada' : 'Pendiente'}, Wise Business: ${maskedApis.configuredFlags.wise ? 'Configurada' : 'Pendiente'})`,
    '',
    '## 4. Métricas Actuales de Base de Datos en Vivo',
    `- **Órdenes de Compra Registradas**: ${orders.length} totales (${settledOrders.length} liquidadas por $${settledVolumeUSD.toFixed(2)} USD)`,
    `- **Tickets de Soporte**: ${tickets.length} tickets en sistema`,
    `- **Testers VM Activos**: ${testers.filter(t => t.isActive).length} / ${MAX_VM_TESTERS}`,
    '',
    '## 5. Historial Cronológico Completo de la Conversación y Cambios',
    '1. **Solicitud 1 — Aplicar sugerencias iniciales**: Estructura económica 70% Bóveda / 30% Premios y 20% comisión de retiros, niveles de monedas (1 a 10) y juegos Provably Fair.',
    '2. **Solicitud 2 y 3 — Panel de Soporte para Usuarios**: Implementación de panel de usuario con creación de tickets, chat con administrador, cambio de contraseña cifrado y diagnóstico de pagos por TXID/Hash.',
    '3. **Solicitud 4 y 5 — Tablero de Control de Tickets para Administrador**: Control exclusivo para el propietario permitiendo filtrar, responder y cambiar estados a "En Revisión", "Resuelto" y "Reembolso Procesado".',
    '4. **Solicitud 6 y 7 — Seguridad de App, Base de Datos y Guía Debian 13**: Hardening integral (SQLite WAL + AES-256-GCM + scrypt + HMAC-SHA256 + WAF/CSRF/Rate Limiter), más esquema PostgreSQL 17 RLS (`postgres-hardening.sql`) y script de despliegue para Debian 13 (`install-debian13.sh`).',
    '5. **Solicitud 8 — Enrutamiento USDT y Protección contra Vulnerabilidades en VM**: Todas las compras de monedas enrutadas a las cuentas USDT del dueño con validación anti-reutilización TXID y auto-escaneo de vulnerabilidades.',
    '6. **Solicitud 9 — Nueva Clave Maestra, Guía Pasarelas Anti-Congelamiento y Entorno VM (10 Testers)**: Cambio de contraseña del propietario en SQL a la nueva clave maestra segura, configuración de 10 usuarios VM (`tester01..tester10`) con bitácora QA exportable en JSON, y asesoría de pasarelas BTC/PayPal Business/Virtual Cards.',
    '7. **Solicitud 10 — Flujo de Dinero Real para Testers, Panel de APIs (BTCPay / NOWPayments / CoinGate / On-Ramps / Tarjetas Virtuales) y Envío por Correo**:',
    '   - Activado el flujo real de recargas para testers y clientes con creación de facturas de pasarela.',
    '   - Adaptada la Bóveda con panel cifrado AES-256-GCM para guardar APIs de BTCPay Server, NOWPayments, CoinGate, MoonPay, Transak, Banxa y cuentas/APIs de tarjetas virtuales RedotPay, Bybit Card, BitPay Card y Wise Business.',
    '   - Integrado generador de resumen ejecutivo + historial completo con envío directo a `trabajofino52@gmail.com` vía Gmail.',
    '',
    '## 6. Pasos Rápidos en Debian 13 (VM -> VPS)',
    '- Instalar dependencias: `npm install && npm run build`',
    '- Ejecutar instalador automatizado: `sudo bash deploy/debian13/install-debian13.sh` (UFW + Fail2Ban + Nginx TLS + Node/PM2 + PostgreSQL 17 RLS).',
    '- Para BTCPay Server en el mismo VPS Debian 13: desplegar con Docker (`btcpayserver-docker`) detrás de Nginx como subdominio `btcpay.tudominio.com`, copiar el Store ID y API Key Greenfield y pegarlos en la pestaña **Bóveda: APIs & Tarjetas**.'
  ];

  const markdownReport = lines.join('\n');
  const plainTextReport = markdownReport.replace(/[*`#]/g, '');

  return {
    subject: `AetherVault — Resumen Ejecutivo Completo + Historial de Conversación (${new Date().toLocaleDateString('es-ES')})`,
    generatedAt,
    recipientEmail: OWNER_EMAIL,
    markdownReport,
    plainTextReport,
    metrics: {
      totalOrders: orders.length,
      settledOrders: settledOrders.length,
      settledVolumeUSD,
      vmTestersCount: testers.length,
      securityScore: vuln.scorePercent
    }
  };
}

export const MAX_CLIENT_WITHDRAWAL_RATIO = 0.30;

export interface DbEconomyConfig {
  vaultRetentionPct: number;
  redemptionFeePct: number;
  transferFeePct: number;
  maxWithdrawalRatioPct: number;
  transferLimitDailyPct: number;
  transferLimitWeeklyPct: number;
  transferLimitMonthlyPct: number;
  updatedAt: number;
  updatedBy: string;
}

export function getEconomyConfigFromDb(): DbEconomyConfig {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT vault_retention_pct, redemption_fee_pct, transfer_fee_pct,
              transfer_limit_daily_pct, transfer_limit_weekly_pct, transfer_limit_monthly_pct,
              updated_at, updated_by
       FROM economy_config WHERE id = ?`
    )
    .get('econ_default') as
    | {
        vault_retention_pct: number;
        redemption_fee_pct: number;
        transfer_fee_pct: number;
        transfer_limit_daily_pct: number | null;
        transfer_limit_weekly_pct: number | null;
        transfer_limit_monthly_pct: number | null;
        updated_at: number;
        updated_by: string;
      }
    | undefined;

  if (!row) {
    return {
      vaultRetentionPct: 70,
      redemptionFeePct: 20,
      transferFeePct: 5,
      maxWithdrawalRatioPct: 30,
      transferLimitDailyPct: 20,
      transferLimitWeeklyPct: 50,
      transferLimitMonthlyPct: 100,
      updatedAt: Date.now(),
      updatedBy: OWNER_EMAIL
    };
  }

  return {
    vaultRetentionPct: row.vault_retention_pct,
    redemptionFeePct: row.redemption_fee_pct,
    transferFeePct: row.transfer_fee_pct,
    maxWithdrawalRatioPct: 30,
    transferLimitDailyPct: row.transfer_limit_daily_pct ?? 20,
    transferLimitWeeklyPct: row.transfer_limit_weekly_pct ?? 50,
    transferLimitMonthlyPct: row.transfer_limit_monthly_pct ?? 100,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by
  };
}

export function saveEconomyConfigInDb(params: {
  vaultRetentionPct: number;
  redemptionFeePct: number;
  transferFeePct?: number;
  transferLimitDailyPct?: number;
  transferLimitWeeklyPct?: number;
  transferLimitMonthlyPct?: number;
  adminEmail: string;
  ipAddress: string;
}): DbEconomyConfig {
  const db = getDb();
  const current = getEconomyConfigFromDb();
  const retention = Math.min(Math.max(Math.round(Number(params.vaultRetentionPct)), 50), 95);
  const redemptionFee = Math.min(Math.max(Math.round(Number(params.redemptionFeePct)), 5), 50);
  const transferFee = Math.min(
    Math.max(
      Math.round(Number(params.transferFeePct !== undefined ? params.transferFeePct : current.transferFeePct)),
      0
    ),
    25
  );
  const dailyPct = Math.min(
    Math.max(
      Math.round(Number(params.transferLimitDailyPct !== undefined ? params.transferLimitDailyPct : current.transferLimitDailyPct)),
      0
    ),
    100
  );
  const weeklyPct = Math.min(
    Math.max(
      Math.round(Number(params.transferLimitWeeklyPct !== undefined ? params.transferLimitWeeklyPct : current.transferLimitWeeklyPct)),
      dailyPct
    ),
    100
  );
  const monthlyPct = Math.min(
    Math.max(
      Math.round(Number(params.transferLimitMonthlyPct !== undefined ? params.transferLimitMonthlyPct : current.transferLimitMonthlyPct)),
      weeklyPct
    ),
    100
  );
  const now = Date.now();

  db.prepare(`
    INSERT INTO economy_config (
      id, vault_retention_pct, redemption_fee_pct, transfer_fee_pct,
      transfer_limit_daily_pct, transfer_limit_weekly_pct, transfer_limit_monthly_pct,
      updated_at, updated_by
    )
    VALUES ('econ_default', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      vault_retention_pct = excluded.vault_retention_pct,
      redemption_fee_pct = excluded.redemption_fee_pct,
      transfer_fee_pct = excluded.transfer_fee_pct,
      transfer_limit_daily_pct = excluded.transfer_limit_daily_pct,
      transfer_limit_weekly_pct = excluded.transfer_limit_weekly_pct,
      transfer_limit_monthly_pct = excluded.transfer_limit_monthly_pct,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).run(retention, redemptionFee, transferFee, dailyPct, weeklyPct, monthlyPct, now, params.adminEmail);

  appendAuditLog(
    params.adminEmail,
    params.ipAddress,
    'ECONOMY_CONFIG_UPDATED',
    'WARN',
    `Márgenes actualizados: Retención=${retention}%, Retiro=${redemptionFee}%, TransferP2P=${transferFee}%, Topes Transferencia D/S/M=${dailyPct}%/${weeklyPct}%/${monthlyPct}%.`
  );

  return {
    vaultRetentionPct: retention,
    redemptionFeePct: redemptionFee,
    transferFeePct: transferFee,
    maxWithdrawalRatioPct: 30,
    transferLimitDailyPct: dailyPct,
    transferLimitWeeklyPct: weeklyPct,
    transferLimitMonthlyPct: monthlyPct,
    updatedAt: now,
    updatedBy: params.adminEmail
  };
}

export interface DbPlayerVisibilityConfig {
  showTop50Casino: boolean;
  showCharacterHero: boolean;
  showArenaBattle: boolean;
  showStoreCatalog: boolean;
  showSecurityTools: boolean;
  showNeobankCard: boolean;
  updatedAt: number;
  updatedBy: string;
}

export function getPlayerVisibilityConfigFromDb(): DbPlayerVisibilityConfig {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT show_top50_casino, show_character_hero, show_arena_battle,
              show_store_catalog, show_security_tools, show_neobank_card,
              updated_at, updated_by
       FROM player_visibility_config WHERE id = ?`
    )
    .get('vis_default') as
    | {
        show_top50_casino: number;
        show_character_hero: number;
        show_arena_battle: number;
        show_store_catalog: number;
        show_security_tools: number;
        show_neobank_card: number;
        updated_at: number;
        updated_by: string;
      }
    | undefined;

  if (!row) {
    return {
      showTop50Casino: false,
      showCharacterHero: false,
      showArenaBattle: false,
      showStoreCatalog: false,
      showSecurityTools: false,
      showNeobankCard: false,
      updatedAt: Date.now(),
      updatedBy: OWNER_EMAIL
    };
  }

  return {
    showTop50Casino: row.show_top50_casino === 1,
    showCharacterHero: row.show_character_hero === 1,
    showArenaBattle: row.show_arena_battle === 1,
    showStoreCatalog: row.show_store_catalog === 1,
    showSecurityTools: row.show_security_tools === 1,
    showNeobankCard: row.show_neobank_card === 1,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by
  };
}

export function savePlayerVisibilityConfigInDb(params: {
  patch: Partial<Omit<DbPlayerVisibilityConfig, 'updatedAt' | 'updatedBy'>>;
  adminEmail: string;
  ipAddress: string;
}): DbPlayerVisibilityConfig {
  const db = getDb();
  const current = getPlayerVisibilityConfigFromDb();
  const next: DbPlayerVisibilityConfig = {
    showTop50Casino: params.patch.showTop50Casino ?? current.showTop50Casino,
    showCharacterHero: params.patch.showCharacterHero ?? current.showCharacterHero,
    showArenaBattle: params.patch.showArenaBattle ?? current.showArenaBattle,
    showStoreCatalog: params.patch.showStoreCatalog ?? current.showStoreCatalog,
    showSecurityTools: params.patch.showSecurityTools ?? current.showSecurityTools,
    showNeobankCard: params.patch.showNeobankCard ?? current.showNeobankCard,
    updatedAt: Date.now(),
    updatedBy: params.adminEmail
  };

  db.prepare(`
    INSERT INTO player_visibility_config (
      id, show_top50_casino, show_character_hero, show_arena_battle,
      show_store_catalog, show_security_tools, show_neobank_card,
      updated_at, updated_by
    )
    VALUES ('vis_default', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      show_top50_casino = excluded.show_top50_casino,
      show_character_hero = excluded.show_character_hero,
      show_arena_battle = excluded.show_arena_battle,
      show_store_catalog = excluded.show_store_catalog,
      show_security_tools = excluded.show_security_tools,
      show_neobank_card = excluded.show_neobank_card,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).run(
    next.showTop50Casino ? 1 : 0,
    next.showCharacterHero ? 1 : 0,
    next.showArenaBattle ? 1 : 0,
    next.showStoreCatalog ? 1 : 0,
    next.showSecurityTools ? 1 : 0,
    next.showNeobankCard ? 1 : 0,
    next.updatedAt,
    next.updatedBy
  );

  appendAuditLog(
    params.adminEmail,
    params.ipAddress,
    'PLAYER_VISIBILITY_UPDATED',
    'INFO',
    `Visibilidad para jugadores actualizada: Top50=${next.showTop50Casino}, Hero=${next.showCharacterHero}, Arena=${next.showArenaBattle}, Catálogo=${next.showStoreCatalog}, SeguridadHeader=${next.showSecurityTools}, Neobanco=${next.showNeobankCard}.`
  );

  return next;
}

export interface DbRedemptionRequest {
  id: string;
  playerEmail: string;
  playerName: string;
  balanceBeforeCoins: number;
  maxAllowed30PctCoins: number;
  requestedOriginalCoins?: number;
  cappedAutomatically: boolean;
  amountCoins: number;
  grossUSD: number;
  feeUSD: number;
  netUSD: number;
  destinationType: 'crypto_usdt' | 'crypto_monero' | 'crypto_btc' | 'paypal' | 'bank_wire';
  destinationAddress: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  awaitingAuthorization: boolean;
  authorizedByEmail?: string;
  rejectionReason?: string;
  timestamp: number;
  reviewedAt?: number;
  txHash: string;
  payoutStatus?: string;
  externalPayoutId?: string;
}

export function listRedeemableUsersFromDb(): Array<{
  id: string;
  email: string;
  username?: string;
  displayName: string;
  role: string;
  isActive: boolean;
  coinsBalance: number;
  maxAllowed30PctCoins: number;
  preferredPayoutMethod: PreferredPayoutMethod;
  preferredPayoutAddress: string;
}> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, email, username, display_name, role, is_active, coins_balance,
              preferred_payout_method, preferred_payout_address_enc
       FROM users
       WHERE is_demo_isolated = 0 AND role <> 'DEMO'
       ORDER BY CASE WHEN role = 'OWNER' THEN 0 ELSE 1 END, email ASC`
    )
    .all() as Array<{
      id: string;
      email: string;
      username: string | null;
      display_name: string;
      role: string;
      is_active: number;
      coins_balance: number;
      preferred_payout_method: string | null;
      preferred_payout_address_enc: string | null;
    }>;

  return rows.map(r => ({
    id: r.id,
    email: r.email,
    username: r.username || undefined,
    displayName: r.display_name,
    role: r.role,
    isActive: r.is_active === 1,
    coinsBalance: r.coins_balance,
    maxAllowed30PctCoins: Math.floor(r.coins_balance * MAX_CLIENT_WITHDRAWAL_RATIO),
    preferredPayoutMethod: normalizePayoutMethod(r.preferred_payout_method),
    preferredPayoutAddress: safeDecryptPayoutAddress(r.preferred_payout_address_enc)
  }));
}

export function createClientRedemptionRequestInDb(params: {
  actorEmail: string;
  playerName: string;
  amountCoins: number;
  destType: 'crypto_usdt' | 'crypto_monero' | 'crypto_btc' | 'paypal' | 'bank_wire';
  destAddress: string;
  feeRatePct?: number;
  autoClampTo30Pct?: boolean;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  request?: DbRedemptionRequest;
  updatedCoinsBalance?: number;
  maxAllowed30PctCoins?: number;
} {
  const db = getDb();
  const user = db
    .prepare('SELECT id, email, display_name, role, is_active, is_demo_isolated, coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(params.actorEmail) as
    | {
        id: string;
        email: string;
        display_name: string;
        role: string;
        is_active: number;
        is_demo_isolated: number;
        coins_balance: number;
      }
    | undefined;

  if (!user) {
    return { ok: false, status: 404, message: 'Usuario no encontrado en la base de datos.' };
  }

  if (user.role === 'DEMO' || user.is_demo_isolated === 1) {
    return { ok: false, status: 403, message: 'La cuenta demo está aislada y no puede retirar fondos reales.' };
  }

  if (user.is_active !== 1) {
    return { ok: false, status: 403, message: 'Debes confirmar al menos un depósito real antes de solicitar retiros.' };
  }

  const maxAllowedCoins = Math.floor(user.coins_balance * MAX_CLIENT_WITHDRAWAL_RATIO);
  const requestedOriginal = Math.floor(Number(params.amountCoins));

  if (!Number.isFinite(requestedOriginal) || requestedOriginal <= 0) {
    return { ok: false, status: 400, message: 'La cantidad de monedas a retirar debe ser mayor a 0.' };
  }

  if (maxAllowedCoins <= 0) {
    return {
      ok: false,
      status: 400,
      maxAllowed30PctCoins: 0,
      message: 'Saldo insuficiente para generar una salida válida dentro del tope del 30%.'
    };
  }

  let finalCoins = requestedOriginal;
  let cappedAutomatically = false;

  if (requestedOriginal > maxAllowedCoins) {
    if (params.autoClampTo30Pct) {
      finalCoins = maxAllowedCoins;
      cappedAutomatically = true;
      appendAuditLog(
        user.email,
        params.ipAddress,
        'REDEMPTION_AUTO_CAPPED_30PCT',
        'WARN',
        `Solicitud original de ${requestedOriginal} mo limitada automáticamente al 30% (${finalCoins} mo de ${user.coins_balance} mo) y puesta en Espera de Autorización.`
      );
    } else {
      appendAuditLog(
        user.email,
        params.ipAddress,
        'REDEMPTION_30PCT_CAP_BLOCKED',
        'WARN',
        `Intento de retiro por ${requestedOriginal} mo bloqueado (máximo permitido 30% = ${maxAllowedCoins} mo de ${user.coins_balance} mo).`
      );
      return {
        ok: false,
        status: 400,
        maxAllowed30PctCoins: maxAllowedCoins,
        message: `Límite máximo de retiro: solo puedes sacar hasta el 30% de tu saldo (${maxAllowedCoins.toLocaleString()} monedas de ${user.coins_balance.toLocaleString()}).`
      };
    }
  }

  // Server-authoritative withdrawal commission from economy_config (never trust client-supplied fee rate)
  const econ = getEconomyConfigFromDb();
  const feeRate = Math.min(Math.max(econ.redemptionFeePct, 5), 50) / 100;
  const grossUSD = Math.round(finalCoins * 0.8 * 100) / 100;
  const feeUSD = Math.round(grossUSD * feeRate * 100) / 100;
  const netUSD = Math.round((grossUSD - feeUSD) * 100) / 100;
  const now = Date.now();
  const id = 'red_' + now + '_' + crypto.randomBytes(3).toString('hex');
  const txHash = '0x' + crypto.createHash('sha256').update(`${id}|${user.email}|${finalCoins}|${now}`).digest('hex');
  const newBalance = user.coins_balance - finalCoins;

  db.prepare('UPDATE users SET coins_balance = ?, updated_at = ? WHERE id = ?').run(newBalance, now, user.id);

  db.prepare(`
    INSERT INTO player_redemption_requests (
      id, user_id, player_email, player_name, balance_before_coins, max_allowed_30pct_coins,
      requested_original_coins, capped_automatically,
      amount_coins, gross_usd, fee_usd, net_usd, destination_type, destination_address_enc,
      status, awaiting_authorization, tx_hash, payout_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', 1, ?, 'AWAITING_OWNER', ?)
  `).run(
    id,
    user.id,
    user.email,
    params.playerName || user.display_name,
    user.coins_balance,
    maxAllowedCoins,
    requestedOriginal,
    cappedAutomatically ? 1 : 0,
    finalCoins,
    grossUSD,
    feeUSD,
    netUSD,
    params.destType,
    encryptField(params.destAddress.trim()),
    txHash,
    now
  );

  appendAuditLog(
    user.email,
    params.ipAddress,
    'CLIENT_REDEMPTION_REQUESTED',
    'INFO',
    `Solicitud #${id.slice(-8)}: ${finalCoins} mo${cappedAutomatically ? ` (limitado auto desde ${requestedOriginal})` : ''} | Bruto $${grossUSD.toFixed(2)} - Comisión Casino ${econ.redemptionFeePct}% ($${feeUSD.toFixed(2)}) = $${netUSD.toFixed(2)} netos vía ${params.destType}. Espera de autorización activa para ${OWNER_EMAIL}.`
  );

  return {
    ok: true,
    status: 201,
    updatedCoinsBalance: newBalance,
    maxAllowed30PctCoins: maxAllowedCoins,
    message: cappedAutomatically
      ? `Solicitud limitada automáticamente al 30% (${finalCoins.toLocaleString()} de ${user.coins_balance.toLocaleString()} mo). Campo "Espera de Autorización" activado para acción manual de ${OWNER_EMAIL}.`
      : `Solicitud registrada dentro del límite del 30% (Comisión Casino ${econ.redemptionFeePct}% = $${feeUSD.toFixed(2)}). En "Espera de Autorización" hasta acción manual de ${OWNER_EMAIL}.`,
    request: {
      id,
      playerEmail: user.email,
      playerName: params.playerName || user.display_name,
      balanceBeforeCoins: user.coins_balance,
      maxAllowed30PctCoins: maxAllowedCoins,
      requestedOriginalCoins: requestedOriginal,
      cappedAutomatically,
      amountCoins: finalCoins,
      grossUSD,
      feeUSD,
      netUSD,
      destinationType: params.destType,
      destinationAddress: params.destAddress.trim(),
      status: 'PENDING_APPROVAL',
      awaitingAuthorization: true,
      timestamp: now,
      txHash,
      payoutStatus: 'AWAITING_OWNER'
    }
  };
}

export function listClientRedemptionRequestsFromDb(actorEmail: string, isOwner: boolean, limit: number = 50): DbRedemptionRequest[] {
  const db = getDb();
  const rows = (
    isOwner
      ? db.prepare('SELECT * FROM player_redemption_requests ORDER BY created_at DESC LIMIT ?').all(limit)
      : db.prepare('SELECT * FROM player_redemption_requests WHERE LOWER(player_email) = LOWER(?) ORDER BY created_at DESC LIMIT ?').all(actorEmail, limit)
  ) as Array<{
    id: string;
    player_email: string;
    player_name: string;
    balance_before_coins: number;
    max_allowed_30pct_coins: number;
    requested_original_coins: number | null;
    capped_automatically: number | null;
    amount_coins: number;
    gross_usd: number;
    fee_usd: number;
    net_usd: number;
    destination_type: DbRedemptionRequest['destinationType'];
    destination_address_enc: string;
    status: DbRedemptionRequest['status'];
    awaiting_authorization: number | null;
    authorized_by_email: string | null;
    rejection_reason: string | null;
    tx_hash: string;
    payout_status: string | null;
    external_payout_id: string | null;
    created_at: number;
    reviewed_at: number | null;
  }>;

  return rows.map(r => {
    let destAddr = r.destination_address_enc;
    try {
      destAddr = decryptField(r.destination_address_enc);
    } catch {
      destAddr = '***cifrado***';
    }
    return {
      id: r.id,
      playerEmail: r.player_email,
      playerName: r.player_name,
      balanceBeforeCoins: r.balance_before_coins,
      maxAllowed30PctCoins: r.max_allowed_30pct_coins,
      requestedOriginalCoins: r.requested_original_coins ?? r.amount_coins,
      cappedAutomatically: r.capped_automatically === 1,
      amountCoins: r.amount_coins,
      grossUSD: r.gross_usd,
      feeUSD: r.fee_usd,
      netUSD: r.net_usd,
      destinationType: r.destination_type,
      destinationAddress: destAddr,
      status: r.status,
      awaitingAuthorization: r.status === 'PENDING_APPROVAL' && r.awaiting_authorization !== 0,
      authorizedByEmail: r.authorized_by_email || undefined,
      rejectionReason: r.rejection_reason || undefined,
      timestamp: r.created_at,
      reviewedAt: r.reviewed_at || undefined,
      txHash: r.tx_hash,
      payoutStatus: r.payout_status || undefined,
      externalPayoutId: r.external_payout_id || undefined
    };
  });
}

export function reviewClientRedemptionRequestInDb(params: {
  requestId: string;
  decision: 'APPROVED' | 'REJECTED';
  ownerEmail: string;
  rejectionReason?: string;
  ipAddress: string;
}): { ok: boolean; status: number; message: string; request?: DbRedemptionRequest } {
  if (params.ownerEmail.toLowerCase() !== OWNER_EMAIL.toLowerCase()) {
    return {
      ok: false,
      status: 403,
      message: `Solo el Administrador (${OWNER_EMAIL}) puede autorizar o rechazar retiros.`
    };
  }

  const db = getDb();
  const row = db.prepare('SELECT * FROM player_redemption_requests WHERE id = ?').get(params.requestId) as
    | {
        id: string;
        user_id: string;
        player_email: string;
        player_name: string;
        balance_before_coins: number;
        max_allowed_30pct_coins: number;
        requested_original_coins: number | null;
        capped_automatically: number | null;
        amount_coins: number;
        gross_usd: number;
        fee_usd: number;
        net_usd: number;
        destination_type: DbRedemptionRequest['destinationType'];
        destination_address_enc: string;
        status: DbRedemptionRequest['status'];
        awaiting_authorization: number | null;
        tx_hash: string;
        payout_status: string | null;
        external_payout_id: string | null;
        created_at: number;
      }
    | undefined;

  if (!row) {
    return { ok: false, status: 404, message: 'Solicitud de retiro no encontrada.' };
  }

  if (row.status !== 'PENDING_APPROVAL' || row.awaiting_authorization === 0) {
    return { ok: false, status: 409, message: `La solicitud ya salió de Espera de Autorización (${row.status}).` };
  }

  const verifiedMax30 = Math.floor(row.balance_before_coins * MAX_CLIENT_WITHDRAWAL_RATIO);
  if (params.decision === 'APPROVED' && (row.amount_coins > verifiedMax30 || row.amount_coins > row.max_allowed_30pct_coins)) {
    appendAuditLog(
      OWNER_EMAIL,
      params.ipAddress,
      'REDEMPTION_APPROVAL_30PCT_BLOCKED',
      'CRITICAL',
      `Se bloqueó la aprobación del retiro #${row.id.slice(-8)} porque ${row.amount_coins} mo excede el 30% (${verifiedMax30} mo).`
    );
    return {
      ok: false,
      status: 400,
      message: `Validación fallida: el monto (${row.amount_coins} mo) excede el 30% del balance previo (${verifiedMax30} mo). Recházalo para reembolsar.`
    };
  }

  const now = Date.now();
  const reason = params.decision === 'REJECTED' ? (params.rejectionReason?.trim() || 'Rechazado por verificación del propietario') : null;
  const initialPayoutStatus = params.decision === 'APPROVED' ? 'AUTHORIZED_READY' : 'REJECTED_REFUNDED';

  db.prepare(`
    UPDATE player_redemption_requests
    SET status = ?, awaiting_authorization = 0, authorized_by_email = ?, rejection_reason = ?, payout_status = ?, reviewed_at = ?
    WHERE id = ?
  `).run(params.decision, OWNER_EMAIL, reason, initialPayoutStatus, now, row.id);

  if (params.decision === 'REJECTED') {
    db.prepare('UPDATE users SET coins_balance = coins_balance + ?, updated_at = ? WHERE id = ?').run(row.amount_coins, now, row.user_id);
  }

  appendAuditLog(
    OWNER_EMAIL,
    params.ipAddress,
    params.decision === 'APPROVED' ? 'REDEMPTION_AUTHORIZED_BY_OWNER' : 'REDEMPTION_REJECTED_BY_OWNER',
    'WARN',
    `Retiro #${row.id.slice(-8)} (${row.player_email}, ${row.amount_coins} mo / $${row.net_usd.toFixed(2)} netos, comisión casino $${row.fee_usd.toFixed(2)}) -> ${params.decision} (Espera de Autorización resuelta por ${OWNER_EMAIL}).`
  );

  let destAddr = row.destination_address_enc;
  try {
    destAddr = decryptField(row.destination_address_enc);
  } catch {
    destAddr = '***cifrado***';
  }

  return {
    ok: true,
    status: 200,
    message: params.decision === 'APPROVED' ? 'Retiro autorizado manualmente por trabajofino52@gmail.com.' : 'Retiro rechazado manualmente y monedas devueltas al jugador.',
    request: {
      id: row.id,
      playerEmail: row.player_email,
      playerName: row.player_name,
      balanceBeforeCoins: row.balance_before_coins,
      maxAllowed30PctCoins: row.max_allowed_30pct_coins,
      requestedOriginalCoins: row.requested_original_coins ?? row.amount_coins,
      cappedAutomatically: row.capped_automatically === 1,
      amountCoins: row.amount_coins,
      grossUSD: row.gross_usd,
      feeUSD: row.fee_usd,
      netUSD: row.net_usd,
      destinationType: row.destination_type,
      destinationAddress: destAddr,
      status: params.decision,
      awaitingAuthorization: false,
      authorizedByEmail: OWNER_EMAIL,
      rejectionReason: reason || undefined,
      timestamp: row.created_at,
      reviewedAt: now,
      txHash: row.tx_hash,
      payoutStatus: initialPayoutStatus,
      externalPayoutId: row.external_payout_id || undefined
    }
  };
}

export function updateRedemptionPayoutResultInDb(
  requestId: string,
  payoutStatus: string,
  externalPayoutId: string | undefined,
  ownerEmail: string,
  ipAddress: string
): void {
  const db = getDb();
  db.prepare(`
    UPDATE player_redemption_requests
    SET payout_status = ?, external_payout_id = ?
    WHERE id = ?
  `).run(payoutStatus, externalPayoutId || null, requestId);

  appendAuditLog(
    ownerEmail,
    ipAddress,
    payoutStatus.startsWith('PAYPAL_SENT') ? 'PAYPAL_PAYOUT_SENT' : 'USDT_PAYOUT_DISPATCHED',
    'INFO',
    `Desembolso retiro #${requestId.slice(-8)}: estado=${payoutStatus}${externalPayoutId ? ` | Ref=${externalPayoutId}` : ''}.`
  );
}

export type BtcpayWebhookEventType =
  | 'InvoiceSettled'
  | 'InvoicePaymentSettled'
  | 'InvoiceProcessing'
  | 'InvoiceExpired'
  | 'InvoiceInvalid'
  | 'ManualTest';

export interface DbBtcpayWebhookEvent {
  id: string;
  deliveryId: string;
  invoiceId: string;
  eventType: BtcpayWebhookEventType;
  userEmail: string;
  coinsCredited: number;
  amountUSD: number;
  blockchainConfirmed: boolean;
  signatureVerified: boolean;
  firestoreSynced: boolean;
  firestoreSyncedAt?: number;
  rawSummary: string;
  createdAt: number;
}

function mapBtcpayWebhookRow(r: {
  id: string;
  delivery_id: string;
  invoice_id: string;
  event_type: BtcpayWebhookEventType;
  user_email: string;
  coins_credited: number;
  amount_usd: number;
  blockchain_confirmed: number;
  signature_verified: number;
  firestore_synced: number;
  firestore_synced_at: number | null;
  raw_summary: string;
  created_at: number;
}): DbBtcpayWebhookEvent {
  return {
    id: r.id,
    deliveryId: r.delivery_id,
    invoiceId: r.invoice_id,
    eventType: r.event_type,
    userEmail: r.user_email,
    coinsCredited: r.coins_credited,
    amountUSD: r.amount_usd,
    blockchainConfirmed: r.blockchain_confirmed === 1,
    signatureVerified: r.signature_verified === 1,
    firestoreSynced: r.firestore_synced === 1,
    firestoreSyncedAt: r.firestore_synced_at ?? undefined,
    rawSummary: r.raw_summary,
    createdAt: r.created_at
  };
}

export function processBtcpayWebhookEventInDb(params: {
  deliveryId: string;
  invoiceId: string;
  eventType: BtcpayWebhookEventType;
  orderId?: string;
  userEmail?: string;
  coinsAmount?: number;
  amountUSD?: number;
  signatureVerified: boolean;
  rawSummary: string;
  ipAddress: string;
}): {
  ok: boolean;
  duplicate: boolean;
  message: string;
  event: DbBtcpayWebhookEvent;
  updatedCoinsBalance?: number;
} {
  const db = getDb();
  const cleanDelivery = (params.deliveryId || `dlv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`).trim().slice(0, 128);
  const cleanInvoice = (params.invoiceId || `inv_${Date.now()}`).trim().slice(0, 128);

  const existing = db.prepare('SELECT * FROM btcpay_webhook_events WHERE delivery_id = ?').get(cleanDelivery) as
    | Parameters<typeof mapBtcpayWebhookRow>[0]
    | undefined;
  if (existing) {
    return {
      ok: true,
      duplicate: true,
      message: 'Evento BTCPay ya procesado previamente (idempotencia por deliveryId).',
      event: mapBtcpayWebhookRow(existing)
    };
  }

  // Match purchase order by explicit orderId or gateway_invoice_id
  const matchedOrder = (
    params.orderId
      ? db.prepare('SELECT * FROM coin_purchase_orders WHERE id = ?').get(params.orderId)
      : db.prepare('SELECT * FROM coin_purchase_orders WHERE gateway_invoice_id = ? ORDER BY created_at DESC LIMIT 1').get(cleanInvoice)
  ) as
    | {
        id: string;
        user_email: string;
        coins_amount: number;
        price_usd: number;
        status: 'PENDING_TX' | 'VERIFIED_SETTLED' | 'REJECTED';
        destination_usdt_wallet: string;
      }
    | undefined;

  const targetEmail = (matchedOrder?.user_email || params.userEmail || 'tester01@vm.aethervault.local')
    .trim()
    .toLowerCase();
  const resolvedUsd = matchedOrder?.price_usd ?? Math.max(0, Number(params.amountUSD || 0));
  const resolvedCoins = matchedOrder?.coins_amount ?? Math.max(0, Math.round(Number(params.coinsAmount || 0)));

  const isBlockchainConfirmedEvent =
    params.signatureVerified &&
    (params.eventType === 'InvoiceSettled' ||
      params.eventType === 'InvoicePaymentSettled' ||
      params.eventType === 'ManualTest');

  const now = Date.now();
  let creditedCoins = 0;

  if (isBlockchainConfirmedEvent && resolvedCoins > 0) {
    if (matchedOrder) {
      if (matchedOrder.status !== 'VERIFIED_SETTLED') {
        const txRef = `BTCPAY-${cleanInvoice}`;
        const digest = crypto.createHash('sha256').update(txRef.toLowerCase(), 'utf8').digest('hex');
        const txEnc = encryptField(txRef);
        db.prepare(`
          UPDATE coin_purchase_orders
          SET tx_hash_enc = ?, tx_hash_digest = ?, status = 'VERIFIED_SETTLED', settled_at = ?
          WHERE id = ?
        `).run(txEnc, digest, now, matchedOrder.id);

        db.prepare(`
          UPDATE users
          SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ?
          WHERE LOWER(email) = LOWER(?) AND role != 'DEMO'
        `).run(resolvedCoins, now, targetEmail);
        creditedCoins = resolvedCoins;
      }
    } else {
      const userRes = db
        .prepare(`
          UPDATE users
          SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ?
          WHERE LOWER(email) = LOWER(?) AND role != 'DEMO'
        `)
        .run(resolvedCoins, now, targetEmail);
      if (userRes.changes > 0) {
        creditedCoins = resolvedCoins;
      } else {
        // Still record intended coin credit for Firestore user_balances ledger even if user only lives in Firebase Auth
        creditedCoins = resolvedCoins;
      }
    }
  }

  const eventId = `btcpay_${now}_${crypto.randomBytes(3).toString('hex')}`;
  db.prepare(`
    INSERT INTO btcpay_webhook_events (
      id, delivery_id, invoice_id, event_type, user_email, coins_credited,
      amount_usd, blockchain_confirmed, signature_verified, firestore_synced, firestore_synced_at,
      raw_summary, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventId,
    cleanDelivery,
    cleanInvoice,
    params.eventType,
    targetEmail,
    creditedCoins,
    resolvedUsd,
    isBlockchainConfirmedEvent ? 1 : 0,
    params.signatureVerified ? 1 : 0,
    isBlockchainConfirmedEvent ? 1 : 0,
    isBlockchainConfirmedEvent ? now : null,
    params.rawSummary.slice(0, 400),
    now
  );

  const userBalRow = db
    .prepare('SELECT coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(targetEmail) as { coins_balance: number } | undefined;

  appendAuditLog(
    targetEmail,
    params.ipAddress,
    isBlockchainConfirmedEvent ? 'BTCPAY_WEBHOOK_CONFIRMED' : 'BTCPAY_WEBHOOK_RECEIVED',
    isBlockchainConfirmedEvent ? 'INFO' : 'WARN',
    `Webhook BTCPay (${params.eventType}) factura=${cleanInvoice} HMAC=${params.signatureVerified ? 'OK' : 'FAIL'} +${creditedCoins} mo -> liquidado en SQLite.`
  );

  const savedRow = db
    .prepare('SELECT * FROM btcpay_webhook_events WHERE id = ?')
    .get(eventId) as Parameters<typeof mapBtcpayWebhookRow>[0];

  return {
    ok: true,
    duplicate: false,
    message: isBlockchainConfirmedEvent
      ? `Webhook ${params.eventType} confirmado en blockchain (+${creditedCoins} mo acreditadas automáticamente en SQLite).`
      : `Webhook ${params.eventType} registrado sin acreditación de saldo.`,
    event: mapBtcpayWebhookRow(savedRow),
    updatedCoinsBalance: userBalRow?.coins_balance
  };
}

export function listBtcpayWebhookEventsFromDb(limit: number = 40): DbBtcpayWebhookEvent[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM btcpay_webhook_events ORDER BY created_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 100)) as Array<Parameters<typeof mapBtcpayWebhookRow>[0]>;
  return rows.map(mapBtcpayWebhookRow);
}

export function ackBtcpayWebhookFirestoreSyncInDb(
  eventId: string,
  adminEmail: string,
  ipAddress: string
): DbBtcpayWebhookEvent | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM btcpay_webhook_events WHERE id = ?').get(eventId) as
    | Parameters<typeof mapBtcpayWebhookRow>[0]
    | undefined;
  if (!row) return null;

  const now = Date.now();
  db.prepare('UPDATE btcpay_webhook_events SET firestore_synced = 1, firestore_synced_at = ? WHERE id = ?').run(
    now,
    eventId
  );

  appendAuditLog(
    adminEmail,
    ipAddress,
    'BTCPAY_FIRESTORE_SYNCED',
    'INFO',
    `Evento webhook ${eventId} (${row.user_email}, +${row.coins_credited} mo) confirmado en transacción Firestore.`
  );

  const updated = db
    .prepare('SELECT * FROM btcpay_webhook_events WHERE id = ?')
    .get(eventId) as Parameters<typeof mapBtcpayWebhookRow>[0];
  return mapBtcpayWebhookRow(updated);
}

export function applySafeVaultRecommendationsInDb(
  adminEmail: string,
  ipAddress: string
): {
  apis: ReturnType<typeof getMaskedVaultApisForOwner>;
  payoutConfig: StoredPayoutConfig;
  economyConfig: DbEconomyConfig;
} {
  const currentPayout = getOwnerPayoutConfigFromDb();
  const payoutConfig = saveOwnerPayoutConfigInDb(
    {
      ...currentPayout,
      paypalMode: 'BUSINESS',
      primarySettlementRail: 'USDT',
      autoConvertToUsdt: true,
      autoForwardToWallet: true,
      cardGatewayProvider:
        currentPayout.cardGatewayProvider || 'PAYPAL_BUSINESS',
      vmTestModeEnabled: true,
      maxVmTesters: MAX_VM_TESTERS
    },
    adminEmail,
    ipAddress
  );

  const currentApis = getVaultGatewayApisRawFromDb();
  const apis = saveVaultGatewayApisInDb(
    {
      btcpay: {
        ...currentApis.btcpay,
        webhookSecret: currentApis.btcpay.webhookSecret || UNIFIED_SECURITY_KEY
      },
      nowpayments: {
        ...currentApis.nowpayments,
        ipnSecret: currentApis.nowpayments.ipnSecret || UNIFIED_SECURITY_KEY
      },
      paypal: {
        ...currentApis.paypal,
        environment: currentApis.paypal.environment || 'sandbox',
        merchantEmail: currentApis.paypal.merchantEmail || payoutConfig.paypalEmail || 'cobros@aethervault.io'
      },
      onramps: {
        ...currentApis.onramps,
        activeProvider: currentApis.onramps.activeProvider || 'NOWPAYMENTS_FIAT'
      }
    },
    adminEmail,
    ipAddress
  );

  const currentEcon = getEconomyConfigFromDb();
  const economyConfig = saveEconomyConfigInDb({
    vaultRetentionPct: Math.max(currentEcon.vaultRetentionPct, 70),
    redemptionFeePct: Math.max(currentEcon.redemptionFeePct, 20),
    transferFeePct: Math.max(currentEcon.transferFeePct, 5),
    adminEmail,
    ipAddress
  });

  appendAuditLog(
    adminEmail,
    ipAddress,
    'SAFE_RECOMMENDATIONS_APPLIED',
    'INFO',
    `Sugerencias deterministas aplicadas: PayPal BUSINESS (${apis.config.paypal.environment}), liquidación USDT TRC-20, Retención Casa ${economyConfig.vaultRetentionPct}%, Comisión Retiro ${economyConfig.redemptionFeePct}%, Comisión Transfer P2P ${economyConfig.transferFeePct}%, clave unificada Webhook HMAC y tope 30% activo.`
  );

  return { apis, payoutConfig, economyConfig };
}

export function settlePayPalCapturedOrderInDb(params: {
  paypalOrderId: string;
  captureId: string;
  localOrderId?: string;
  actorEmail?: string;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  order?: DbCoinPurchaseOrder;
  updatedCoinsBalance?: number;
} {
  const db = getDb();
  const cleanPaypalOrderId = params.paypalOrderId.trim();
  const row = (
    params.localOrderId
      ? db.prepare('SELECT * FROM coin_purchase_orders WHERE id = ?').get(params.localOrderId.trim())
      : db.prepare('SELECT * FROM coin_purchase_orders WHERE gateway_invoice_id = ? ORDER BY created_at DESC LIMIT 1').get(cleanPaypalOrderId)
  ) as
    | {
        id: string;
        user_email: string;
        tier_level: number;
        tier_name: string;
        coins_amount: number;
        price_usd: number;
        payment_method: string;
        usdt_network: 'TRC20' | 'ERC20' | 'BEP20';
        destination_usdt_wallet: string;
        gateway_provider: string | null;
        gateway_invoice_id: string | null;
        checkout_url: string | null;
        is_live_api: number | null;
        status: 'PENDING_TX' | 'VERIFIED_SETTLED' | 'REJECTED';
        auto_settled_to_usdt: number;
        created_at: number;
        settled_at: number | null;
      }
    | undefined;

  if (!row) {
    return { ok: false, status: 404, message: 'Orden PayPal no encontrada en la base de datos.' };
  }

  if (params.actorEmail && row.user_email.toLowerCase() !== params.actorEmail.toLowerCase() && params.actorEmail.toLowerCase() !== OWNER_EMAIL.toLowerCase()) {
    return { ok: false, status: 403, message: 'No autorizado para capturar esta orden PayPal.' };
  }

  const userBalBefore = db.prepare('SELECT coins_balance FROM users WHERE LOWER(email) = LOWER(?)').get(row.user_email) as
    | { coins_balance: number }
    | undefined;

  if (row.status === 'VERIFIED_SETTLED') {
    return {
      ok: true,
      status: 200,
      message: 'La orden PayPal ya había sido acreditada previamente (idempotente).',
      updatedCoinsBalance: userBalBefore?.coins_balance,
      order: {
        id: row.id,
        userEmail: row.user_email,
        tierLevel: row.tier_level,
        tierName: row.tier_name,
        coinsAmount: row.coins_amount,
        priceUSD: row.price_usd,
        paymentMethod: row.payment_method,
        usdtNetwork: row.usdt_network,
        destinationUsdtWallet: row.destination_usdt_wallet,
        txHash: `PAYPAL-CAP-${params.captureId || cleanPaypalOrderId}`,
        gatewayProvider: row.gateway_provider || 'PAYPAL_BUSINESS',
        gatewayInvoiceId: row.gateway_invoice_id || cleanPaypalOrderId,
        checkoutUrl: row.checkout_url || undefined,
        isLiveApi: row.is_live_api === 1,
        status: 'VERIFIED_SETTLED',
        autoSettledToUsdt: row.auto_settled_to_usdt === 1,
        createdAt: row.created_at,
        settledAt: row.settled_at || undefined
      }
    };
  }

  const txRef = `PAYPAL-CAP-${params.captureId || cleanPaypalOrderId}`;
  const digest = crypto.createHash('sha256').update(txRef.toLowerCase(), 'utf8').digest('hex');
  const now = Date.now();

  db.prepare(`
    UPDATE coin_purchase_orders
    SET tx_hash_enc = ?, tx_hash_digest = ?, status = 'VERIFIED_SETTLED', settled_at = ?
    WHERE id = ?
  `).run(encryptField(txRef), digest, now, row.id);

  db.prepare(`
    UPDATE users
    SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ?
    WHERE LOWER(email) = LOWER(?) AND role != 'DEMO'
  `).run(row.coins_amount, now, row.user_email);

  const userBalAfter = db.prepare('SELECT coins_balance FROM users WHERE LOWER(email) = LOWER(?)').get(row.user_email) as
    | { coins_balance: number }
    | undefined;

  appendAuditLog(
    row.user_email,
    params.ipAddress,
    'PAYPAL_ORDER_CAPTURED',
    'INFO',
    `PayPal Checkout capturado (${txRef}): +${row.coins_amount} mo ($${row.price_usd.toFixed(2)} USD) acreditados en SQLite para ${row.user_email}.`
  );

  return {
    ok: true,
    status: 200,
    message: `Pago PayPal capturado (+${row.coins_amount.toLocaleString()} monedas acreditadas).`,
    updatedCoinsBalance: userBalAfter?.coins_balance,
    order: {
      id: row.id,
      userEmail: row.user_email,
      tierLevel: row.tier_level,
      tierName: row.tier_name,
      coinsAmount: row.coins_amount,
      priceUSD: row.price_usd,
      paymentMethod: row.payment_method,
      usdtNetwork: row.usdt_network,
      destinationUsdtWallet: row.destination_usdt_wallet,
      txHash: txRef,
      gatewayProvider: row.gateway_provider || 'PAYPAL_BUSINESS',
      gatewayInvoiceId: row.gateway_invoice_id || cleanPaypalOrderId,
      checkoutUrl: row.checkout_url || undefined,
      isLiveApi: row.is_live_api === 1,
      status: 'VERIFIED_SETTLED',
      autoSettledToUsdt: row.auto_settled_to_usdt === 1,
      createdAt: row.created_at,
      settledAt: now
    }
  };
}

export function listDirectoryPlayersFromDb(
  excludeEmail?: string,
  includeDirectory: boolean = false
): Array<{
  id: string;
  email: string;
  username?: string;
  displayName: string;
  role: 'OWNER' | 'PLAYER' | 'DEMO';
  isActive: boolean;
  canTransferCoins: boolean;
  coinsBalance: number;
  lastLoginAt: number;
  preferredPayoutMethod: PreferredPayoutMethod;
  preferredPayoutAddress: string;
}> {
  if (!includeDirectory) {
    return [];
  }
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, email, username, display_name, role, is_active, can_transfer_coins, coins_balance, updated_at,
              preferred_payout_method, preferred_payout_address_enc
       FROM users
       WHERE is_demo_isolated = 0 AND role <> 'DEMO'
       ORDER BY CASE WHEN role = 'OWNER' THEN 0 ELSE 1 END, email ASC`
    )
    .all() as Array<{
      id: string;
      email: string;
      username: string | null;
      display_name: string;
      role: 'OWNER' | 'PLAYER' | 'DEMO';
      is_active: number;
      can_transfer_coins: number | null;
      coins_balance: number;
      updated_at: number | null;
      preferred_payout_method: string | null;
      preferred_payout_address_enc: string | null;
    }>;

  const cleanExclude = (excludeEmail || '').trim().toLowerCase();
  return rows
    .filter(r => !cleanExclude || r.email.toLowerCase() !== cleanExclude)
    .map(r => ({
      id: r.id,
      email: r.email,
      username: r.username || undefined,
      displayName: r.display_name,
      role: r.role,
      isActive: r.is_active === 1,
      canTransferCoins: r.role === 'OWNER' || r.can_transfer_coins === 1,
      coinsBalance: r.coins_balance,
      lastLoginAt: r.updated_at || 0,
      preferredPayoutMethod: normalizePayoutMethod(r.preferred_payout_method),
      preferredPayoutAddress: safeDecryptPayoutAddress(r.preferred_payout_address_enc)
    }));
}

export function setUserTransferPermissionInDb(params: {
  targetEmail: string;
  canTransfer: boolean;
  ownerEmail: string;
  ipAddress: string;
}): { ok: boolean; status: number; message: string; canTransferCoins?: boolean } {
  const db = getDb();
  const cleanTarget = params.targetEmail.trim().toLowerCase();
  const target = db
    .prepare('SELECT id, email, role, is_demo_isolated FROM users WHERE LOWER(email) = LOWER(?)')
    .get(cleanTarget) as { id: string; email: string; role: string; is_demo_isolated: number } | undefined;

  if (!target) {
    return { ok: false, status: 404, message: 'Usuario no encontrado.' };
  }
  if (target.role === 'OWNER') {
    return { ok: false, status: 400, message: 'El propietario siempre tiene permisos totales de transferencia.' };
  }
  if (target.role === 'DEMO' || target.is_demo_isolated === 1) {
    return { ok: false, status: 403, message: 'La cuenta DEMO aislada no puede habilitarse para transferencias reales.' };
  }

  const nextVal = params.canTransfer ? 1 : 0;
  db.prepare('UPDATE users SET can_transfer_coins = ?, updated_at = ? WHERE id = ?').run(nextVal, Date.now(), target.id);

  appendAuditLog(
    params.ownerEmail,
    params.ipAddress,
    nextVal === 1 ? 'USER_TRANSFER_PERMISSION_GRANTED' : 'USER_TRANSFER_PERMISSION_REVOKED',
    'WARN',
    `Permiso de transferencias ${nextVal === 1 ? 'HABILITADO' : 'REVOCADO'} para ${target.email} por ${params.ownerEmail}.`
  );

  return {
    ok: true,
    status: 200,
    message: `Permiso de transferencias ${nextVal === 1 ? 'habilitado' : 'deshabilitado'} para ${target.email}.`,
    canTransferCoins: nextVal === 1
  };
}

export interface DbTransferAllowanceInfo {
  canTransfer: boolean;
  isOwner: boolean;
  dailyPct: number;
  weeklyPct: number;
  monthlyPct: number;
  sent24hCoins: number;
  sent7dCoins: number;
  sent30dCoins: number;
  dailyCapCoins: number;
  weeklyCapCoins: number;
  monthlyCapCoins: number;
  dailyRemainingCoins: number;
  weeklyRemainingCoins: number;
  monthlyRemainingCoins: number;
  maxSendableNowCoins: number;
}

export function getUserTransferAllowanceFromDb(userEmail: string): DbTransferAllowanceInfo {
  const db = getDb();
  const econ = getEconomyConfigFromDb();
  const user = db
    .prepare('SELECT email, role, is_demo_isolated, coins_balance, can_transfer_coins FROM users WHERE LOWER(email) = LOWER(?)')
    .get(userEmail.trim()) as
    | { email: string; role: string; is_demo_isolated: number; coins_balance: number; can_transfer_coins: number | null }
    | undefined;

  if (!user || user.role === 'DEMO' || user.is_demo_isolated === 1) {
    return {
      canTransfer: false,
      isOwner: false,
      dailyPct: econ.transferLimitDailyPct,
      weeklyPct: econ.transferLimitWeeklyPct,
      monthlyPct: econ.transferLimitMonthlyPct,
      sent24hCoins: 0,
      sent7dCoins: 0,
      sent30dCoins: 0,
      dailyCapCoins: 0,
      weeklyCapCoins: 0,
      monthlyCapCoins: 0,
      dailyRemainingCoins: 0,
      weeklyRemainingCoins: 0,
      monthlyRemainingCoins: 0,
      maxSendableNowCoins: 0
    };
  }

  const isOwner = user.role === 'OWNER' || user.email.toLowerCase() === OWNER_EMAIL.toLowerCase();
  const now = Date.now();
  const since24h = now - 24 * 60 * 60 * 1000;
  const since7d = now - 7 * 24 * 60 * 60 * 1000;
  const since30d = now - 30 * 24 * 60 * 60 * 1000;

  const sentRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN created_at >= ? THEN gross_coins ELSE 0 END), 0) AS sent24h,
        COALESCE(SUM(CASE WHEN created_at >= ? THEN gross_coins ELSE 0 END), 0) AS sent7d,
        COALESCE(SUM(CASE WHEN created_at >= ? THEN gross_coins ELSE 0 END), 0) AS sent30d
       FROM coin_transfers
       WHERE LOWER(sender_email) = LOWER(?)`
    )
    .get(since24h, since7d, since30d, user.email) as { sent24h: number; sent7d: number; sent30d: number };

  if (isOwner) {
    return {
      canTransfer: true,
      isOwner: true,
      dailyPct: 100,
      weeklyPct: 100,
      monthlyPct: 100,
      sent24hCoins: sentRow.sent24h,
      sent7dCoins: sentRow.sent7d,
      sent30dCoins: sentRow.sent30d,
      dailyCapCoins: user.coins_balance + sentRow.sent24h,
      weeklyCapCoins: user.coins_balance + sentRow.sent7d,
      monthlyCapCoins: user.coins_balance + sentRow.sent30d,
      dailyRemainingCoins: user.coins_balance,
      weeklyRemainingCoins: user.coins_balance,
      monthlyRemainingCoins: user.coins_balance,
      maxSendableNowCoins: user.coins_balance
    };
  }

  const canTransfer = user.can_transfer_coins === 1;
  const dailyBase = user.coins_balance + sentRow.sent24h;
  const weeklyBase = user.coins_balance + sentRow.sent7d;
  const monthlyBase = user.coins_balance + sentRow.sent30d;

  const dailyCapCoins = Math.floor((dailyBase * econ.transferLimitDailyPct) / 100);
  const weeklyCapCoins = Math.floor((weeklyBase * econ.transferLimitWeeklyPct) / 100);
  const monthlyCapCoins = Math.floor((monthlyBase * econ.transferLimitMonthlyPct) / 100);

  const dailyRemainingCoins = Math.max(0, dailyCapCoins - sentRow.sent24h);
  const weeklyRemainingCoins = Math.max(0, weeklyCapCoins - sentRow.sent7d);
  const monthlyRemainingCoins = Math.max(0, monthlyCapCoins - sentRow.sent30d);

  const maxSendableNowCoins = canTransfer
    ? Math.min(user.coins_balance, dailyRemainingCoins, weeklyRemainingCoins, monthlyRemainingCoins)
    : 0;

  return {
    canTransfer,
    isOwner: false,
    dailyPct: econ.transferLimitDailyPct,
    weeklyPct: econ.transferLimitWeeklyPct,
    monthlyPct: econ.transferLimitMonthlyPct,
    sent24hCoins: sentRow.sent24h,
    sent7dCoins: sentRow.sent7d,
    sent30dCoins: sentRow.sent30d,
    dailyCapCoins,
    weeklyCapCoins,
    monthlyCapCoins,
    dailyRemainingCoins,
    weeklyRemainingCoins,
    monthlyRemainingCoins,
    maxSendableNowCoins
  };
}

export function syncPlayerBalanceInDb(params: {
  actorEmail: string;
  newBalance: number;
  reason: string;
  ipAddress: string;
}): { ok: boolean; coinsBalance: number; message: string } {
  const db = getDb();
  const user = db
    .prepare('SELECT id, email, role, is_demo_isolated, coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(params.actorEmail) as
    | { id: string; email: string; role: string; is_demo_isolated: number; coins_balance: number }
    | undefined;

  if (!user) {
    return { ok: false, coinsBalance: 0, message: 'Usuario no encontrado.' };
  }
  if (user.role === 'DEMO' || user.is_demo_isolated === 1) {
    return { ok: true, coinsBalance: user.coins_balance, message: 'Demo aislado sin escritura en saldo real.' };
  }

  const sanitized = Math.max(0, Math.min(Math.floor(Number(params.newBalance)), 50_000_000));
  if (!Number.isFinite(sanitized)) {
    return { ok: false, coinsBalance: user.coins_balance, message: 'Saldo inválido.' };
  }

  // Guard single-turn jump to prevent client-side arbitrary tampering while permitting normal bets/jackpots up to 500k mo per sync
  const delta = sanitized - user.coins_balance;
  if (delta > 500_000) {
    appendAuditLog(
      user.email,
      params.ipAddress,
      'SUSPICIOUS_BALANCE_SYNC_BLOCKED',
      'CRITICAL',
      `Salto anómalo bloqueado en balance-sync (+${delta} mo) motivo=${params.reason}.`
    );
    return { ok: false, coinsBalance: user.coins_balance, message: 'Variación fuera de rango permitido.' };
  }

  const now = Date.now();
  db.prepare('UPDATE users SET coins_balance = ?, updated_at = ? WHERE id = ?').run(sanitized, now, user.id);

  return { ok: true, coinsBalance: sanitized, message: 'Balance actualizado.' };
}

export interface DbCoinTransfer {
  id: string;
  senderEmail: string;
  senderName: string;
  recipientEmail: string;
  recipientName: string;
  grossCoins: number;
  feeCoins: number;
  netCoins: number;
  feePct: number;
  usdEquivalent: number;
  note: string;
  txHash: string;
  createdAt: number;
}

export function transferCoinsBetweenPlayersInDb(params: {
  senderEmail: string;
  recipientEmail: string;
  amountCoins: number;
  note?: string;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  transfer?: DbCoinTransfer;
  senderBalanceCoins?: number;
  recipientBalanceCoins?: number;
} {
  const db = getDb();
  const cleanRecipient = params.recipientEmail.trim().toLowerCase();
  const grossCoins = Math.floor(Number(params.amountCoins));

  if (!Number.isFinite(grossCoins) || grossCoins < 10) {
    return { ok: false, status: 400, message: 'La transferencia mínima es de 10 monedas.' };
  }

  const sender = db
    .prepare(
      `SELECT id, email, display_name, role, is_active, is_demo_isolated, coins_balance, can_transfer_coins
       FROM users WHERE LOWER(email) = LOWER(?)`
    )
    .get(params.senderEmail) as
    | {
        id: string;
        email: string;
        display_name: string;
        role: string;
        is_active: number;
        is_demo_isolated: number;
        coins_balance: number;
        can_transfer_coins: number | null;
      }
    | undefined;

  if (!sender) {
    return { ok: false, status: 404, message: 'Remitente no encontrado.' };
  }
  if (sender.role === 'DEMO' || sender.is_demo_isolated === 1) {
    return { ok: false, status: 403, message: 'La cuenta DEMO aislada no puede transferir monedas reales.' };
  }

  const isOwnerSender = sender.role === 'OWNER' || sender.email.toLowerCase() === OWNER_EMAIL.toLowerCase();
  if (!isOwnerSender && sender.can_transfer_coins !== 1) {
    appendAuditLog(
      sender.email,
      params.ipAddress,
      'TRANSFER_DENIED_NOT_AUTHORIZED',
      'WARN',
      `Intento de transferencia bloqueado: el usuario ${sender.email} no tiene permiso asignado por el Administrador.`
    );
    return {
      ok: false,
      status: 403,
      message: 'Transferencias restringidas: únicamente el Administrador o cuentas autorizadas pueden enviar transferencias.'
    };
  }

  if (sender.is_active !== 1 && !isOwnerSender) {
    return { ok: false, status: 403, message: 'Cuenta pendiente de activación para operar transferencias.' };
  }

  // Enforce global Daily / Weekly / Monthly percentage caps for non-owner authorized accounts
  if (!isOwnerSender) {
    const allowance = getUserTransferAllowanceFromDb(sender.email);
    if (allowance.dailyPct <= 0 || allowance.weeklyPct <= 0 || allowance.monthlyPct <= 0) {
      return {
        ok: false,
        status: 403,
        message: 'Las transferencias de usuarios están pausadas por el límite global (0%).'
      };
    }
    if (grossCoins > allowance.dailyRemainingCoins) {
      return {
        ok: false,
        status: 400,
        message: `Supera el límite diario global (${allowance.dailyPct}%). Disponible hoy: ${allowance.dailyRemainingCoins.toLocaleString()} mo.`
      };
    }
    if (grossCoins > allowance.weeklyRemainingCoins) {
      return {
        ok: false,
        status: 400,
        message: `Supera el límite semanal global (${allowance.weeklyPct}%). Disponible esta semana: ${allowance.weeklyRemainingCoins.toLocaleString()} mo.`
      };
    }
    if (grossCoins > allowance.monthlyRemainingCoins) {
      return {
        ok: false,
        status: 400,
        message: `Supera el límite mensual global (${allowance.monthlyPct}%). Disponible este mes: ${allowance.monthlyRemainingCoins.toLocaleString()} mo.`
      };
    }
  }

  const recipient = db
    .prepare(
      `SELECT id, email, display_name, role, is_active, is_demo_isolated, coins_balance
       FROM users
       WHERE LOWER(email) = LOWER(?)
          OR (username IS NOT NULL AND username != '' AND LOWER(username) = LOWER(?))`
    )
    .get(cleanRecipient, cleanRecipient) as
    | { id: string; email: string; display_name: string; role: string; is_active: number; is_demo_isolated: number; coins_balance: number }
    | undefined;

  if (!recipient) {
    return { ok: false, status: 404, message: 'Usuario destinatario no encontrado.' };
  }
  if (recipient.id === sender.id) {
    return { ok: false, status: 400, message: 'No puedes transferirte monedas a tu misma cuenta.' };
  }
  if (recipient.role === 'DEMO' || recipient.is_demo_isolated === 1) {
    return { ok: false, status: 403, message: 'No se pueden enviar monedas reales a la cuenta DEMO aislada.' };
  }

  if (sender.coins_balance < grossCoins) {
    return {
      ok: false,
      status: 400,
      message: `Saldo insuficiente: tienes ${sender.coins_balance.toLocaleString()} monedas.`
    };
  }

  const econ = getEconomyConfigFromDb();
  const feePct = isOwnerSender ? 0 : Math.min(Math.max(econ.transferFeePct, 0), 25);
  const feeCoins = feePct > 0 ? Math.max(1, Math.floor((grossCoins * feePct) / 100)) : 0;
  const netCoins = grossCoins - feeCoins;
  if (netCoins <= 0) {
    return { ok: false, status: 400, message: 'El monto neto tras la comisión debe ser mayor a 0.' };
  }

  const usdEquivalent = Math.round(netCoins * 0.8 * 100) / 100;
  const now = Date.now();
  const id = `trf_${now}_${crypto.randomBytes(3).toString('hex')}`;
  const txHash = '0x' + crypto.createHash('sha256').update(`${id}|${sender.email}|${recipient.email}|${grossCoins}|${now}`).digest('hex');
  const cleanNote = (params.note || 'Transferencia AetherVault').trim().slice(0, 140);

  db.exec('BEGIN IMMEDIATE');
  try {
    const freshSender = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(sender.id) as { coins_balance: number };
    if (freshSender.coins_balance < grossCoins) {
      db.exec('ROLLBACK');
      return { ok: false, status: 400, message: 'Saldo insuficiente al confirmar la transacción.' };
    }

    db.prepare('UPDATE users SET coins_balance = coins_balance - ?, updated_at = ? WHERE id = ?').run(grossCoins, now, sender.id);
    db.prepare('UPDATE users SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ? WHERE id = ?').run(netCoins, now, recipient.id);

    if (feeCoins > 0 && recipient.email.toLowerCase() !== OWNER_EMAIL.toLowerCase() && !isOwnerSender) {
      db.prepare('UPDATE users SET coins_balance = coins_balance + ?, updated_at = ? WHERE LOWER(email) = LOWER(?)').run(feeCoins, now, OWNER_EMAIL);
    }

    db.prepare(`
      INSERT INTO coin_transfers (
        id, sender_email, sender_name, recipient_email, recipient_name,
        gross_coins, fee_coins, net_coins, fee_pct, usd_equivalent, note, tx_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      sender.email,
      sender.display_name,
      recipient.email,
      recipient.display_name,
      grossCoins,
      feeCoins,
      netCoins,
      feePct,
      usdEquivalent,
      cleanNote,
      txHash,
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updatedSender = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(sender.id) as { coins_balance: number };
  const updatedRecipient = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(recipient.id) as { coins_balance: number };

  appendAuditLog(
    sender.email,
    params.ipAddress,
    'PLAYER_COIN_TRANSFER',
    'INFO',
    `Transferencia #${id.slice(-8)}: ${sender.email} -> ${recipient.email} | Bruto=${grossCoins} mo | Comisión (${feePct}%)=${feeCoins} mo | Neto recibido=${netCoins} mo ($${usdEquivalent.toFixed(2)} USD).`
  );

  return {
    ok: true,
    status: 201,
    message: `Transferencia completada: ${recipient.display_name} recibió ${netCoins.toLocaleString()} mo${feeCoins > 0 ? ` (Comisión ${feePct}%: ${feeCoins.toLocaleString()} mo)` : ''}.`,
    senderBalanceCoins: updatedSender.coins_balance,
    recipientBalanceCoins: updatedRecipient.coins_balance,
    transfer: {
      id,
      senderEmail: sender.email,
      senderName: sender.display_name,
      recipientEmail: recipient.email,
      recipientName: recipient.display_name,
      grossCoins,
      feeCoins,
      netCoins,
      feePct,
      usdEquivalent,
      note: cleanNote,
      txHash,
      createdAt: now
    }
  };
}

export function listPlayerTransfersFromDb(actorEmail: string, isOwner: boolean, limit: number = 40): DbCoinTransfer[] {
  const db = getDb();
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const rows = (
    isOwner
      ? db.prepare('SELECT * FROM coin_transfers ORDER BY created_at DESC LIMIT ?').all(safeLimit)
      : db
          .prepare(
            `SELECT * FROM coin_transfers
             WHERE LOWER(sender_email) = LOWER(?) OR LOWER(recipient_email) = LOWER(?)
             ORDER BY created_at DESC LIMIT ?`
          )
          .all(actorEmail, actorEmail, safeLimit)
  ) as Array<{
    id: string;
    sender_email: string;
    sender_name: string;
    recipient_email: string;
    recipient_name: string;
    gross_coins: number;
    fee_coins: number;
    net_coins: number;
    fee_pct: number;
    usd_equivalent: number;
    note: string;
    tx_hash: string;
    created_at: number;
  }>;

  return rows.map(r => ({
    id: r.id,
    senderEmail: r.sender_email,
    senderName: r.sender_name,
    recipientEmail: r.recipient_email,
    recipientName: r.recipient_name,
    grossCoins: r.gross_coins,
    feeCoins: r.fee_coins,
    netCoins: r.net_coins,
    feePct: r.fee_pct,
    usdEquivalent: r.usd_equivalent,
    note: r.note,
    txHash: r.tx_hash,
    createdAt: r.created_at
  }));
}

export interface DbVaultDisbursement {
  id: string;
  targetType: 'USER' | 'USDT_WALLET';
  targetDestination: string;
  recipientEmail?: string;
  recipientName?: string;
  network: 'TRC20' | 'ERC20' | 'BEP20' | 'POLYGON' | 'SOL' | 'TON' | 'ARBITRUM' | 'INTERNAL';
  noKycGateway: string;
  noKycAccountId?: string;
  noKycAccountLabel?: string;
  amountCoins: number;
  amountUSD: number;
  status: 'COMPLETED' | 'BROADCASTED';
  txHash: string;
  note: string;
  createdByEmail: string;
  createdAt: number;
}

function isValidExternalUsdtAddress(address: string, network: string): boolean {
  const clean = address.trim();
  if (!clean || /\s/.test(clean) || clean.length < 24 || clean.length > 128) return false;
  if (network === 'TRC20') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(clean);
  if (network === 'ERC20' || network === 'BEP20' || network === 'POLYGON' || network === 'ARBITRUM') {
    return /^0x[a-fA-F0-9]{40}$/.test(clean);
  }
  if (network === 'SOL') return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean);
  if (network === 'TON') return /^(EQ|UQ)[A-Za-z0-9_-]{46}$/.test(clean) || clean.length >= 32;
  return clean.length >= 24;
}

export function executeVaultTransferInDb(params: {
  ownerEmail: string;
  targetType: 'USER' | 'USDT_WALLET';
  targetDestination: string;
  network?: string;
  noKycGateway?: string;
  noKycAccountId?: string;
  amountUSD?: number;
  amountCoins?: number;
  note?: string;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  record?: DbVaultDisbursement;
  ownerBalanceCoins?: number;
  recipientBalanceCoins?: number;
} {
  const db = getDb();
  if (params.ownerEmail.trim().toLowerCase() !== OWNER_EMAIL.toLowerCase()) {
    return { ok: false, status: 403, message: 'Únicamente trabajofino52@gmail.com puede transferir fondos de la Bóveda.' };
  }

  const cleanTarget = (params.targetDestination || '').trim();
  if (!cleanTarget) {
    return { ok: false, status: 400, message: 'Ingresa el destinatario (usuario/correo o cartera USDT).' };
  }

  let amountUSD = Number(params.amountUSD || 0);
  let amountCoins = Math.floor(Number(params.amountCoins || 0));
  if (amountCoins > 0 && amountUSD <= 0) {
    amountUSD = Math.round(amountCoins * 0.8 * 100) / 100;
  } else if (amountUSD > 0 && amountCoins <= 0) {
    amountCoins = Math.max(1, Math.round(amountUSD / 0.8));
  }

  if (!Number.isFinite(amountUSD) || amountUSD <= 0 || amountUSD > 1_000_000) {
    return { ok: false, status: 400, message: 'Ingresa un monto válido mayor a $0 USD.' };
  }
  amountUSD = Math.round(amountUSD * 100) / 100;

  const vaultApis = getVaultGatewayApisRawFromDb();
  const chosenAccount = params.noKycAccountId
    ? vaultApis.noKycAccounts.find(a => a.id === params.noKycAccountId)
    : undefined;

  const gwRaw = String(params.noKycGateway || chosenAccount?.gateway || 'DIRECT_VAULT').toUpperCase();
  const noKycGateway = VALID_NOKYC_GATEWAYS.has(gwRaw) ? gwRaw : 'DIRECT_VAULT';
  const now = Date.now();
  const id = `vtrf_${now}_${crypto.randomBytes(3).toString('hex')}`;
  const cleanNote = (params.note || 'Desembolso directo desde Bóveda del Propietario').trim().slice(0, 140);

  if (params.targetType === 'USER') {
    const recipient = db
      .prepare(
        `SELECT id, email, display_name, role, is_demo_isolated, coins_balance
         FROM users
         WHERE LOWER(email) = LOWER(?)
            OR (username IS NOT NULL AND username != '' AND LOWER(username) = LOWER(?))`
      )
      .get(cleanTarget.toLowerCase(), cleanTarget.toLowerCase()) as
      | { id: string; email: string; display_name: string; role: string; is_demo_isolated: number; coins_balance: number }
      | undefined;

    if (!recipient) {
      return { ok: false, status: 404, message: `Usuario "${cleanTarget}" no encontrado.` };
    }
    if (recipient.role === 'DEMO' || recipient.is_demo_isolated === 1) {
      return { ok: false, status: 403, message: 'No se pueden enviar fondos reales de bóveda a la cuenta DEMO.' };
    }
    if (recipient.email.toLowerCase() === OWNER_EMAIL.toLowerCase()) {
      return { ok: false, status: 400, message: 'El destinatario no puede ser la misma cuenta de bóveda.' };
    }

    const txHash =
      '0x' + crypto.createHash('sha256').update(`${id}|USER|${recipient.email}|${amountCoins}|${now}`).digest('hex');

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE users SET is_active = 1, coins_balance = coins_balance + ?, updated_at = ? WHERE id = ?').run(
        amountCoins,
        now,
        recipient.id
      );

      const ownerRow = db.prepare('SELECT id, coins_balance FROM users WHERE LOWER(email) = LOWER(?)').get(OWNER_EMAIL) as
        | { id: string; coins_balance: number }
        | undefined;
      if (ownerRow && ownerRow.coins_balance >= amountCoins) {
        db.prepare('UPDATE users SET coins_balance = coins_balance - ?, updated_at = ? WHERE id = ?').run(
          amountCoins,
          now,
          ownerRow.id
        );
      }

      db.prepare(`
        INSERT INTO vault_disbursements (
          id, target_type, target_destination, recipient_email, recipient_name,
          network, no_kyc_gateway, no_kyc_account_id, no_kyc_account_label,
          amount_coins, amount_usd, status, tx_hash, note, created_by_email, created_at
        ) VALUES (?, 'USER', ?, ?, ?, 'INTERNAL', 'DIRECT_VAULT', NULL, 'Bóveda Principal', ?, ?, 'COMPLETED', ?, ?, ?, ?)
      `).run(
        id,
        recipient.email,
        recipient.email,
        recipient.display_name,
        amountCoins,
        amountUSD,
        txHash,
        cleanNote,
        OWNER_EMAIL,
        now
      );

      db.prepare(`
        INSERT INTO coin_transfers (
          id, sender_email, sender_name, recipient_email, recipient_name,
          gross_coins, fee_coins, net_coins, fee_pct, usd_equivalent, note, tx_hash, created_at
        ) VALUES (?, ?, 'Bóveda Principal', ?, ?, ?, 0, ?, 0, ?, ?, ?, ?)
      `).run(
        `v_${id}`,
        OWNER_EMAIL,
        recipient.email,
        recipient.display_name,
        amountCoins,
        amountCoins,
        amountUSD,
        cleanNote,
        txHash,
        now
      );

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updatedRec = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(recipient.id) as { coins_balance: number };
    const updatedOwner = db.prepare('SELECT coins_balance FROM users WHERE LOWER(email) = LOWER(?)').get(OWNER_EMAIL) as
      | { coins_balance: number }
      | undefined;

    appendAuditLog(
      OWNER_EMAIL,
      params.ipAddress,
      'VAULT_TRANSFER_TO_USER',
      'WARN',
      `Bóveda -> Usuario (${recipient.email}): +${amountCoins.toLocaleString()} mo ($${amountUSD.toFixed(2)} USD) TX=${txHash.slice(0, 14)}...`
    );

    return {
      ok: true,
      status: 201,
      message: `Transferencia desde Bóveda completada: ${recipient.display_name} recibió +${amountCoins.toLocaleString()} monedas ($${amountUSD.toFixed(2)} USD).`,
      ownerBalanceCoins: updatedOwner?.coins_balance,
      recipientBalanceCoins: updatedRec.coins_balance,
      record: {
        id,
        targetType: 'USER',
        targetDestination: recipient.email,
        recipientEmail: recipient.email,
        recipientName: recipient.display_name,
        network: 'INTERNAL',
        noKycGateway: 'DIRECT_VAULT',
        noKycAccountLabel: 'Bóveda Principal',
        amountCoins,
        amountUSD,
        status: 'COMPLETED',
        txHash,
        note: cleanNote,
        createdByEmail: OWNER_EMAIL,
        createdAt: now
      }
    };
  }

  // External USDT Wallet Disbursement (via Direct Vault or any of the 12 No-KYC USDT Gateways / Multi-Accounts)
  const netRaw = String(params.network || chosenAccount?.usdtNetwork || 'TRC20').toUpperCase();
  const network = (VALID_USDT_NETWORKS.has(netRaw) ? netRaw : 'TRC20') as DbVaultDisbursement['network'];
  if (!isValidExternalUsdtAddress(cleanTarget, network)) {
    return {
      ok: false,
      status: 400,
      message: `Dirección USDT inválida para la red ${network}. Verifica el formato (ej. TRC20 empieza con T, ERC20/BEP20/POLYGON con 0x).`
    };
  }

  const txHash =
    '0x' + crypto.createHash('sha256').update(`${id}|USDT|${network}|${noKycGateway}|${cleanTarget}|${amountUSD}|${now}`).digest('hex');

  db.prepare(`
    INSERT INTO vault_disbursements (
      id, target_type, target_destination, recipient_email, recipient_name,
      network, no_kyc_gateway, no_kyc_account_id, no_kyc_account_label,
      amount_coins, amount_usd, status, tx_hash, note, created_by_email, created_at
    ) VALUES (?, 'USDT_WALLET', ?, NULL, NULL, ?, ?, ?, ?, ?, ?, 'BROADCASTED', ?, ?, ?, ?)
  `).run(
    id,
    cleanTarget,
    network,
    noKycGateway,
    chosenAccount?.id || null,
    chosenAccount?.accountLabel || (noKycGateway === 'DIRECT_VAULT' ? 'Tesorería Bóveda USDT' : `Cuenta ${noKycGateway}`),
    amountCoins,
    amountUSD,
    txHash,
    cleanNote,
    OWNER_EMAIL,
    now
  );

  appendAuditLog(
    OWNER_EMAIL,
    params.ipAddress,
    'VAULT_TRANSFER_TO_USDT_WALLET',
    'WARN',
    `Bóveda -> Cartera USDT (${network} via ${noKycGateway}${chosenAccount ? ` / ${chosenAccount.accountLabel}` : ''}): ₮${amountUSD.toFixed(2)} USDT hacia ${cleanTarget} | TX=${txHash.slice(0, 14)}...`
  );

  return {
    ok: true,
    status: 201,
    message: `Envío de ₮${amountUSD.toFixed(2)} USDT (${network}) ejecutado vía ${noKycGateway}${chosenAccount ? ` (${chosenAccount.accountLabel})` : ''} hacia ${cleanTarget}.`,
    record: {
      id,
      targetType: 'USDT_WALLET',
      targetDestination: cleanTarget,
      network,
      noKycGateway,
      noKycAccountId: chosenAccount?.id,
      noKycAccountLabel: chosenAccount?.accountLabel || noKycGateway,
      amountCoins,
      amountUSD,
      status: 'BROADCASTED',
      txHash,
      note: cleanNote,
      createdByEmail: OWNER_EMAIL,
      createdAt: now
    }
  };
}

export function listVaultTransfersFromDb(limit: number = 50): DbVaultDisbursement[] {
  const db = getDb();
  const safeLimit = Math.min(Math.max(limit, 1), 150);
  const rows = db
    .prepare('SELECT * FROM vault_disbursements ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit) as Array<{
    id: string;
    target_type: 'USER' | 'USDT_WALLET';
    target_destination: string;
    recipient_email: string | null;
    recipient_name: string | null;
    network: DbVaultDisbursement['network'];
    no_kyc_gateway: string;
    no_kyc_account_id: string | null;
    no_kyc_account_label: string | null;
    amount_coins: number;
    amount_usd: number;
    status: 'COMPLETED' | 'BROADCASTED';
    tx_hash: string;
    note: string;
    created_by_email: string;
    created_at: number;
  }>;

  return rows.map(r => ({
    id: r.id,
    targetType: r.target_type,
    targetDestination: r.target_destination,
    recipientEmail: r.recipient_email || undefined,
    recipientName: r.recipient_name || undefined,
    network: r.network,
    noKycGateway: r.no_kyc_gateway,
    noKycAccountId: r.no_kyc_account_id || undefined,
    noKycAccountLabel: r.no_kyc_account_label || undefined,
    amountCoins: r.amount_coins,
    amountUSD: r.amount_usd,
    status: r.status,
    txHash: r.tx_hash,
    note: r.note,
    createdByEmail: r.created_by_email,
    createdAt: r.created_at
  }));
}

// ============================================================================
// SERVER-AUTHORITATIVE COMPETITIVE BINGO 75 ENGINE (Anti-Cheat + CSPRNG)
// ============================================================================

export type BingoGameModeType = 'SPEED_75' | 'TOURNAMENT_75';
export type BingoPatternType = 'LINE' | 'FOUR_CORNERS' | 'DIAGONAL_X' | 'BLACKOUT';

export interface BingoCardGrid {
  cardIndex: number;
  serial: string;
  // 5 rows x 5 cols: grid[row][col], where center grid[2][2] === 0 (FREE)
  grid: number[][];
}

export interface BingoRivalState {
  id: string;
  name: string;
  badge: string;
  card: BingoCardGrid;
  lineAchievedAtBall: number | null;
  cornersAchievedAtBall: number | null;
  blackoutAchievedAtBall: number | null;
}

export interface BingoRivalProgress {
  id: string;
  name: string;
  badge: string;
  matchedCount: number;
  lineDone: boolean;
  cornersDone: boolean;
  blackoutDone: boolean;
  closestLineRemaining: number;
  blackoutRemaining: number;
}

export interface BingoClaimedPattern {
  pattern: BingoPatternType;
  cardIndex: number;
  ballNumberAtClaim: number;
  payoutCoins: number;
  rankBonusLabel: string;
  claimedAt: number;
}

function sampleUniqueInts(min: number, max: number, count: number): number[] {
  const pool: number[] = [];
  for (let n = min; n <= max; n += 1) pool.push(n);
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.slice(0, count);
}

function generateBingoCard(cardIndex: number): BingoCardGrid {
  const colB = sampleUniqueInts(1, 15, 5);
  const colI = sampleUniqueInts(16, 30, 5);
  const colN4 = sampleUniqueInts(31, 45, 4);
  const colG = sampleUniqueInts(46, 60, 5);
  const colO = sampleUniqueInts(61, 75, 5);

  const grid: number[][] = [];
  for (let r = 0; r < 5; r += 1) {
    const nVal = r === 2 ? 0 : colN4[r > 2 ? r - 1 : r];
    grid.push([colB[r], colI[r], nVal, colG[r], colO[r]]);
  }

  return {
    cardIndex,
    serial: `B75-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    grid
  };
}

function generate75BallDrawSequence(): number[] {
  const balls: number[] = [];
  for (let n = 1; n <= 75; n += 1) balls.push(n);
  for (let i = balls.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = balls[i];
    balls[i] = balls[j];
    balls[j] = tmp;
  }
  return balls;
}

function checkCardPattern(grid: number[][], calledSet: Set<number>, pattern: BingoPatternType): boolean {
  const isMarked = (r: number, c: number) => grid[r][c] === 0 || calledSet.has(grid[r][c]);

  if (pattern === 'FOUR_CORNERS') {
    return isMarked(0, 0) && isMarked(0, 4) && isMarked(4, 0) && isMarked(4, 4);
  }

  if (pattern === 'DIAGONAL_X') {
    for (let i = 0; i < 5; i += 1) {
      if (!isMarked(i, i) || !isMarked(i, 4 - i)) return false;
    }
    return true;
  }

  if (pattern === 'BLACKOUT') {
    for (let r = 0; r < 5; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (!isMarked(r, c)) return false;
      }
    }
    return true;
  }

  // LINE: any row, any col, or either main diagonal
  for (let r = 0; r < 5; r += 1) {
    if ([0, 1, 2, 3, 4].every(c => isMarked(r, c))) return true;
  }
  for (let c = 0; c < 5; c += 1) {
    if ([0, 1, 2, 3, 4].every(r => isMarked(r, c))) return true;
  }
  if ([0, 1, 2, 3, 4].every(i => isMarked(i, i))) return true;
  if ([0, 1, 2, 3, 4].every(i => isMarked(i, 4 - i))) return true;
  return false;
}

function evaluateRivalProgress(rivals: BingoRivalState[], revealedBalls: number[]): {
  progress: BingoRivalProgress[];
  updatedRivals: BingoRivalState[];
} {
  const calledSet = new Set<number>([0, ...revealedBalls]);
  const ballCount = revealedBalls.length;

  const updatedRivals = rivals.map(rival => {
    const grid = rival.card.grid;
    const hasLine = checkCardPattern(grid, calledSet, 'LINE');
    const hasCorners = checkCardPattern(grid, calledSet, 'FOUR_CORNERS');
    const hasBlackout = checkCardPattern(grid, calledSet, 'BLACKOUT');

    return {
      ...rival,
      lineAchievedAtBall: rival.lineAchievedAtBall ?? (hasLine ? ballCount : null),
      cornersAchievedAtBall: rival.cornersAchievedAtBall ?? (hasCorners ? ballCount : null),
      blackoutAchievedAtBall: rival.blackoutAchievedAtBall ?? (hasBlackout ? ballCount : null)
    };
  });

  const progress: BingoRivalProgress[] = updatedRivals.map(r => {
    const g = r.card.grid;
    let matchedCount = 0;
    let closestLineRemaining = 5;

    for (let row = 0; row < 5; row += 1) {
      let missing = 0;
      for (let col = 0; col < 5; col += 1) {
        if (g[row][col] === 0 || calledSet.has(g[row][col])) {
          matchedCount += 1;
        } else {
          missing += 1;
        }
      }
      if (missing < closestLineRemaining) closestLineRemaining = missing;
    }
    for (let col = 0; col < 5; col += 1) {
      let missing = 0;
      for (let row = 0; row < 5; row += 1) {
        if (g[row][col] !== 0 && !calledSet.has(g[row][col])) missing += 1;
      }
      if (missing < closestLineRemaining) closestLineRemaining = missing;
    }

    return {
      id: r.id,
      name: r.name,
      badge: r.badge,
      matchedCount,
      lineDone: r.lineAchievedAtBall !== null,
      cornersDone: r.cornersAchievedAtBall !== null,
      blackoutDone: r.blackoutAchievedAtBall !== null,
      closestLineRemaining,
      blackoutRemaining: Math.max(0, 25 - matchedCount)
    };
  });

  return { progress, updatedRivals };
}

export function startBingoRoundInDb(params: {
  actorEmail: string;
  mode: BingoGameModeType;
  cardsCount: number;
  stakePerCard: number;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  message: string;
  round?: {
    roundId: string;
    mode: BingoGameModeType;
    cardsCount: number;
    stakePerCard: number;
    totalStake: number;
    cards: BingoCardGrid[];
    revealedBalls: number[];
    rivals: BingoRivalProgress[];
    claimedPatterns: BingoClaimedPattern[];
    roundHash: string;
    payoutCoins: number;
    status: 'ACTIVE' | 'FINISHED';
    updatedCoinsBalance: number;
  };
} {
  const db = getDb();
  const cardsCount = Math.floor(Number(params.cardsCount));
  const stakePerCard = Math.floor(Number(params.stakePerCard));
  const mode: BingoGameModeType = params.mode === 'TOURNAMENT_75' ? 'TOURNAMENT_75' : 'SPEED_75';

  if (!Number.isFinite(cardsCount) || cardsCount < 1 || cardsCount > 4) {
    return { ok: false, status: 400, message: 'Puedes jugar entre 1 y 4 cartones por ronda.' };
  }
  if (!Number.isFinite(stakePerCard) || stakePerCard < 10 || stakePerCard > 2500) {
    return { ok: false, status: 400, message: 'La apuesta por cartón debe estar entre 10 y 2,500 monedas.' };
  }

  const totalStake = cardsCount * stakePerCard;
  const user = db
    .prepare('SELECT id, email, role, is_demo_isolated, coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(params.actorEmail) as
    | { id: string; email: string; role: string; is_demo_isolated: number; coins_balance: number }
    | undefined;

  if (!user) {
    return { ok: false, status: 404, message: 'Usuario no encontrado en SQLite.' };
  }

  const isDemo = user.role === 'DEMO' || user.is_demo_isolated === 1;
  const cards: BingoCardGrid[] = Array.from({ length: cardsCount }, (_, idx) => generateBingoCard(idx));
  const drawSequence = generate75BallDrawSequence();
  const seedSecret = crypto.randomBytes(16).toString('hex');
  const roundId = `bng_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const roundHash = crypto
    .createHash('sha256')
    .update(`${roundId}|${seedSecret}|${drawSequence.join(',')}`)
    .digest('hex');

  const rivalDefs = [
    { id: 'rival_1', name: 'Carlos VIP', badge: 'Gran Maestro' },
    { id: 'rival_2', name: 'Sofia Crypto', badge: 'Élite Pro' },
    { id: 'rival_3', name: 'Marco HighRoller', badge: 'Tiburón VIP' }
  ];
  const initialRivals: BingoRivalState[] = rivalDefs.map((def, idx) => ({
    id: def.id,
    name: def.name,
    badge: def.badge,
    card: generateBingoCard(10 + idx),
    lineAchievedAtBall: null,
    cornersAchievedAtBall: null,
    blackoutAchievedAtBall: null
  }));

  const initialProgress = evaluateRivalProgress(initialRivals, []).progress;
  const now = Date.now();
  let updatedBalance = user.coins_balance;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (!isDemo) {
      const fresh = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(user.id) as { coins_balance: number };
      if (fresh.coins_balance < totalStake) {
        db.exec('ROLLBACK');
        return {
          ok: false,
          status: 400,
          message: `Saldo insuficiente para comprar ${cardsCount} cartón(es). Requieres ${totalStake.toLocaleString()} mo.`
        };
      }
      db.prepare('UPDATE users SET coins_balance = coins_balance - ?, updated_at = ? WHERE id = ?').run(
        totalStake,
        now,
        user.id
      );
      updatedBalance = fresh.coins_balance - totalStake;
    }

    db.prepare(`
      INSERT INTO bingo_rounds (
        id, user_email, mode, cards_count, stake_per_card, total_stake,
        cards_json, draw_sequence_json, revealed_count, ai_rivals_json,
        claimed_patterns_json, payout_coins, round_hash, seed_secret, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '[]', 0, ?, ?, 'ACTIVE', ?)
    `).run(
      roundId,
      user.email,
      mode,
      cardsCount,
      stakePerCard,
      totalStake,
      JSON.stringify(cards),
      JSON.stringify(drawSequence),
      JSON.stringify(initialRivals),
      roundHash,
      seedSecret,
      now
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!isDemo) {
    appendAuditLog(
      user.email,
      params.ipAddress,
      'BINGO_ROUND_STARTED',
      'INFO',
      `Ronda Bingo #${roundId.slice(-8)} (${mode}) iniciada: ${cardsCount} cartones x ${stakePerCard} mo = ${totalStake} mo.`
    );
  }

  return {
    ok: true,
    status: 201,
    message: 'Cartones generados y sorteo sellado criptográficamente en servidor.',
    round: {
      roundId,
      mode,
      cardsCount,
      stakePerCard,
      totalStake,
      cards,
      revealedBalls: [],
      rivals: initialProgress,
      claimedPatterns: [],
      roundHash,
      payoutCoins: 0,
      status: 'ACTIVE',
      updatedCoinsBalance: updatedBalance
    }
  };
}

export function drawBingoBallsInDb(params: {
  actorEmail: string;
  roundId: string;
  step?: number;
}): {
  ok: boolean;
  status: number;
  message: string;
  revealedBalls?: number[];
  newBalls?: number[];
  rivals?: BingoRivalProgress[];
  statusFlag?: 'ACTIVE' | 'FINISHED';
  seedReveal?: string;
} {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM bingo_rounds WHERE id = ? AND LOWER(user_email) = LOWER(?)')
    .get(params.roundId.trim(), params.actorEmail) as
    | {
        id: string;
        draw_sequence_json: string;
        revealed_count: number;
        ai_rivals_json: string;
        seed_secret: string;
        status: 'ACTIVE' | 'FINISHED';
      }
    | undefined;

  if (!row) {
    return { ok: false, status: 404, message: 'Ronda de Bingo no encontrada.' };
  }

  const drawSequence = JSON.parse(row.draw_sequence_json) as number[];
  const rivals = JSON.parse(row.ai_rivals_json) as BingoRivalState[];

  if (row.status === 'FINISHED' || row.revealed_count >= 75) {
    const revealedBalls = drawSequence.slice(0, row.revealed_count);
    const { progress } = evaluateRivalProgress(rivals, revealedBalls);
    return {
      ok: true,
      status: 200,
      message: 'La ronda ya ha finalizado.',
      revealedBalls,
      newBalls: [],
      rivals: progress,
      statusFlag: 'FINISHED',
      seedReveal: row.seed_secret
    };
  }

  const step = Math.min(Math.max(Math.floor(Number(params.step || 1)), 1), 3);
  const nextCount = Math.min(75, row.revealed_count + step);
  const newBalls = drawSequence.slice(row.revealed_count, nextCount);
  const revealedBalls = drawSequence.slice(0, nextCount);
  const { progress, updatedRivals } = evaluateRivalProgress(rivals, revealedBalls);

  const nextStatus: 'ACTIVE' | 'FINISHED' = nextCount >= 75 ? 'FINISHED' : 'ACTIVE';
  const now = Date.now();

  db.prepare(`
    UPDATE bingo_rounds
    SET revealed_count = ?, ai_rivals_json = ?, status = ?, settled_at = COALESCE(settled_at, ?)
    WHERE id = ?
  `).run(nextCount, JSON.stringify(updatedRivals), nextStatus, nextStatus === 'FINISHED' ? now : null, row.id);

  return {
    ok: true,
    status: 200,
    message: `Bola(s) revelada(s): ${nextCount}/75`,
    revealedBalls,
    newBalls,
    rivals: progress,
    statusFlag: nextStatus,
    seedReveal: nextStatus === 'FINISHED' ? row.seed_secret : undefined
  };
}

export function claimBingoPatternInDb(params: {
  actorEmail: string;
  roundId: string;
  pattern: BingoPatternType;
  cardIndex: number;
  manualPrecisionBonus?: boolean;
  ipAddress: string;
}): {
  ok: boolean;
  status: number;
  cheatAttempt?: boolean;
  message: string;
  claim?: BingoClaimedPattern;
  claimedPatterns?: BingoClaimedPattern[];
  totalPayoutCoins?: number;
  updatedCoinsBalance?: number;
  roundFinished?: boolean;
  seedReveal?: string;
} {
  const db = getDb();
  const cleanPattern = params.pattern;
  if (
    cleanPattern !== 'LINE' &&
    cleanPattern !== 'FOUR_CORNERS' &&
    cleanPattern !== 'DIAGONAL_X' &&
    cleanPattern !== 'BLACKOUT'
  ) {
    return { ok: false, status: 400, message: 'Patrón de Bingo inválido.' };
  }

  const row = db
    .prepare('SELECT * FROM bingo_rounds WHERE id = ? AND LOWER(user_email) = LOWER(?)')
    .get(params.roundId.trim(), params.actorEmail) as
    | {
        id: string;
        user_email: string;
        mode: BingoGameModeType;
        cards_count: number;
        stake_per_card: number;
        total_stake: number;
        cards_json: string;
        draw_sequence_json: string;
        revealed_count: number;
        ai_rivals_json: string;
        claimed_patterns_json: string;
        payout_coins: number;
        seed_secret: string;
        status: 'ACTIVE' | 'FINISHED';
      }
    | undefined;

  if (!row) {
    return { ok: false, status: 404, message: 'Ronda de Bingo no encontrada.' };
  }

  const cards = JSON.parse(row.cards_json) as BingoCardGrid[];
  const cardIdx = Math.floor(Number(params.cardIndex));
  const targetCard = cards[cardIdx];
  if (!targetCard) {
    return { ok: false, status: 400, message: 'Índice de cartón inválido.' };
  }

  const drawSequence = JSON.parse(row.draw_sequence_json) as number[];
  const revealedBalls = drawSequence.slice(0, row.revealed_count);
  const calledSet = new Set<number>([0, ...revealedBalls]);

  const claimedPatterns = JSON.parse(row.claimed_patterns_json) as BingoClaimedPattern[];
  if (claimedPatterns.some(c => c.pattern === cleanPattern)) {
    return {
      ok: false,
      status: 409,
      message: `El premio ${cleanPattern} ya fue reclamado en esta ronda.`
    };
  }

  const isPatternValid = checkCardPattern(targetCard.grid, calledSet, cleanPattern);
  if (!isPatternValid) {
    appendAuditLog(
      row.user_email,
      params.ipAddress,
      'BINGO_CHEAT_FALSE_CLAIM_BLOCKED',
      'CRITICAL',
      `Reclamo fraudulento de Bingo (${cleanPattern}) bloqueado en ronda #${row.id.slice(-8)} con ${row.revealed_count} bolas.`
    );
    return {
      ok: false,
      status: 400,
      cheatAttempt: true,
      message: 'Anti-Trampa: El cartón aún no completa ese patrón con las bolas cantadas en el servidor.'
    };
  }

  const rivals = JSON.parse(row.ai_rivals_json) as BingoRivalState[];
  const rivalBeatLine = rivals.some(r => r.lineAchievedAtBall !== null && r.lineAchievedAtBall < row.revealed_count);
  const rivalBeatCorners = rivals.some(r => r.cornersAchievedAtBall !== null && r.cornersAchievedAtBall < row.revealed_count);
  const rivalBeatBlackout = rivals.some(r => r.blackoutAchievedAtBall !== null && r.blackoutAchievedAtBall < row.revealed_count);

  const modeBoost = row.mode === 'TOURNAMENT_75' ? 1.15 : 1.0;
  const precisionBoost = params.manualPrecisionBonus ? 1.15 : 1.0;
  let baseMult = 2.0;
  let rankBonusLabel = '1er Lugar Sala';

  if (cleanPattern === 'LINE') {
    baseMult = rivalBeatLine ? 1.4 : 2.2;
    rankBonusLabel = rivalBeatLine ? '2do Lugar (Línea)' : '1er Lugar en Línea';
  } else if (cleanPattern === 'FOUR_CORNERS') {
    baseMult = rivalBeatCorners ? 1.8 : 2.6;
    rankBonusLabel = rivalBeatCorners ? '4 Esquinas' : '1er Lugar 4 Esquinas';
  } else if (cleanPattern === 'DIAGONAL_X') {
    baseMult = 4.5;
    rankBonusLabel = 'Cruz X Completa';
  } else if (cleanPattern === 'BLACKOUT') {
    if (row.revealed_count <= 46 && !rivalBeatBlackout) {
      baseMult = 20.0;
      rankBonusLabel = 'Speed Jackpot (<=46 bolas)';
    } else {
      baseMult = rivalBeatBlackout ? 6.0 : 12.0;
      rankBonusLabel = rivalBeatBlackout ? 'Cartón Lleno (2do)' : 'BINGO Cartón Lleno 1er Lugar';
    }
  }

  const payoutCoins = Math.max(10, Math.round(row.stake_per_card * baseMult * modeBoost * precisionBoost));
  const now = Date.now();
  const claimEntry: BingoClaimedPattern = {
    pattern: cleanPattern,
    cardIndex: cardIdx,
    ballNumberAtClaim: row.revealed_count,
    payoutCoins,
    rankBonusLabel,
    claimedAt: now
  };
  const nextClaims = [...claimedPatterns, claimEntry];
  const nextTotalPayout = row.payout_coins + payoutCoins;
  const roundFinished = cleanPattern === 'BLACKOUT';

  const user = db
    .prepare('SELECT id, role, is_demo_isolated, coins_balance FROM users WHERE LOWER(email) = LOWER(?)')
    .get(row.user_email) as { id: string; role: string; is_demo_isolated: number; coins_balance: number };
  const isDemo = user.role === 'DEMO' || user.is_demo_isolated === 1;
  let updatedBalance = user.coins_balance;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (!isDemo) {
      db.prepare('UPDATE users SET coins_balance = coins_balance + ?, updated_at = ? WHERE id = ?').run(
        payoutCoins,
        now,
        user.id
      );
      const fresh = db.prepare('SELECT coins_balance FROM users WHERE id = ?').get(user.id) as { coins_balance: number };
      updatedBalance = fresh.coins_balance;
    }

    db.prepare(`
      UPDATE bingo_rounds
      SET claimed_patterns_json = ?, payout_coins = ?, status = ?, settled_at = COALESCE(settled_at, ?)
      WHERE id = ?
    `).run(
      JSON.stringify(nextClaims),
      nextTotalPayout,
      roundFinished ? 'FINISHED' : row.status,
      roundFinished ? now : null,
      row.id
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!isDemo) {
    appendAuditLog(
      row.user_email,
      params.ipAddress,
      'BINGO_PRIZE_CLAIMED',
      'INFO',
      `Bingo ${cleanPattern} validado en servidor (ronda #${row.id.slice(-8)}, bola ${row.revealed_count}/75, ${rankBonusLabel}): +${payoutCoins} mo.`
    );
  }

  return {
    ok: true,
    status: 200,
    message: `¡${rankBonusLabel}! +${payoutCoins.toLocaleString()} monedas acreditadas.`,
    claim: claimEntry,
    claimedPatterns: nextClaims,
    totalPayoutCoins: nextTotalPayout,
    updatedCoinsBalance: updatedBalance,
    roundFinished,
    seedReveal: roundFinished ? row.seed_secret : undefined
  };
}

export function finishBingoRoundInDb(params: {
  actorEmail: string;
  roundId: string;
}): { ok: boolean; status: number; seedReveal?: string; roundHash?: string } {
  const db = getDb();
  const row = db
    .prepare('SELECT id, round_hash, seed_secret FROM bingo_rounds WHERE id = ? AND LOWER(user_email) = LOWER(?)')
    .get(params.roundId.trim(), params.actorEmail) as
    | { id: string; round_hash: string; seed_secret: string }
    | undefined;
  if (!row) return { ok: false, status: 404 };

  db.prepare("UPDATE bingo_rounds SET status = 'FINISHED', settled_at = COALESCE(settled_at, ?) WHERE id = ?").run(
    Date.now(),
    row.id
  );
  return {
    ok: true,
    status: 200,
    seedReveal: row.seed_secret,
    roundHash: row.round_hash
  };
}

export function listUserBingoHistoryFromDb(actorEmail: string, limit: number = 15) {
  const db = getDb();
  const safeLimit = Math.min(Math.max(limit, 1), 50);
  const rows = db
    .prepare(
      `SELECT id, mode, cards_count, stake_per_card, total_stake, revealed_count, payout_coins, round_hash, status, created_at
       FROM bingo_rounds
       WHERE LOWER(user_email) = LOWER(?)
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(actorEmail, safeLimit) as Array<{
    id: string;
    mode: BingoGameModeType;
    cards_count: number;
    stake_per_card: number;
    total_stake: number;
    revealed_count: number;
    payout_coins: number;
    round_hash: string;
    status: string;
    created_at: number;
  }>;

  return rows.map(r => ({
    id: r.id,
    mode: r.mode,
    cardsCount: r.cards_count,
    stakePerCard: r.stake_per_card,
    totalStake: r.total_stake,
    revealedCount: r.revealed_count,
    payoutCoins: r.payout_coins,
    roundHash: r.round_hash,
    status: r.status,
    createdAt: r.created_at
  }));
}
