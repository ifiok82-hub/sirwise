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

export interface PiPlatformPayment {
  identifier: string;
  user_uid: string;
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
  if (!record) {
    record = {
      paymentId,
      userUid: payment.user_uid,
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
  if (!record) {
    record = {
      paymentId,
      txid,
      userUid: payment.user_uid,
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
    payments: payments.slice(0, 50),
  };
}

export async function sendPiA2UPayment(
  input: {
    uid?: string;
    amount?: number | string;
    memo?: string;
    idempotencyKey?: string;
    initiatedBy?: string;
  },
  deps?: PiServiceDeps
): Promise<PiActionResult> {
  const recipientUid = String(input.uid || '').trim();
  if (!recipientUid || recipientUid.length < 3 || recipientUid.length > 128 || /\s/.test(recipientUid)) {
    return {
      httpStatus: 400,
      body: { success: false, status: 'FAILED', error: 'Enter a valid signed-in recipient Pi UID.' },
    };
  }

  const rawAmount = input.amount === undefined || input.amount === '' ? 0.1 : Number(input.amount);
  if (!Number.isFinite(rawAmount) || rawAmount < 0.01 || rawAmount > 10) {
    return {
      httpStatus: 400,
      body: {
        success: false,
        status: 'FAILED',
        error: 'Testnet A2U amount must be between 0.01 and 10 Test-Pi.',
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
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;

  const db = getDb();
  db.a2uPayments = db.a2uPayments || [];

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

    let createRes: Response;
    try {
      createRes = await fetchWithTimeout(
        fetchImpl,
        `${PI_PLATFORM_API_BASE}/v2/payments`,
        {
          method: 'POST',
          headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ payment: basePaymentPayload }),
        },
        8500
      );

      // Compatibility fallback if Pi Platform API schema rejects extra `payment_type` key
      if (createRes.status === 400 || createRes.status === 422) {
        const peekText = await createRes.clone().text().catch(() => '');
        if (/payment_type|unpermitted|unknown/i.test(peekText)) {
          const { payment_type: _ignored, ...standardPayload } = basePaymentPayload;
          createRes = await fetchWithTimeout(
            fetchImpl,
            `${PI_PLATFORM_API_BASE}/v2/payments`,
            {
              method: 'POST',
              headers: {
                Authorization: `Key ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ payment: standardPayload }),
            },
            8500
          );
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

    record.paymentId = paymentId;
    record.toAddress = toAddress;
    record.network = remoteNetwork || netCfg.networkName;
    record.status = 'created';
    record.updatedAt = nowTimestamp();
    db.a2uPayments.unshift(record);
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
