import PiNetwork from 'pi-backend';

export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { uid, amount, memo } = req.body;
    if (!uid || !amount) return res.status(400).json({ error: 'Missing uid or amount' });

    try {
        const pi = new PiNetwork(process.env.PI_NETWORK_API_KEY, process.env.PI_WALLET_SEED);
        
        // 1. إنشاء المعاملة
        const paymentId = await pi.createPayment({
            amount: amount,
            memo: memo || 'A2U Reward',
            metadata: { uid: uid },
            uid: uid
        });

        // 2. إرسال المعاملة إلى البلوكتشين
        const txid = await pi.submitPayment(paymentId);

        // 3. إكمال المعاملة (تأكيد للمستخدم)
        const completedPayment = await pi.completePayment(paymentId, txid);

        return res.status(200).json({ success: true, paymentId, txid, payment: completedPayment });
    } catch (error) {
        console.error('A2U Error:', error);
        return res.status(500).json({ error: error.message });
    }
  }
