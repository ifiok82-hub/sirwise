import fs from 'fs';
import { type ApiRequest, type ApiResponse } from './_store.js';
import { authorizeProductDownload, applyPiCors } from './_pi.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyPiCors(req, res);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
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

  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }

  try {
    const query = req.query || {};
    const rawFile = Array.isArray(query.file) ? query.file[0] : query.file;
    const rawProductId = Array.isArray(query.productId) ? query.productId[0] : query.productId;
    const rawPaymentId = Array.isArray(query.paymentId) ? query.paymentId[0] : query.paymentId;
    const rawToken = Array.isArray(query.token) ? query.token[0] : query.token;
    const rawInline = Array.isArray(query.inline) ? query.inline[0] : query.inline;
    const isInline = String(rawInline || '').trim() === '1';
    const cookieHeader = typeof req.headers?.cookie === 'string' ? req.headers.cookie : '';

    const auth = await authorizeProductDownload({
      filename: rawFile,
      productId: rawProductId,
      paymentId: rawPaymentId,
      token: rawToken,
      cookieHeader,
    });

    if (!auth.ok) {
      const accept = String(req.headers?.accept || '');
      if (accept.includes('text/html')) {
        res.status(auth.httpStatus);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(
          `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="2;url=/?error=not_verified"><title>403 Forbidden - SIRWISE</title></head><body style="background:#0B132B;color:#fff;font-family:sans-serif;text-align:center;padding:48px;"><h1>403 Forbidden - Payment Verification Required</h1><p>This digital package is locked until your Pi payment is verified.</p><p><a href="/" style="color:#FFD700;font-weight:bold;">Return to SIRWISE Checkout</a></p></body></html>`
        );
        return;
      }
      res.status(auth.httpStatus).json({ success: false, verified: false, error: auth.error });
      return;
    }

    const pdfBuffer = fs.readFileSync(auth.filePath);
    res.status(200);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${isInline ? 'inline' : 'attachment'}; filename="${auth.filename}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
    res.send(pdfBuffer);
  } catch (err: any) {
    console.error('Protected download error:', err?.message || 'Unknown error');
    res.status(500).json({ success: false, error: 'Failed to serve licensed file' });
  }
}
