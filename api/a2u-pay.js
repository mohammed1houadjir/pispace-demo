// استيراد الحزمة مرة واحدة في الأعلى (هذا يحل مشكلة not a constructor)
import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { uid, amount, memo } = req.body;
    if (!uid || !amount) return res.status(400).json({ error: 'Missing uid or amount' });

    try {
        const apiKey = process.env.PI_NETWORK_API_KEY;
        const walletSeed = process.env.PI_WALLET_SEED;
        
        if (!walletSeed || !walletSeed.startsWith('S')) {
             return res.status(500).json({ error: 'Invalid PI_WALLET_SEED. It must start with S.' });
        }

        // 1. تهيئة PiNetwork (الآن سيعمل بشكل صحيح)
        const pi = new PiNetwork(apiKey, walletSeed);

        // 2. جلب أي معاملات عالقة وإلغائها
        try {
            const incompletePayments = await pi.getIncompleteServerPayments();
            if (incompletePayments && incompletePayments.length > 0) {
                for (const payment of incompletePayments) {
                    console.log("Cancelling stuck payment:", payment.identifier);
                    await pi.cancelPayment(payment.identifier);
                }
            }
        } catch (cleanupError) {
            console.warn("Cleanup warning:", cleanupError.message);
        }

        // 3. إنشاء المعاملة الجديدة
        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: uid },
            uid: uid
        });

        // 4. إرسال المعاملة إلى البلوكتشين
        const txid = await pi.submitPayment(paymentId);

        // 5. إكمال المعاملة
        await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid });
    } catch (error) {
        console.error('A2U Error:', error.message);
        const errorMsg = error.response?.data?.error_message || error.message;
        return res.status(500).json({ error: errorMsg });
    }
}
