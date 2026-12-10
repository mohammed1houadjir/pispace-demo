const PiNetwork = require('pi-backend');

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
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
    // 1. التحقق من هوية المستخدم عبر التوكن
    const meRes = await fetch(`${PI_API}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!meRes.ok) {
      return res.status(401).json({ error: 'Invalid session' });
    }
    const { uid: verifiedUid } = await meRes.json();

    // 2. جلب الدفعات الخادمة غير المكتملة وفحص حالة كل واحدة منها
    const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, {
      headers: { Authorization: `Key ${apiKey}` }
    });

    if (incRes.ok) {
      const incData = await incRes.json();
      const stuckList = incData.incomplete_server_payments || [];

      for (const item of stuckList) {
        const detailRes = await fetch(`${PI_API}/payments/${item.identifier}`, {
          headers: { Authorization: `Key ${apiKey}` }
        });
        const detail = detailRes.ok ? await detailRes.json() : item;

        const belongsToUser =
          detail.user_uid === verifiedUid ||
          detail.to_uid === verifiedUid ||
          detail.uid === verifiedUid ||
          detail.metadata?.uid === verifiedUid;

        if (!belongsToUser) continue;

        console.log('Stuck payment detail:', JSON.stringify({
          id: detail.identifier,
          status: detail.status,
          txid: detail.transaction?.txid || null,
          cancelled: detail.status?.cancelled,
          developer_approved: detail.status?.developer_approved
        }));

        if (detail.transaction?.txid) {
          const compRes = await fetch(`${PI_API}/payments/${detail.identifier}/complete`, {
            method: 'POST',
            headers: {
              Authorization: `Key ${apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ txid: detail.transaction.txid })
          });
          const compText = await compRes.text();
          console.log('Complete stuck response:', compRes.status, compText);
          if (!compRes.ok) {
            return res.status(400).json({ error: `Complete failed (${compRes.status}): ${compText}` });
          }
        } else {
          const cancRes = await fetch(`${PI_API}/payments/${detail.identifier}/cancel`, {
            method: 'POST',
            headers: { Authorization: `Key ${apiKey}` }
          });
          const cancText = await cancRes.text();
          console.log('Cancel stuck response:', cancRes.status, cancText);
          if (!cancRes.ok) {
            return res.status(400).json({ error: `Cancel failed (${cancRes.status}): ${cancText}` });
          }
        }
      }
    }

    // 3. تنفيذ معاملة A2U جديدة عبر pi-backend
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
    const raw = err?.response?.data ? JSON.stringify(err.response.data) : (err?.message || String(err));
    console.error('A2U Error:', raw);
    return res.status(500).json({ error: raw });
  }
};
