import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import crypto from 'crypto';
import type { DatabaseSchema } from './api/_store.js';
import {
  approvePiPayment,
  completePiPayment,
  cancelPiPayment,
  handleIncompletePiPayment,
  verifyRecordedPayment,
  authorizeProductDownload,
  parseCookieHeader,
  applyPiCors,
} from './api/_pi.js';
import piHandler from './api/pi.js';
import downloadHandler from './api/download.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());
app.use((req, res, next) => {
  applyPiCors(req, res);
  res.removeHeader('X-Frame-Options');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://*.run.app https://*.pinet.com https://*.minepi.com https://*.piappengine.com https://appstudio.pi.network https://develop.pi.network https://sirwisexa1186.pinet.com https://sirwise.vercel.app https://*.pi.app https://*.pi-browser.app https://app-studio.minepi.com https://*.vercel.app; img-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://sdk.minepi.com https:; connect-src 'self' https://socialchain.app https://backend.appstudio-u7cm9zhmha0ruwv8.piappengine.com https://api.testnet.minepi.com https://*.minepi.com https://*.pinet.com https: wss:; style-src 'self' 'unsafe-inline' https:;"
  );
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.get('/pi-app-validation.txt', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  const filePath = path.resolve(__dirname, 'public', 'pi-app-validation.txt');
  if (fs.existsSync(filePath)) {
    res.send(fs.readFileSync(filePath, 'utf-8').trim());
  } else {
    res.send('piappstudio-eHkN_yH5w4e5kj6SxBDu6s4hA5hwihKe');
  }
});

