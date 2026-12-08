// api/complete.js
// إكمال دفعة U2A بعد التحقق من أنها وُوفق عليها من خادمنا وأن txid يطابق سجل Pi
const PI_API = 'https://api.minepi.com/v2';
const PRICES = { Nano: 10, Pro: 35 };          // يجب أن تطابق approve.js
const ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const TXID_RE = /^[A-Fa-f0-9]{32,128}$/;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { paymentId, txid } = req.body || {};
  const apiKey = process.env.PI_NETWORK_API_KEY;

  if (!apiKey) {
    console.error('Complete: missing PI_NETWORK_API_KEY');
    return res.status(500).json({ error: 'Server configuration error' });
  }
  if (typeof paymentId !== 'string' || !ID_RE.test(paymentId) ||
      typeof txid !== 'string' || !TXID_RE.test(txid)) {
    return res.status(400).json({ error: 'Invalid parameters' });
  }

  try {
    // 1) جلب الدفعة من Pi
    const pRes = await fetch(`${PI_API}/payments/${paymentId}`, {
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (!pRes.ok) {
      console.error('Complete: payment fetch failed', pRes.status, await pRes.text());
      return res.status(404).json({ error: 'Payment not found' });
    }
    const payment = await pRes.json();
    const st = payment.status || {};

    // 2) يجب أن تكون دفعة شراء صالحة (باقة معروفة ومبلغ مطابق)؛ دفعات A2U لا تمر من هنا
    const orderTier = payment.metadata && payment.metadata.tier;
    const expected = Object.prototype.hasOwnProperty.call(PRICES, orderTier) ? PRICES[orderTier] : undefined;
    if (!expected || Number(payment.amount) !== expected) {
      return res.status(400).json({ error: 'Invalid payment' });
    }

    // 3) حالتها
    if (st.cancelled || st.user_cancelled) return res.status(409).json({ error: 'Payment was cancelled' });
    if (!st.developer_approved) return res.status(409).json({ error: 'Payment was not approved' });
    if (st.developer_completed) return res.status(200).json({ message: 'Already completed' }); // idempotent

    // 4) txid يجب أن يطابق ما سجّله Pi للدفعة
    const recordedTxid = payment.transaction && payment.transaction.txid;
    if (recordedTxid && recordedTxid !== txid) {
      return res.status(400).json({ error: 'Transaction mismatch' });
    }

    // 5) الإكمال
    const completeRes = await fetch(`${PI_API}/payments/${paymentId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ txid })
    });
    if (!completeRes.ok) {
      console.error('Complete: Pi rejected completion', completeRes.status, await completeRes.text());
      return res.status(502).json({ error: 'Failed to complete payment' });
    }

    return res.status(200).json({ message: 'Completed successfully' });
  } catch (error) {
    console.error('Complete error:', error && error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
