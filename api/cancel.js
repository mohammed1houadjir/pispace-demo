const PI_API = 'https://api.minepi.com/v2';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { paymentId } = req.body || {};
  if (!paymentId || typeof paymentId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(paymentId)) {
    return res.status(400).json({ error: 'Invalid paymentId' });
  }

  const apiKey = process.env.PI_NETWORK_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Server configuration error' });

  try {
    const pRes = await fetch(`${PI_API}/payments/${paymentId}`, { headers: { Authorization: `Key ${apiKey}` } });
    if (!pRes.ok) return res.status(404).json({ error: 'Payment not found' });

    const p = await pRes.json();
    if (p.transaction?.txid || p.status?.developer_completed || p.status?.cancelled) {
      return res.status(409).json({ error: 'Payment cannot be cancelled' });
    }

    const cRes = await fetch(`${PI_API}/payments/${paymentId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (!cRes.ok) return res.status(502).json({ error: 'Cancel failed' });
    
    return res.status(200).json({ success: true });
  } catch (e) {
    return res.status(500).json({ error: 'Unable to cancel payment' });
  }
      }
