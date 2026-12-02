import { parseBody, type ApiRequest, type ApiResponse } from '../_store.js';
import { completePiPayment, parseCookieHeader } from '../_pi.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }

  try {
    const { paymentId, txid, userUid, productId, email, name, phone, country } = parseBody(req);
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
      const cookies = parseCookieHeader(typeof req.headers?.cookie === 'string' ? req.headers.cookie : '');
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
}
