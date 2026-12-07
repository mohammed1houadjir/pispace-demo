import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { uid, amount, memo } = req.body;
    if (!uid || !amount) return res.status(400).json({ error: 'Missing uid or amount' });

    try {
        const pi = new PiNetwork(process.env.PI_NETWORK_API_KEY, process.env.PI_WALLET_SEED);

        // 1. معالجة أي معاملة عالقة قبل إنشاء معاملة جديدة
        try {
            const incompletePayments = await pi.getIncompleteServerPayments();
            if (incompletePayments && incompletePayments.length > 0) {
                for (const payment of incompletePayments) {
                    console.log("Found incomplete payment, cancelling:", payment.identifier);
                    // محاولة إلغاء المعاملة العالقة
                    await pi.cancelPayment(payment.identifier);
                }
            }
        } catch (cleanupError) {
            console.warn("Warning during cleanup of incomplete payments:", cleanupError.message);
            // نكمل على أي حال، فقد تكون المعاملة العالقة لا تزال قابلة للإكمال
        }

        // 2. إنشاء معاملة A2U جديدة
        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: uid },
            uid: uid
        });

        // 3. إرسال المعاملة إلى البلوكتشين
        const txid = await pi.submitPayment(paymentId);

        // 4. إكمال المعاملة
        const completedPayment = await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid, payment: completedPayment });
    } catch (error) {
        console.error('A2U Error:', error);
        return res.status(500).json({ error: error.message });
    }
}
