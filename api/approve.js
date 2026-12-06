export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const { paymentId } = req.body;
    if (!paymentId) return res.status(400).json({ error: 'Missing paymentId' });

    try {
        const apiKey = process.env.PI_NETWORK_API_KEY;
        if (!apiKey) throw new Error('Missing API Key');

        // 1. Verify payment details with Pi Platform
        const paymentRes = await fetch(`https://api.minepi.com/v2/payments/${paymentId}`, {
            headers: { Authorization: `Key ${apiKey}` }
        });
        
        if (!paymentRes.ok) throw new Error('Failed to fetch payment');
        const payment = await paymentRes.json();

        // Note: You can add logic here to verify payment.amount matches your expected prices.

        // 2. Approve the payment
        const approveRes = await fetch(`https://api.minepi.com/v2/payments/${paymentId}/approve`, {
            method: 'POST',
            headers: { Authorization: `Key ${apiKey}` }
        });

        if (!approveRes.ok) throw new Error('Failed to approve payment');
        
        return res.status(200).json({ message: 'Approved successfully' });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ error: error.message });
    }
                                       }