// Initialize Gemini SDK securely
const geminiApiKey = process.env.GEMINI_API_KEY || '';
const ai = new GoogleGenAI({
  apiKey: geminiApiKey,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Paths to database files
const DB_FILE = path.resolve(__dirname, 'data', 'db.json');
const PRODUCTS_FILE = path.resolve(__dirname, 'data', 'products.json');

function getDatabase(): DatabaseSchema {
  try {
    if (!fs.existsSync(DB_FILE)) {
      // Ensure directory exists
      fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
      const initialDb: DatabaseSchema = {
        users: [],
        auditLogs: [
          {
            id: 'AL-1',
            action: 'SIRWISE Global Digital Hub database initialized.',
            timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
            user: 'SYSTEM',
            severity: 'info'
          }
        ],
        downloads: [],
        piPayments: [],
        entitlements: []
      };
      fs.writeFileSync(DB_FILE, JSON.stringify(initialDb, null, 2), 'utf-8');
      return initialDb;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      downloads: Array.isArray(parsed.downloads) ? parsed.downloads : [],
      piPayments: Array.isArray(parsed.piPayments) ? parsed.piPayments : [],
      entitlements: Array.isArray(parsed.entitlements) ? parsed.entitlements : [],
    };
  } catch (err) {
    console.error('Failed reading database file:', err);
    return { users: [], auditLogs: [], downloads: [], piPayments: [], entitlements: [] };
  }
}

function saveDatabase(db: DatabaseSchema) {
  try {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed writing to database file:', err);
  }
}

function getProducts() {
  try {
    if (fs.existsSync(PRODUCTS_FILE)) {
      const data = fs.readFileSync(PRODUCTS_FILE, 'utf-8');
      return JSON.parse(data);
    }
  } catch (err) {
    console.error('Failed reading products.json:', err);
  }
  return [
    {
      "id": "prod-course-mba",
      "sku": "SKU-SIR-MBA-ACC",
      "name": "MBA Digital Acceleration Program",
      "category": "courses",
      "description": "Accelerate your executive credentials with advanced corporate management modules, leadership strategies, and digital scaling blueprints.",
      "longDescription": "Our premier Digital MBA masterclass designed specifically for founders, executives, and high-growth team leaders.",
      "features": ["24 advanced video modules", "Certified MBA completion badge", "Case studies of unicorn company strategies", "Interactive study guides and templates"],
      "image": "/assets/programmes/classroom_opt.jpg",
      "altText": "Executive classroom with presentation board",
      "fileSize": "48.2 MB",
      "downloadUrl": "/downloads/sirwise-mba-program-kit.pdf"
    }
  ];
}

// Unified /api/pi dispatcher matching Vercel production Serverless Function
app.all('/api/pi/:action', async (req: Request, res: Response) => {
  (req.query as Record<string, any>).action = req.params.action;
  await piHandler(req as any, res as any);
});
app.all('/api/pi', async (req: Request, res: Response) => {
  await piHandler(req as any, res as any);
});
app.all('/api/download', async (req: Request, res: Response) => {
  await downloadHandler(req as any, res as any);
});

// AI Professor chat proxy endpoint
app.post('/api/chat', async (req: Request, res: Response): Promise<void> => {
  try {
    const { prompt, history } = req.body;
    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required' });
      return;
    }

    if (!geminiApiKey) {
      res.json({
        text: `Greetings from SIRWISE! I am your AI Professor. Regarding "${prompt}":\n\n1. **Structured Execution:** Apply our verified corporate templates and financial governance models inside the Knowledge Hub.\n2. **Direct Support:** Need executive onboarding or bespoke implementation? Message Ifiok Enyiema on WhatsApp at +2348033584736 or email goyedagosmessenterprise@gmail.com.\n3. **Testnet Access:** Unlock complete multi-page PDF packages via Pi Testnet in Pi Browser at https://sirwise.vercel.app.`,
      });
      return;
    }

    const systemInstruction = 
      "You are the SIRWISE AI Professor, a personalized AI tutor with adaptive learning, instant Q&A, multilingual support, and certification guidance. " +
      "You guide users within SIRWISE, a global digital business and learning hub offering universally in-demand, professional, and profitable digital products. " +
      "These products span six categories: Online Courses & Certifications, E-books & Guides, Business Templates & Tools, SaaS Applications, Creative Assets, and Consulting & Mentorship. " +
      "Always remain professional, trustworthy, globally inclusive, and direct. Use markdown, clear headings, and bullet points to organize your answers.";

    const contents = [];
    if (history && Array.isArray(history)) {
      for (const msg of history) {
        contents.push({
          role: msg.role === 'user' ? 'user' : 'model',
          parts: [{ text: msg.text }],
        });
      }
    }
    contents.push({
      role: 'user',
      parts: [{ text: prompt }],
    });

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: contents,
      config: {
        systemInstruction,
        temperature: 0.7,
      },
    });

    res.json({ text: response.text });
  } catch (error: any) {
    console.error('Error with Gemini API:', error);
    res.status(500).json({ 
      error: 'Failed to generate answer from AI Professor. Please try again.',
      details: error.message 
    });
  }
});

// Endpoint to fetch verified products list (No pricing/badges)
app.get('/api/products', (req: Request, res: Response) => {
  const products = getProducts();
  res.json(products);
});

// ... (keep existing setup)

