const PI_API = 'https://api.minepi.com/v2';
const PRICES = { Nano: 10, Pro: 35 };

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const { paymentId, txid } = req.body || {};
    const apiKey = process.env.PI_NETWORK_API_KEY;

    if (!apiKey) return res.status(500).json({ error: 'Server configuration error' });

    try {
        const pRes = await fetch(`${PI_API}/payments/${paymentId}`, { headers: { Authorization: `Key ${apiKey}` } });
        if (!pRes.ok) return res.status(404).json({ error: 'Payment not found' });
        const payment = await pRes.json();

        const orderTier = payment.metadata && payment.metadata.tier;
        const expected = Object.prototype.hasOwnProperty.call(PRICES, orderTier) ? PRICES[orderTier] : undefined;
        
        if (!expected || Number(payment.amount) !== expected) {
            return res.status(400).json({ error: 'Invalid payment' });
        }

        const completeRes = await fetch(`${PI_API}/payments/${paymentId}/complete`, {
            method: 'POST',
            headers: { Authorization: `Key ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ txid })
        });
        
        if (!completeRes.ok) return res.status(502).json({ error: 'Failed to complete payment' });

        return res.status(200).json({ message: 'Completed successfully' });
    } catch (error) {
        return res.status(500).json({ error: 'Internal server error' });
    }
}
