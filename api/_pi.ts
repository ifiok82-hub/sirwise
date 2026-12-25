import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getDatabase,
  saveDatabase,
  getProductsList,
  type DatabaseSchema,
  type PiPaymentRecord,
  type PiA2UPaymentRecord,
} from './_store.js';

export const PI_PLATFORM_API_BASE = 'https://api.minepi.com';

export const EXCLUDED_MAINNET_REVIEW_WALLET =
  'GALI2IMR53SA7J2JSSKLQJOECOLEWNSRKQQ3XZCY75RZL6INFZBJSPWS';

export const TESTNET_FOUR_CHECKLIST_WALLETS = [
  'GBR7O2QKRZLBBFHZHUUUL46J3CHBVMSOMVGYEHTURVUDGAXP3EJOUF5G',
  'GA4BF2UCNWRZZL4YZ6ZJKPGNGQFTPINZX6NRKC6CUSRGTTZR5XRNEFEB',
  'GDDKVBHBAGOGMNQVJPFG4DJMMLSN7ROL2JGWTY63Q3UWF2J45PIRXBXZ',
  'GA6Y5M76DH6V5CIBRCDF4TWYTS2UKWB4AXX2OW25L6JV6QTNAL2ZFMIG',
] as const;

export const TESTNET_FIVE_CHECKLIST_WALLETS = TESTNET_FOUR_CHECKLIST_WALLETS;

export interface PiPlatformPayment {
  identifier: string;
  user_uid: string;
  from_address?: string;
  to_address?: string;
  amount: number;
  memo?: string;
  metadata?: Record<string, any>;
  direction: 'user_to_app' | 'app_to_user' | string;
  network?: string;
  created_at?: string;
  status?: {
    developer_approved?: boolean;
    transaction_verified?: boolean;
    developer_completed?: boolean;
    cancelled?: boolean;
    user_cancelled?: boolean;
  };
  transaction?: {
    txid?: string;
    verified?: boolean;
    _link?: string;
  } | null;
}

export interface PiServiceDeps {
  fetchImpl?: typeof fetch;
  getDb?: () => DatabaseSchema;
  saveDb?: (db: DatabaseSchema) => void;
  getProducts?: typeof getProductsList;
  apiKey?: string;
  walletSeed?: string;
  submitBlockchainTx?: (params: {
    paymentId: string;
    toAddress: string;
    fromAddress?: string;
    amount: number;
    seed: string;
  }) => Promise<string>;
}

export interface PiActionResult {
  httpStatus: number;
  body: Record<string, any>;
}

function cleanKeyValue(raw?: string): string {
  return String(raw || '')
    .replace(/[\r\n]+/g, '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
}

function cleanIdentifier(raw?: string): string {
  return String(raw || '')
    .replace(/[\r\n\s]+/g, '')
    .trim();
}

export interface ApiKeyResolutionMeta {
  key: string;
  envVar: 'deps.apiKey' | 'PI_API_KEY' | 'PI_NETWORK_API_KEY' | 'none';
  keyLength: number;
  keyLast4: string;
  hasConflictingSecondary?: boolean;
  secondaryEnvVar?: 'PI_API_KEY' | 'PI_NETWORK_API_KEY';
  secondaryKeyLength?: number;
  secondaryKeyLast4?: string;
}

export function resolveApiKeyMeta(deps?: PiServiceDeps): ApiKeyResolutionMeta {
  if (deps && typeof deps.apiKey === 'string') {
    const cleaned = cleanKeyValue(deps.apiKey);
    return {
      key: cleaned,
      envVar: 'deps.apiKey',
      keyLength: cleaned.length,
      keyLast4: cleaned ? cleaned.slice(-4) : '',
    };
  }

  const primaryKey = cleanKeyValue(process.env.PI_API_KEY);
  const secondaryKey = cleanKeyValue(process.env.PI_NETWORK_API_KEY);
  const primaryValid = Boolean(primaryKey && !isMissingApiKey(primaryKey));
  const secondaryValid = Boolean(secondaryKey && !isMissingApiKey(secondaryKey));

  if (primaryValid) {
    const conflict = Boolean(secondaryValid && secondaryKey !== primaryKey);
    return {
      key: primaryKey,
      envVar: 'PI_API_KEY',
      keyLength: primaryKey.length,
      keyLast4: primaryKey.slice(-4),
      ...(conflict
        ? {
            hasConflictingSecondary: true,
            secondaryEnvVar: 'PI_NETWORK_API_KEY',
            secondaryKeyLength: secondaryKey.length,
            secondaryKeyLast4: secondaryKey.slice(-4),
          }
        : {}),
    };
  }

  if (secondaryValid) {
    return {
      key: secondaryKey,
      envVar: 'PI_NETWORK_API_KEY',
      keyLength: secondaryKey.length,
      keyLast4: secondaryKey.slice(-4),
    };
  }

  return {
    key: '',
    envVar: 'none',
    keyLength: 0,
    keyLast4: '',
  };
}

function resolveApiKey(deps?: PiServiceDeps): string {
  return resolveApiKeyMeta(deps).key;
}

export function isPiSandboxMode(): boolean {
  const raw = String(
    process.env.PI_SANDBOX ??
      process.env.NEXT_PUBLIC_PI_SANDBOX ??
      process.env.VITE_PI_SANDBOX ??
      process.env.PI_TESTNET_ENABLED ??
      'true'
  )
    .trim()
    .toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return true;
}

export function isTestnetSandboxStrictlyTrue(): boolean {
  const flags = [
    process.env.PI_SANDBOX,
    process.env.VITE_PI_SANDBOX,
    process.env.NEXT_PUBLIC_PI_SANDBOX,
  ].map((v) => String(v ?? '').trim().toLowerCase());
  if (flags.some((v) => v === 'false' || v === '0' || v === 'no')) {
    return false;
  }
  return flags.some((v) => v === 'true');
}

export function readValidationKeyText(): string {
  const envKey = String(process.env.VALIDATION_KEY || '').trim();
  if (envKey) return envKey;
  const candidates = [
    path.resolve(process.cwd(), 'public', 'validation-key.txt'),
    path.resolve('/var/task', 'public', 'validation-key.txt'),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf-8').trim();
        if (content) return content;
      }
    } catch {}
  }
  return '';
}

function isMissingApiKey(apiKey: string): boolean {
  const lower = apiKey.toLowerCase();
  return !apiKey || lower.includes('replace_me') || lower.startsWith('pi_api_key_') || lower.startsWith('your_server_only');
}

function nowTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function getSigningSecret(deps?: PiServiceDeps): string {
  const explicit = String(process.env.DOWNLOAD_TOKEN_SECRET || '').trim();
  if (explicit) return explicit;
  const apiKey = resolveApiKey(deps);
  if (apiKey) return apiKey;
  return 'sirwise-local-dev-download-hmac-key';
}

