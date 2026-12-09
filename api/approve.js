const PI_API = 'https://api.minepi.com/v2';
const PRICES = { Nano: 10, Pro: 35 };
const ID_RE = /^[A-Za-z0-9_-]{8,100}$/;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { paymentId, tier } = req.body || {};
  const apiKey = process.env.PI_NETWORK_API_KEY;

  if (!apiKey) {
    console.error('Approve: missing PI_NETWORK_API_KEY');
    return res.status(500).json({ error: 'Server configuration error' });
  }
  if (typeof paymentId !== 'string' || !ID_RE.test(paymentId)) {
    return res.status(400).json({ error: 'Invalid paymentId' });
  }

  try {
    const pRes = await fetch(`${PI_API}/payments/${paymentId}`, {
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (!pRes.ok) {
      console.error('Approve: payment fetch failed', pRes.status, await pRes.text());
      return res.status(404).json({ error: 'Payment not found' });
    }
    const payment = await pRes.json();

    const orderTier = payment.metadata && payment.metadata.tier;
    const expected = Object.prototype.hasOwnProperty.call(PRICES, orderTier) ? PRICES[orderTier] : undefined;
    if (!expected) return res.status(400).json({ error: 'Invalid tier' });
    if (tier && tier !== orderTier) return res.status(400).json({ error: 'Tier mismatch' });

    if (Number(payment.amount) !== expected) {
      return res.status(400).json({ error: 'Invalid payment amount' });
    }

    const st = payment.status || {};
    if (st.cancelled || st.user_cancelled) return res.status(409).json({ error: 'Payment was cancelled' });
    if (st.developer_approved) return res.status(200).json({ message: 'Already approved' });

    const approveRes = await fetch(`${PI_API}/payments/${paymentId}/approve`, {
      method: 'POST',
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (!approveRes.ok) {
      console.error('Approve: Pi rejected approval', approveRes.status, await approveRes.text());
      return res.status(502).json({ error: 'Failed to approve payment' });
    }

    return res.status(200).json({ message: 'Approved successfully' });
  } catch (error) {
    console.error('Approve error:', error && error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
