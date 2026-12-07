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

        const pi = new PiNetwork(apiKey, walletSeed);

        // 1. البحث عن أي معاملة عالقة ومحاولة إلغائها
        const incompletePayments = await pi.getIncompleteServerPayments();
        if (incompletePayments && incompletePayments.length > 0) {
            for (const payment of incompletePayments) {
                try {
                    console.log(`Attempting to cancel stuck payment: ${payment.identifier}`);
                    await pi.cancelPayment(payment.identifier);
                    console.log(`Successfully cancelled stuck payment: ${payment.identifier}`);
                } catch (cancelError) {
                    console.error(`Failed to cancel payment ${payment.identifier}:`, cancelError.message);
                    // إذا فشل الإلغاء، نعيد خطأ واضحًا للمستخدم
                    return res.status(400).json({ 
                        error: `Cannot create new payment. A stuck payment (${payment.identifier}) exists and could not be cancelled. Please try again later.` 
                    });
                }
            }
        }

        // 2. إنشاء المعاملة الجديدة (فقط إذا لم تعد هناك معاملات عالقة)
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
        const errorMsg = error.response?.data?.error_message || error.message;
        return res.status(500).json({ error: errorMsg });
    }
}
