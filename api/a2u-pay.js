import { createRequire } from 'module';
const require = createRequire(import.meta.url);

// استيراد pi-backend بالطريقة الأصلية (CommonJS) لضمان وجود الـ constructor
let PiNetwork;
try {
    PiNetwork = require('pi-backend');
    // إذا كانت الحزمة تُصدر كائناً يحتوي على default، نأخذ default
    if (typeof PiNetwork !== 'function' && PiNetwork.default) {
        PiNetwork = PiNetwork.default;
    }
} catch (e) {
    console.error('Failed to load pi-backend:', e.message);
}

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

    if (typeof PiNetwork !== 'function') {
        console.error('CRITICAL: PiNetwork is not a constructor. Check pi-backend import.');
        return res.status(500).json({ error: 'PiNetwork SDK initialization failed' });
    }

    try {
        // 1. التحقق من الهوية
        const userRes = await fetch(`${PI_API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' });
        const verifiedUid = (await userRes.json()).uid;

        const pi = new PiNetwork(apiKey, walletSeed);

        // 2. معالجة الدفعات العالقة (إذا وُجدت)
        const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, { headers: { Authorization: `Key ${apiKey}` } });
        if (incRes.ok) {
            const all = (await incRes.json()).incomplete_server_payments || [];
            for (const p of all) {
                const matchesUser = p.user_uid === verifiedUid || p.metadata?.uid === verifiedUid;
                if (!matchesUser) continue;

                const txid = p.transaction?.txid;
                if (txid) {
                    // إذا كانت هناك معاملة بلوكتشين، أكملها
                    console.log(`Completing stuck payment: ${p.identifier}`);
                    await pi.completePayment(p.identifier, txid);
                } else {
                    // إذا لم تكن هناك معاملة، ألغِها (كما تنصح الوثائق)[reference:2]
                    console.log(`Cancelling stuck payment: ${p.identifier}`);
                    await pi.cancelPayment(p.identifier);
                }
            }
        }

        // 3. إنشاء الدفعة الجديدة
        console.log(`Creating new A2U payment for uid: ${verifiedUid}`);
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
        // استخراج تفاصيل الخطأ الحقيقية من Pi API
        let errorDetails = error.message;
        if (error.response && error.response.data) {
            errorDetails = JSON.stringify(error.response.data);
        }
        console.error('A2U Error Details:', errorDetails);
        return res.status(500).json({ error: errorDetails });
    }
}
