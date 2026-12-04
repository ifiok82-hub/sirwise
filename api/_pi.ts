import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getDatabase,
  saveDatabase,
  getProductsList,
  type DatabaseSchema,
  type PiPaymentRecord,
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
}

export interface PiActionResult {
  httpStatus: number;
  body: Record<string, any>;
}

function resolveApiKey(deps?: PiServiceDeps): string {
  if (deps && typeof deps.apiKey === 'string') return deps.apiKey;
  const raw = String(process.env.PI_NETWORK_API_KEY || '').trim();
  if (raw && !isMissingApiKey(raw)) {
    return raw;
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
      host === 'sirwisexa1186.pinet.com' ||
      host === 'sirwise.vercel.app' ||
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
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 4200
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
  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchImpl,
      `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Key ${apiKey}`,
        },
      }
    );
  } catch (err: any) {
    return {
      ok: false,
      httpStatus: 504,
      error: `Pi Platform payment lookup timed out or failed: ${err?.message || 'network error'}`,
    };
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      httpStatus: res.status === 404 ? 404 : 502,
      error: `Pi Platform payment lookup failed (${res.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`,
    };
  }

  const payment = (await res.json()) as PiPlatformPayment;
  if (!payment || payment.identifier !== paymentId) {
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
  const paymentId = String(input.paymentId || '').trim();
  console.log('Approve called', paymentId || '(missing paymentId)');
  if (!paymentId) {
    console.error('Approve failed', 'Missing paymentId');
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  const apiKey = resolveApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    console.error('Approve failed', 'Server PI_NETWORK_API_KEY is not configured');
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_NETWORK_API_KEY is not configured' },
    };
  }

  const fetchImpl = deps?.fetchImpl || fetch;
  const getDb = deps?.getDb || getDatabase;
  const saveDb = deps?.saveDb || saveDatabase;
  const getProducts = deps?.getProducts || getProductsList;

  const lookup = await fetchPiPayment(paymentId, apiKey, fetchImpl);
  if (!lookup.ok) {
    console.error('Approve failed', paymentId, lookup.error);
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
    console.error('Approve failed', paymentId, 'Payment has been cancelled');
    return { httpStatus: 400, body: { success: false, error: 'Payment has been cancelled' } };
  }

  if (input.expectedUserUid && payment.user_uid !== input.expectedUserUid) {
    console.error('Approve failed', paymentId, 'user_uid mismatch');
    return { httpStatus: 403, body: { success: false, error: 'Payment user_uid does not match authenticated user' } };
  }

  const validation = validatePaymentAgainstCatalog(payment, getProducts(), input.productIdHint);
  if (!validation.ok) {
    console.error('Approve failed', paymentId, validation.error);
    return { httpStatus: validation.httpStatus, body: { success: false, error: validation.error } };
  }

  const db = getDb();
  db.piPayments = db.piPayments || [];
  let record = db.piPayments.find((r) => r.paymentId === paymentId);

  if (record && (record.status === 'approved' || record.status === 'completed')) {
    console.log('Approve success', paymentId, '(idempotent)');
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
    let approveRes: Response;
    try {
      approveRes = await fetchWithTimeout(
        fetchImpl,
        `${PI_PLATFORM_API_BASE}/v2/payments/${encodeURIComponent(paymentId)}/approve`,
        {
          method: 'POST',
          headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json',
          },
        }
      );
    } catch (err: any) {
      const msg = `Pi approve timed out or failed: ${err?.message || 'network error'}`;
      console.error('Approve failed', paymentId, msg);
      return { httpStatus: 504, body: { success: false, error: msg } };
    }

    if (!approveRes.ok) {
      const errText = await approveRes.text().catch(() => '');
      const msg = `Pi approve failed (${approveRes.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`;
      console.error('Approve failed', paymentId, msg);
      return {
        httpStatus: 502,
        body: {
          success: false,
          error: msg,
        },
      };
    }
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
  console.log('Approve success', paymentId);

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
  const paymentId = String(input.paymentId || '').trim();
  const txid = String(input.txid || '').trim();
  if (!paymentId || !txid) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId or txid' } };
  }

  const apiKey = resolveApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_NETWORK_API_KEY is not configured' },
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
        }
      );
    } catch (err: any) {
      return {
        httpStatus: 504,
        body: {
          success: false,
          error: `Pi complete timed out or failed: ${err?.message || 'network error'}`,
        },
      };
    }

    if (!completeRes.ok) {
      const errText = await completeRes.text().catch(() => '');
      return {
        httpStatus: 502,
        body: {
          success: false,
          verified: false,
          error: `Pi complete failed (${completeRes.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`,
        },
      };
    }

    const completedPayload = (await completeRes.json().catch(() => null)) as PiPlatformPayment | null;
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
  const paymentId = String(input.paymentId || '').trim();
  if (!paymentId) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  const apiKey = resolveApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_NETWORK_API_KEY is not configured' },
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
  const paymentId = String(input.paymentId || '').trim();
  if (!paymentId) {
    return { httpStatus: 400, body: { success: false, error: 'Missing paymentId' } };
  }

  const apiKey = resolveApiKey(deps);
  if (isMissingApiKey(apiKey)) {
    return {
      httpStatus: 500,
      body: { success: false, error: 'Server PI_NETWORK_API_KEY is not configured' },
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
