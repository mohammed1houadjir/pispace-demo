const PiBackendModule = require('pi-backend');
const { Redis } = require('@upstash/redis');

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;
const COOLDOWN_SEC = 24 * 60 * 60;
const MAX_DAILY_CLAIMS = Number(process.env.A2U_MAX_DAILY_CLAIMS || 50);

// اكتشاف دالة البناء ديناميكياً
let PiNetwork = PiBackendModule;
if (typeof PiNetwork !== 'function' && PiBackendModule.default) {
  PiNetwork = PiBackendModule.default;
}
if (typeof PiNetwork !== 'function' && PiBackendModule.PiNetwork) {
  PiNetwork = PiBackendModule.PiNetwork;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (typeof PiNetwork !== 'function') {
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
    const userRes = await fetch(`${PI_API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!userRes.ok) return res.status(401).json({ error: 'Invalid session' });
    const verifiedUid = (await userRes.json()).uid;

    lockKey = `a2u:claim:${verifiedUid}`;
    if (await redis.set(lockKey, 'pending', { nx: true, ex: COOLDOWN_SEC }) !== 'OK') {
      return res.status(429).json({ error: 'Already claimed in 24h' });
    }
    lockHeld = true;

    dayKey = `a2u:day:${new Date().toISOString().slice(0, 10)}`;
    if (await redis.incr(dayKey) > MAX_DAILY_CLAIMS) {
      await release(redis, lockKey, dayKey, true, true);
      return res.status(429).json({ error: 'Daily limit reached' });
    }
    dayCounted = true;
    await redis.expire(dayKey, 2 * 24 * 60 * 60);

    const pi = new PiNetwork(apiKey, walletSeed);

    // معالجة الدفعات العالقة مع تسجيل دقيق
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
          console.log(`Completing stuck payment ${p.identifier} with txid ${txid}`);
          await pi.completePayment(p.identifier, txid);
        } else {
          console.log(`Attempting to cancel stuck payment ${p.identifier}`);
          const c = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, { method: 'POST', headers: { Authorization: `Key ${apiKey}` } });
          if (!c.ok) {
            const cancelErr = await c.text();
            console.error(`Cancel failed for ${p.identifier}:`, cancelErr);
            await release(redis, lockKey, dayKey, true, true);
            return res.status(409).json({ error: 'Stuck payment could not be cancelled' });
          } else {
            console.log(`Successfully cancelled stuck payment ${p.identifier}`);
          }
        }
      }
    }

    // إنشاء الدفعة الجديدة
    console.log(`Creating A2U payment for uid ${verifiedUid}`);
    const paymentId = await pi.createPayment({ 
      amount: REWARD_AMOUNT, 
      memo: 'A2U Reward', 
      metadata: { uid: verifiedUid }, 
      uid: verifiedUid 
    });
    
    console.log(`Submitting payment ${paymentId}`);
    const txid = await pi.submitPayment(paymentId);
    
    console.log(`Completing payment ${paymentId}`);
    await pi.completePayment(paymentId, txid);

    await redis.set(lockKey, 'done', { ex: COOLDOWN_SEC });
    return res.status(200).json({ success: true, txid });

  } catch (error) {
    // استخراج تفاصيل الخطأ الحقيقية من Pi API
    let errorDetails = error.message;
    if (error.response && error.response.data) {
      errorDetails = JSON.stringify(error.response.data);
    }
    console.error('A2U Error Details:', errorDetails);
    
    if (lockHeld || dayCounted) await release(redis, lockKey, dayKey, lockHeld, dayCounted);
    return res.status(500).json({ error: 'Processing error' });
  }
};

async function release(redis, lockKey, dayKey, lock, day) {
  if (lock && lockKey) await redis.del(lockKey);
  if (day && dayKey) await redis.decr(dayKey);
}
