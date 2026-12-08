import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    // 1. استقبال accessToken بدلاً من uid
    const { accessToken, amount, memo } = req.body;
    if (!accessToken || !amount) return res.status(400).json({ error: 'Missing accessToken or amount' });

    const apiKey = process.env.PI_NETWORK_API_KEY;
    const walletSeed = process.env.PI_WALLET_SEED;

    if (!walletSeed || !walletSeed.startsWith('S')) {
        return res.status(500).json({ error: 'Invalid PI_WALLET_SEED. It must start with S.' });
    }

    try {
        // 2. التحقق من هوية المستخدم على الخادم مباشرة (القضاء على فرضية uid غير صالح)
        const userRes = await fetch("https://api.minepi.com/v2/me", {
            headers: { Authorization: `Bearer ${accessToken}` }
        });
        
        if (!userRes.ok) {
            const err = await userRes.json();
            return res.status(401).json({ error: `Invalid token: ${err.error_message || userRes.statusText}` });
        }
        
        const userData = await userRes.json();
        const verifiedUid = userData.uid; // هذا هو uid الحقيقي 100%

        // 3. تنظيف أي معاملة عالقة لهذا المستخدم باستخدام Platform API
        const incompleteRes = await fetch("https://api.minepi.com/v2/payments/incomplete_server_payments", {
            headers: { Authorization: `Key ${apiKey}` }
        });
        
        if (incompleteRes.ok) {
            const incompleteData = await incompleteRes.json();
            const stuckPayments = incompleteData.incomplete_server_payments || [];
            
            for (const p of stuckPayments) {
                // إلغاء المعاملة العالقة (سواء كانت لهذا المستخدم أو لغيره)
                console.log("Cancelling stuck payment:", p.identifier);
                await fetch(`https://api.minepi.com/v2/payments/${p.identifier}/cancel`, {
                    method: "POST",
                    headers: { Authorization: `Key ${apiKey}` }
                });
            }
        }

        // 4. إنشاء المعاملة باستخدام uid الموثق
        const pi = new PiNetwork(apiKey, walletSeed);
        
        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: verifiedUid },
            uid: verifiedUid
        });

        const txid = await pi.submitPayment(paymentId);
        await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid });
    } catch (error) {
        console.error('A2U Error:', error.message);
        const errorMsg = error.response?.data?.error_message || error.message;
        return res.status(500).json({ error: errorMsg });
    }
}
