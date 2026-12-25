import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  approvePiPayment,
  completePiPayment,
  handleIncompletePiPayment,
  verifyRecordedPayment,
  authorizeProductDownload,
  getAdminAuthStatus,
  claimAdminPassword,
  verifyAdminLogin,
  verifyAdminBearerToken,
  sendPiA2UPayment,
  runSequentialPiA2UPayouts,
  cleanupIncompleteServerPayments,
  getA2UStatusSummary,
  getA2UReadinessReport,
  EXCLUDED_MAINNET_REVIEW_WALLET,
  TESTNET_FOUR_CHECKLIST_WALLETS,
  TESTNET_FIVE_CHECKLIST_WALLETS,
  linkPiWalletMapping,
  type PiPlatformPayment,
} from '../api/_pi.js';
import piHandler from '../api/pi.js';
import { getProductsList, type DatabaseSchema } from '../api/_store.js';

const TEST_ONLY_KEY = 'test-mock-pi-key-not-real';

function createMemoryStore(initial?: Partial<DatabaseSchema>) {
  let db: DatabaseSchema = {
    users: [],
    auditLogs: [],
    downloads: [],
    piPayments: [],
    entitlements: [],
    ...initial,
  };
  return {
    getDb: () => db,
    saveDb: (next: DatabaseSchema) => {
      db = next;
    },
    read: () => db,
  };
}

function createMockPiFetch(
  paymentMap: Record<string, PiPlatformPayment>,
  calls: Array<{ method: string; url: string; body?: string }>
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body });

    const match = url.match(/\/v2\/payments\/([^/]+)(?:\/(approve|complete|cancel))?$/);
    if (!match) {
      return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
    }

    const paymentId = decodeURIComponent(match[1]);
    const action = match[2];
    const payment = paymentMap[paymentId];
    if (!payment) {
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    }

    if (method === 'GET' && !action) {
      return new Response(JSON.stringify(payment), { status: 200 });
    }

    if (method === 'POST' && action === 'approve') {
      payment.status = { ...(payment.status || {}), developer_approved: true };
      return new Response(JSON.stringify(payment), { status: 200 });
    }

    if (method === 'POST' && action === 'complete') {
      payment.status = { ...(payment.status || {}), developer_completed: true };
      return new Response(JSON.stringify(payment), { status: 200 });
    }

    if (method === 'POST' && action === 'cancel') {
      payment.status = { ...(payment.status || {}), cancelled: true };
      return new Response(JSON.stringify(payment), { status: 200 });
    }

    return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405 });
  }) as typeof fetch;
}

