import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { uid, amount, memo } = req.body;
    if (!uid || !amount) return res.status(400).json({ error: 'Missing uid or amount' });

    const apiKey = process.env.PI_NETWORK_API_KEY;
    const walletSeed = process.env.PI_WALLET_SEED;

    if (!walletSeed || !walletSeed.startsWith('S')) {
        return res.status(500).json({ error: 'Invalid PI_WALLET_SEED. It must start with S.' });
    }

    try {
        // 1. جلب أي معاملة عالقة (Server-Side) عبر Platform API
        const incompleteRes = await fetch("https://api.minepi.com/v2/payments/incomplete_server_payments", {
            headers: { Authorization: `Key ${apiKey}` }
        });
        
        if (incompleteRes.ok) {
            const incompleteData = await incompleteRes.json();
            const incompletePayments = incompleteData.incomplete_server_payments || [];
            
            for (const payment of incompletePayments) {
                console.log(`Found stuck payment: ${payment.identifier}. Attempting to cancel...`);
                // محاولة إلغاء الدفعة العالقة
                const cancelRes = await fetch(`https://api.minepi.com/v2/payments/${payment.identifier}/cancel`, {
                    method: "POST",
                    headers: { Authorization: `Key ${apiKey}` }
                });
                
                if (cancelRes.ok) {
                    console.log(`Successfully cancelled stuck payment: ${payment.identifier}`);
                } else {
                    // إذا فشل الإلغاء، قد تكون مرتبطة بمعاملة بلوكتشين. نرجع خطأ واضحًا.
                    const cancelError = await cancelRes.json();
                    console.error(`Failed to cancel payment ${payment.identifier}:`, cancelError);
                    return res.status(400).json({ 
                        error: `A stuck payment exists (${payment.identifier}) and could not be cancelled automatically. Please try again later or contact support.` 
                    });
                }
            }
        }

        // 2. إنشاء المعاملة الجديدة (فقط بعد التأكد من عدم وجود معاملات عالقة)
        const pi = new PiNetwork(apiKey, walletSeed);
        
        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: uid },
            uid: uid
        });

        const txid = await pi.submitPayment(paymentId);
        await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid });

    } catch (error) {
        console.error('A2U Error:', error.message);
        // استخراج رسالة الخطأ الدقيقة من Pi API إن وجدت
        const errorMsg = error.response?.data?.error_message || error.message;
        return res.status(500).json({ error: errorMsg });
    }
}
