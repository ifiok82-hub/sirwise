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

test('uses PI_NETWORK_API_KEY exclusively (never shadowed by PI_API_KEY) and emits payment_not_found on 404', async () => {
  const prevNet = process.env.PI_NETWORK_API_KEY;
  const prevLegacy = process.env.PI_API_KEY;
  process.env.PI_NETWORK_API_KEY = TEST_ONLY_KEY;
  process.env.PI_API_KEY = 'stale-wrong-app-key';

  try {
    const store = createMemoryStore();
    const seenAuthHeaders: string[] = [];
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenAuthHeaders.push(String((init?.headers as Record<string, string>)?.Authorization || ''));
      return new Response(
        JSON.stringify({ error: 'payment_not_found', error_message: 'No payment found with this identifier' }),
        { status: 404 }
      );
    }) as typeof fetch;

    const res = await approvePiPayment(
      { paymentId: 'pay_from_other_domain', productIdHint: 'prod-course-mba' },
      { fetchImpl, getDb: store.getDb, saveDb: store.saveDb, getProducts: getProductsList }
    );
    assert.equal(seenAuthHeaders[0], `Key ${TEST_ONLY_KEY}`);
    assert.equal(res.httpStatus, 404);
    assert.equal(res.body.code, 'payment_not_found');
  } finally {
    if (prevNet === undefined) delete process.env.PI_NETWORK_API_KEY;
    else process.env.PI_NETWORK_API_KEY = prevNet;
    if (prevLegacy === undefined) delete process.env.PI_API_KEY;
    else process.env.PI_API_KEY = prevLegacy;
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