export function issueDownloadToken(
  payload: { productId: string; paymentId: string; txid: string; userUid: string },
  deps?: PiServiceDeps
): string {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const body = Buffer.from(
    JSON.stringify({
      productId: payload.productId,
      paymentId: payload.paymentId,
      txid: payload.txid,
      userUid: payload.userUid,
      exp,
    }),
    'utf-8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret(deps)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyDownloadToken(
  token: string,
  expectedProductId: string,
  deps?: PiServiceDeps
): { valid: boolean; paymentId?: string; txid?: string; userUid?: string } {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 2) return { valid: false };
  const [body, sig] = parts;
  if (!body || !sig) return { valid: false };

  const expectedSig = crypto.createHmac('sha256', getSigningSecret(deps)).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false };
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    if (!parsed || parsed.productId !== expectedProductId) return { valid: false };
    if (!parsed.exp || Number(parsed.exp) < Date.now()) return { valid: false };
    if (!parsed.paymentId || !parsed.txid) return { valid: false };
    return {
      valid: true,
      paymentId: String(parsed.paymentId),
      txid: String(parsed.txid),
      userUid: String(parsed.userUid || ''),
    };
  } catch {
    return { valid: false };
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function isAllowedSirwiseOrigin(origin?: string): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    return (
      host === 'sirwise.vercel.app' ||
      host === 'sirwise-testnet.vercel.app' ||
      host === 'sirwise5491.pinet.com' ||
      host === 'sirwisexa1186.pinet.com' ||
      host.endsWith('.pinet.com') ||
      host.endsWith('.minepi.com') ||
      host.endsWith('.piappengine.com') ||
      host.endsWith('.pi.app') ||
      host.endsWith('.pi-browser.app') ||
      host.endsWith('.pi.network') ||
      host === 'appstudio.pi.network' ||
      host === 'develop.pi.network' ||
      host.endsWith('.vercel.app') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

export function applyPiCors(req: { headers?: Record<string, any> }, res: { setHeader: (name: string, value: string | string[]) => any }) {
  const originHeader = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  if (originHeader && isAllowedSirwiseOrigin(originHeader)) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Max-Age', '86400');
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 9000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: init.signal || controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPiPayment(
  paymentId: string,
  apiKey: string,
  fetchImpl: typeof fetch
): Promise<{ ok: true; payment: PiPlatformPayment } | { ok: false; httpStatus: number; error: string }> {
  const cleanId = cleanIdentifier(paymentId);
  const cleanKey = cleanKeyValue(apiKey);
  const lookupUrl = `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(cleanId)}`;
  let res: Response;
  try {
    res = await fetchWithTimeout(fetchImpl, lookupUrl, {
      method: 'GET',
      headers: {
        Authorization: `Key ${cleanKey}`,
      },
    });
  } catch (err: any) {
    console.error('[SIRWISE][pi-lookup]', JSON.stringify({
      paymentId: cleanId,
      url: lookupUrl,
      status: 504,
      error: err?.message || 'network error',
    }));
    return {
      ok: false,
      httpStatus: 504,
      error: `Pi Platform payment lookup timed out or failed: ${err?.message || 'network error'}`,
    };
  }

  const rawBody = await res.text().catch(() => '');
  if (!res.ok) {
    console.error('[SIRWISE][pi-lookup]', JSON.stringify({
      paymentId: cleanId,
      url: lookupUrl,
      status: res.status,
      responseBody: rawBody.slice(0, 400),
    }));
    return {
      ok: false,
      httpStatus: res.status === 404 ? 404 : 502,
      error: `Pi Platform payment lookup failed (${res.status})${rawBody ? `: ${rawBody.slice(0, 160)}` : ''}`,
    };
  }

  let payment: PiPlatformPayment;
  try {
    payment = JSON.parse(rawBody) as PiPlatformPayment;
  } catch {
    console.error('[SIRWISE][pi-lookup]', JSON.stringify({
      paymentId: cleanId,
      url: lookupUrl,
      status: res.status,
      error: 'Invalid JSON response from Pi Platform',
      responseBody: rawBody.slice(0, 400),
    }));
    return { ok: false, httpStatus: 502, error: 'Invalid JSON response from Pi Platform' };
  }

  console.log('[SIRWISE][pi-lookup]', JSON.stringify({
    paymentId: cleanId,
    url: lookupUrl,
    status: res.status,
    responseBody: rawBody.slice(0, 400),
  }));

  if (!payment || payment.identifier !== cleanId) {
    return { ok: false, httpStatus: 400, error: 'Payment identifier mismatch from Pi Platform' };
  }

  return { ok: true, payment };
}

function validatePaymentAgainstCatalog(
  payment: PiPlatformPayment,
  products: ReturnType<typeof getProductsList>,
  productIdHint?: string
):
  | { ok: true; productId: string; productName: string; expectedAmount: number; isAdminTest: boolean }
  | { ok: false; httpStatus: number; error: string } {
  if (payment.direction !== 'user_to_app') {
    return { ok: false, httpStatus: 400, error: `Invalid payment direction: ${payment.direction}` };
  }

  if (!payment.user_uid || typeof payment.user_uid !== 'string') {
    return { ok: false, httpStatus: 400, error: 'Missing user_uid on Pi payment' };
  }

  const isAdminTest = Boolean(payment.metadata?.adminTest === true);
  if (isAdminTest) {
    if (Math.abs(Number(payment.amount) - 1) > 1e-6) {
      return { ok: false, httpStatus: 400, error: 'Admin diagnostic payment must equal exactly 1 Pi' };
    }
    return {
      ok: true,
      productId: 'admin-testnet-diagnostic',
      productName: 'Admin Pi Testnet Diagnostic',
      expectedAmount: 1,
      isAdminTest: true,
    };
  }

  const metaProductId = typeof payment.metadata?.productId === 'string' ? payment.metadata.productId : '';
  const resolvedProductId = metaProductId || productIdHint || '';
  if (!resolvedProductId) {
    return { ok: false, httpStatus: 400, error: 'Missing productId in Pi payment metadata' };
  }
  if (metaProductId && productIdHint && metaProductId !== productIdHint) {
    return { ok: false, httpStatus: 400, error: 'Payment metadata productId does not match requested product' };
  }

  const product = products.find((p) => p.id === resolvedProductId);
  if (!product) {
    return { ok: false, httpStatus: 400, error: `Unknown productId: ${resolvedProductId}` };
  }

  const expectedAmount = Number(product.pricePI);
  const actualAmount = Number(payment.amount);
  if (!Number.isFinite(actualAmount) || Math.abs(actualAmount - expectedAmount) > 1e-6) {
    return {
      ok: false,
      httpStatus: 400,
      error: `Payment amount mismatch for ${product.id}: expected ${expectedAmount} Pi, got ${actualAmount} Pi`,
    };
  }

  return {
    ok: true,
    productId: product.id,
    productName: product.name,
    expectedAmount,
    isAdminTest: false,
  };
}

export async function approvePiPayment(
  input: { paymentId?: string; expectedUserUid?: string; productIdHint?: string },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const paymentId = cleanIdentifier(input.paymentId);
  const keyMeta = resolveApiKeyMeta(deps);
  const apiKey = keyMeta.key;

  console.log('[SIRWISE][pi-approve] key_check', JSON.stringify({
    envVar: keyMeta.envVar,
    keyLength: keyMeta.keyLength,
    keyLast4: keyMeta.keyLast4 || 'NONE',
    paymentId: paymentId || '(missing)',
    sandboxMode: isPiSandboxMode(),
    ...(keyMeta.hasConflictingSecondary
      ? {
          warning: 'Conflicting legacy PI_NETWORK_API_KEY also set; using PI_API_KEY',
          secondaryEnvVar: keyMeta.secondaryEnvVar,
          secondaryKeyLength: keyMeta.secondaryKeyLength,
          secondaryKeyLast4: keyMeta.secondaryKeyLast4,
        }
      : {}),
  }));

  if (!paymentId) {
    console.error('[SIRWISE][pi-approve] error', 'Missing paymentId');
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  if (isMissingApiKey(apiKey)) {
    console.error('[SIRWISE][pi-approve] error', 'Server PI_API_KEY / PI_NETWORK_API_KEY is not configured');
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_API_KEY is not configured' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const getProducts = deps?.getProducts || getProductsList;

  let lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  if (!lookup.ok && (lookup.httpStatus === 502 || lookup.httpStatus === 504)) {
    await new Promise((r) => setTimeout(r, 250));
    lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  }
  if (!lookup.ok) {
    console.error('[SIRWISE][pi-approve] lookup_failed', JSON.stringify({
      paymentId,
      envVar: keyMeta.envVar,
      keyLast4: keyMeta.keyLast4,
      status: lookup.httpStatus,
      error: lookup.error,
    }));
    return {
      httpStatus: lookup.httpStatus,
      body: {
        success: false,
        ...(lookup.httpStatus === 404 ? { code: 'payment_not_found' } : {}),
        error: lookup.error,
      },
    };
  }
  const payment = lookup.payment;

  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    console.error('[SIRWISE][pi-approve] error', { paymentId, error: 'Payment has been cancelled' });
    return { httpStatus: 400, body: { success: false, error: 'Payment has been cancelled' } };
  }

  if (input.expectedUserUid && payment.user_uid !== input.expectedUserUid) {
    console.error('[SIRWISE][pi-approve] error', { paymentId, error: 'user_uid mismatch' });
    return { httpStatus: 403, body: { success: false, error: 'Payment user_uid does not match authenticated user' } };
  }

  const validation = validatePaymentAgainstCatalog(payment, getProducts(), input.productIdHint);
  if (!validation.ok) {
    console.error('[SIRWISE][pi-approve] error', { paymentId, error: validation.error });
    return { httpStatus: validation.httpStatus, body: { success: false, error: validation.error } };
  }

  const db = getDb();
  db.piPayments = db.piPayments || [];
  let record = db.piPayments.find((r) => r.paymentId === paymentId);

  if (record && (record.status === 'approved' || record.status === 'completed')) {
    console.log('[SIRWISE][pi-approve] idempotent', JSON.stringify({ paymentId, status: record.status }));
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: record.status === 'completed' ? 'COMPLETED' : 'APPROVED',
        paymentId,
        productId: record.productId,
        idempotent: true,
      },
    };
  }

  const ts = nowTimestamp();
  const normalizedFromAddr = normalizeWalletAddress(payment.from_address);
  if (normalizedFromAddr && normalizedFromAddr !== EXCLUDED_MAINNET_REVIEW_WALLET) {
    recordPiWalletMapping(db, {
      walletAddress: normalizedFromAddr,
      uid: payment.user_uid,
      source: 'u2a_approve',
    });
  }
  if (!record) {
    record = {
      paymentId,
      userUid: payment.user_uid,
      ...(normalizedFromAddr ? { fromAddress: normalizedFromAddr } : {}),
      productId: validation.productId,
      amount: validation.expectedAmount,
      direction: 'user_to_app',
      network: payment.network,
      status: 'created',
      fulfilled: false,
      createdAt: ts,
      updatedAt: ts,
    };
    db.piPayments.unshift(record);
  } else if (normalizedFromAddr && !record.fromAddress) {
    record.fromAddress = normalizedFromAddr;
  }

  if (!payment.status?.developer_approved) {
    const approveUrl = `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}/approve`;
    let approveRes: Response;
    try {
      approveRes = await fetchWithTimeout(fetchImpl, approveUrl, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
      });
    } catch (err: any) {
      const msg = `Pi approve timed out or failed: ${err?.message || 'network error'}`;
      console.error('[SIRWISE][pi-approve]', JSON.stringify({
        paymentId,
        url: approveUrl,
        status: 504,
        error: msg,
      }));
      return { httpStatus: 504, body: { success: false, error: msg } };
    }

    const approveText = await approveRes.text().catch(() => '');
    if (!approveRes.ok) {
      const msg = `Pi approve failed (${approveRes.status})${approveText ? `: ${approveText.slice(0, 160)}` : ''}`;
      console.error('[SIRWISE][pi-approve]', JSON.stringify({
        paymentId,
        url: approveUrl,
        status: approveRes.status,
        responseBody: approveText.slice(0, 400),
      }));
      return {
        httpStatus: approveRes.status === 404 ? 404 : 502,
        body: {
          success: false,
          ...(approveRes.status === 404 ? { code: 'payment_not_found' } : {}),
          upstreamStatus: approveRes.status,
          error: msg,
        },
      };
    }

    console.log('[SIRWISE][pi-approve]', JSON.stringify({
      paymentId,
      url: approveUrl,
      status: approveRes.status,
      responseBody: approveText.slice(0, 400),
    }));
  }

  record.status = 'approved';
  record.updatedAt = nowTimestamp();
  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: `Pi U2A payment ${paymentId} approved for ${validation.productId} (${validation.expectedAmount} Pi).`,
    timestamp: record.updatedAt,
    user: payment.user_uid,
    severity: 'info',
  });
  saveDb(db);

  return {
    httpStatus: 200,
    body: {
      success: true,
      status: 'APPROVED',
      paymentId,
      productId: validation.productId,
      amount: validation.expectedAmount,
    },
  };
}