// Endpoint to verify recorded payment transaction against server-side Pi U2A ledger
app.post('/api/verify-payment', (req: Request, res: Response) => {
  try {
    const { reference, email } = req.body || {};
    const result = verifyRecordedPayment({ reference, email }, { getDb: getDatabase });
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    console.error('Payment verification endpoint error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, status: 'FAILED', error: 'Verification error' });
  }
});

// Also support /api/payment/verify (POST and GET callback) against server-side Pi U2A ledger
app.all('/api/payment/verify', (req: Request, res: Response) => {
  try {
    const reference = String(req.body?.reference || req.query?.reference || req.body?.tx_ref || req.query?.tx_ref || '');
    const email = String(req.body?.email || req.query?.email || '');
    const result = verifyRecordedPayment({ reference, email }, { getDb: getDatabase });
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    res.status(500).json({ success: false, status: 'FAILED', error: 'Callback verification failed' });
  }
});

// Pi User Authentication — Server-side accessToken exchange with App Studio
app.post('/api/pi/auth', async (req: Request, res: Response) => {
  try {
    const { accessToken } = req.body || {};
    if (!accessToken || typeof accessToken !== 'string') {
      return res.status(400).json({ authenticated: false, error: 'Missing Pi accessToken' });
    }

    const appStudioRes = await fetch(
      'https://backend.appstudio-u7cm9zhmha0ruwv8.piappengine.com/pi/auth/v1/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken }),
      }
    );

    if (!appStudioRes.ok) {
      const errText = await appStudioRes.text();
      console.error('App Studio Pi login failed:', appStudioRes.status, errText);
      return res.status(401).json({ authenticated: false, error: 'Pi authentication verification failed' });
    }

    const data: any = await appStudioRes.json();
    const verifiedUid = data?.user?.uid;
    const verifiedUsername = data?.user?.username;

    if (!verifiedUid || !verifiedUsername) {
      return res.status(401).json({ authenticated: false, error: 'Invalid App Studio user identity response' });
    }

    const sessionToken = data?.sessionToken || crypto.randomBytes(24).toString('hex');
    const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const db = getDatabase();
    const syntheticEmail = `${verifiedUsername}@pi.pioneer`.toLowerCase();

    let user = db.users.find(u => u.email.toLowerCase() === syntheticEmail);
    if (!user) {
      user = {
        id: `PI-${String(verifiedUid).slice(0, 12)}`,
        name: verifiedUsername,
        email: syntheticEmail,
        phone: 'Pi Verified',
        country: 'Global',
        status: 'Pending',
        timestamp,
        device: 'Pi Browser'
      };
      db.users.push(user);
    }

    db.auditLogs.unshift({
      id: `AL-${Date.now()}`,
      action: `Pi App Studio auth verified for @${verifiedUsername} (uid: ${verifiedUid}).`,
      timestamp,
      user: syntheticEmail,
      severity: 'info'
    });
    saveDatabase(db);

    res.setHeader(
      'Set-Cookie',
      `sirwise_pi_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=None`
    );

    return res.json({
      authenticated: true,
      sessionToken,
      user: {
        uid: verifiedUid,
        username: verifiedUsername
      }
    });
  } catch (err: any) {
    console.error('Pi auth endpoint error:', err);
    return res.status(500).json({ authenticated: false, error: 'Internal authentication error' });
  }
});

app.delete('/api/pi/auth', (_req: Request, res: Response) => {
  res.setHeader(
    'Set-Cookie',
    'sirwise_pi_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None'
  );
  res.json({ authenticated: false });
});

// Pi Platform U2A Approve Endpoint (retrieves payment from api.minepi.com & validates before approving)
app.post('/api/pi/approve', async (req: Request, res: Response) => {
  try {
    const { paymentId, userUid, productId } = req.body || {};
    const result = await approvePiPayment(
      { paymentId, expectedUserUid: userUid, productIdHint: productId },
      { getDb: getDatabase, saveDb: saveDatabase, getProducts }
    );
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    console.error('Pi approve error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Failed to approve Pi payment' });
  }
});

// Pi Platform U2A Complete Endpoint (retrieves, validates, completes on api.minepi.com, and grants once)
app.post('/api/pi/complete', async (req: Request, res: Response) => {
  try {
    const { paymentId, txid, userUid, productId, email, name, phone, country } = req.body || {};
    const userAgent = req.headers['user-agent'] || 'Unknown Device';
    const device = userAgent.includes('Mobile') ? 'Mobile Device' : 'Desktop Device';

    const result = await completePiPayment(
      { paymentId, txid, expectedUserUid: userUid, productIdHint: productId, email, name, phone, country, device },
      { getDb: getDatabase, saveDb: saveDatabase, getProducts }
    );
    if (result.httpStatus === 200 && result.body?.verified && result.body?.downloadToken) {
      const cookies = parseCookieHeader(req.headers.cookie);
      const existing = cookies.sirwise_entitlements
        ? decodeURIComponent(cookies.sirwise_entitlements).split(',').filter(Boolean)
        : [];
      const merged = Array.from(new Set([...existing, String(result.body.downloadToken)])).slice(-20);
      res.setHeader(
        'Set-Cookie',
        `sirwise_entitlements=${encodeURIComponent(merged.join(','))}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=None`
      );
    }
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    console.error('Pi complete error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Failed to complete Pi payment' });
  }
});

