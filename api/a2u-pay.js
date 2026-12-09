const PiNetwork = require('pi-backend');
const { Redis } = require('@upstash/redis');

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;
const COOLDOWN_SEC = 24 * 60 * 60;
const MAX_DAILY_CLAIMS = Number(process.env.A2U_MAX_DAILY_CLAIMS || 50);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { accessToken } = req.body || {};
  if (!accessToken) return res.status(400).json({ error: 'Missing accessToken' });

  const apiKey = process.env.PI_NETWORK_API_KEY;
  const walletSeed = process.env.PI_WALLET_SEED;
  const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!apiKey || !walletSeed || !walletSeed.startsWith('S') || !redisUrl || !redisToken) {
    return res.status(500).json({ error: 'Server configuration error' });
  }

  const redis = new Redis({ url: redisUrl, token: redisToken });
  let lockKey = null, dayKey = null, lockHeld = false, dayCounted = false;

  try {
    // 1. التحقق من الهوية
    const userRes = await fetch(`${PI_API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' });
    const verifiedUid = (await userRes.json()).uid;

    // 2. قفل ذري
    lockKey = `a2u:claim:${verifiedUid}`;
    if (await redis.set(lockKey, 'pending', { nx: true, ex: COOLDOWN_SEC }) !== 'OK') {
      return res.status(429).json({ error: 'Already claimed in 24h' });
    }
    lockHeld = true;

    // 3. السقف اليومي
    dayKey = `a2u:day:${new Date().toISOString().slice(0, 10)}`;
    if (await redis.incr(dayKey) > MAX_DAILY_CLAIMS) {
      await release(redis, lockKey, dayKey, true, true);
      return res.status(429).json({ error: 'Daily limit reached' });
    }
    dayCounted = true;
    await redis.expire(dayKey, 2 * 24 * 60 * 60);

    const pi = new PiNetwork(apiKey, walletSeed);

    // 4. معالجة الدفعات العالقة
    const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, { headers: { Authorization: `Key ${apiKey}` } });
    if (incRes.ok) {
      const all = (await incRes.json()).incomplete_server_payments || [];
      for (const p of all) {
        const matchesUser =
          p.user_uid === verifiedUid ||
          p.to_uid === verifiedUid ||
          p.uid === verifiedUid ||
          p.metadata?.uid === verifiedUid;
        if (!matchesUser) continue;

        const txid = p.transaction?.txid;
        if (txid) {
          // إذا كانت مرتبطة بمعاملة بلوكتشين، أكملها
          await pi.completePayment(p.identifier, txid);
        } else {
          // إذا لم تكن مرتبطة، ألغِها مباشرة
          const c = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, { method: 'POST', headers: { Authorization: `Key ${apiKey}` } });
          if (!c.ok) {
            await release(redis, lockKey, dayKey, true, true);
            return res.status(409).json({ error: 'Stuck payment could not be cancelled' });
          }
        }
      }
    }

    // 5. إنشاء الدفعة الجديدة
    const paymentId = await pi.createPayment({ amount: REWARD_AMOUNT, memo: 'A2U Reward', metadata: { uid: verifiedUid }, uid: verifiedUid });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);

    // 6. تثبيت القفل
    await redis.set(lockKey, 'done', { ex: COOLDOWN_SEC });
    return res.status(200).json({ success: true, txid });

  } catch (error) {
    console.error('A2U Error:', error.message);
    if (lockHeld || dayCounted) await release(redis, lockKey, dayKey, lockHeld, dayCounted);
    return res.status(500).json({ error: 'Processing error' });
  }
};

async function release(redis, lockKey, dayKey, lock, day) {
  if (lock && lockKey) await redis.del(lockKey);
  if (day && dayKey) await redis.decr(dayKey);
}