export async function completePiPayment(
  input: {
    paymentId?: string;
    txid?: string;
    expectedUserUid?: string;
    productIdHint?: string;
    email?: string;
    name?: string;
    phone?: string;
    country?: string;
    device?: string;
  },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const paymentId = cleanIdentifier(input.paymentId);
  const txid = cleanIdentifier(input.txid);
  const keyMeta = resolveApiKeyMeta(deps);
  const apiKey = keyMeta.key;

  console.log('[SIRWISE][pi-complete] key_check', JSON.stringify({
    envVar: keyMeta.envVar,
    keyLength: keyMeta.keyLength,
    keyLast4: keyMeta.keyLast4 || 'NONE',
    paymentId: paymentId || '(missing)',
    txid: txid || '(missing)',
  }));

  if (!paymentId || !txid) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId or txid' } };
  }

  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_API_KEY is not configured' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const getProducts = deps?.getProducts || getProductsList;

  const db = getDb();
  db.piPayments = db.piPayments || [];
  db.entitlements = db.entitlements || [];

  // Idempotent short-circuit if this exact paymentId was already fulfilled
  let record: PiPaymentRecord | undefined = db.piPayments.find((r) => r.paymentId === paymentId);
  if (record?.fulfilled) {
    if (record.txid && record.txid !== txid) {
      return { httpStatus: 409, body: { success: false, error: 'txid mismatch on already-completed payment' } };
    }
    const existingToken = issueDownloadToken(
      {
        productId: record.productId,
        paymentId,
        txid: record.txid || txid,
        userUid: record.userUid,
      },
      deps
    );
    return {
      httpStatus: 200,
      body: {
        success: true,
        verified: true,
        status: 'SUCCESS',
        alreadyFulfilled: true,
        entitlementGranted: false,
        paymentId,
        txid: record.txid || txid,
        productId: record.productId,
        downloadToken: existingToken,
      },
    };
  }

  const lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  if (!lookup.ok) {
    return { httpStatus: lookup.httpStatus, body: { success: false, error: lookup.error } };
  }
  const payment = lookup.payment;

  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    return { httpStatus: 400, body: { success: false, error: 'Cannot complete a cancelled payment' } };
  }

  if (input.expectedUserUid && payment.user_uid !== input.expectedUserUid) {
    return { httpStatus: 403, body: { success: false, error: 'Payment user_uid does not match authenticated user' } };
  }

  if (record && record.userUid !== payment.user_uid) {
    return { httpStatus: 403, body: { success: false, error: 'Stored payment user_uid mismatch' } };
  }

  const remoteTxid = payment.transaction?.txid;
  if (!remoteTxid || remoteTxid !== txid) {
    return {
      httpStatus: 400,
      body: { success: false, error: 'Blockchain txid does not match Pi Platform payment record' },
    };
  }

  if (payment.transaction?.verified === false || payment.status?.transaction_verified === false) {
    return {
      httpStatus: 400,
      body: { success: false, error: 'Pi blockchain transaction is not yet verified' },
    };
  }

  const validation = validatePaymentAgainstCatalog(payment, getProducts(), input.productIdHint || record?.productId);
  if (!validation.ok) {
    return { httpStatus: validation.httpStatus, body: { success: false, error: validation.error } };
  }

  const ts = nowTimestamp();
  const normalizedFromAddr = normalizeWalletAddress(payment.from_address);
  if (normalizedFromAddr && normalizedFromAddr !== EXCLUDED_MAINNET_REVIEW_WALLET) {
    recordPiWalletMapping(db, {
      walletAddress: normalizedFromAddr,
      uid: payment.user_uid,
      source: 'u2a_complete',
    });
  }
  if (!record) {
    record = {
      paymentId,
      txid,
      userUid: payment.user_uid,
      ...(normalizedFromAddr ? { fromAddress: normalizedFromAddr } : {}),
      productId: validation.productId,
      amount: validation.expectedAmount,
      direction: 'user_to_app',
      network: payment.network,
      status: 'approved',
      fulfilled: false,
      createdAt: ts,
      updatedAt: ts,
    };
    db.piPayments.unshift(record);
  } else {
    record.txid = txid;
    if (normalizedFromAddr && !record.fromAddress) record.fromAddress = normalizedFromAddr;
    record.updatedAt = ts;
  }
  // Persist payment identifier + txid before calling Pi /complete or granting entitlements
  saveDb(db);

  if (!payment.status?.developer_completed) {
    const completeUrl = `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}/complete`;
    let completeRes: Response;
    try {
      completeRes = await fetchWithTimeout(fetchImpl, completeUrl, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ txid }),
      });
    } catch (err: any) {
      const msg = `Pi complete timed out or failed: ${err?.message || 'network error'}`;
      console.error('[SIRWISE][pi-complete]', JSON.stringify({ paymentId, txid, url: completeUrl, status: 504, error: msg }));
      return {
        httpStatus: 504,
        body: {
          success: false,
          error: msg,
        },
      };
    }

    const completeText = await completeRes.text().catch(() => '');
    if (!completeRes.ok) {
      const msg = `Pi complete failed (${completeRes.status})${completeText ? `: ${completeText.slice(0, 160)}` : ''}`;
      console.error('[SIRWISE][pi-complete]', JSON.stringify({
        paymentId,
        txid,
        url: completeUrl,
        status: completeRes.status,
        responseBody: completeText.slice(0, 400),
      }));
      return {
        httpStatus: completeRes.status === 404 ? 404 : 502,
        body: {
          success: false,
          verified: false,
          upstreamStatus: completeRes.status,
          error: msg,
        },
      };
    }

    console.log('[SIRWISE][pi-complete]', JSON.stringify({
      paymentId,
      txid,
      url: completeUrl,
      status: completeRes.status,
      responseBody: completeText.slice(0, 400),
    }));

    let completedPayload: PiPlatformPayment | null = null;
    try {
      completedPayload = completeText ? (JSON.parse(completeText) as PiPlatformPayment) : null;
    } catch {}
    const verifyLookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
    const verifiedPayment = verifyLookup.ok ? verifyLookup.payment : completedPayload;
    const verifiedTxid = verifiedPayment?.transaction?.txid;
    const verifiedCompleted = verifiedPayment?.status?.developer_completed === true;
    const verifiedAmount = Number(verifiedPayment?.amount);

    if (
      !verifiedPayment ||
      !verifiedCompleted ||
      !verifiedTxid ||
      verifiedTxid !== txid ||
      !Number.isFinite(verifiedAmount) ||
      Math.abs(verifiedAmount - validation.expectedAmount) > 1e-6
    ) {
      return {
        httpStatus: 402,
        body: {
          success: false,
          verified: false,
          error: 'Payment not verified yet by Pi Platform',
        },
      };
    }
  }

  const userEmail = String(input.email || `${payment.user_uid.slice(0, 12)}@pi.pioneer`).toLowerCase();
  const userName = String(input.name || 'Verified Pi Pioneer');

  let entitlementGranted = false;
  if (!validation.isAdminTest) {
    const alreadyEntitled = db.entitlements.some(
      (e) => e.paymentId === paymentId || (e.userUid === payment.user_uid && e.productId === validation.productId)
    );
    if (!alreadyEntitled) {
      db.entitlements.push({
        userUid: payment.user_uid,
        productId: validation.productId,
        paymentId,
        txid,
        grantedAt: nowTimestamp(),
      });
      entitlementGranted = true;
    }
  }

  let user = db.users.find((u) => u.email.toLowerCase() === userEmail);
  if (!user) {
    user = {
      id: `USR-${payment.user_uid.slice(0, 8).toUpperCase()}`,
      name: userName,
      email: userEmail,
      phone: String(input.phone || 'Pi Verified'),
      country: String(input.country || 'Global'),
      status: 'Verified',
      timestamp: ts,
      device: input.device || 'Pi Browser',
    };
    db.users.push(user);
  } else {
    user.status = 'Verified';
    if (input.name) user.name = userName;
  }

  record.status = 'completed';
  record.fulfilled = true;
  record.fulfilledAt = nowTimestamp();
  record.email = userEmail;
  record.updatedAt = record.fulfilledAt;

  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: `Pi U2A payment ${paymentId} completed (txid ${txid}) for ${validation.productId} (${validation.expectedAmount} Pi).`,
    timestamp: record.fulfilledAt,
    user: userEmail,
    severity: 'info',
  });
  saveDb(db);

  const downloadToken = !validation.isAdminTest
    ? issueDownloadToken(
        {
          productId: validation.productId,
          paymentId,
          txid,
          userUid: payment.user_uid,
        },
        deps
      )
    : undefined;

  return {
    httpStatus: 200,
    body: {
      success: true,
      verified: true,
      status: 'SUCCESS',
      paymentId,
      txid,
      productId: validation.productId,
      amount: validation.expectedAmount,
      entitlementGranted,
      downloadToken,
      user,
    },
  };
}

export async function cancelPiPayment(
  input: { paymentId?: string },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const paymentId = cleanIdentifier(input.paymentId);
  if (!paymentId) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  const keyMeta = resolveApiKeyMeta(deps);
  const apiKey = keyMeta.key;
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_API_KEY is not configured' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;

  const lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  if (!lookup.ok) {
    return { httpStatus: lookup.httpStatus, body: { success: false, error: lookup.error } };
  }
  const payment = lookup.payment;

  if (payment.transaction?.txid) {
    return completePiPayment({ paymentId, txid: payment.transaction.txid }, deps);
  }

  if (!payment.status?.cancelled && !payment.status?.user_cancelled) {
    let cancelRes: Response;
    try {
      cancelRes = await fetchWithTimeout(
        fetchImpl,
        `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}/cancel`,
        {
          method: 'POST',
          headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json',
          },
        }
      );
    } catch (err: any) {
      return {
        httpStatus: 504,
        body: {
          success: false,
          error: `Pi cancel timed out or failed: ${err?.message || 'network error'}`,
        },
      };
    }
    if (!cancelRes.ok) {
      const errText = await cancelRes.text().catch(() => '');
      return {
        httpStatus: 502,
        body: {
          success: false,
          error: `Pi cancel failed (${cancelRes.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`,
        },
      };
    }
  }

  const db = getDb();
  db.piPayments = db.piPayments || [];
  const ts = nowTimestamp();
  const record = db.piPayments.find((r) => r.paymentId === paymentId);
  if (record) {
    record.status = 'cancelled';
    record.updatedAt = ts;
  } else {
    db.piPayments.unshift({
      paymentId,
      userUid: payment.user_uid,
      productId: String(payment.metadata?.productId || 'unknown'),
      amount: Number(payment.amount || 0),
      direction: 'user_to_app',
      network: payment.network,
      status: 'cancelled',
      fulfilled: false,
      createdAt: ts,
      updatedAt: ts,
    });
  }
  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: `Incomplete Pi U2A payment ${paymentId} cancelled.`,
    timestamp: ts,
    user: payment.user_uid || 'system',
    severity: 'info',
  });
  saveDb(db);

  return { httpStatus: 200, body: { success: true, status: 'CANCELLED', paymentId } };
}

