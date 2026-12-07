export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { uid, amount, memo } = req.body;
    if (!uid || !amount) return res.status(400).json({ error: 'Missing uid or amount' });

    try {
        const apiKey = process.env.PI_NETWORK_API_KEY;
        
        // 1. جلب أي معاملات عالقة وإلغائها
        const incompleteRes = await fetch("https://api.minepi.com/v2/payments/incomplete_server_payments", {
            headers: { Authorization: `Key ${apiKey}` }
        });
        
        if (incompleteRes.ok) {
            const incompletePayments = await incompleteRes.json();
            if (incompletePayments && incompletePayments.length > 0) {
                for (const payment of incompletePayments) {
                    console.log("Cancelling stuck payment:", payment.identifier);
                    await fetch(`https://api.minepi.com/v2/payments/${payment.identifier}/cancel`, {
                        method: "POST",
                        headers: { Authorization: `Key ${apiKey}` }
                    });
                }
            }
        }

        // 2. إنشاء المعاملة الجديدة (نحتاج إلى pi-backend للتوقيع)
        const PiNetwork = (await import('pi-backend')).default;
        const pi = new PiNetwork(apiKey, process.env.PI_WALLET_SEED);

        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: uid },
            uid: uid
        });

        const txid = await pi.submitPayment(paymentId);
        const completedPayment = await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid });
    } catch (error) {
        console.error('A2U Error:', error.message);
        // استخراج رسالة الخطأ الدقيقة من خادم Pi إن وجدت
        const errorMsg = error.response?.data?.error_message || error.message;
        return res.status(500).json({ error: errorMsg });
    }
                        }