test('fails closed with HTTP 500 when PI_NETWORK_API_KEY is missing or invalid', async () => {
  const store = createMemoryStore();
  const res = await approvePiPayment(
    { paymentId: 'pay_1', expectedUserUid: 'uid_1', productIdHint: 'prod-ebook-sovereign' },
    { apiKey: '', getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(res.httpStatus, 500);
  assert.equal(res.body.success, false);
  assert.equal(store.read().piPayments?.length, 0);
  assert.equal(store.read().entitlements?.length, 0);
});

test('authoritative U2A approve + complete validates catalog price and grants entitlement once', async () => {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    pay_valid_1: {
      identifier: 'pay_valid_1',
      user_uid: 'uid_pioneer_1',
      amount: 5, // matches prod-ebook-sovereign pricePI = 5
      direction: 'user_to_app',
      network: 'Pi Testnet',
      metadata: { productId: 'prod-ebook-sovereign' },
      status: { developer_approved: false, transaction_verified: false, developer_completed: false },
      transaction: null,
    },
  };
  const fetchImpl = createMockPiFetch(paymentMap, calls);

  const approveRes = await approvePiPayment(
    { paymentId: 'pay_valid_1', expectedUserUid: 'uid_pioneer_1', productIdHint: 'prod-ebook-sovereign' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(approveRes.httpStatus, 200);
  assert.equal(approveRes.body.status, 'APPROVED');
  assert.equal(store.read().entitlements?.length, 0);

  // Idempotent approve retry does not call /approve again
  const approveRetry = await approvePiPayment(
    { paymentId: 'pay_valid_1', expectedUserUid: 'uid_pioneer_1', productIdHint: 'prod-ebook-sovereign' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(approveRetry.httpStatus, 200);
  assert.equal(approveRetry.body.idempotent, true);
  assert.equal(calls.filter((c) => c.url.endsWith('/approve')).length, 1);

  // Simulate blockchain submission on Pi Platform
  paymentMap.pay_valid_1.status = {
    developer_approved: true,
    transaction_verified: true,
    developer_completed: false,
  };
  paymentMap.pay_valid_1.transaction = { txid: 'tx_chain_1', verified: true };

  const completeRes = await completePiPayment(
    {
      paymentId: 'pay_valid_1',
      txid: 'tx_chain_1',
      expectedUserUid: 'uid_pioneer_1',
      productIdHint: 'prod-ebook-sovereign',
      email: 'goyedagosmessenterprise@gmail.com',
      name: 'Ifiok Enyiema',
    },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(completeRes.httpStatus, 200);
  assert.equal(completeRes.body.verified, true);
  assert.equal(completeRes.body.entitlementGranted, true);
  assert.equal(store.read().entitlements?.length, 1);
  assert.equal(store.read().entitlements?.[0].productId, 'prod-ebook-sovereign');

  // Idempotent complete retry does not call /complete again or duplicate entitlement
  const completeRetry = await completePiPayment(
    {
      paymentId: 'pay_valid_1',
      txid: 'tx_chain_1',
      expectedUserUid: 'uid_pioneer_1',
      productIdHint: 'prod-ebook-sovereign',
    },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(completeRetry.httpStatus, 200);
  assert.equal(completeRetry.body.alreadyFulfilled, true);
  assert.equal(completeRetry.body.entitlementGranted, false);
  assert.equal(calls.filter((c) => c.url.endsWith('/complete')).length, 1);
  assert.equal(store.read().entitlements?.length, 1);

  // Conflicting txid on already-fulfilled payment is rejected (409)
  const conflictRetry = await completePiPayment(
    { paymentId: 'pay_valid_1', txid: 'tx_other' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(conflictRetry.httpStatus, 409);

  // verifyRecordedPayment accepts fulfilled reference and rejects unknown references
  const verifiedCheck = verifyRecordedPayment({ reference: 'tx_chain_1' }, { getDb: store.getDb });
  assert.equal(verifiedCheck.httpStatus, 200);
  assert.equal(verifiedCheck.body.success, true);

  const bogusCheck = verifyRecordedPayment({ reference: 'tx_fake_999' }, { getDb: store.getDb });
  assert.equal(bogusCheck.httpStatus, 403);
  assert.equal(bogusCheck.body.success, false);
});

test('rejects tampered amount, wrong direction, uid mismatch, and txid mismatch without calling approve/complete', async () => {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    pay_underpaid: {
      identifier: 'pay_underpaid',
      user_uid: 'uid_1',
      amount: 1, // tampered: prod-course-mba costs 10 Pi
      direction: 'user_to_app',
      metadata: { productId: 'prod-course-mba' },
      status: {},
    },
    pay_a2u: {
      identifier: 'pay_a2u',
      user_uid: 'uid_1',
      amount: 10,
      direction: 'app_to_user',
      metadata: { productId: 'prod-course-mba' },
      status: {},
    },
    pay_uid_mismatch: {
      identifier: 'pay_uid_mismatch',
      user_uid: 'uid_real',
      amount: 10,
      direction: 'user_to_app',
      metadata: { productId: 'prod-course-mba' },
      status: {},
    },
    pay_tx_mismatch: {
      identifier: 'pay_tx_mismatch',
      user_uid: 'uid_1',
      amount: 10,
      direction: 'user_to_app',
      metadata: { productId: 'prod-course-mba' },
      status: { developer_approved: true, transaction_verified: true },
      transaction: { txid: 'tx_real', verified: true },
    },
  };
  const fetchImpl = createMockPiFetch(paymentMap, calls);

  const r1 = await approvePiPayment(
    { paymentId: 'pay_underpaid', expectedUserUid: 'uid_1', productIdHint: 'prod-course-mba' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(r1.httpStatus, 400);

  const r2 = await approvePiPayment(
    { paymentId: 'pay_a2u', expectedUserUid: 'uid_1', productIdHint: 'prod-course-mba' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(r2.httpStatus, 400);

  const r3 = await approvePiPayment(
    { paymentId: 'pay_uid_mismatch', expectedUserUid: 'uid_spoof', productIdHint: 'prod-course-mba' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(r3.httpStatus, 403);

  const r4 = await completePiPayment(
    { paymentId: 'pay_tx_mismatch', txid: 'tx_forged', expectedUserUid: 'uid_1' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(r4.httpStatus, 400);

  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  assert.equal(store.read().entitlements?.length, 0);
});

test('incomplete payment handler completes with txid and cancels without txid', async () => {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    pay_inc_complete: {
      identifier: 'pay_inc_complete',
      user_uid: 'uid_inc_1',
      amount: 6, // prod-temp-pitch pricePI = 6
      direction: 'user_to_app',
      metadata: { productId: 'prod-temp-pitch' },
      status: { developer_approved: true, transaction_verified: true, developer_completed: false },
      transaction: { txid: 'tx_inc_1', verified: true },
    },
    pay_inc_cancel: {
      identifier: 'pay_inc_cancel',
      user_uid: 'uid_inc_1',
      amount: 6,
      direction: 'user_to_app',
      metadata: { productId: 'prod-temp-pitch' },
      status: { developer_approved: true, transaction_verified: false, developer_completed: false },
      transaction: null,
    },
  };
  const fetchImpl = createMockPiFetch(paymentMap, calls);

  const resComplete = await handleIncompletePiPayment(
    { paymentId: 'pay_inc_complete', expectedUserUid: 'uid_inc_1' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(resComplete.httpStatus, 200);
  assert.equal(resComplete.body.verified, true);
  assert.equal(store.read().entitlements?.length, 1);

  const resCancel = await handleIncompletePiPayment(
    { paymentId: 'pay_inc_cancel', expectedUserUid: 'uid_inc_1' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(resCancel.httpStatus, 200);
  assert.equal(resCancel.body.status, 'CANCELLED');
  assert.equal(calls.some((c) => c.url.endsWith('/pay_inc_cancel/cancel')), true);
  assert.equal(store.read().entitlements?.length, 1);
});

test('admin diagnostic payment (1 Pi) never unlocks storefront entitlements', async () => {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    pay_admin_1: {
      identifier: 'pay_admin_1',
      user_uid: 'uid_admin',
      amount: 1,
      direction: 'user_to_app',
      metadata: { adminTest: true, isTestnet: true },
      status: { developer_approved: true, transaction_verified: true, developer_completed: false },
      transaction: { txid: 'tx_admin_1', verified: true },
    },
  };
  const fetchImpl = createMockPiFetch(paymentMap, calls);

  const res = await completePiPayment(
    { paymentId: 'pay_admin_1', txid: 'tx_admin_1', expectedUserUid: 'uid_admin' },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.verified, true);
  assert.equal(res.body.entitlementGranted, false);
  assert.equal(store.read().entitlements?.length, 0);
});

test('uses unified PI_API_KEY > PI_NETWORK_API_KEY priority, trims whitespace/newlines, and emits payment_not_found on 404', async () => {
  const prevNet = process.env.PI_NETWORK_API_KEY;
  const prevPrimary = process.env.PI_API_KEY;
  process.env.PI_API_KEY = `  \n${TEST_ONLY_KEY}\r\n  `;
  process.env.PI_NETWORK_API_KEY = 'stale-wrong-app-key';

  try {
    const store = createMemoryStore();
    const seenUrls: string[] = [];
    const seenAuthHeaders: string[] = [];
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seenUrls.push(String(url));
      seenAuthHeaders.push(String((init?.headers as Record<string, string>)?.Authorization || ''));
      return new Response(
        JSON.stringify({ error: 'payment_not_found', error_message: 'No payment found with this identifier' }),
        { status: 404 }
      );
    }) as typeof fetch;

    const res = await approvePiPayment(
      { paymentId: '  pay_from_other_domain\n  ', productIdHint: 'prod-course-mba' },
      { fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
    );
    assert.equal(seenAuthHeaders[0], `Key ${TEST_ONLY_KEY}`);
    assert.equal(seenUrls[0], 'https://api.minepi.com/v2/payments/pay_from_other_domain');
    assert.equal(res.httpStatus, 404);
    assert.equal(res.body.code, 'payment_not_found');

    // Falls back cleanly to PI_NETWORK_API_KEY when PI_API_KEY is unset/blank
    process.env.PI_API_KEY = '   ';
    process.env.PI_NETWORK_API_KEY = `"${TEST_ONLY_KEY}"`;
    const seenFallbackHeaders: string[] = [];
    const fallbackFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenFallbackHeaders.push(String((init?.headers as Record<string, string>)?.Authorization || ''));
      return new Response(
        JSON.stringify({ error: 'payment_not_found', error_message: 'No payment found with this identifier' }),
        { status: 404 }
      );
    }) as typeof fetch;
    await approvePiPayment(
      { paymentId: 'pay_fallback_1', productIdHint: 'prod-course-mba' },
      { fetchImpl: fallbackFetch, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
    );
    assert.equal(seenFallbackHeaders[0], `Key ${TEST_ONLY_KEY}`);
  } finally {
    if (prevNet === undefined) delete process.env.PI_NETWORK_API_KEY;
    else process.env.PI_NETWORK_API_KEY = prevNet;
    if (prevPrimary === undefined) delete process.env.PI_API_KEY;
    else process.env.PI_API_KEY = prevPrimary;
  }
});

test('locks all downloads with 403 until Pi payment verified and scopes downloadToken to paid product only', async () => {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    pay_pdf_1: {
      identifier: 'pay_pdf_1',
      user_uid: 'uid_buyer_1',
      amount: 5,
      direction: 'user_to_app',
      network: 'Pi Testnet',
      metadata: { productId: 'prod-ebook-sovereign' },
      status: { developer_approved: true, transaction_verified: true, developer_completed: false },
      transaction: { txid: 'tx_pdf_1', verified: true },
    },
  };
  const fetchImpl = createMockPiFetch(paymentMap, calls);

  // Before payment: direct URL returns 403
  const lockedRes = await authorizeProductDownload(
    { filename: 'sirwise-sovereign-wealth-guide.pdf' },
    { apiKey: TEST_ONLY_KEY, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(lockedRes.ok, false);
  if (!lockedRes.ok) assert.equal(lockedRes.httpStatus, 403);

  // Verify payment for prod-ebook-sovereign only
  const completeRes = await completePiPayment(
    {
      paymentId: 'pay_pdf_1',
      txid: 'tx_pdf_1',
      expectedUserUid: 'uid_buyer_1',
      productIdHint: 'prod-ebook-sovereign',
    },
    { apiKey: TEST_ONLY_KEY, fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(completeRes.httpStatus, 200);
  assert.equal(completeRes.body.verified, true);
  assert.ok(completeRes.body.downloadToken);

  // Paid product unlocks with real multi-page PDF
  const unlockedRes = await authorizeProductDownload(
    {
      filename: 'sirwise-sovereign-wealth-guide.pdf',
      productId: 'prod-ebook-sovereign',
      paymentId: 'pay_pdf_1',
      token: String(completeRes.body.downloadToken),
    },
    { apiKey: TEST_ONLY_KEY, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(unlockedRes.ok, true);

  // Unpaid product stays 403 even if buyer reuses paymentId/token from another product
  const crossProductRes = await authorizeProductDownload(
    {
      filename: 'sirwise-mba-program-kit.pdf',
      productId: 'prod-course-mba',
      paymentId: 'pay_pdf_1',
      token: String(completeRes.body.downloadToken),
    },
    { apiKey: TEST_ONLY_KEY, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
  );
  assert.equal(crossProductRes.ok, false);
  if (!crossProductRes.ok) assert.equal(crossProductRes.httpStatus, 403);
});

test('every catalog product maps to a real valid multi-page PDF in public/downloads/', () => {
  const products = getProductsList();
  assert.equal(products.length, 8);
  for (const prod of products) {
    assert.ok(prod.downloadUrl.startsWith('/downloads/') && prod.downloadUrl.endsWith('.pdf'));
    const fullPath = path.resolve(process.cwd(), 'public', 'downloads', path.basename(prod.downloadUrl));
    assert.equal(fs.existsSync(fullPath), true, `Missing PDF for ${prod.id}`);
    const buf = fs.readFileSync(fullPath);
    assert.ok(buf.length > 20 * 1024, `Expected > 20KB PDF for ${prod.id}, got ${buf.length} bytes`);
    const content = buf.toString('latin1');
    assert.ok(content.startsWith('%PDF-1.4'), `Invalid PDF header for ${prod.id}`);
    const pageMatches = content.match(/\/Type\s*\/Page\b/g) || [];
    assert.ok(pageMatches.length >= 5, `Expected >= 5 pages for ${prod.id}, got ${pageMatches.length}`);
  }
});

test('consolidated /api/pi handler dispatches config and products cleanly', async () => {
  const createMockRes = () => {
    let statusCode = 200;
    let payload: unknown;
    const headers: Record<string, string | string[]> = {};
    const res: any = {
      setHeader(name: string, val: string | string[]) {
        headers[name.toLowerCase()] = val;
        return res;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        payload = data;
      },
      send(data: unknown) {
        payload = data;
      },
    };
    return { res, read: () => ({ statusCode, payload, headers }) };
  };

  const cfg = createMockRes();
  await piHandler({ method: 'GET', query: { action: 'config' }, headers: {} } as any, cfg.res);
  assert.equal(cfg.read().statusCode, 200);
  assert.equal((cfg.read().payload as any).PI_TESTNET_ENABLED, true);

  const prods = createMockRes();
  await piHandler({ method: 'GET', query: { action: 'products' }, headers: {} } as any, prods.res);
  assert.equal(prods.read().statusCode, 200);
  assert.equal((prods.read().payload as any[]).length, 8);

  const pinetCors = createMockRes();
  await piHandler(
    { method: 'OPTIONS', query: {}, headers: { origin: 'https://sirwisexa1186.pinet.com' } } as any,
    pinetCors.res
  );
  assert.equal(pinetCors.read().statusCode, 204);
  assert.equal(pinetCors.read().headers['access-control-allow-origin'], 'https://sirwisexa1186.pinet.com');

  const vercelCors = createMockRes();
  await piHandler(
    { method: 'OPTIONS', query: {}, headers: { origin: 'https://sirwise.vercel.app' } } as any,
    vercelCors.res
  );
  assert.equal(vercelCors.read().statusCode, 204);
  assert.equal(vercelCors.read().headers['access-control-allow-origin'], 'https://sirwise.vercel.app');
});

test('admin auth enforces scrypt first-run claim / env password and blocks unauthenticated A2U requests with 401', async () => {
  const prevAdminPass = process.env.ADMIN_PASSWORD;
  const prevAdminPin = process.env.ADMIN_PIN;
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PIN;

  try {
    const store = createMemoryStore();
    assert.equal(getAdminAuthStatus({ getDb: store.getDb }).setupRequired, true);

    const claimed = claimAdminPassword(
      { password: 'StrongTestPassword123' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(claimed.httpStatus, 200);
    assert.ok(claimed.body.adminToken);
    assert.equal(verifyAdminBearerToken(`Bearer ${claimed.body.adminToken}`), true);

    // Second claim must be rejected (409)
    const secondClaim = claimAdminPassword(
      { password: 'AnotherPassword123' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(secondClaim.httpStatus, 409);

    // Wrong password rejected (401)
    const badLogin = verifyAdminLogin({ password: 'wrong-password' }, { getDb: store.getDb });
    assert.equal(badLogin.httpStatus, 401);

    // Env password overrides claimed password cleanly
    process.env.ADMIN_PASSWORD = 'EnvOverridePassword!';
    assert.equal(getAdminAuthStatus({ getDb: store.getDb }).configuredViaEnv, true);
    const envLogin = verifyAdminLogin({ password: 'EnvOverridePassword!' }, { getDb: store.getDb });
    assert.equal(envLogin.httpStatus, 200);
    assert.ok(envLogin.body.adminToken);

    // Unauthenticated /api/pi A2U calls fail closed with 401
    const mockRes = () => {
      let statusCode = 200;
      let payload: any;
      const res: any = {
        setHeader: () => res,
        status: (code: number) => {
          statusCode = code;
          return res;
        },
        json: (data: any) => {
          payload = data;
        },
        send: (data: any) => {
          payload = data;
        },
      };
      return { res, read: () => ({ statusCode, payload }) };
    };

    const unauthStatus = mockRes();
    await piHandler({ method: 'GET', query: { action: 'a2u-status' }, headers: {} } as any, unauthStatus.res);
    assert.equal(unauthStatus.read().statusCode, 401);

    const unauthSend = mockRes();
    await piHandler(
      {
        method: 'POST',
        query: { action: 'a2u-send' },
        headers: {},
        body: { uid: 'uid_test_1', amount: 0.1 },
      } as any,
      unauthSend.res
    );
    assert.equal(unauthSend.read().statusCode, 401);
  } finally {
    if (prevAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPass;
    if (prevAdminPin === undefined) delete process.env.ADMIN_PIN;
    else process.env.ADMIN_PIN = prevAdminPin;
  }
});

test('A2U payout executes create -> Testnet blockchain -> complete, blocks double-tap duplicates, enforces Testnet only, and tracks 5 unique wallets', async () => {
  const prevPiSandbox = process.env.PI_SANDBOX;
  const prevViteSandbox = process.env.VITE_PI_SANDBOX;
  const prevNextSandbox = process.env.NEXT_PUBLIC_PI_SANDBOX;
  process.env.PI_SANDBOX = 'true';
  try {
  const store = createMemoryStore();
  const calls: Array<{ method: string; url: string; auth: string; body?: any }> = [];
  let seq = 0;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const auth = String((init?.headers as Record<string, string>)?.Authorization || '');
    const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, auth, body: parsedBody });

    if (method === 'POST' && url.endsWith('/v2/payments')) {
      const uid = parsedBody?.payment?.uid;
      if (uid === 'uid_mainnet_blocked') {
        return new Response(
          JSON.stringify({
            identifier: 'a2u_pay_mainnet',
            to_address: 'GABCDEF1234567890',
            amount: 0.1,
            network: 'Pi Network',
          }),
          { status: 200 }
        );
      }
      seq += 1;
      return new Response(
        JSON.stringify({
          identifier: `a2u_pay_${seq}`,
          to_address: `GDESTWALLET00000000000000000000000000000000000000000${seq}`,
          amount: parsedBody?.payment?.amount ?? 0.1,
          network: 'Pi Testnet',
        }),
        { status: 200 }
      );
    }

    if (method === 'POST' && /\/v2\/payments\/[^/]+\/complete$/.test(url)) {
      return new Response(
        JSON.stringify({
          status: { developer_completed: true },
          transaction: { txid: parsedBody?.txid, verified: true },
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
  }) as typeof fetch;

  let txCount = 0;
  const mockSubmitTx = async ({ paymentId }: { paymentId: string }) => {
    txCount += 1;
    return `txid_testnet_${paymentId}_${txCount}`;
  };

  // Non-Testnet network must fail closed before blockchain submission
  const mainnetBlocked = await sendPiA2UPayment(
    { uid: 'uid_mainnet_blocked', amount: 0.1, memo: 'SIRWISE A2U test reward', idempotencyKey: 'k-mainnet' },
    {
      apiKey: TEST_ONLY_KEY,
      walletSeed: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      fetchImpl: mockFetch,
      submitBlockchainTx: mockSubmitTx,
      getDb: store.getDb,
      saveDb: store.saveDb,
    }
  );
  assert.equal(mainnetBlocked.httpStatus, 403);
  assert.equal(txCount, 0);

  // Send 0.1 Test-Pi to 5 unique signed-in UIDs
  for (let i = 1; i <= 5; i++) {
    const res = await sendPiA2UPayment(
      {
        uid: `uid_pioneer_${i}`,
        amount: 0.1,
        memo: 'SIRWISE A2U test reward',
        idempotencyKey: `idem-wallet-${i}`,
      },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        fetchImpl: mockFetch,
        submitBlockchainTx: mockSubmitTx,
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );
    assert.equal(res.httpStatus, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'COMPLETED');
    assert.equal(res.body.paymentId, `a2u_pay_${i}`);
    assert.ok(String(res.body.txid).startsWith(`txid_testnet_a2u_pay_${i}_`));
  }

  // Double-tap replay with same idempotencyKey returns existing record without extra API/blockchain call
  const dupReplay = await sendPiA2UPayment(
    {
      uid: 'uid_pioneer_1',
      amount: 0.1,
      memo: 'SIRWISE A2U test reward',
      idempotencyKey: 'idem-wallet-1',
    },
    {
      apiKey: TEST_ONLY_KEY,
      walletSeed: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      fetchImpl: mockFetch,
      submitBlockchainTx: mockSubmitTx,
      getDb: store.getDb,
      saveDb: store.saveDb,
    }
  );
  assert.equal(dupReplay.httpStatus, 200);
  assert.equal(dupReplay.body.idempotent, true);
  assert.equal(dupReplay.body.paymentId, 'a2u_pay_1');
  assert.equal(txCount, 5);

  const summary = await getA2UStatusSummary({
    apiKey: TEST_ONLY_KEY,
    walletSeed: 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    getDb: store.getDb,
  });
  assert.equal(summary.uniqueCount, 5);
  assert.equal(summary.targetCount, 5);
  assert.equal(summary.testnetOnly, true);

  // Verify Authorization header used PI_API_KEY and payload included payment_type: 'app_to_user'
  const createCalls = calls.filter((c) => c.url.endsWith('/v2/payments'));
  assert.equal(createCalls[0].auth, `Key ${TEST_ONLY_KEY}`);
  assert.equal(createCalls[0].body?.payment?.payment_type, 'app_to_user');
  } finally {
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
    if (prevViteSandbox === undefined) delete process.env.VITE_PI_SANDBOX;
    else process.env.VITE_PI_SANDBOX = prevViteSandbox;
    if (prevNextSandbox === undefined) delete process.env.NEXT_PUBLIC_PI_SANDBOX;
    else process.env.NEXT_PUBLIC_PI_SANDBOX = prevNextSandbox;
  }
});

test('/api/pi?action=validation-key returns VALIDATION_KEY env as plain text and falls back to public/validation-key.txt', async () => {
  const prevValKey = process.env.VALIDATION_KEY;
  const createMockRes = () => {
    let statusCode = 200;
    let payload: unknown;
    const headers: Record<string, string | string[]> = {};
    const res: any = {
      setHeader(name: string, val: string | string[]) {
        headers[name.toLowerCase()] = val;
        return res;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        payload = data;
      },
      send(data: unknown) {
        payload = data;
      },
    };
    return { res, read: () => ({ statusCode, payload, headers }) };
  };

  try {
    process.env.VALIDATION_KEY = 'env-validation-key-12345';
    const envRes = createMockRes();
    await piHandler({ method: 'GET', query: { action: 'validation-key' }, headers: {} } as any, envRes.res);
    assert.equal(envRes.read().statusCode, 200);
    assert.match(String(envRes.read().headers['content-type']), /^text\/plain/i);
    assert.equal(envRes.read().payload, 'env-validation-key-12345');

    delete process.env.VALIDATION_KEY;
    const fallbackRes = createMockRes();
    await piHandler({ method: 'GET', query: { action: 'validation-key' }, headers: {} } as any, fallbackRes.res);
    assert.equal(fallbackRes.read().statusCode, 200);
    assert.match(String(fallbackRes.read().headers['content-type']), /^text\/plain/i);
    const expectedFile = fs.readFileSync(path.resolve(process.cwd(), 'public', 'validation-key.txt'), 'utf-8').trim();
    assert.equal(fallbackRes.read().payload, expectedFile);
    assert.equal(String(fallbackRes.read().payload).toLowerCase().includes('<html'), false);
  } finally {
    if (prevValKey === undefined) delete process.env.VALIDATION_KEY;
    else process.env.VALIDATION_KEY = prevValKey;
  }
});

test('approvePiPayment uses PI_API_KEY when PI_NETWORK_API_KEY is unset and CORS allows all 4 SIRWISE origins', async () => {
  const prevNet = process.env.PI_NETWORK_API_KEY;
  const prevApi = process.env.PI_API_KEY;
  delete process.env.PI_NETWORK_API_KEY;
  process.env.PI_API_KEY = TEST_ONLY_KEY;

  try {
    const store = createMemoryStore();
    const seenAuthHeaders: string[] = [];
    const paymentMap: Record<string, PiPlatformPayment> = {
      pay_pi_api_key_1: {
        identifier: 'pay_pi_api_key_1',
        user_uid: 'uid_testnet_1',
        amount: 5,
        direction: 'user_to_app',
        network: 'Pi Testnet',
        metadata: { productId: 'prod-ebook-sovereign' },
        status: { developer_approved: false, transaction_verified: false, developer_completed: false },
        transaction: null,
      },
    };
    const baseFetch = createMockPiFetch(paymentMap, []);
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenAuthHeaders.push(String((init?.headers as Record<string, string>)?.Authorization || ''));
      return baseFetch(input, init);
    }) as typeof fetch;

    const approveRes = await approvePiPayment(
      { paymentId: 'pay_pi_api_key_1', expectedUserUid: 'uid_testnet_1', productIdHint: 'prod-ebook-sovereign' },
      { fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
    );
    assert.equal(approveRes.httpStatus, 200);
    assert.equal(approveRes.body.status, 'APPROVED');
    assert.equal(seenAuthHeaders[0], `Key ${TEST_ONLY_KEY}`);

    const origins = [
      'https://sirwise.vercel.app',
      'https://sirwise-testnet.vercel.app',
      'https://sirwise5491.pinet.com',
      'https://sirwisexa1186.pinet.com',
    ];
    for (const origin of origins) {
      let statusCode = 200;
      const headers: Record<string, string | string[]> = {};
      const res: any = {
        setHeader(name: string, val: string | string[]) {
          headers[name.toLowerCase()] = val;
          return res;
        },
        status(code: number) {
          statusCode = code;
          return res;
        },
        json() {},
        send() {},
      };
      await piHandler({ method: 'OPTIONS', query: {}, headers: { origin } } as any, res);
      assert.equal(statusCode, 204);
      assert.equal(headers['access-control-allow-origin'], origin);
      assert.equal(headers['access-control-max-age'], '86400');
    }
  } finally {
    if (prevNet === undefined) delete process.env.PI_NETWORK_API_KEY;
    else process.env.PI_NETWORK_API_KEY = prevNet;
    if (prevApi === undefined) delete process.env.PI_API_KEY;
    else process.env.PI_API_KEY = prevApi;
  }
});

test('piHandler handles /api/payments/approve ({ paymentId }), /api/payments/complete, and /api/payments/incomplete', async () => {
  const prevNet = process.env.PI_NETWORK_API_KEY;
  const prevApi = process.env.PI_API_KEY;
  const prevFetch = globalThis.fetch;
  delete process.env.PI_NETWORK_API_KEY;
  process.env.PI_API_KEY = TEST_ONLY_KEY;

  const runSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const routePayId = `pay_pinet_route_${runSuffix}`;
  const incPayId = `pay_pinet_inc_${runSuffix}`;

  const calls: Array<{ method: string; url: string; auth: string }> = [];
  const paymentMap: Record<string, PiPlatformPayment> = {
    [routePayId]: {
      identifier: routePayId,
      user_uid: 'uid_pinet_1',
      amount: 10,
      direction: 'user_to_app',
      network: 'Pi Testnet',
      metadata: { productId: 'prod-course-mba' },
      status: { developer_approved: false, transaction_verified: false, developer_completed: false },
      transaction: null,
    },
    [incPayId]: {
      identifier: incPayId,
      user_uid: 'uid_pinet_1',
      amount: 5,
      direction: 'user_to_app',
      network: 'Pi Testnet',
      metadata: { productId: 'prod-ebook-sovereign' },
      status: { developer_approved: true, transaction_verified: false, developer_completed: false },
      transaction: null,
    },
  };
  const baseFetch = createMockPiFetch(paymentMap, []);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: (init?.method || 'GET').toUpperCase(),
      url: String(input),
      auth: String((init?.headers as Record<string, string>)?.Authorization || ''),
    });
    return baseFetch(input, init);
  }) as typeof fetch;

  const createMockRes = () => {
    let statusCode = 200;
    let payload: any;
    const headers: Record<string, string | string[]> = {};
    const res: any = {
      setHeader(name: string, val: string | string[]) {
        headers[name.toLowerCase()] = val;
        return res;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        payload = data;
      },
      send(data: unknown) {
        payload = data;
      },
    };
    return { res, read: () => ({ statusCode, payload, headers }) };
  };

  try {
    // 1. Minimal { paymentId } payload via /api/payments/approve
    const approveRes = createMockRes();
    await piHandler(
      {
        method: 'POST',
        url: '/api/payments/approve',
        query: {},
        headers: { origin: 'https://sirwisexa1186.pinet.com' },
        body: { paymentId: routePayId },
      } as any,
      approveRes.res
    );
    assert.equal(approveRes.read().statusCode, 200);
    assert.equal(approveRes.read().payload?.success, true);
    assert.equal(approveRes.read().payload?.status, 'APPROVED');
    assert.equal(approveRes.read().headers['access-control-allow-origin'], 'https://sirwisexa1186.pinet.com');
    const approvePost = calls.find((c) => c.method === 'POST' && c.url.endsWith(`/${routePayId}/approve`));
    assert.ok(approvePost);
    assert.equal(approvePost.auth, `Key ${TEST_ONLY_KEY}`);

    // 2. /api/payments/complete
    paymentMap[routePayId].status = {
      developer_approved: true,
      transaction_verified: true,
      developer_completed: false,
    };
    paymentMap[routePayId].transaction = { txid: 'tx_pinet_route_1', verified: true };
    const completeRes = createMockRes();
    await piHandler(
      {
        method: 'POST',
        url: '/api/payments/complete',
        query: {},
        headers: { origin: 'https://sirwisexa1186.pinet.com' },
        body: { paymentId: routePayId, txid: 'tx_pinet_route_1' },
      } as any,
      completeRes.res
    );
    assert.equal(completeRes.read().statusCode, 200);
    assert.equal(completeRes.read().payload?.verified, true);
    assert.ok(completeRes.read().payload?.downloadToken);

    // 3. /api/payments/incomplete without txid cancels cleanly
    const incRes = createMockRes();
    await piHandler(
      {
        method: 'POST',
        url: '/api/payments/incomplete',
        query: {},
        headers: { origin: 'https://sirwisexa1186.pinet.com' },
        body: { paymentId: incPayId },
      } as any,
      incRes.res
    );
    assert.equal(incRes.read().statusCode, 200);
    assert.equal(incRes.read().payload?.status, 'CANCELLED');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevNet === undefined) delete process.env.PI_NETWORK_API_KEY;
    else process.env.PI_NETWORK_API_KEY = prevNet;
    if (prevApi === undefined) delete process.env.PI_API_KEY;
    else process.env.PI_API_KEY = prevApi;
  }
});

test('runSequentialPiA2UPayouts enforces Testnet sandbox flag, cleans incomplete payments, rejects duplicates, and runs 5 wallets sequentially', async () => {
  const prevPiSandbox = process.env.PI_SANDBOX;
  const prevViteSandbox = process.env.VITE_PI_SANDBOX;
  const prevNextSandbox = process.env.NEXT_PUBLIC_PI_SANDBOX;
  delete process.env.PI_SANDBOX;
  delete process.env.VITE_PI_SANDBOX;
  delete process.env.NEXT_PUBLIC_PI_SANDBOX;

  const store = createMemoryStore();
  const { Keypair } = await import('@stellar/stellar-sdk');
  const validSeed = Keypair.random().secret();

  try {
    // 1. Refuses to run when sandbox env flags are unset
    const unsetBlocked = await runSequentialPiA2UPayouts(
      { recipients: [{ uid: 'uid_seq_1', amount: 0.1, memo: 'SIRWISE A2U test reward' }] },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(unsetBlocked.httpStatus, 403);

    // 2. Refuses to run when sandbox env flag is "false" (Mainnet safety)
    process.env.NEXT_PUBLIC_PI_SANDBOX = 'false';
    const mainnetBlocked = await runSequentialPiA2UPayouts(
      { recipients: [{ uid: 'uid_seq_1', amount: 0.1, memo: 'SIRWISE A2U test reward' }] },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(mainnetBlocked.httpStatus, 403);

    // 3. Enable Testnet sandbox flag
    process.env.NEXT_PUBLIC_PI_SANDBOX = 'true';

    // 4. Reject duplicate UIDs and invalid amounts
    const dupBlocked = await runSequentialPiA2UPayouts(
      {
        recipients: [
          { uid: 'uid_dup_1', amount: 0.1, memo: 'test 1' },
          { uid: 'uid_dup_1', amount: 0.1, memo: 'test 2' },
        ],
      },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(dupBlocked.httpStatus, 400);
    assert.match(String(dupBlocked.body.error), /duplicate/i);

    const zeroAmountBlocked = await runSequentialPiA2UPayouts(
      { recipients: [{ uid: 'uid_zero_1', amount: 0, memo: 'test' }] },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(zeroAmountBlocked.httpStatus, 400);

    // 5. Incomplete server payment cleanup + 5 sequential A2U payouts without overlap
    let incompleteCleared = false;
    let createSeq = 0;
    let concurrentSubmits = 0;
    let maxConcurrentSubmits = 0;
    const timeline: string[] = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

      if (method === 'GET' && url.endsWith('/v2/payments/incomplete_server_payments')) {
        if (!incompleteCleared) {
          incompleteCleared = true;
          timeline.push('cleanup:list');
          return new Response(
            JSON.stringify({
              incomplete_server_payments: [
                { identifier: 'inc_with_txid', transaction: { txid: 'tx_stale_1', verified: true } },
                { identifier: 'inc_no_txid', transaction: null },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ incomplete_server_payments: [] }), { status: 200 });
      }

      if (method === 'POST' && url.endsWith('/inc_with_txid/complete')) {
        timeline.push('cleanup:complete:inc_with_txid');
        return new Response(JSON.stringify({ identifier: 'inc_with_txid', status: { developer_completed: true } }), { status: 200 });
      }

      if (method === 'POST' && url.endsWith('/inc_no_txid/cancel')) {
        timeline.push('cleanup:cancel:inc_no_txid');
        return new Response(JSON.stringify({ identifier: 'inc_no_txid', status: { cancelled: true } }), { status: 200 });
      }

      if (method === 'POST' && url.endsWith('/v2/payments')) {
        createSeq += 1;
        const pid = `seq_pay_${createSeq}`;
        timeline.push(`create:${pid}:${body?.payment?.uid}`);
        return new Response(
          JSON.stringify({
            identifier: pid,
            to_address: `GSEQWALLET000000000000000000000000000000000000000000${createSeq}`,
            amount: body?.payment?.amount ?? 0.1,
            network: 'Pi Testnet',
          }),
          { status: 200 }
        );
      }

      if (method === 'POST' && /\/v2\/payments\/seq_pay_\d+\/complete$/.test(url)) {
        const pid = url.split('/').slice(-2, -1)[0];
        timeline.push(`complete:${pid}:${body?.txid}`);
        return new Response(
          JSON.stringify({ identifier: pid, status: { developer_completed: true }, transaction: { txid: body?.txid } }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
    }) as typeof fetch;

    const mockSubmit = async ({ paymentId }: { paymentId: string }) => {
      concurrentSubmits += 1;
      maxConcurrentSubmits = Math.max(maxConcurrentSubmits, concurrentSubmits);
      timeline.push(`submit:${paymentId}`);
      await new Promise((r) => setTimeout(r, 5));
      concurrentSubmits -= 1;
      return `tx_${paymentId}`;
    };

    const batchRes = await runSequentialPiA2UPayouts(
      {
        recipients: [
          { uid: 'uid_w1', amount: 0.1, memo: 'Wallet 1' },
          { uid: 'uid_w2', amount: 0.1, memo: 'Wallet 2' },
          { uid: 'uid_w3', amount: 0.1, memo: 'Wallet 3' },
          { uid: 'uid_w4', amount: 0.1, memo: 'Wallet 4' },
          { uid: 'uid_w5', amount: 0.1, memo: 'Wallet 5' },
        ],
      },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: mockFetch,
        submitBlockchainTx: mockSubmit,
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );

    assert.equal(batchRes.httpStatus, 200);
    assert.equal(batchRes.body.success, true);
    assert.equal(batchRes.body.completedCount, 5);
    assert.equal(batchRes.body.failedCount, 0);
    assert.equal(batchRes.body.cleanedIncompletePayments.length, 2);
    assert.equal(batchRes.body.cleanedIncompletePayments[0].action, 'completed');
    assert.equal(batchRes.body.cleanedIncompletePayments[1].action, 'cancelled');
    assert.equal(maxConcurrentSubmits, 1);

    // Strictly verify create -> submit -> complete finishes for #1 before #2 starts
    assert.deepEqual(timeline.slice(0, 9), [
      'cleanup:list',
      'cleanup:complete:inc_with_txid',
      'cleanup:cancel:inc_no_txid',
      'create:seq_pay_1:uid_w1',
      'submit:seq_pay_1',
      'complete:seq_pay_1:tx_seq_pay_1',
      'create:seq_pay_2:uid_w2',
      'submit:seq_pay_2',
      'complete:seq_pay_2:tx_seq_pay_2',
    ]);
    assert.equal(batchRes.body.results.length, 5);
    assert.equal(batchRes.body.results[4].uid, 'uid_w5');
    assert.equal(batchRes.body.results[4].paymentId, 'seq_pay_5');
    assert.equal(batchRes.body.results[4].txid, 'tx_seq_pay_5');
    assert.equal(batchRes.body.results[4].status, 'completed');
  } finally {
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
    if (prevViteSandbox === undefined) delete process.env.VITE_PI_SANDBOX;
    else process.env.VITE_PI_SANDBOX = prevViteSandbox;
    if (prevNextSandbox === undefined) delete process.env.NEXT_PUBLIC_PI_SANDBOX;
    else process.env.NEXT_PUBLIC_PI_SANDBOX = prevNextSandbox;
  }
});

test('piHandler protects /api/pi?action=a2u-batch behind Bearer ADMIN_PASSWORD auth', async () => {
  const prevAdminPass = process.env.ADMIN_PASSWORD;
  const prevPiSandbox = process.env.PI_SANDBOX;
  process.env.ADMIN_PASSWORD = 'BatchRunnerSecretPassword!';
  process.env.PI_SANDBOX = 'true';

  const createMockRes = () => {
    let statusCode = 200;
    let payload: any;
    const res: any = {
      setHeader: () => res,
      status: (c: number) => {
        statusCode = c;
        return res;
      },
      json: (d: any) => {
        payload = d;
      },
      send: (d: any) => {
        payload = d;
      },
    };
    return { res, read: () => ({ statusCode, payload }) };
  };

  try {
    // Missing auth -> 401
    const unauth = createMockRes();
    await piHandler(
      {
        method: 'POST',
        query: { action: 'a2u-batch' },
        headers: {},
        body: { recipients: [{ uid: 'uid_auth_1', amount: 0.1 }] },
      } as any,
      unauth.res
    );
    assert.equal(unauth.read().statusCode, 401);

    // Wrong Bearer password -> 401
    const wrongAuth = createMockRes();
    await piHandler(
      {
        method: 'POST',
        query: { action: 'a2u-batch' },
        headers: { authorization: 'Bearer wrong-password' },
        body: { recipients: [{ uid: 'uid_auth_1', amount: 0.1 }] },
      } as any,
      wrongAuth.res
    );
    assert.equal(wrongAuth.read().statusCode, 401);

    // Direct Bearer ADMIN_PASSWORD passes auth check and reaches validation (empty recipients -> 400)
    const authed = createMockRes();
    await piHandler(
      {
        method: 'POST',
        query: { action: 'a2u-batch' },
        headers: { authorization: 'Bearer BatchRunnerSecretPassword!' },
        body: { recipients: [] },
      } as any,
      authed.res
    );
    assert.equal(authed.read().statusCode, 400);
    assert.match(String(authed.read().payload?.error), /recipients/i);
  } finally {
    if (prevAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPass;
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
  }
});

test('runSequentialPiA2UPayouts resolves 5-wallet Testnet checklist UIDs from prior logins/history, never fakes UIDs, and excludes Mainnet wallet', async () => {
  const prevPiSandbox = process.env.PI_SANDBOX;
  process.env.PI_SANDBOX = 'true';

  const { Keypair } = await import('@stellar/stellar-sdk');
  const validSeed = Keypair.random().secret();

  const [w1, w2, w3, w4] = TESTNET_FOUR_CHECKLIST_WALLETS;
  const w5 = 'GATMIU43SCTAZA3VKJSHI2SMPAJALBKESCJNE3JNYEKA535ZK4U7MSTA';
  const store = createMemoryStore({
    piPayments: [
      {
        paymentId: 'u2a_prior_w3',
        txid: 'tx_u2a_w3',
        userUid: 'uid_from_u2a_w3',
        fromAddress: w3,
        productId: 'prod-1',
        amount: 0.1,
        direction: 'user_to_app',
        status: 'completed',
        fulfilled: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  try {
    // 1. Exclude Mainnet review wallet from linking & batch payout
    const linkExcluded = await linkPiWalletMapping(
      { walletAddress: EXCLUDED_MAINNET_REVIEW_WALLET, uid: 'uid_mainnet_blocked' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(linkExcluded.httpStatus, 400);
    assert.match(String(linkExcluded.body.error), /GALI2IMR53SA7J2JSSKLQJOECOLEWNSRKQQ3XZCY75RZL6INFZBJSPWS/);

    // Link w1 and w2 via prior Pi.authenticate / admin link (leaving w4 and w5 unmapped)
    const link1 = await linkPiWalletMapping(
      { walletAddress: w1, uid: 'uid_mapped_w1', source: 'pi_authenticate' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(link1.httpStatus, 200);
    const link2 = await linkPiWalletMapping(
      { walletAddress: w2, uid: 'uid_mapped_w2', source: 'pi_authenticate' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(link2.httpStatus, 200);

    // Reject excluded Mainnet wallet inside batch recipients
    const excludedBatch = await runSequentialPiA2UPayouts(
      {
        recipients: [
          { walletAddress: EXCLUDED_MAINNET_REVIEW_WALLET, amount: 0.1, memo: 'SIRWISE A2U test' },
        ],
      },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(excludedBatch.httpStatus, 400);
    assert.match(String(excludedBatch.body.error), /Excluded Mainnet review wallet/i);

    // Reject duplicate walletAddress inside batch recipients
    const dupWalletBatch = await runSequentialPiA2UPayouts(
      {
        recipients: [
          { walletAddress: w1, amount: 0.1, memo: 'test 1' },
          { walletAddress: w1, amount: 0.1, memo: 'test 2' },
        ],
      },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(dupWalletBatch.httpStatus, 400);
    assert.match(String(dupWalletBatch.body.error), /Duplicate walletAddress/i);

    // 2. Run 5-wallet Testnet checklist: w1 & w2 mapped, w3 from U2A history, w4 & w5 unmapped
    const uidToWallet: Record<string, string> = {
      uid_mapped_w1: w1,
      uid_mapped_w2: w2,
      uid_from_u2a_w3: w3,
    };
    let seq = 0;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

      if (method === 'GET' && url.endsWith('/v2/payments/incomplete_server_payments')) {
        return new Response(JSON.stringify({ incomplete_server_payments: [] }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/v2/payments')) {
        seq += 1;
        const uid = String(body?.payment?.uid || '');
        const resolvedAddr = uidToWallet[uid] || '';
        assert.ok(resolvedAddr, `Unexpected unmapped uid sent to Pi Platform: ${uid}`);
        return new Response(
          JSON.stringify({
            identifier: `chk_pay_${seq}`,
            to_address: resolvedAddr,
            amount: body?.payment?.amount ?? 0.1,
            network: 'Pi Testnet',
          }),
          { status: 200 }
        );
      }
      if (method === 'POST' && /\/v2\/payments\/chk_pay_\d+\/complete$/.test(url)) {
        const pid = url.split('/').slice(-2, -1)[0];
        return new Response(
          JSON.stringify({ identifier: pid, status: { developer_completed: true }, transaction: { txid: body?.txid } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
    }) as typeof fetch;

    const checklistRes = await runSequentialPiA2UPayouts(
      {
        recipients: [
          { walletAddress: w1, amount: 0.1, memo: 'SIRWISE Testnet #1' },
          { walletAddress: w2, amount: 0.1, memo: 'SIRWISE Testnet #2' },
          { walletAddress: w3, amount: 0.1, memo: 'SIRWISE Testnet #3' },
          { walletAddress: w4, amount: 0.1, memo: 'SIRWISE Testnet #4' },
          { walletAddress: w5, amount: 0.1, memo: 'SIRWISE Testnet #5' },
        ],
      },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: mockFetch,
        submitBlockchainTx: async ({ paymentId }) => `tx_${paymentId}`,
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );

    assert.equal(checklistRes.httpStatus, 200);
    assert.equal(checklistRes.body.totalCount, 5);
    assert.equal(checklistRes.body.completedCount, 3);
    assert.equal(checklistRes.body.failedCount, 2);
    assert.equal(checklistRes.body.excludedMainnetWallet, EXCLUDED_MAINNET_REVIEW_WALLET);
    assert.equal(seq, 3); // Never called Pi Platform with faked UIDs for w4/w5

    const [r1, r2, r3, r4, r5] = checklistRes.body.results;
    assert.deepEqual(r1, {
      walletAddress: w1,
      uid: 'uid_mapped_w1',
      amount: 0.1,
      memo: 'SIRWISE Testnet #1',
      paymentId: 'chk_pay_1',
      txid: 'tx_chk_pay_1',
      status: 'completed',
      error: null,
    });
    assert.equal(r2.status, 'completed');
    assert.equal(r2.uid, 'uid_mapped_w2');
    assert.equal(r3.status, 'completed');
    assert.equal(r3.uid, 'uid_from_u2a_w3');

    assert.equal(r4.walletAddress, w4);
    assert.equal(r4.uid, null);
    assert.equal(r4.paymentId, null);
    assert.equal(r4.txid, null);
    assert.equal(r4.status, 'failed');
    assert.match(String(r4.error), /No mapped Pioneer uid/i);

    assert.equal(r5.walletAddress, w5);
    assert.equal(r5.uid, null);
    assert.equal(r5.status, 'failed');
    assert.match(String(r5.error), /No mapped Pioneer uid/i);

    // 3. sendPiA2UPayment must block Horizon tx BEFORE submission if Pi Platform resolves EXCLUDED_MAINNET_REVIEW_WALLET or mismatched address
    let txCount = 0;
    const guardMockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'POST' && url.endsWith('/v2/payments')) {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        const uid = String(body?.payment?.uid || '');
        const toAddress = uid === 'uid_returns_mainnet' ? EXCLUDED_MAINNET_REVIEW_WALLET : w2;
        return new Response(
          JSON.stringify({ identifier: `guard_${uid}`, to_address: toAddress, amount: 0.1, network: 'Pi Testnet' }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
    }) as typeof fetch;

    const mainnetReturned = await sendPiA2UPayment(
      { uid: 'uid_returns_mainnet', expectedToAddress: w1, amount: 0.1, memo: 'guard test' },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: guardMockFetch,
        submitBlockchainTx: async () => {
          txCount += 1;
          return 'should_not_submit';
        },
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );
    assert.equal(mainnetReturned.httpStatus, 403);
    assert.equal(mainnetReturned.body.status, 'EXCLUDED_WALLET');
    assert.equal(txCount, 0);

    const mismatchReturned = await sendPiA2UPayment(
      { uid: 'uid_returns_wrong_addr', expectedToAddress: w1, amount: 0.1, memo: 'mismatch test' },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: guardMockFetch,
        submitBlockchainTx: async () => {
          txCount += 1;
          return 'should_not_submit';
        },
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );
    assert.equal(mismatchReturned.httpStatus, 409);
    assert.equal(mismatchReturned.body.status, 'ADDRESS_MISMATCH');
    assert.equal(txCount, 0);
  } finally {
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
  }
});

test('linkPiWalletMapping rejects G... as UID & duplicates (409), and sendPiA2UPayment blocks unmapped G... addresses before Pi API', async () => {
  const prevPiSandbox = process.env.PI_SANDBOX;
  const prevAdminPass = process.env.ADMIN_PASSWORD;
  process.env.PI_SANDBOX = 'true';
  process.env.ADMIN_PASSWORD = 'LinkWalletSecretPassword!';

  const { Keypair } = await import('@stellar/stellar-sdk');
  const validSeed = Keypair.random().secret();
  const [w1, w2] = TESTNET_FOUR_CHECKLIST_WALLETS;
  const store = createMemoryStore();

  try {
    // 1. Reject pasting a 56-char G... wallet address into uid field
    const gAsUid = await linkPiWalletMapping(
      { walletAddress: w1, uid: w2 },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(gAsUid.httpStatus, 400);
    assert.match(String(gAsUid.body.error), /Pioneer UID is required, not a 56-character G\.\.\. wallet/i);

    // 2. Reject unmapped G... pasted into single sendPiA2UPayment uid BEFORE calling Pi Platform
    let fetchCalled = 0;
    const guardFetch = (async () => {
      fetchCalled += 1;
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const unmappedSingle = await sendPiA2UPayment(
      { uid: w1, amount: 0.1, memo: 'guard test' },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: guardFetch,
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );
    assert.equal(unmappedSingle.httpStatus, 400);
    assert.equal(unmappedSingle.body.status, 'WALLET_ADDRESS_NOT_UID');
    assert.equal(fetchCalled, 0);

    // 3. Link w1 -> uid_linked_w1 cleanly
    const linkOk = await linkPiWalletMapping(
      { walletAddress: w1, uid: 'uid_linked_w1' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(linkOk.httpStatus, 200);

    // 4. Reject duplicate wallet mapping (409) and duplicate UID across another wallet (409)
    const dupWallet = await linkPiWalletMapping(
      { walletAddress: w1, uid: 'uid_other_w1' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(dupWallet.httpStatus, 409);
    assert.equal(dupWallet.body.status, 'DUPLICATE_MAPPING');

    const dupUid = await linkPiWalletMapping(
      { walletAddress: w2, uid: 'uid_linked_w1' },
      { getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(dupUid.httpStatus, 409);
    assert.equal(dupUid.body.status, 'DUPLICATE_MAPPING');

    // 5. Once mapped, pasting w1 in sendPiA2UPayment auto-resolves to uid_linked_w1 cleanly
    let sentUidToPi = '';
    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (url.endsWith('/v2/payments')) {
        sentUidToPi = String(body?.payment?.uid || '');
        return new Response(
          JSON.stringify({ identifier: 'pay_autoresolve_1', to_address: w1, amount: 0.1, network: 'Pi Testnet' }),
          { status: 200 }
        );
      }
      if (url.endsWith('/pay_autoresolve_1/complete')) {
        return new Response(
          JSON.stringify({ identifier: 'pay_autoresolve_1', status: { developer_completed: true }, transaction: { txid: 'tx_auto_1' } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const mappedSingle = await sendPiA2UPayment(
      { uid: w1, amount: 0.1, memo: 'auto-resolve' },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: okFetch,
        submitBlockchainTx: async () => 'tx_auto_1',
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );
    assert.equal(mappedSingle.httpStatus, 200);
    assert.equal(sentUidToPi, 'uid_linked_w1');
    assert.equal(mappedSingle.body.recipientUid, 'uid_linked_w1');
    assert.equal(mappedSingle.body.toAddress, w1);

    // 6. Handler route /api/pi?action=a2u-link-wallet enforces Bearer auth
    const createMockRes = () => {
      let statusCode = 200;
      let payload: any;
      const res: any = {
        setHeader: () => res,
        status: (c: number) => {
          statusCode = c;
          return res;
        },
        json: (d: any) => {
          payload = d;
        },
        send: (d: any) => {
          payload = d;
        },
      };
      return { res, read: () => ({ statusCode, payload }) };
    };
    const noAuth = createMockRes();
    await piHandler(
      {
        method: 'POST',
        query: { action: 'a2u-link-wallet' },
        headers: {},
        body: { walletAddress: w2, uid: 'uid_w2' },
      } as any,
      noAuth.res
    );
    assert.equal(noAuth.read().statusCode, 401);
  } finally {
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
    if (prevAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPass;
  }
});

test('a2u-readiness reports MAPPED vs UNMAPPED for 4-wallet checklist behind Bearer auth and onlyMapped safely skips unmapped rows', async () => {
  const prevPiSandbox = process.env.PI_SANDBOX;
  const prevAdminPass = process.env.ADMIN_PASSWORD;
  process.env.PI_SANDBOX = 'true';
  process.env.ADMIN_PASSWORD = 'ReadinessSecretPassword!';

  const { Keypair } = await import('@stellar/stellar-sdk');
  const validSeed = Keypair.random().secret();
  const [w1, w2, w3, w4] = TESTNET_FOUR_CHECKLIST_WALLETS;

  const createMockRes = () => {
    let statusCode = 200;
    let payload: any;
    const res: any = {
      setHeader: () => res,
      status: (c: number) => {
        statusCode = c;
        return res;
      },
      json: (d: any) => {
        payload = d;
      },
      send: (d: any) => {
        payload = d;
      },
    };
    return { res, read: () => ({ statusCode, payload }) };
  };

  try {
    assert.equal(TESTNET_FOUR_CHECKLIST_WALLETS.length, 4);
    assert.equal(TESTNET_FIVE_CHECKLIST_WALLETS.length, 4);

    // 1. Handler enforces Bearer ADMIN_PASSWORD on action=a2u-readiness
    const unauth = createMockRes();
    await piHandler(
      { method: 'GET', query: { action: 'a2u-readiness' }, headers: {} } as any,
      unauth.res
    );
    assert.equal(unauth.read().statusCode, 401);

    const authed = createMockRes();
    await piHandler(
      {
        method: 'GET',
        query: { action: 'a2u-readiness' },
        headers: { authorization: 'Bearer ReadinessSecretPassword!' },
      } as any,
      authed.res
    );
    assert.equal(authed.read().statusCode, 200);
    assert.equal(authed.read().payload?.readOnly, true);
    assert.equal(authed.read().payload?.checklistCount, 4);
    assert.equal(authed.read().payload?.excludedMainnetWallet, EXCLUDED_MAINNET_REVIEW_WALLET);
    assert.match(String(authed.read().payload?.progressLabel), /^\d+ \/ 5$/);

    // 2. Read-only readiness report accurately distinguishes MAPPED vs UNMAPPED and completed A2U count
    const store = createMemoryStore({
      piWalletMappings: [
        {
          walletAddress: w1,
          uid: 'uid_ready_1',
          username: 'volunteer_one',
          source: 'pi_authenticate',
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
        {
          walletAddress: w3,
          uid: 'uid_ready_3',
          username: 'volunteer_three',
          source: 'admin_manual',
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
      ],
      a2uPayments: [
        {
          id: 'a2u_prior_1',
          idempotencyKey: 'idem_prior_1',
          recipientUid: 'uid_prior_done',
          amount: 0.1,
          memo: 'Prior reward',
          status: 'completed',
          paymentId: 'pay_prior_1',
          txid: 'tx_prior_1',
          createdAt: '2026-12-25T00:00:00.000Z',
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
      ],
    });

    const readiness = await getA2UReadinessReport(undefined, { getDb: store.getDb });
    assert.equal(readiness.httpStatus, 200);
    assert.equal(readiness.body.readOnly, true);
    assert.equal(readiness.body.checklistCount, 4);
    assert.equal(readiness.body.mappedCount, 2);
    assert.equal(readiness.body.unmappedCount, 2);
    assert.equal(readiness.body.uniqueCompletedA2UCount, 1);
    assert.equal(readiness.body.progressLabel, '1 / 5');
    assert.deepEqual(
      (readiness.body.wallets as any[]).map((w) => [w.walletAddress, w.status, w.mappedUid]),
      [
        [w1, 'MAPPED', 'uid_ready_1'],
        [w2, 'UNMAPPED', null],
        [w3, 'MAPPED', 'uid_ready_3'],
        [w4, 'UNMAPPED', null],
      ]
    );

    // 3. onlyMapped: true fails fast with 400 NO_MAPPED_WALLETS when zero entries have a UID
    const noneMapped = await runSequentialPiA2UPayouts(
      {
        onlyMapped: true,
        recipients: [
          { walletAddress: w2, amount: 0.1, memo: 'Unmapped #2' },
          { walletAddress: w4, amount: 0.1, memo: 'Unmapped #4' },
        ],
      },
      { apiKey: TEST_ONLY_KEY, walletSeed: validSeed, getDb: store.getDb, saveDb: store.saveDb }
    );
    assert.equal(noneMapped.httpStatus, 400);
    assert.equal(noneMapped.body.status, 'NO_MAPPED_WALLETS');

    // 4. onlyMapped: true executes MAPPED rows sequentially and marks UNMAPPED rows as skipped (not failed)
    const uidToWallet: Record<string, string> = { uid_ready_1: w1, uid_ready_3: w3 };
    let seq = 0;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (method === 'GET' && url.endsWith('/v2/payments/incomplete_server_payments')) {
        return new Response(JSON.stringify({ incomplete_server_payments: [] }), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/v2/payments')) {
        seq += 1;
        const uid = String(body?.payment?.uid || '');
        const addr = uidToWallet[uid];
        assert.ok(addr, `Expected only mapped UIDs to hit Pi API, got ${uid}`);
        return new Response(
          JSON.stringify({ identifier: `mapped_pay_${seq}`, to_address: addr, amount: 0.1, network: 'Pi Testnet' }),
          { status: 200 }
        );
      }
      if (method === 'POST' && /\/v2\/payments\/mapped_pay_\d+\/complete$/.test(url)) {
        const pid = url.split('/').slice(-2, -1)[0];
        return new Response(
          JSON.stringify({ identifier: pid, status: { developer_completed: true }, transaction: { txid: body?.txid } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
    }) as typeof fetch;

    const partialBatch = await runSequentialPiA2UPayouts(
      {
        onlyMapped: true,
        recipients: [
          { walletAddress: w1, amount: 0.1, memo: 'SIRWISE 4-Wallet #1' },
          { walletAddress: w2, amount: 0.1, memo: 'SIRWISE 4-Wallet #2' },
          { walletAddress: w3, amount: 0.1, memo: 'SIRWISE 4-Wallet #3' },
          { walletAddress: w4, amount: 0.1, memo: 'SIRWISE 4-Wallet #4' },
        ],
      },
      {
        apiKey: TEST_ONLY_KEY,
        walletSeed: validSeed,
        fetchImpl: mockFetch,
        submitBlockchainTx: async ({ paymentId }) => `tx_${paymentId}`,
        getDb: store.getDb,
        saveDb: store.saveDb,
      }
    );

    assert.equal(partialBatch.httpStatus, 200);
    assert.equal(partialBatch.body.success, true);
    assert.equal(partialBatch.body.completedCount, 2);
    assert.equal(partialBatch.body.skippedCount, 2);
    assert.equal(partialBatch.body.failedCount, 0);
    assert.equal(seq, 2);
    assert.deepEqual(
      (partialBatch.body.results as any[]).map((r) => r.status),
      ['completed', 'skipped', 'completed', 'skipped']
    );
  } finally {
    if (prevPiSandbox === undefined) delete process.env.PI_SANDBOX;
    else process.env.PI_SANDBOX = prevPiSandbox;
    if (prevAdminPass === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPass;
  }
});