export async function handleIncompletePiPayment(
  input: {
    paymentId?: string;
    txid?: string;
    expectedUserUid?: string;
    email?: string;
    name?: string;
    phone?: string;
    country?: string;
    device?: string;
  },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const paymentId = cleanIdentifier(input.paymentId);
  if (!paymentId) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  const keyMeta = resolveApiKeyMeta(deps);
  const apiKey = keyMeta.key;
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_API_KEY is not configured' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  const lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  if (!lookup.ok) {
    return { httpStatus: lookup.httpStatus, body: { success: false, error: lookup.error } };
  }

  const payment = lookup.payment;
  const authoritativeTxid = payment.transaction?.txid || input.txid;
  if (authoritativeTxid) {
    return completePiPayment(
      {
        ...input,
        paymentId,
        txid: authoritativeTxid,
      },
      deps
    );
  }

  return cancelPiPayment({ paymentId }, deps);
}

export function verifyRecordedPayment(
  input: { reference?: string; email?: string },
  deps?: Pick<PiServiceDeps, 'getDb'>
): PiActionResult {
  const reference = String(input.reference || '').trim();
  if (!reference) {
    return { httpStatus: 400, body: { success: false, status: 'FAILED', error: 'Missing payment reference' } };
  }

  const getDb = deps?.getDb || getDatabase;
  const db = getDb();
  const piPayments = db.piPayments || [];

  const matched = piPayments.find(
    (p) =>
      p.status === 'completed' &&
      p.fulfilled === true &&
      (p.paymentId === reference || p.txid === reference)
  );

  if (!matched) {
    return {
      httpStatus: 403,
      body: {
        success: false,
        status: 'FAILED',
        error: 'No server-verified completed Pi payment found for this reference.',
      },
    };
  }

  const email = String(input.email || matched.email || '').toLowerCase();
  const user = db.users.find((u) => u.email.toLowerCase() === email);

  return {
    httpStatus: 200,
    body: {
      success: true,
      status: 'SUCCESS',
      message: 'Transaction Verified ✓',
      reference,
      paymentId: matched.paymentId,
      txid: matched.txid,
      productId: matched.productId,
      user,
    },
  };
}

export async function authorizeProductDownload(
  input: {
    filename?: string;
    productId?: string;
    paymentId?: string;
    token?: string;
    cookieHeader?: string;
  },
  deps?: PiServiceDeps
): Promise<
  | { ok: true; productId: string; productName: string; filename: string; filePath: string; actor: string }
  | { ok: false; httpStatus: number; error: string }
> {
  const safeName = path.basename(String(input.filename || '').trim());
  const getProducts = deps?.getProducts || getProductsList;
  const products = getProducts();

  const product = products.find((p) => {
    if (safeName && p.downloadUrl.endsWith(`/${safeName}`)) return true;
    if (input.productId && p.id === input.productId) return true;
    return false;
  });

  if (!product) {
    return { ok: false, httpStatus: 403, error: 'Protected resource not found or unauthorized' };
  }

  const targetFilename = path.basename(product.downloadUrl);
  const candidates = [
    path.resolve(process.cwd(), 'public', 'downloads', targetFilename),
    path.resolve('/var/task', 'public', 'downloads', targetFilename),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    return { ok: false, httpStatus: 404, error: 'Downloadable package file is not available' };
  }

  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const db = getDb();

  // Collect candidate signed tokens from query + HttpOnly cookie
  const candidateTokens: string[] = [];
  if (input.token) candidateTokens.push(String(input.token));
  const cookies = parseCookieHeader(input.cookieHeader);
  if (cookies.sirwise_entitlements) {
    try {
      const decoded = decodeURIComponent(cookies.sirwise_entitlements);
      for (const t of decoded.split(',')) {
        if (t.trim()) candidateTokens.push(t.trim());
      }
    } catch {}
  }

  let authorizedActor = '';
  for (const tok of candidateTokens) {
    const check = verifyDownloadToken(tok, product.id, deps);
    if (check.valid) {
      authorizedActor = check.userUid || check.paymentId || 'verified-pioneer';
      break;
    }
  }

  // Fallback check against server payment ledger or live Pi Platform GET /v2/payments/{paymentId}
  const paymentId = String(input.paymentId || '').trim();
  if (!authorizedActor && paymentId) {
    const entitlement = (db.entitlements || []).find(
      (e) => e.paymentId === paymentId && e.productId === product.id && Boolean(e.txid)
    );
    const completedPayment = (db.piPayments || []).find(
      (p) =>
        p.paymentId === paymentId &&
        p.productId === product.id &&
        p.status === 'completed' &&
        p.fulfilled === true &&
        Boolean(p.txid)
    );

    if (entitlement || completedPayment) {
      authorizedActor = entitlement?.userUid || completedPayment?.email || paymentId;
    } else {
      const apiKey = resolveApiKey(deps);
      if (!isMissingApiKey(apiKey)) {
        const fetchImpl = deps?.fetchImpl || fetch;
        const lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
        if (
          lookup.ok &&
          lookup.payment.status?.developer_completed === true &&
          !lookup.payment.status?.cancelled &&
          !lookup.payment.status?.user_cancelled &&
          Boolean(lookup.payment.transaction?.txid)
        ) {
          const val = validatePaymentAgainstCatalog(lookup.payment, products, product.id);
          if (val.ok && !val.isAdminTest && val.productId === product.id) {
            authorizedActor = lookup.payment.user_uid || paymentId;
          }
        }
      }
    }
  }

  if (!authorizedActor) {
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      id: `AL-${Date.now()}`,
      action: `Blocked unauthorized direct download attempt for "${targetFilename}".`,
      timestamp: nowTimestamp(),
      user: 'unverified',
      severity: 'critical',
    });
    saveDb(db);
    return {
      ok: false,
      httpStatus: 403,
      error: 'Download locked. Complete verified Pi payment for this product first.',
    };
  }

  db.downloads = db.downloads || [];
  db.downloads.push({
    id: `DL-${Math.floor(100000 + Math.random() * 900000)}`,
    productId: product.id,
    productName: product.name,
    userEmail: authorizedActor,
    timestamp: nowTimestamp(),
  });
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: `Authorized download released for ${targetFilename} (${product.id}).`,
    timestamp: nowTimestamp(),
    user: authorizedActor,
    severity: 'info',
  });
  saveDb(db);

  return {
    ok: true,
    productId: product.id,
    productName: product.name,
    filename: targetFilename,
    filePath,
    actor: authorizedActor,
  };
}

// ---------------------------------------------------------------------------
// Admin Authentication (Env password + first-run scrypt claim + Bearer token)
// ---------------------------------------------------------------------------

const EPHEMERAL_ADMIN_SECRET = crypto.randomBytes(32).toString('hex');

function getAdminEnvPassword(): string {
  return String(process.env.ADMIN_PASSWORD || process.env.ADMIN_PIN || '').trim();
}

function getAdminSigningSecret(): string {
  const candidates = [
    process.env.ADMIN_SESSION_SECRET,
    process.env.DOWNLOAD_TOKEN_SECRET,
    process.env.PI_API_KEY,
    process.env.PI_NETWORK_API_KEY,
  ];
  for (const c of candidates) {
    const val = String(c || '').trim();
    if (val && !isMissingApiKey(val)) return val;
  }
  return EPHEMERAL_ADMIN_SECRET;
}

function timingSafeTextEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function issueAdminBearerToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      iat: Date.now(),
      exp: Date.now() + 30 * 60 * 1000,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAdminSigningSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAdminBearerToken(authHeader?: string): boolean {
  const raw = String(authHeader || '').trim();
  if (!raw.toLowerCase().startsWith('bearer ')) return false;
  const token = raw.slice(7).trim();
  if (!token) return false;

  // Support direct Bearer ADMIN_PASSWORD header (when configured in process.env) for protected server CLI/scripts
  const envPass = getAdminEnvPassword();
  if (envPass && timingSafeTextEqual(token, envPass)) {
    return true;
  }

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getAdminSigningSecret())
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed?.role === 'admin' && Number(parsed?.exp || 0) > Date.now();
  } catch {
    return false;
  }
}

export function getAdminAuthStatus(deps?: Pick<PiServiceDeps, 'getDb'>): {
  configuredViaEnv: boolean;
  claimed: boolean;
  setupRequired: boolean;
} {
  const configuredViaEnv = getAdminEnvPassword().length > 0;
  const db = (deps?.getDb || getDatabase)();
  const claimed = Boolean(db.adminCredential?.salt && db.adminCredential?.hash);
  return {
    configuredViaEnv,
    claimed,
    setupRequired: !configuredViaEnv && !claimed,
  };
}

export function claimAdminPassword(
  input: { password?: string },
  deps?: Pick<PiServiceDeps, 'getDb' | 'saveDb'>
): PiActionResult {
  const status = getAdminAuthStatus(deps);
  if (status.configuredViaEnv || status.claimed) {
    return {
      httpStatus: 409,
      body: { success: false, error: 'Admin password has already been configured.' },
    };
  }

  const password = String(input.password || '');
  if (password.trim().length < 6) {
    return {
      httpStatus: 400,
      body: { success: false, error: 'Choose an admin password with at least 6 characters.' },
    };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const db = getDb();
  const ts = nowTimestamp();

  db.adminCredential = { salt, hash, claimedAt: ts };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: 'Admin console password claimed and hashed via scrypt.',
    timestamp: ts,
    user: 'ADMINISTRATOR',
    severity: 'info',
  });
  saveDb(db);

  const adminToken = issueAdminBearerToken();
  return {
    httpStatus: 200,
    body: {
      success: true,
      adminToken,
      expiresInSeconds: 1800,
    },
  };
}

