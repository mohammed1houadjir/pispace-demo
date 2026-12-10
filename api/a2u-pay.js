const PiBackendRaw = require('pi-backend');
const PiNetwork = typeof PiBackendRaw === 'function' ? PiBackendRaw : PiBackendRaw?.default;

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;
const STUCK_PAYMENT_ID = 'QRLQJcPPN75pLSA1aznCzWExpRVl';

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (typeof PiNetwork !== 'function') {
    console.error('PiNetwork is not a constructor. Type:', typeof PiBackendRaw);
    return res.status(500).json({ error: 'Backend SDK constructor error' });
  }

  const { accessToken } = req.body || {};
  if (!accessToken) {
    return res.status(400).json({ error: 'Missing accessToken' });
  }

  const apiKey = process.env.PI_NETWORK_API_KEY;
  const walletSeed = process.env.PI_WALLET_SEED;

  if (!apiKey || !walletSeed || !walletSeed.startsWith('S')) {
    return res.status(500).json({ error: 'Server configuration error' });
  }

  try {
    // 1. التحقق من التوكن واستخراج uid
    const userRes = await fetch(`${PI_API}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!userRes.ok) {
      return res.status(401).json({ error: 'Invalid session' });
    }
    const { uid: verifiedUid } = await userRes.json();

    // 2. فحص حالة الدفعة العالقة المحددة ومحاولة إلغائها مباشرة مع طباعة رد Pi
    const detailRes = await fetch(`${PI_API}/payments/${STUCK_PAYMENT_ID}`, {
      headers: { Authorization: `Key ${apiKey}` }
    });
    const detailText = await detailRes.text();
    console.log('Stuck payment GET response:', STUCK_PAYMENT_ID, detailRes.status, detailText);

    const cancelDirectRes = await fetch(`${PI_API}/payments/${STUCK_PAYMENT_ID}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Key ${apiKey}` }
    });
    const cancelDirectBody = await cancelDirectRes.text();
    console.log('Direct cancel result:', STUCK_PAYMENT_ID, cancelDirectRes.status, cancelDirectBody);

    // 3. فحص أي دفعات عالقة أخرى للمستخدم الحالي
    const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, {
      headers: { Authorization: `Key ${apiKey}` }
    });

    if (incRes.ok) {
      const incData = await incRes.json();
      const allStuck = incData.incomplete_server_payments || [];

      for (const p of allStuck) {
        const matchesUser =
          p.user_uid === verifiedUid ||
          p.to_uid === verifiedUid ||
          p.uid === verifiedUid ||
          p.metadata?.uid === verifiedUid;

        if (!matchesUser) continue;

        const txid = p.transaction?.txid;
        if (txid) {
          console.log('Completing payment with txid:', p.identifier, txid);
          const piTemp = new PiNetwork(apiKey, walletSeed);
          await piTemp.completePayment(p.identifier, txid);
        } else {
          console.log('Cancelling user payment without txid:', p.identifier);
          const cancelRes = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, {
            method: 'POST',
            headers: { Authorization: `Key ${apiKey}` }
          });
          const cancelText = await cancelRes.text();
          console.log('User cancel response:', p.identifier, cancelRes.status, cancelText);
        }
      }

      if (allStuck.length > 0) {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    // 4. إنشاء وإرسال وإكمال دفعة A2U جديدة
    console.log('Creating new A2U payment for uid:', verifiedUid);
    const pi = new PiNetwork(apiKey, walletSeed);
    const paymentId = await pi.createPayment({
      amount: REWARD_AMOUNT,
      memo: 'A2U Testnet Reward',
      metadata: { uid: verifiedUid },
      uid: verifiedUid
    });

    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);

    return res.status(200).json({ success: true, paymentId, txid });

  } catch (err) {
    const details = err?.response?.data
      ? JSON.stringify(err.response.data)
      : (err?.message || String(err));
    console.error('A2U Error Details:', details);
    return res.status(500).json({ error: details });
  }
};