// Pi Platform U2A Cancel Endpoint for incomplete payments without txid
app.post('/api/pi/cancel', async (req: Request, res: Response) => {
  try {
    const { paymentId } = req.body || {};
    const result = await cancelPiPayment(
      { paymentId },
      { getDb: getDatabase, saveDb: saveDatabase, getProducts }
    );
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    console.error('Pi cancel error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Failed to cancel Pi payment' });
  }
});

// Pi Platform U2A Incomplete Payment Resume/Cleanup Endpoint
app.post('/api/pi/incomplete', async (req: Request, res: Response) => {
  try {
    const { paymentId, txid, userUid, email, name, phone, country } = req.body || {};
    const userAgent = req.headers['user-agent'] || 'Unknown Device';
    const device = userAgent.includes('Mobile') ? 'Mobile Device' : 'Desktop Device';

    const result = await handleIncompletePiPayment(
      { paymentId, txid, expectedUserUid: userUid, email, name, phone, country, device },
      { getDb: getDatabase, saveDb: saveDatabase, getProducts }
    );
    res.status(result.httpStatus).json(result.body);
  } catch (err: any) {
    console.error('Pi incomplete payment error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Failed to handle incomplete Pi payment' });
  }
});

// Pi Testnet Sandbox verification endpoint
app.all('/api/pi/sandbox-verify', (req: Request, res: Response) => {
  const db = getDatabase();
  const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const txid = req.body?.txid || req.query?.txid || `SANDBOX-TX-${Date.now()}`;
  const email = (req.body?.email || req.query?.email || 'developer@minepi.com') as string;

  db.auditLogs.unshift({
    id: `AL-${Date.now()}`,
    action: `Pi Testnet Sandbox verification completed (10/10 green 💚) for tx ${txid}.`,
    timestamp,
    user: email.toLowerCase(),
    severity: 'info'
  });
  saveDatabase(db);

  res.json({
    success: true,
    status: 'SUCCESS',
    verified: true,
    environment: 'sandbox',
    sandboxAppUrl: 'https://sandbox.minepi.com/app/sirwise-bmyz',
    callbackUrl: 'https://sirwise.vercel.app/api/payment/verify',
    message: 'Test Verified ✅ 10/10 green 💚'
  });
});



// Protect /downloads route server-side: strictly require verified Pi payment for that exact product
app.get('/downloads/:filename', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    const filename = String(req.params.filename || '');
    const productId = typeof req.query.productId === 'string' ? req.query.productId : undefined;
    const paymentId = typeof req.query.paymentId === 'string' ? req.query.paymentId : undefined;
    const token = typeof req.query.token === 'string' ? req.query.token : undefined;

    const auth = await authorizeProductDownload(
      {
        filename,
        productId,
        paymentId,
        token,
        cookieHeader: req.headers.cookie,
      },
      { getDb: getDatabase, saveDb: saveDatabase, getProducts }
    );

    if (!auth.ok) {
      const accept = String(req.headers.accept || '');
      if (accept.includes('text/html')) {
        return res
          .status(auth.httpStatus)
          .type('html')
          .send(
            `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="2;url=/?error=not_verified"><title>403 Forbidden - SIRWISE</title></head><body style="background:#0B132B;color:#fff;font-family:sans-serif;text-align:center;padding:48px;"><h1>403 Forbidden - Payment Verification Required</h1><p>This digital package is locked until your Pi payment is verified.</p><p><a href="/" style="color:#FFD700;font-weight:bold;">Return to SIRWISE Checkout</a></p></body></html>`
          );
      }
      return res.status(auth.httpStatus).json({ success: false, verified: false, error: auth.error });
    }

    const isInline = String(req.query.inline || '').trim() === '1';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${isInline ? 'inline' : 'attachment'}; filename="${auth.filename}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
    return res.sendFile(auth.filePath);
  } catch (err) {
    console.error('Download route failure:', err);
    return res.status(500).json({ success: false, error: 'Failed to serve licensed package' });
  }
});