export function verifyAdminLogin(
  input: { password?: string },
  deps?: Pick<PiServiceDeps, 'getDb'>
): PiActionResult {
  const candidate = String(input.password || '');
  const envPass = getAdminEnvPassword();
  const db = (deps?.getDb || getDatabase)();

  if (!envPass && !db.adminCredential?.hash) {
    return {
      httpStatus: 401,
      body: {
        success: false,
        setupRequired: true,
        error: 'Admin password is not set yet. Complete initial setup first.',
      },
    };
  }

  if (!candidate) {
    return { httpStatus: 401, body: { success: false, error: 'Admin password is required.' } };
  }

  let matched = false;
  if (envPass) {
    matched = timingSafeTextEqual(candidate, envPass);
  } else if (db.adminCredential?.salt && db.adminCredential?.hash) {
    const derived = crypto.scryptSync(candidate, db.adminCredential.salt, 64);
    const expected = Buffer.from(db.adminCredential.hash, 'hex');
    matched = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  if (!matched) {
    return {
      httpStatus: 401,
      body: { success: false, error: 'Access Denied. Incorrect admin password.' },
    };
  }

  const adminToken = issueAdminBearerToken();
  return {
    httpStatus: 200,
    body: {
      success: true,
      adminToken,
      expiresInSeconds: 1800,
    },
  };
}

// ---------------------------------------------------------------------------
// App-to-User (A2U) Testnet Payouts (Mainnet 5-wallet requirement)
// ---------------------------------------------------------------------------

export const PI_TESTNET_HORIZON_URL = 'https://api.testnet.minepi.com';
export const PI_TESTNET_PASSPHRASE = 'Pi Testnet';
export const PI_MAINNET_HORIZON_URL = 'https://api.mainnet.minepi.com';
export const PI_MAINNET_PASSPHRASE = 'Pi Network';

function getActiveNetworkConfig() {
  const sandbox = isPiSandboxMode();
  return {
    sandbox,
    horizonUrl: sandbox ? PI_TESTNET_HORIZON_URL : PI_MAINNET_HORIZON_URL,
    passphrase: sandbox ? PI_TESTNET_PASSPHRASE : PI_MAINNET_PASSPHRASE,
    networkName: sandbox ? 'Pi Testnet' : 'Pi Network',
  };
}

const inFlightA2uKeys = new Set<string>();
const inFlightA2uUids = new Set<string>();

function resolveA2UApiKey(deps?: PiServiceDeps): string {
  return resolveApiKeyMeta(deps).key;
}

function resolveWalletSeed(deps?: PiServiceDeps): string {
  if (deps && typeof deps.walletSeed === 'string') return deps.walletSeed.trim();
  const raw = String(process.env.PI_WALLET_SEED || '').trim();
  const lower = raw.toLowerCase();
  if (!raw || lower.includes('replace_me') || lower.includes('your_server_only')) {
    return '';
  }
  return raw;
}

function derivePiRawSeedFromMnemonic(mnemonic: string): Buffer {
  const normalized = mnemonic.normalize('NFKD').toLowerCase().replace(/\s+/g, ' ').trim();
  const bip39Seed = crypto.pbkdf2Sync(normalized, 'mnemonic', 2048, 64, 'sha512');

  let node = crypto.createHmac('sha512', 'ed25519 seed').update(bip39Seed).digest();
  let key = node.subarray(0, 32);
  let chainCode = node.subarray(32, 64);

  const pathIndices = [0x80000000 + 44, 0x80000000 + 314159, 0x80000000 + 0];
  for (const idx of pathIndices) {
    const data = Buffer.alloc(37);
    data[0] = 0x00;
    key.copy(data, 1);
    data.writeUInt32BE(idx >>> 0, 33);
    node = crypto.createHmac('sha512', chainCode).update(data).digest();
    key = node.subarray(0, 32);
    chainCode = node.subarray(32, 64);
  }
  return Buffer.from(key);
}

function deriveKeypairFromSeed(
  seed: string,
  KeypairCtor: {
    fromSecret: (s: string) => any;
    fromRawEd25519Seed: (b: Buffer) => any;
  }
) {
  const trimmed = seed.trim();
  if (/^S[A-Z2-7]{55}$/.test(trimmed)) {
    return KeypairCtor.fromSecret(trimmed);
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 12) {
    const rawSeed = derivePiRawSeedFromMnemonic(trimmed);
    return KeypairCtor.fromRawEd25519Seed(rawSeed);
  }
  throw new Error('Invalid PI_WALLET_SEED format. Expected Stellar secret seed (S...) or 24-word wallet passphrase.');
}

function extractHorizonError(err: any): string {
  const codes = err?.response?.data?.extras?.result_codes;
  if (codes) {
    const txCode = codes.transaction || '';
    const opCodes = Array.isArray(codes.operations) ? codes.operations.join(', ') : '';
    return `Pi Testnet blockchain rejected tx (${[txCode, opCodes].filter(Boolean).join(': ')})`;
  }
  const detail = err?.response?.data?.detail || err?.response?.data?.title;
  if (detail) return `Pi Testnet blockchain error: ${String(detail).slice(0, 200)}`;
  return `Pi Testnet blockchain submission failed: ${err?.message || 'unknown error'}`;
}

async function submitA2UTransactionDefault(params: {
  paymentId: string;
  toAddress: string;
  fromAddress?: string;
  amount: number;
  seed: string;
}): Promise<string> {
  const { Horizon, Keypair, TransactionBuilder, Operation, Asset, Memo } = await import(
    '@stellar/stellar-sdk'
  );
  const keypair = deriveKeypairFromSeed(params.seed, Keypair);
  const sourcePublicKey = keypair.publicKey();

  if (params.fromAddress && params.fromAddress !== sourcePublicKey) {
    throw new Error(
      `Wallet seed public address (${sourcePublicKey.slice(0, 6)}...${sourcePublicKey.slice(-5)}) does not match app sender wallet (${params.fromAddress.slice(0, 6)}...${params.fromAddress.slice(-5)})`
    );
  }

  const netCfg = getActiveNetworkConfig();
  const server = new Horizon.Server(netCfg.horizonUrl);

  const buildSignAndSubmit = async (): Promise<string> => {
    const account = await server.loadAccount(sourcePublicKey);
    const baseFee = await server.fetchBaseFee().catch(() => 100000);
    const effectiveFee = Math.max(Number(baseFee) || 100000, 100000);

    const tx = new TransactionBuilder(account, {
      fee: String(effectiveFee),
      networkPassphrase: netCfg.passphrase,
    })
      .addOperation(
        Operation.payment({
          destination: params.toAddress,
          asset: Asset.native(),
          amount: Number(params.amount).toFixed(7),
        })
      )
      .addMemo(Memo.text(params.paymentId))
      .setTimeout(180)
      .build();

    tx.sign(keypair);
    const result = await server.submitTransaction(tx);
    const txid = String((result as any)?.hash || '').trim();
    if (!txid) {
      throw new Error('Pi Testnet blockchain did not return a transaction hash (txid)');
    }
    return txid;
  };

  try {
    return await buildSignAndSubmit();
  } catch (err: any) {
    const txCode = String(err?.response?.data?.extras?.result_codes?.transaction || '');
    if (txCode === 'tx_bad_seq') {
      await new Promise((r) => setTimeout(r, 800));
      return await buildSignAndSubmit();
    }
    throw err;
  }
}

export function normalizeWalletAddress(raw?: string): string {
  return String(raw || '').replace(/[\r\n\s]+/g, '').trim().toUpperCase();
}

export async function isValidPiWalletAddress(address: string): Promise<boolean> {
  const clean = normalizeWalletAddress(address);
  if (!/^G[A-Z2-7]{55}$/.test(clean)) return false;
  try {
    const { StrKey } = await import('@stellar/stellar-sdk');
    return StrKey.isValidEd25519PublicKey(clean);
  } catch {
    return /^G[A-Z2-7]{55}$/.test(clean);
  }
}

export function recordPiWalletMapping(
  db: DatabaseSchema,
  entry: { walletAddress: string; uid: string; username?: string; source: string }
): void {
  const walletAddress = normalizeWalletAddress(entry.walletAddress);
  const uid = String(entry.uid || '').trim();
  if (!/^G[A-Z2-7]{55}$/.test(walletAddress) || walletAddress === EXCLUDED_MAINNET_REVIEW_WALLET || !uid) {
    return;
  }
  db.piWalletMappings = Array.isArray(db.piWalletMappings) ? db.piWalletMappings : [];
  const ts = nowTimestamp();
  const existingIdx = db.piWalletMappings.findIndex((m) => normalizeWalletAddress(m.walletAddress) === walletAddress);
  const record = {
    walletAddress,
    uid,
    ...(entry.username ? { username: String(entry.username).trim() } : {}),
    source: entry.source,
    updatedAt: ts,
  };
  if (existingIdx >= 0) {
    db.piWalletMappings[existingIdx] = record;
  } else {
    db.piWalletMappings.unshift(record);
  }
}

export function resolveUidForWalletAddress(
  db: DatabaseSchema,
  walletAddress: string
): { uid: string; source: string } | null {
  const target = normalizeWalletAddress(walletAddress);
  if (!target) return null;

  // 1. Direct stored mapping from Pi.authenticate / admin link
  const mapped = (db.piWalletMappings || []).find(
    (m) => normalizeWalletAddress(m.walletAddress) === target && Boolean(m.uid)
  );
  if (mapped) {
    return { uid: mapped.uid, source: mapped.source || 'pi_authenticate' };
  }

  // 2. Prior A2U payment to this exact walletAddress
  const priorA2U = (db.a2uPayments || []).find(
    (p) => normalizeWalletAddress(p.toAddress) === target && Boolean(p.recipientUid)
  );
  if (priorA2U) {
    return { uid: priorA2U.recipientUid, source: 'a2u_history' };
  }

  // 3. Prior U2A payment from this exact walletAddress
  const priorU2A = (db.piPayments || []).find(
    (p) => normalizeWalletAddress(p.fromAddress) === target && Boolean(p.userUid)
  );
  if (priorU2A) {
    return { uid: priorU2A.userUid, source: 'u2a_history' };
  }

  return null;
}

export async function linkPiWalletMapping(
  input: { walletAddress?: string; uid?: string; username?: string; source?: string },
  deps?: Pick<PiServiceDeps, 'getDb' | 'saveDb'>
): Promise<PiActionResult> {
  const walletAddress = normalizeWalletAddress(input.walletAddress);
  const uid = String(input.uid || '').trim();
  if (!(await isValidPiWalletAddress(walletAddress))) {
    return { httpStatus: 400, body: { success: false, error: 'Invalid Pi wallet address (expected 56-char G... public key).' } };
  }
  if (walletAddress === EXCLUDED_MAINNET_REVIEW_WALLET) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        error: `Excluded Mainnet review wallet ${EXCLUDED_MAINNET_REVIEW_WALLET} cannot be linked for Testnet A2U.`,
      },
    };
  }
  if (!uid || uid.length < 3 || uid.length > 128 || /\s/.test(uid)) {
    return { httpStatus: 400, body: { success: false, error: 'Valid Pioneer uid is required.' } };
  }
  if (/^G[A-Z2-7]{55}$/.test(uid.toUpperCase())) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        error: 'Pioneer UID is required, not a 56-character G... wallet address. Sign in with Pi Browser to obtain the Pioneer UID.',
      },
    };
  }

  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const db = getDb();
  db.piWalletMappings = Array.isArray(db.piWalletMappings) ? db.piWalletMappings : [];

  const duplicateWallet = db.piWalletMappings.find(
    (m) => normalizeWalletAddress(m.walletAddress) === walletAddress
  );
  if (duplicateWallet) {
    return {
      httpStatus: 409,
      body: {
        success: false,
        status: 'DUPLICATE_MAPPING',
        error: `Duplicate mapping rejected: wallet ${walletAddress} is already mapped to UID ${duplicateWallet.uid}.`,
      },
    };
  }

  const duplicateUid = db.piWalletMappings.find((m) => m.uid === uid);
  if (duplicateUid) {
    return {
      httpStatus: 409,
      body: {
        success: false,
        status: 'DUPLICATE_MAPPING',
        error: `Duplicate mapping rejected: UID ${uid} is already mapped to wallet ${duplicateUid.walletAddress}. Each of the 5 wallets must map to a unique Pioneer.`,
      },
    };
  }

  recordPiWalletMapping(db, {
    walletAddress,
    uid,
    username: input.username,
    source: input.source || 'admin_link',
  });
  saveDb(db);
  return {
    httpStatus: 200,
    body: {
      success: true,
      walletAddress,
      uid,
      mappingsCount: db.piWalletMappings.length,
    },
  };
}

