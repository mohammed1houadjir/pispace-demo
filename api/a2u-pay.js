import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    // استقبال accessToken من الواجهة الأمامية
    const { accessToken, amount, memo } = req.body;
    if (!accessToken || !amount) return res.status(400).json({ error: 'Missing accessToken or amount' });

    const apiKey = process.env.PI_NETWORK_API_KEY;
    const walletSeed = process.env.PI_WALLET_SEED;

    if (!walletSeed || !walletSeed.startsWith('S')) {
        return res.status(500).json({ error: 'Invalid PI_WALLET_SEED. It must start with S.' });
    }

    try {
        // 1. التحقق من صحة الـ accessToken والحصول على uid الحقيقي
        const userRes = await fetch("https://api.minepi.com/v2/me", {
            headers: { Authorization: `Bearer ${accessToken}` }
        });

        if (!userRes.ok) {
            const err = await userRes.json();
            return res.status(401).json({ error: `Invalid token: ${err.error_message || userRes.statusText}` });
        }

        const userData = await userRes.json();
        const verifiedUid = userData.uid;

        // 2. جلب وإلغاء أي معاملات عالقة (Incomplete Payments)
        const incompleteRes = await fetch("https://api.minepi.com/v2/payments/incomplete_server_payments", {
            headers: { Authorization: `Key ${apiKey}` }
        });

        if (incompleteRes.ok) {
            const incompleteData = await incompleteRes.json();
            const stuckPayments = incompleteData.incomplete_server_payments || [];

            for (const p of stuckPayments) {
                console.log("Cancelling stuck payment:", p.identifier);
                await fetch(`https://api.minepi.com/v2/payments/${p.identifier}/cancel`, {
                    method: "POST",
                    headers: { Authorization: `Key ${apiKey}` }
                });
            }
        }

        // 3. إنشاء معاملة A2U جديدة باستخدام uid الموثق
        const pi = new PiNetwork(apiKey, walletSeed);

        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: verifiedUid },
            uid: verifiedUid
        });

        // 4. تنفيذ المعاملة
        const txid = await pi.submitPayment(paymentId);
        await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid });

    } catch (error) {
        console.error('A2U Error:', error.message);

        // استخراج رسالة الخطأ الحقيقية من Pi API
        let errorMsg = error.message;
        if (error.response?.data) {
            if (error.response.data.error_message) {
                errorMsg = error.response.data.error_message;
            } else if (error.response.data.extras?.result_codes) {
                errorMsg = "Stellar Error: " + JSON.stringify(error.response.data.extras.result_codes);
            } else if (error.response.data.detail) {
                errorMsg = "Stellar Detail: " + error.response.data.detail;
            }
        }

        return res.status(500).json({ error: errorMsg });
    }
                }
