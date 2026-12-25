import crypto from 'crypto';
import {
  getDatabase,
  saveDatabase,
  getProductsList,
  parseBody,
  type ApiRequest,
  type ApiResponse,
} from './_store.js';
import {
  approvePiPayment,
  completePiPayment,
  cancelPiPayment,
  handleIncompletePiPayment,
  verifyRecordedPayment,
  parseCookieHeader,
  applyPiCors,
  getAdminAuthStatus,
  claimAdminPassword,
  verifyAdminLogin,
  verifyAdminBearerToken,
  sendPiA2UPayment,
  runSequentialPiA2UPayouts,
  linkPiWalletMapping,
  recordPiWalletMapping,
  normalizeWalletAddress,
  getA2UStatusSummary,
  getA2UReadinessReport,
  isPiSandboxMode,
  readValidationKeyText,
  resolveApiKeyMeta,
} from './_pi.js';

const APP_STUDIO_LOGIN_URL =
  'https://backend.appstudio-u7cm9zhmha0ruwv8.piappengine.com/pi/auth/v1/login';

function getAction(req: ApiRequest): string {
  const body = parseBody(req);
  const query = req.query || {};
  const qAction = Array.isArray(query.action) ? query.action[0] : query.action;
  const raw = String(body.action || qAction || '').trim().toLowerCase();
  if (raw) return raw;

  const urlPath = String(req.url || '').split('?')[0].toLowerCase();
  if (urlPath.endsWith('/approve')) return 'approve';
  if (urlPath.endsWith('/complete')) return 'complete';
  if (urlPath.endsWith('/cancel')) return 'cancel';
  if (urlPath.endsWith('/incomplete')) return 'incomplete';
  if (urlPath.endsWith('/auth')) return 'auth';
  if (urlPath.endsWith('/config')) return 'config';
  if (urlPath.endsWith('/products')) return 'products';
  if (urlPath.endsWith('/chat')) return 'chat';
  if (urlPath.endsWith('/verify-payment') || urlPath.endsWith('/verify')) return 'verify-payment';
  if (urlPath.endsWith('/records')) return 'admin-records';
  if (urlPath.endsWith('/verify-pin')) return 'admin-verify-pin';
  if (urlPath.endsWith('/auth-status')) return 'admin-auth-status';
  if (urlPath.endsWith('/claim-password')) return 'admin-claim-password';
  if (urlPath.endsWith('/status')) return 'admin-user-status';
  if (urlPath.endsWith('/a2u-send')) return 'a2u-send';
  if (urlPath.endsWith('/a2u-batch') || urlPath.endsWith('/a2u-runner')) return 'a2u-batch';
  if (urlPath.endsWith('/a2u-link-wallet')) return 'a2u-link-wallet';
  if (urlPath.endsWith('/a2u-readiness')) return 'a2u-readiness';
  if (urlPath.endsWith('/a2u-status')) return 'a2u-status';
  if (urlPath.endsWith('/validation-key.txt') || urlPath.endsWith('/validation-key')) {
    return 'validation-key';
  }

  return '';
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyPiCors(req, res);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.status(204);
    if (typeof (res as any).end === 'function') {
      (res as any).end();
    } else {
      res.send('');
    }
    return;
  }

  const action = getAction(req);
  const body = parseBody(req);
  const query = req.query || {};

  try {
    switch (action) {
      case 'approve': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const { paymentId, userUid, productId } = body;
        const result = await approvePiPayment({
          paymentId,
          expectedUserUid: userUid,
          productIdHint: productId,
        });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'complete': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const { paymentId, txid, userUid, productId, email, name, phone, country } = body;
        const userAgent = (req.headers['user-agent'] as string) || 'Unknown Device';
        const device = userAgent.includes('Mobile') ? 'Mobile Device' : 'Desktop Device';

        const result = await completePiPayment({
          paymentId,
          txid,
          expectedUserUid: userUid,
          productIdHint: productId,
          email,
          name,
          phone,
          country,
          device,
        });

        if (result.httpStatus === 200 && result.body?.verified && result.body?.downloadToken) {
          const cookies = parseCookieHeader(
            typeof req.headers?.cookie === 'string' ? req.headers.cookie : ''
          );
          const existing = cookies.sirwise_entitlements
            ? decodeURIComponent(cookies.sirwise_entitlements).split(',').filter(Boolean)
            : [];
          const merged = Array.from(
            new Set([...existing, String(result.body.downloadToken)])
          ).slice(-20);
          res.setHeader(
            'Set-Cookie',
            `sirwise_entitlements=${encodeURIComponent(merged.join(','))}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=None`
          );
        }

        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'cancel': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const { paymentId } = body;
        const result = await cancelPiPayment({ paymentId });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'incomplete': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const { paymentId, txid, userUid, email, name, phone, country } = body;
        const userAgent = (req.headers['user-agent'] as string) || 'Unknown Device';
        const device = userAgent.includes('Mobile') ? 'Mobile Device' : 'Desktop Device';

        const result = await handleIncompletePiPayment({
          paymentId,
          txid,
          expectedUserUid: userUid,
          email,
          name,
          phone,
          country,
          device,
        });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'auth': {
        if (req.method === 'DELETE') {
          res.setHeader(
            'Set-Cookie',
            'sirwise_pi_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None'
          );
          res.status(200).json({ authenticated: false });
          return;
        }
        if (req.method !== 'POST') {
          res.status(405).json({ authenticated: false, error: 'Method not allowed' });
          return;
        }
        const { accessToken } = body;
        if (!accessToken || typeof accessToken !== 'string') {
          res.status(400).json({ authenticated: false, error: 'Missing Pi accessToken' });
          return;
        }
        const appStudioRes = await fetch(APP_STUDIO_LOGIN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accessToken }),
        });
        if (!appStudioRes.ok) {
          const errText = await appStudioRes.text();
          console.error('App Studio Pi login failed:', appStudioRes.status, errText);
          res.status(401).json({ authenticated: false, error: 'Pi authentication verification failed' });
          return;
        }
        const data: any = await appStudioRes.json();
        const verifiedUid = data?.user?.uid;
        const verifiedUsername = data?.user?.username;
        if (!verifiedUid || !verifiedUsername) {
          res.status(401).json({ authenticated: false, error: 'Invalid App Studio user identity response' });
          return;
        }
        const sessionToken = data?.sessionToken || crypto.randomBytes(24).toString('hex');
        let resolvedWalletAddress = normalizeWalletAddress(
          data?.user?.wallet_address || data?.user?.walletAddress || ''
        );
        if (!resolvedWalletAddress) {
          try {
            const meController = new AbortController();
            const meTimer = setTimeout(() => meController.abort(), 2200);
            const meRes = await fetch('https://api.minepi.com/v2/me', {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: meController.signal,
            }).finally(() => clearTimeout(meTimer));
            if (meRes.ok) {
              const meData: any = await meRes.json().catch(() => ({}));
              resolvedWalletAddress = normalizeWalletAddress(
                meData?.wallet_address || meData?.walletAddress || ''
              );
            }
          } catch {}
        }

        const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
        const db = getDatabase();
        const pioneerEmail = `${verifiedUsername}@pi.pioneer`.toLowerCase();
        let user = db.users.find((u) => u.email.toLowerCase() === pioneerEmail);
        if (!user) {
          user = {
            id: `PI-${String(verifiedUid).slice(0, 12)}`,
            name: verifiedUsername,
            email: pioneerEmail,
            phone: 'Pi Verified',
            country: 'Global',
            status: 'Pending',
            timestamp,
            device: 'Pi Browser',
          };
          db.users.push(user);
        }
        if (resolvedWalletAddress) {
          recordPiWalletMapping(db, {
            walletAddress: resolvedWalletAddress,
            uid: String(verifiedUid),
            username: String(verifiedUsername),
            source: 'pi_authenticate',
          });
        } else {
          const existingMapping = (db.piWalletMappings || []).find(
            (m) => m.uid === String(verifiedUid) && Boolean(m.walletAddress)
          );
          if (existingMapping?.walletAddress) {
            resolvedWalletAddress = normalizeWalletAddress(existingMapping.walletAddress);
          }
        }
        db.auditLogs.unshift({
          id: `AL-${Date.now()}`,
          action: `Pi App Studio auth verified for @${verifiedUsername} (uid: ${verifiedUid}).`,
          timestamp,
          user: pioneerEmail,
          severity: 'info',
        });
        saveDatabase(db);
        res.setHeader(
          'Set-Cookie',
          `sirwise_pi_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=None`
        );
        res.status(200).json({
          authenticated: true,
          sessionToken,
          walletMapped: Boolean(resolvedWalletAddress),
          user: {
            uid: verifiedUid,
            username: verifiedUsername,
            ...(resolvedWalletAddress ? { walletAddress: resolvedWalletAddress } : {}),
          },
        });
        return;
      }

      case 'validation-key': {
        const keyText = readValidationKeyText();
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        if (!keyText) {
          res.status(404).send('');
          return;
        }
        res.status(200).send(keyText);
        return;
      }

      case 'config': {
        const keyMeta = resolveApiKeyMeta();
        const apiKeyConfigured = keyMeta.envVar !== 'none';
        const walletSeedConfigured = Boolean((process.env.PI_WALLET_SEED || '').trim());
        const sandboxMode = isPiSandboxMode();
        res.status(200).json({
          SYSTEM_MODE: 'VERIFICATION_ONLY',
          PLATFORM: 'SIRWISE Global Digital Hub',
          CHARTER: 'RC BN3583778',
          PI_TESTNET_ENABLED: sandboxMode,
          PI_SANDBOX_MODE: sandboxMode,
          PI_NETWORK_API_KEY_CONFIGURED: apiKeyConfigured,
          PI_API_KEY_CONFIGURED: apiKeyConfigured,
          PI_API_KEY_SOURCE: keyMeta.envVar,
          PI_API_KEY_LENGTH: keyMeta.keyLength,
          PI_API_KEY_LAST4: keyMeta.keyLast4 || null,
          PI_API_KEY_CONFLICT: Boolean(keyMeta.hasConflictingSecondary),
          PI_WALLET_SEED_CONFIGURED: walletSeedConfigured,
          VALIDATION_KEY_CONFIGURED: Boolean((process.env.VALIDATION_KEY || '').trim()),
          VALIDATION_KEY: readValidationKeyText(),
        });
        return;
      }

      case 'products': {
        const products = getProductsList();
        res.status(200).json(products);
        return;
      }

      case 'verify-payment': {
        const reference = String(
          body.reference || query.reference || body.tx_ref || query.tx_ref || ''
        );
        const email = String(body.email || query.email || '');
        const result = verifyRecordedPayment({ reference, email });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'chat': {
        if (req.method !== 'POST') {
          res.status(405).json({ error: 'Method not allowed' });
          return;
        }
        const { prompt, history } = body;
        if (!prompt) {
          res.status(400).json({ error: 'Prompt is required' });
          return;
        }
        const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
        if (!geminiApiKey) {
          res.status(200).json({
            text: `Greetings from SIRWISE! I am your AI Professor. Regarding "${prompt}":\n\n1. **Structured Execution:** Apply our verified corporate templates and financial governance models inside the Knowledge Hub.\n2. **Direct Support:** Need executive onboarding or bespoke implementation? Message Ifiok Enyiema on WhatsApp at +2348033584736 or email goyedagosmessenterprise@gmail.com.\n3. **Testnet Access:** Unlock complete multi-page PDF packages via Pi Testnet in Pi Browser at https://sirwise.vercel.app.`,
          });
          return;
        }
        const { GoogleGenAI } = await import('@google/genai');
        const ai = new GoogleGenAI({ apiKey: geminiApiKey });
        const systemInstruction =
          'You are the SIRWISE AI Professor, a personalized AI tutor with adaptive learning, instant Q&A, multilingual support, and certification guidance. ' +
          'You guide users within SIRWISE, a global digital business and learning hub offering universally in-demand, professional, and profitable digital products. ' +
          'These products span six categories: Online Courses & Certifications, E-books & Guides, Business Templates & Tools, SaaS Applications, Creative Assets, and Consulting & Mentorship. ' +
          'Always remain professional, trustworthy, globally inclusive, and direct. Use markdown, clear headings, and bullet points to organize your answers.';
        const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
        if (history && Array.isArray(history)) {
          for (const msg of history) {
            contents.push({
              role: msg.role === 'user' ? 'user' : 'model',
              parts: [{ text: msg.text }],
            });
          }
        }
        contents.push({ role: 'user', parts: [{ text: prompt }] });
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents,
          config: { systemInstruction, temperature: 0.7 },
        });
        res.status(200).json({ text: response.text });
        return;
      }

      case 'admin-auth-status': {
        res.status(200).json(getAdminAuthStatus());
        return;
      }

      case 'admin-claim-password': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const result = claimAdminPassword({ password: body.password });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'admin-records': {
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, error: 'Admin authorization required.' });
          return;
        }
        const db = getDatabase();
        res.status(200).json({
          users: db.users,
          auditLogs: db.auditLogs,
          downloads: db.downloads,
        });
        return;
      }

      case 'admin-verify-pin': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const result = verifyAdminLogin({ password: body.password ?? body.pin });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'admin-user-status': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, error: 'Admin authorization required.' });
          return;
        }
        const { userId, status } = body;
        if (!userId || !['Verified', 'Revoked', 'Pending'].includes(status)) {
          res.status(400).json({ success: false, error: 'Invalid parameters provided' });
          return;
        }
        const db = getDatabase();
        const user = db.users.find((u) => u.id === userId);
        if (!user) {
          res.status(404).json({ success: false, error: 'User registration not found' });
          return;
        }
        user.status = status;
        const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
        db.auditLogs.unshift({
          id: `AL-${Date.now()}`,
          action: `Administrator updated status of "${user.name}" (${user.email}) to ${status}.`,
          timestamp,
          user: 'ADMINISTRATOR',
          severity: status === 'Revoked' ? 'warning' : 'info',
        });
        saveDatabase(db);
        res.status(200).json({ success: true, message: `User status updated to ${status}.` });
        return;
      }

      case 'a2u-readiness': {
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, status: 'UNAUTHORIZED', error: 'Admin authorization required.' });
          return;
        }
        const rawWallets = Array.isArray(body?.wallets)
          ? body.wallets
          : typeof query.wallets === 'string'
            ? query.wallets.split(',').map((s) => s.trim()).filter(Boolean)
            : undefined;
        const result = await getA2UReadinessReport({ wallets: rawWallets });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'a2u-status': {
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, error: 'Admin authorization required.' });
          return;
        }
        const summary = await getA2UStatusSummary();
        res.status(200).json({ success: true, ...summary });
        return;
      }

      case 'a2u-send': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, status: 'UNAUTHORIZED', error: 'Admin authorization required.' });
          return;
        }
        const result = await sendPiA2UPayment({
          uid: body.uid,
          expectedToAddress: body.expectedToAddress,
          amount: body.amount,
          memo: body.memo,
          idempotencyKey: body.idempotencyKey,
          initiatedBy: body.initiatedBy,
        });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'a2u-runner':
      case 'a2u-batch': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, status: 'UNAUTHORIZED', error: 'Admin authorization required.' });
          return;
        }
        const result = await runSequentialPiA2UPayouts({
          recipients: body.recipients,
          onlyMapped: Boolean(body.onlyMapped),
          initiatedBy: body.initiatedBy,
        });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      case 'a2u-link-wallet': {
        if (req.method !== 'POST') {
          res.status(405).json({ success: false, error: 'Method not allowed' });
          return;
        }
        const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
        if (!verifyAdminBearerToken(authHeader)) {
          res.status(401).json({ success: false, status: 'UNAUTHORIZED', error: 'Admin authorization required.' });
          return;
        }
        const result = await linkPiWalletMapping({
          walletAddress: body.walletAddress,
          uid: body.uid,
          username: body.username,
          source: 'admin_link',
        });
        res.status(result.httpStatus).json(result.body);
        return;
      }

      default: {
        res.status(400).json({
          success: false,
          error:
            'Missing or unsupported action. Use action: approve | complete | cancel | incomplete | config | products | chat | verify-payment | admin-records | a2u-send | a2u-batch | a2u-link-wallet | a2u-readiness | a2u-status.',
        });
      }
    }
  } catch (err: any) {
    console.error('SIRWISE /api/pi error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
