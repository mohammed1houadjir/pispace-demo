import PiNetwork from 'pi-backend';
import { Redis } from '@upstash/redis';

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;
const COOLDOWN_SEC = 24 * 60 * 60;
const MAX_DAILY_CLAIMS = Number(process.env.A2U_MAX_DAILY_CLAIMS || 50);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { accessToken } = req.body || {};
  if (!accessToken || typeof accessToken !== 'string') {
    return res.status(400).json({ error: 'Missing accessToken' });
  }

  const apiKey = process.env.PI_NETWORK_API_KEY;
  const walletSeed = process.env.PI_WALLET_SEED;
  const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!apiKey || !walletSeed || !walletSeed.startsWith('S') || !redisUrl || !redisToken) {
    console.error('Config error: need PI_NETWORK_API_KEY, PI_WALLET_SEED (starts with S), and Redis REST url/token');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  const redis = new Redis({ url: redisUrl, token: redisToken });

  let lockKey = null;
  let dayKey = null;
  let lockHeld = false;
  let dayCounted = false;

  try {
    // 1. التحقق من هوية المستخدم
    const userRes = await fetch(`${PI_API}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!userRes.ok) {
      return res.status(401).json({ error: 'Invalid or expired Pi session' });
    }
    const verifiedUid = (await userRes.json()).uid;
    if (!verifiedUid) return res.status(401).json({ error: 'Unable to verify user identity' });

    // 2. قفل ذري لمنع التكرار
    lockKey = `a2u:claim:${verifiedUid}`;
    const acquired = await redis.set(lockKey, 'pending', { nx: true, ex: COOLDOWN_SEC });
    if (acquired !== 'OK') {
      return res.status(429).json({ error: 'Reward already claimed (or in progress) for this account within 24 hours' });
    }
    lockHeld = true;

    // 3. السقف اليومي
    dayKey = `a2u:day:${new Date().toISOString().slice(0, 10)}`;
    const count = await redis.incr(dayKey);
    dayCounted = true;
    if (count === 1) await redis.expire(dayKey, 2 * 24 * 60 * 60);
    if (count > MAX_DAILY_CLAIMS) {
      await release(redis, lockKey, dayKey, true, true);
      return res.status(429).json({ error: 'Daily reward limit reached, try tomorrow' });
    }

    const pi = new PiNetwork(apiKey, walletSeed);

    // 4. معالجة الدفعات العالقة (باستخدام API مباشرة)
    const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, {
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (incRes.ok) {
      const all = (await incRes.json()).incomplete_server_payments || [];
      const mine = all.filter(p => p.user_uid === verifiedUid || p.metadata?.uid === verifiedUid);

      for (const p of mine) {
        try {
          // إذا كانت هناك معاملة بلوكتشين، أكملها
          const txid = p.transaction?.txid;
          if (txid) {
            await pi.completePayment(p.identifier, txid);
            console.log(`Completed stuck payment ${p.identifier} with txid ${txid}`);
          } else {
            // إذا لم تكن هناك معاملة، ألغِها باستخدام API مباشرة
            console.log(`Attempting to cancel stuck payment ${p.identifier} via direct API...`);
            const cancelRes = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, {
              method: 'POST',
              headers: { Authorization: `Key ${apiKey}` }
            });
            if (cancelRes.ok) {
              console.log(`Successfully cancelled stuck payment ${p.identifier}`);
            } else {
              const cancelErr = await cancelRes.json();
              console.error(`Failed to cancel payment ${p.identifier}:`, cancelErr);
              // إذا فشل الإلغاء، لا يمكننا المتابعة
              await release(redis, lockKey, dayKey, true, true);
              return res.status(409).json({ error: `A stuck payment exists (${p.identifier}) and could not be cancelled. Please try again later.` });
            }
          }
        } catch (e) {
          console.error(`Error processing stuck payment ${p.identifier}:`, e.message);
          await release(redis, lockKey, dayKey, true, true);
          return res.status(409).json({ error: 'A previous payment is still pending, please retry in a minute' });
        }
      }
    }

    // 5. إنشاء دفعة A2U جديدة
    const paymentId = await pi.createPayment({
      amount: REWARD_AMOUNT,
      memo: 'A2U Testnet Reward',
      metadata: { uid: verifiedUid, type: 'a2u_reward' },
      uid: verifiedUid
    });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);

    // 6. تثبيت القفل وتسجيل النجاح
    await redis.set(lockKey, 'done', { ex: COOLDOWN_SEC });
    await redis.set(`a2u:log:${paymentId}`, JSON.stringify({ uid: verifiedUid, txid, amount: REWARD_AMOUNT, at: new Date().toISOString() }), { ex: 90 * 24 * 60 * 60 });

    return res.status(200).json({ success: true, paymentId, txid, amount: REWARD_AMOUNT });

  } catch (error) {
    console.error('A2U internal error:', error?.response?.data ? JSON.stringify(error.response.data) : (error?.message || String(error)));
    try {
      if (lockHeld || dayCounted) await release(redis, lockKey, dayKey, lockHeld, dayCounted);
    } catch (e) {}
    return res.status(500).json({ error: 'Unable to process A2U payment at this time' });
  }
}

async function release(redis, lockKey, dayKey, lock, day) {
  if (lock && lockKey) await redis.del(lockKey);
  if (day && dayKey) await redis.decr(dayKey);
}
