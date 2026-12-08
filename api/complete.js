const PI_API = 'https://api.minepi.com/v2';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { paymentId, txid } = req.body;
    const apiKey = process.env.PI_NETWORK_API_KEY;

    if (!paymentId || !txid || !apiKey) return res.status(400).json({ error: 'Missing parameters' });

    try {
        const completeRes = await fetch(`${PI_API}/payments/${paymentId}/complete`, {
            method: 'POST',
            headers: { 
                Authorization: `Key ${apiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ txid })
        });

        if (!completeRes.ok) {
            const errData = await completeRes.json();
            throw new Error(errData.error_message || 'Failed to complete payment');
        }
        
        return res.status(200).json({ message: 'Completed successfully' });
    } catch (error) {
        console.error('Complete Error:', error.message);
        return res.status(500).json({ error: error.message });
    }
                                     }