export interface A2UReadinessWalletEntry {
  walletAddress: string;
  status: 'MAPPED' | 'UNMAPPED';
  mappedUid: string | null;
  username: string | null;
  source: string | null;
}

export async function getA2UReadinessReport(
  input?: { wallets?: string[] },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const db = (deps?.getDb || getDatabase)();
  const payments = Array.isArray(db.a2uPayments) ? db.a2uPayments : [];
  const uniqueCompletedUids = Array.from(
    new Set(payments.filter((p) => p.status === 'completed').map((p) => p.recipientUid))
  );

  const requestedList = Array.isArray(input?.wallets) && input.wallets.length > 0
    ? input.wallets.map((w) => normalizeWalletAddress(w)).filter(Boolean)
    : [...TESTNET_FOUR_CHECKLIST_WALLETS];

  const seen = new Set<string>();
  const wallets: A2UReadinessWalletEntry[] = [];
  for (const addr of requestedList) {
    if (seen.has(addr) || addr === EXCLUDED_MAINNET_REVIEW_WALLET) continue;
    seen.add(addr);
    const resolved = resolveUidForWalletAddress(db, addr);
    const mappingRow = (db.piWalletMappings || []).find(
      (m) => normalizeWalletAddress(m.walletAddress) === addr
    );
    wallets.push({
      walletAddress: addr,
      status: resolved ? 'MAPPED' : 'UNMAPPED',
      mappedUid: resolved ? resolved.uid : null,
      username: mappingRow?.username || null,
      source: resolved ? resolved.source : null,
    });
  }

  const mappedWallets = wallets.filter((w) => w.status === 'MAPPED');
  const unmappedWallets = wallets.filter((w) => w.status === 'UNMAPPED');
  const netCfg = getActiveNetworkConfig();

  return {
    httpStatus: 200,
    body: {
      success: true,
      readOnly: true,
      network: netCfg.networkName,
      testnetOnly: netCfg.sandbox,
      excludedMainnetWallet: EXCLUDED_MAINNET_REVIEW_WALLET,
      checklistCount: wallets.length,
      mappedCount: mappedWallets.length,
      unmappedCount: unmappedWallets.length,
      mappedWallets,
      unmappedWallets,
      wallets,
      uniqueCompletedA2UCount: uniqueCompletedUids.length,
      targetUniqueA2UCount: 5,
      progressLabel: `${uniqueCompletedUids.length} / 5`,
      uniqueCompletedUids,
    },
  };
}

export async function getA2UStatusSummary(deps?: PiServiceDeps): Promise<{
  apiKeyConfigured: boolean;
  walletSeedConfigured: boolean;
  walletPublicKeyMasked: string;
  testnetOnly: boolean;
  horizonUrl: string;
  uniqueCompletedUids: string[];
  uniqueCount: number;
  targetCount: number;
  checklistWallets: Array<{ walletAddress: string; mappedUid: string | null; source: string | null }>;
  payments: PiA2UPaymentRecord[];
}> {
  const apiKeyConfigured = !isMissingApiKey(resolveA2UApiKey(deps));
  const seed = resolveWalletSeed(deps);
  let walletPublicKeyMasked = '';
  if (seed) {
    try {
      const { Keypair } = await import('@stellar/stellar-sdk');
      const kp = deriveKeypairFromSeed(seed, Keypair);
      const pub = kp.publicKey();
      walletPublicKeyMasked = `${pub.slice(0, 5)}...${pub.slice(-5)}`;
    } catch {
      walletPublicKeyMasked = 'Invalid seed format';
    }
  }

  const db = (deps?.getDb || getDatabase)();
  const payments = Array.isArray(db.a2uPayments) ? db.a2uPayments : [];
  const uniqueCompletedUids = Array.from(
    new Set(payments.filter((p) => p.status === 'completed').map((p) => p.recipientUid))
  );
  const checklistWallets = TESTNET_FOUR_CHECKLIST_WALLETS.map((walletAddress) => {
    const resolved = resolveUidForWalletAddress(db, walletAddress);
    return {
      walletAddress,
      mappedUid: resolved ? resolved.uid : null,
      source: resolved ? resolved.source : null,
    };
  });

  const netCfg = getActiveNetworkConfig();
  return {
    apiKeyConfigured,
    walletSeedConfigured: Boolean(seed),
    walletPublicKeyMasked,
    testnetOnly: netCfg.sandbox,
    horizonUrl: netCfg.horizonUrl,
    uniqueCompletedUids,
    uniqueCount: uniqueCompletedUids.length,
    targetCount: 5,
    checklistWallets,
    payments: payments.slice(0, 50),
  };
}

export interface CleanedIncompletePaymentItem {
  paymentId: string;
  action: 'completed' | 'cancelled' | 'failed';
  txid?: string;
  status: number;
  error?: string;
}