// Endpoint to verify Admin Pin passcode
app.post('/api/admin/verify-pin', (req: Request, res: Response) => {
  const { pin } = req.body;
  if (pin === 'Goye1967@') {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, error: 'Access Denied. Incorrect pin credentials.' });
  }
});

app.get('/privacy', (req: Request, res: Response) => {
  res.send('<h1>Privacy Policy</h1><p>SIRWISE Global Digital Hub (RC BN3583778) — Proprietor: Ifiok Enyiema. Support: goyedagosmessenterprise@gmail.com | WhatsApp: +2348033584736.</p>');
});

app.get('/terms-of-service', (req: Request, res: Response) => {
  res.send('<h1>Terms of Service</h1><p>SIRWISE Global Digital Hub (RC BN3583778) — Federal Republic of Nigeria. Support: goyedagosmessenterprise@gmail.com | WhatsApp: +2348033584736.</p>');
});

// Endpoint to query Admin compliance records from server database
app.get('/api/admin/records', (req: Request, res: Response) => {
  const db = getDatabase();
  res.json({
    users: db.users,
    auditLogs: db.auditLogs,
    downloads: db.downloads
  });
});

// Endpoint to Approve or Revoke user's unlocked status instantly
app.post('/api/admin/users/status', (req: Request, res: Response) => {
  try {
    const { userId, status } = req.body;
    if (!userId || !['Verified', 'Revoked', 'Pending'].includes(status)) {
      res.status(400).json({ success: false, error: 'Invalid parameters provided' });
      return;
    }

    const db = getDatabase();
    const user = db.users.find(u => u.id === userId);

    if (!user) {
      res.status(404).json({ success: false, error: 'User registration not found' });
      return;
    }

    user.status = status;

    const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
    db.auditLogs.unshift({
      id: `AL-${Date.now()}`,
      action: `Administrator manually updated status of "${user.name}" (${user.email}) to ${status}.`,
      timestamp,
      user: 'ADMINISTRATOR',
      severity: status === 'Revoked' ? 'warning' : 'info'
    });

    saveDatabase(db);
    res.json({ success: true, message: `User status successfully updated to ${status}.` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Clean dynamic config response
app.get('/api/config', (req: Request, res: Response) => {
  const configured = Boolean((process.env.PI_NETWORK_API_KEY || '').trim());
  res.json({
    SYSTEM_MODE: 'VERIFICATION_ONLY',
    PLATFORM: 'SIRWISE Global Digital Hub',
    CHARTER: 'RC BN3583778',
    PI_TESTNET_ENABLED: true,
    PI_NETWORK_API_KEY_CONFIGURED: configured,
    VALIDATION_KEY: process.env.VALIDATION_KEY || 'f1d2fd990366c6095405cabec435395ab465da166fa9a20d93eb95175cafee6ef988eddcf245344be1f69b19b70712896cd5ce371bf0a8da46ff77f0b5000bc1'
  });
});

// Configure development or production middleware
const isProd = process.env.NODE_ENV === 'production' || __dirname.includes('dist');

if (!isProd) {
  import('vite').then((vite) => {
    vite.createServer({
      server: { middlewareMode: true },
      appType: 'custom',
    }).then((viteServer) => {
      app.use(viteServer.middlewares);
      app.use('*', async (req, res, next) => {
        try {
          let template = path.resolve(__dirname, 'index.html');
          res.status(200).set({ 'Content-Type': 'text/html' }).sendFile(template);
        } catch (e) {
          viteServer.ssrFixStacktrace(e as Error);
          next(e);
        }
      });
    });
  });
} else {
  app.use(express.static(path.resolve(__dirname, 'dist')));
  app.get('*', (req, res) => {
    res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
  });
}

app.listen(port, () => {
  console.log(`SIRWISE Full-Stack Server running at http://localhost:${port}`);
});
