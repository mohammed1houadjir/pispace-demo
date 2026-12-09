const PiBackendModule = require('pi-backend');
const { Redis } = require('@upstash/redis');

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;
const COOLDOWN_SEC = 24 * 60 * 60;
const MAX_DAILY_CLAIMS = Number(process.env.A2U_MAX_DAILY_CLAIMS || 50);

// 1. اكتشاف دالة البناء الصحيحة (Dynamic Constructor Resolution)
let PiNetwork = PiBackendModule;
if (typeof PiNetwork !== 'function' && PiBackendModule.default) {
  PiNetwork = PiBackendModule.default;
}
if (typeof PiNetwork !== 'function' && PiBackendModule.PiNetwork) {
  PiNetwork = PiBackendModule.PiNetwork;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // 2. التحقق من وجود الدالة قبل المتابعة
  if (typeof PiNetwork !== 'function') {
    console.error('FATAL: PiNetwork constructor not found. Module keys:', Object.keys(PiBackendModule));
    return res.status(500).json({ error: 'Pi SDK configuration error' });
  }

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
    // 3. التحقق من هوية المستخدم
    const userRes = await fetch(`${PI_API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' });
    const verifiedUid = (await userRes.json()).uid;

    // 4. قفل ذري (Atomic Lock) لمنع الطلبات المتزامنة
    lockKey = `a2u:claim:${verifiedUid}`;
    if (await redis.set(lockKey, 'pending', { nx: true, ex: COOLDOWN_SEC }) !== 'OK') {
      return res.status(429).json({ error: 'Already claimed in 24h' });
    }
    lockHeld = true;

    // 5. السقف اليومي العام
    dayKey = `a2u:day:${new Date().toISOString().slice(0, 10)}`;
    if (await redis.incr(dayKey) > MAX_DAILY_CLAIMS) {
      await release(redis, lockKey, dayKey, true, true);
      return res.status(429).json({ error: 'Daily limit reached' });
    }
    dayCounted = true;
    await redis.expire(dayKey, 2 * 24 * 60 * 60);

    const pi = new PiNetwork(apiKey, walletSeed);

    // 6. معالجة الدفعات العالقة (Incomplete Payments)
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
          // إذا كان هناك معاملة بلوكتشين، أكملها
          await pi.completePayment(p.identifier, txid);
        } else {
          // إذا لم تكن هناك معاملة، ألغِها عبر API مباشرة
          const c = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, { method: 'POST', headers: { Authorization: `Key ${apiKey}` } });
          if (!c.ok) {
            await release(redis, lockKey, dayKey, true, true);
            return res.status(409).json({ error: 'Stuck payment could not be cancelled' });
          }
        }
      }
    }

    // 7. إنشاء الدفعة الجديدة
    const paymentId = await pi.createPayment({ 
      amount: REWARD_AMOUNT, 
      memo: 'A2U Reward', 
      metadata: { uid: verifiedUid }, 
      uid: verifiedUid 
    });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);

    // 8. تثبيت القفل بنجاح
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