export async function cleanupIncompleteServerPayments(
  deps?: PiServiceDeps
): Promise<{
  ok: boolean;
  foundCount: number;
  cleaned: CleanedIncompletePaymentItem[];
  error?: string;
}> {
  const apiKey = resolveA2UApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return { ok: false, foundCount: 0, cleaned: [], error: 'Server PI_API_KEY is not configured.' };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchImpl,
      `${PI_PLATFORM_API_BASE}/v2/payments/incomplete_server_payments`,
      {
        method: 'GET',
        headers: { Authorization: `Key ${apiKey}` },
      },
      8500
    );
  } catch (err: any) {
    return {
      ok: false,
      foundCount: 0,
      cleaned: [],
      error: `Failed to fetch incomplete server payments: ${err?.message || 'network error'}`,
    };
  }

  const rawBody = await res.text().catch(() => '');
  if (!res.ok) {
    return {
      ok: false,
      foundCount: 0,
      cleaned: [],
      error: `incomplete_server_payments failed (${res.status})${rawBody ? `: ${rawBody.slice(0, 160)}` : ''}`,
    };
  }

  let parsed: any = {};
  try {
    parsed = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return { ok: false, foundCount: 0, cleaned: [], error: 'Invalid JSON from incomplete_server_payments' };
  }

  const list: PiPlatformPayment[] = Array.isArray(parsed?.incomplete_server_payments)
    ? parsed.incomplete_server_payments
    : Array.isArray(parsed)
      ? parsed
      : [];

  const cleaned: CleanedIncompletePaymentItem[] = [];

  for (const item of list) {
    const pid = cleanIdentifier(item?.identifier);
    if (!pid) continue;

    const existingTxid = cleanIdentifier(item?.transaction?.txid || undefined);
    if (existingTxid) {
      try {
        const compRes = await fetchWithTimeout(
          fetchImpl,
          `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(pid)}/complete`,
          {
            method: 'POST',
            headers: {
              Authorization: `Key ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ txid: existingTxid }),
          },
          8500
        );
        const compText = await compRes.text().catch(() => '');
        console.log('[SIRWISE][a2u-cleanup]', JSON.stringify({
          paymentId: pid,
          action: 'complete',
          txid: existingTxid,
          status: compRes.status,
        }));
        cleaned.push({
          paymentId: pid,
          action: compRes.ok ? 'completed' : 'failed',
          txid: existingTxid,
          status: compRes.status,
          ...(!compRes.ok ? { error: compText.slice(0, 180) || `HTTP ${compRes.status}` } : {}),
        });
      } catch (err: any) {
        cleaned.push({
          paymentId: pid,
          action: 'failed',
          txid: existingTxid,
          status: 504,
          error: err?.message || 'network error',
        });
      }
    } else {
      try {
        const cancelRes = await fetchWithTimeout(
          fetchImpl,
          `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(pid)}/cancel`,
          {
            method: 'POST',
            headers: {
              Authorization: `Key ${apiKey}`,
              'Content-Type': 'application/json',
            },
          },
          8500
        );
        const cancelText = await cancelRes.text().catch(() => '');
        console.log('[SIRWISE][a2u-cleanup]', JSON.stringify({
          paymentId: pid,
          action: 'cancel',
          status: cancelRes.status,
        }));
        cleaned.push({
          paymentId: pid,
          action: cancelRes.ok ? 'cancelled' : 'failed',
          status: cancelRes.status,
          ...(!cancelRes.ok ? { error: cancelText.slice(0, 180) || `HTTP ${cancelRes.status}` } : {}),
        });
      } catch (err: any) {
        cleaned.push({
          paymentId: pid,
          action: 'failed',
          status: 504,
          error: err?.message || 'network error',
        });
      }
    }
  }

  return { ok: true, foundCount: list.length, cleaned };
}

export async function sendPiA2UPayment(
  input: {
    uid?: string;
    expectedToAddress?: string;
    amount?: number | string;
    memo?: string;
    idempotencyKey?: string;
    initiatedBy?: string;
  },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  if (!isTestnetSandboxStrictlyTrue()) {
    return {
      httpStatus: 403,
      body: {
        success: false,
        status: 'TESTNET_REQUIRED',
        error: 'A2U payout runner is restricted to Testnet only. Set PI_SANDBOX, VITE_PI_SANDBOX, or NEXT_PUBLIC_PI_SANDBOX to "true".',
      },
    };
  }

  let expectedToAddress = normalizeWalletAddress(input.expectedToAddress);
  if (expectedToAddress === EXCLUDED_MAINNET_REVIEW_WALLET) {
    return {
      httpStatus: 403,
      body: {
        success: false,
        status: 'EXCLUDED_WALLET',
        error: `Excluded Mainnet review wallet (${EXCLUDED_MAINNET_REVIEW_WALLET}) cannot receive Testnet A2U payouts.`,
      },
    };
  }

  const rawUidInput = String(input.uid || '').trim();
  if (!rawUidInput || rawUidInput.length < 3 || rawUidInput.length > 128 || /\s/.test(rawUidInput)) {
    return {
      httpStatus: 400,
      body: { success: false, status: 'FAILED', error: 'Enter a valid signed-in recipient Pi UID.' },
    };
  }

  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const db = getDb();
  db.a2uPayments = db.a2uPayments || [];

  let recipientUid = rawUidInput;
  const upperCandidate = normalizeWalletAddress(rawUidInput);
  if (/^G[A-Z2-7]{55}$/.test(upperCandidate)) {
    if (upperCandidate === EXCLUDED_MAINNET_REVIEW_WALLET) {
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: 'EXCLUDED_WALLET',
          error: `Excluded Mainnet review wallet (${EXCLUDED_MAINNET_REVIEW_WALLET}) cannot receive Testnet A2U payouts.`,
        },
      };
    }
    const resolved = resolveUidForWalletAddress(db, upperCandidate);
    if (!resolved) {
      return {
        httpStatus: 400,
        body: {
          success: false,
          status: 'WALLET_ADDRESS_NOT_UID',
          error: `Pi Platform /v2/payments requires a Pioneer UID, not a 56-char G... wallet address. No mapped UID exists yet for ${upperCandidate}; link its UID in the 5-Wallet Checklist or have the Pioneer sign in first.`,
        },
      };
    }
    recipientUid = resolved.uid;
    if (!expectedToAddress) {
      expectedToAddress = upperCandidate;
    }
  }

  const rawAmount = input.amount === undefined || input.amount === '' ? 0.1 : Number(input.amount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 10) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        status: 'FAILED',
        error: 'Testnet A2U amount must be > 0 and <= 10 Test-Pi.',
      },
    };
  }
  const amount = Math.round(rawAmount * 1e7) / 1e7;

  const memoRaw = String(input.memo || 'SIRWISE A2U test reward').trim() || 'SIRWISE A2U test reward';
  const memo = memoRaw.slice(0, 28);
  const idempotencyKey =
    String(input.idempotencyKey || '').trim() ||
    `a2u-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;

  const apiKey = resolveA2UApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, status: 'FAILED', error: 'Server PI_API_KEY is not configured.' },
    };
  }

  const walletSeed = resolveWalletSeed(deps);
  if (!walletSeed) {
    return {
      httpStatus: 500,
      body: { success: false, status: 'FAILED', error: 'Server PI_WALLET_SEED is not configured.' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;

  // Idempotent replay protection: never create duplicate payment for same idempotencyKey
  const existing = db.a2uPayments.find((p) => p.idempotencyKey === idempotencyKey);
  if (existing && existing.status !== 'failed') {
    return {
      httpStatus: 200,
      body: {
        success: true,
        idempotent: true,
        status: existing.status.toUpperCase(),
        paymentId: existing.paymentId,
        txid: existing.txid,
        recipientUid: existing.recipientUid,
        toAddress: existing.toAddress,
        amount: existing.amount,
        memo: existing.memo,
        network: existing.network || 'Pi Testnet',
      },
    };
  }

  if (inFlightA2uKeys.has(idempotencyKey) || inFlightA2uUids.has(recipientUid)) {
    return {
      httpStatus: 409,
      body: {
        success: false,
        status: 'DUPLICATE_BLOCKED',
        error: 'A payout for this request is already in progress. Please wait for completion.',
      },
    };
  }

  inFlightA2uKeys.add(idempotencyKey);
  inFlightA2uUids.add(recipientUid);

  const ts = nowTimestamp();
  const record: PiA2UPaymentRecord = {
    id: `A2U-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    idempotencyKey,
    recipientUid,
    amount,
    memo,
    network: 'Pi Testnet',
    status: 'creating',
    createdAt: ts,
    updatedAt: ts,
  };

  try {
    // Step 1: POST https://api.minepi.com/v2/payments (payment_type app_to_user)
    const basePaymentPayload = {
      payment_type: 'app_to_user',
      amount,
      memo,
      metadata: {
        type: 'a2u_reward',
        source: 'sirwise_admin',
        isTestnet: true,
        idempotencyKey,
      },
      uid: recipientUid,
    };

    const postCreatePayment = async (payloadObj: Record<string, any>) =>
      fetchWithTimeout(
        fetchImpl,
        `${PI_PLATFORM_API_BASE}/v2/payments`,
        {
          method: 'POST',
          headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ payment: payloadObj }),
        },
        8500
      );

    let createRes: Response;
    try {
      createRes = await postCreatePayment(basePaymentPayload);

      // Compatibility fallback if Pi Platform API schema rejects extra `payment_type` key
      if (createRes.status === 400 || createRes.status === 422) {
        const peekText = await createRes.clone().text().catch(() => '');
        if (/payment_type|unpermitted|unknown/i.test(peekText)) {
          const { payment_type: _ignored, ...standardPayload } = basePaymentPayload;
          createRes = await postCreatePayment(standardPayload);
        }
      }

      // If blocked by an ongoing incomplete server payment, clean up incomplete server payments and retry once
      if (!createRes.ok && (createRes.status === 400 || createRes.status === 409 || createRes.status === 422)) {
        const peekOngoing = await createRes.clone().text().catch(() => '');
        if (/ongoing\s*payment|incomplete/i.test(peekOngoing)) {
          await cleanupIncompleteServerPayments(deps);
          createRes = await postCreatePayment(basePaymentPayload);
        }
      }
    } catch (err: any) {
      record.status = 'failed';
      record.error = `Pi Platform A2U create timed out or failed: ${err?.message || 'network error'}`;
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: 504,
        body: { success: false, status: 'FAILED', recipientUid, amount, memo, error: record.error },
      };
    }

    if (!createRes.ok) {
      const errBody = await createRes.text().catch(() => '');
      record.status = 'failed';
      record.error = `Pi Platform A2U create failed (${createRes.status})${errBody ? `: ${errBody.slice(0, 220)}` : ''}`;
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: createRes.status >= 400 && createRes.status < 500 ? createRes.status : 502,
        body: { success: false, status: 'FAILED', recipientUid, amount, memo, error: record.error },
      };
    }

    const created: any = await createRes.json().catch(() => ({}));
    const paymentId = String(created?.identifier || '').trim();
    const toAddress = String(created?.to_address || '').trim();
    const fromAddress = String(created?.from_address || '').trim() || undefined;
    const remoteNetwork = String(created?.network || '').trim();

    const netCfg = getActiveNetworkConfig();
    if (remoteNetwork && remoteNetwork !== netCfg.networkName) {
      record.paymentId = paymentId || undefined;
      record.status = 'failed';
      record.error = `Blocked mismatched payment network "${remoteNetwork}" on ${netCfg.networkName} deployment.`;
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: 'BLOCKED',
          paymentId: paymentId || undefined,
          recipientUid,
          amount,
          memo,
          error: record.error,
        },
      };
    }

    if (!paymentId || !toAddress) {
      record.paymentId = paymentId || undefined;
      record.status = 'failed';
      record.error = 'Pi Platform did not return payment identifier and recipient to_address.';
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: 502,
        body: {
          success: false,
          status: 'FAILED',
          paymentId: paymentId || undefined,
          recipientUid,
          amount,
          memo,
          error: record.error,
        },
      };
    }

    if (normalizeWalletAddress(toAddress) === EXCLUDED_MAINNET_REVIEW_WALLET) {
      record.paymentId = paymentId || undefined;
      record.toAddress = toAddress;
      record.status = 'failed';
      record.error = `Blocked payout to excluded Mainnet review wallet (${EXCLUDED_MAINNET_REVIEW_WALLET}).`;
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: 403,
        body: {
          success: false,
          status: 'EXCLUDED_WALLET',
          paymentId: paymentId || undefined,
          recipientUid,
          toAddress,
          amount,
          memo,
          error: record.error,
        },
      };
    }

    if (expectedToAddress && normalizeWalletAddress(toAddress) !== expectedToAddress) {
      record.paymentId = paymentId;
      record.toAddress = toAddress;
      record.status = 'failed';
      record.error = `Wallet address mismatch: Pi Platform resolved ${toAddress} instead of requested ${expectedToAddress}.`;
      record.updatedAt = nowTimestamp();
      db.a2uPayments.unshift(record);
      saveDb(db);
      return {
        httpStatus: 409,
        body: {
          success: false,
          status: 'ADDRESS_MISMATCH',
          paymentId,
          recipientUid,
          toAddress,
          amount,
          memo,
          error: record.error,
        },
      };
    }

    record.paymentId = paymentId;
    record.toAddress = toAddress;
    record.network = remoteNetwork || netCfg.networkName;
    record.status = 'created';
    record.updatedAt = nowTimestamp();
    db.a2uPayments.unshift(record);
    recordPiWalletMapping(db, {
      walletAddress: toAddress,
      uid: recipientUid,
      source: 'a2u_create',
    });
    saveDb(db);

    // Step 2: Sign and submit transaction to Pi Testnet Horizon blockchain
    let txid = '';
    try {
      const submitFn = deps?.submitBlockchainTx || submitA2UTransactionDefault;
      txid = await submitFn({
        paymentId,
        toAddress,
        fromAddress,
        amount,
        seed: walletSeed,
      });
    } catch (err: any) {
      const msg = extractHorizonError(err);
      record.status = 'failed';
      record.error = msg;
      record.updatedAt = nowTimestamp();
      saveDb(db);
      return {
        httpStatus: 502,
        body: {
          success: false,
          status: 'BLOCKCHAIN_FAILED',
          paymentId,
          recipientUid,
          toAddress,
          amount,
          memo,
          error: msg,
        },
      };
    }

    record.txid = txid;
    record.status = 'submitted';
    record.updatedAt = nowTimestamp();
    saveDb(db);

    // Step 3: Complete payment on Pi Platform API with txid
    let completeRes: Response;
    try {
      completeRes = await fetchWithTimeout(
        fetchImpl,
        `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}/complete`,
        {
          method: 'POST',
          headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ txid }),
        },
        8500
      );
    } catch (err: any) {
      const msg = `Pi Platform A2U complete timed out after blockchain tx (${txid}): ${err?.message || 'network error'}`;
      record.status = 'failed';
      record.error = msg;
      record.updatedAt = nowTimestamp();
      saveDb(db);
      return {
        httpStatus: 504,
        body: {
          success: false,
          status: 'COMPLETE_FAILED',
          paymentId,
          txid,
          recipientUid,
          toAddress,
          amount,
          memo,
          error: msg,
        },
      };
    }

    if (!completeRes.ok) {
      const errBody = await completeRes.text().catch(() => '');
      const msg = `Pi Platform A2U complete failed (${completeRes.status})${errBody ? `: ${errBody.slice(0, 200)}` : ''}`;
      record.status = 'failed';
      record.error = msg;
      record.updatedAt = nowTimestamp();
      saveDb(db);
      return {
        httpStatus: 502,
        body: {
          success: false,
          status: 'COMPLETE_FAILED',
          paymentId,
          txid,
          recipientUid,
          toAddress,
          amount,
          memo,
          error: msg,
        },
      };
    }

    record.status = 'completed';
    record.completedAt = nowTimestamp();
    record.updatedAt = record.completedAt;
    db.auditLogs = db.auditLogs || [];
    db.auditLogs.unshift({
      id: `AL-${Date.now()}`,
      action: `Pi A2U Testnet payout completed: ${paymentId} (txid ${txid}) -> UID ${recipientUid} (${amount} Test-Pi).`,
      timestamp: record.completedAt,
      user: input.initiatedBy || 'ADMINISTRATOR',
      severity: 'info',
    });
    saveDb(db);

    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'COMPLETED',
        paymentId,
        txid,
        recipientUid,
        toAddress,
        amount,
        memo,
        network: record.network,
        completedAt: record.completedAt,
      },
    };
  } finally {
    inFlightA2uKeys.delete(idempotencyKey);
    inFlightA2uUids.delete(recipientUid);
  }
}

export interface BatchA2URecipientInput {
  walletAddress?: string;
  uid?: string;
  amount?: number | string;
  memo?: string;
}

export interface BatchA2URecipientResult {
  walletAddress: string | null;
  uid: string | null;
  amount: number;
  memo: string;
  paymentId: string | null;
  txid: string | null;
  status: 'completed' | 'failed' | 'skipped';
  error: string | null;
}

export async function runSequentialPiA2UPayouts(
  input: {
    recipients?: BatchA2URecipientInput[];
    onlyMapped?: boolean;
    initiatedBy?: string;
  },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  if (!isTestnetSandboxStrictlyTrue()) {
    return {
      httpStatus: 403,
      body: {
        success: false,
        status: 'TESTNET_REQUIRED',
        error: 'Sequential A2U runner is restricted to Testnet only. Set PI_SANDBOX, VITE_PI_SANDBOX, or NEXT_PUBLIC_PI_SANDBOX to "true".',
      },
    };
  }

  const onlyMapped = Boolean(input?.onlyMapped);
  const rawRecipients = input?.recipients;
  if (!Array.isArray(rawRecipients) || rawRecipients.length === 0) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        error: 'Provide a non-empty `recipients` array of 1 to 5 unique { walletAddress, amount, memo } entries.',
      },
    };
  }

  if (rawRecipients.length > 5) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        error: 'A maximum of 5 unique recipients is allowed per sequential A2U batch.',
      },
    };
  }

  const dbForLookup = (deps?.getDb || getDatabase)();
  const seenWallets = new Set<string>();
  const seenUids = new Set<string>();
  const validatedRecipients: Array<{
    walletAddress: string | null;
    uid: string | null;
    amount: number;
    memo: string;
  }> = [];

  for (let idx = 0; idx < rawRecipients.length; idx++) {
    const item = rawRecipients[idx] || {};
    const walletAddressRaw = normalizeWalletAddress(item.walletAddress);
    const explicitUid = String(item.uid || '').trim();

    if (!walletAddressRaw && !explicitUid) {
      return {
        httpStatus: 400,
        body: {
          success: false,
          error: `Recipient #${idx + 1} must provide a Testnet walletAddress (or Pioneer uid).`,
        },
      };
    }

    let walletAddress: string | null = null;
    if (walletAddressRaw) {
      if (walletAddressRaw === EXCLUDED_MAINNET_REVIEW_WALLET) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Excluded Mainnet review wallet rejected (${EXCLUDED_MAINNET_REVIEW_WALLET}). Only Testnet wallets are permitted.`,
          },
        };
      }
      if (!(await isValidPiWalletAddress(walletAddressRaw))) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Recipient #${idx + 1} has an invalid Pi walletAddress (${walletAddressRaw}).`,
          },
        };
      }
      if (seenWallets.has(walletAddressRaw)) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Duplicate walletAddress rejected (${walletAddressRaw}). All recipients must be unique wallets.`,
          },
        };
      }
      seenWallets.add(walletAddressRaw);
      walletAddress = walletAddressRaw;
    }

    let resolvedUid: string | null = null;
    if (explicitUid) {
      if (explicitUid.length < 3 || explicitUid.length > 128 || /\s/.test(explicitUid)) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Recipient #${idx + 1} has an invalid Pi UID.`,
          },
        };
      }
      if (/^G[A-Z2-7]{55}$/.test(explicitUid.toUpperCase())) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Recipient #${idx + 1} UID field contains a G... wallet address instead of a Pioneer UID.`,
          },
        };
      }
      resolvedUid = explicitUid;
    } else if (walletAddress) {
      const mapped = resolveUidForWalletAddress(dbForLookup, walletAddress);
      resolvedUid = mapped ? mapped.uid : null;
    }

    if (resolvedUid) {
      if (seenUids.has(resolvedUid)) {
        return {
          httpStatus: 400,
          body: {
            success: false,
            error: `Duplicate recipient UID rejected (${resolvedUid}). All recipients must be unique Pioneers.`,
          },
        };
      }
      seenUids.add(resolvedUid);
    }

    const rawAmount = item.amount === undefined || item.amount === '' ? 0.1 : Number(item.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 10) {
      return {
        httpStatus: 400,
        body: {
          success: false,
          error: `Recipient ${walletAddress || resolvedUid} amount must be > 0 and <= 10 Test-Pi.`,
        },
      };
    }
    const amount = Math.round(rawAmount * 1e7) / 1e7;
    const memo = (String(item.memo || 'SIRWISE A2U test reward').trim() || 'SIRWISE A2U test reward').slice(0, 28);
    validatedRecipients.push({ walletAddress, uid: resolvedUid, amount, memo });
  }

  if (onlyMapped && validatedRecipients.every((r) => !r.uid)) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        status: 'NO_MAPPED_WALLETS',
        error: 'No MAPPED wallets ready to execute yet. Have at least one Pioneer sign in or save a UID mapping first.',
      },
    };
  }

  const apiKey = resolveA2UApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_API_KEY is not configured.' },
    };
  }

  const walletSeed = resolveWalletSeed(deps);
  if (!walletSeed) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_WALLET_SEED is not configured.' },
    };
  }

  // Validate seed format upfront before touching Pi Platform API
  try {
    const { Keypair } = await import('@stellar/stellar-sdk');
    deriveKeypairFromSeed(walletSeed, Keypair);
  } catch (err: any) {
    return {
      httpStatus: 500,
      body: { success: false, error: err?.message || 'Invalid PI_WALLET_SEED format on server.' },
    };
  }

  const cleanedIncompletePayments: CleanedIncompletePaymentItem[] = [];
  const results: BatchA2URecipientResult[] = [];
  const batchRunId = `batch-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  for (let i = 0; i < validatedRecipients.length; i++) {
    const target = validatedRecipients[i];

    // If Pi Platform A2U requires a Pioneer UID and no stored Pi.authenticate UID mapping exists yet, fail or skip this item cleanly (never fake or guess UIDs)
    if (!target.uid) {
      results.push({
        walletAddress: target.walletAddress,
        uid: null,
        amount: target.amount,
        memo: target.memo,
        paymentId: null,
        txid: null,
        status: onlyMapped ? 'skipped' : 'failed',
        error: onlyMapped
          ? `Skipped (UNMAPPED): No mapped Pioneer uid found for ${target.walletAddress} yet.`
          : `No mapped Pioneer uid found for walletAddress ${target.walletAddress} from prior Pi.authenticate logins. Have that Pioneer sign in first (or link uid) so Pi Platform /v2/payments can target that account.`,
      });
      continue;
    }

    // Step 0: Resolve any incomplete server payment (complete if txid exists, cancel otherwise) before creating the next A2U payment
    const cleanup = await cleanupIncompleteServerPayments(deps);
    if (cleanup.cleaned.length > 0) {
      cleanedIncompletePayments.push(...cleanup.cleaned);
    }

    // Steps 1-3 sequentially with await: create -> submit to Pi Testnet Horizon -> complete
    const res = await sendPiA2UPayment(
      {
        uid: target.uid,
        ...(target.walletAddress ? { expectedToAddress: target.walletAddress } : {}),
        amount: target.amount,
        memo: target.memo,
        idempotencyKey: `${batchRunId}-${i + 1}`,
        initiatedBy: input.initiatedBy || 'ADMIN_BATCH_RUNNER',
      },
      deps
    );

    const succeeded = res.httpStatus === 200 && Boolean(res.body?.success);
    results.push({
      walletAddress: res.body?.toAddress
        ? String(res.body.toAddress)
        : target.walletAddress,
      uid: target.uid,
      amount: target.amount,
      memo: target.memo,
      paymentId: res.body?.paymentId ? String(res.body.paymentId) : null,
      txid: res.body?.txid ? String(res.body.txid) : null,
      status: succeeded ? 'completed' : 'failed',
      error: succeeded ? null : String(res.body?.error || 'A2U payout failed'),
    });
  }

  const completedCount = results.filter((r) => r.status === 'completed').length;
  const skippedCount = results.filter((r) => r.status === 'skipped').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;

  const db = (deps?.getDb || getDatabase)();
  const uniqueCompletedUids = Array.from(
    new Set((db.a2uPayments || []).filter((p) => p.status === 'completed').map((p) => p.recipientUid))
  );

  return {
    httpStatus: 200,
    body: {
      success: failedCount === 0 && (!onlyMapped || completedCount > 0),
      network: 'Pi Testnet',
      excludedMainnetWallet: EXCLUDED_MAINNET_REVIEW_WALLET,
      totalCount: results.length,
      completedCount,
      skippedCount,
      failedCount,
      cleanedIncompletePayments,
      uniqueCompletedUids,
      totalUniqueWalletsCompleted: uniqueCompletedUids.length,
      results,
    },
  };
}
