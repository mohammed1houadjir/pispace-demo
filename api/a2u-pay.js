import PiNetwork from 'pi-backend';

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { accessToken } = req.body || {};
    if (!accessToken) return res.status(400).json({ error: 'Missing accessToken' });

    const apiKey = process.env.PI_NETWORK_API_KEY;
    const walletSeed = process.env.PI_WALLET_SEED;

    if (!apiKey || !walletSeed || !walletSeed.startsWith('S')) {
        return res.status(500).json({ error: 'Server configuration error' });
    }

    try {
        // 1. التحقق من الهوية
        const userRes = await fetch(`${PI_API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' });
        const verifiedUid = (await userRes.json()).uid;

        // 2. معالجة الدفعات العالقة
        const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, { headers: { Authorization: `Key ${apiKey}` } });
        if (incRes.ok) {
            const all = (await incRes.json()).incomplete_server_payments || [];
            for (const p of all) {
                const matchesUser = p.user_uid === verifiedUid || p.metadata?.uid === verifiedUid;
                if (!matchesUser) continue;

                const txid = p.transaction?.txid;
                if (txid) {
                    const pi = new PiNetwork(apiKey, walletSeed);
                    await pi.completePayment(p.identifier, txid);
                } else {
                    await fetch(`${PI_API}/payments/${p.identifier}/cancel`, { 
                        method: 'POST', 
                        headers: { Authorization: `Key ${apiKey}` } 
                    });
                }
            }
        }

        // 3. إنشاء الدفعة الجديدة
        const pi = new PiNetwork(apiKey, walletSeed);
        const paymentId = await pi.createPayment({ 
            amount: REWARD_AMOUNT, 
            memo: 'A2U Reward', 
            metadata: { uid: verifiedUid }, 
            uid: verifiedUid 
        });
        
        const txid = await pi.submitPayment(paymentId);
        await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, txid });

    } catch (error) {
        console.error('A2U Error:', error.message);
        return res.status(500).json({ error: 'Processing error' });
    }
}
