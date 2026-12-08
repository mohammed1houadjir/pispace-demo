// api/a2u-pay.js
// مكافأة A2U (من التطبيق إلى المستخدم) بمبلغ ثابت، مع قفل ذري في Redis (Upstash / Vercel KV)
import piPkg from 'pi-backend';
import { Redis } from '@upstash/redis';

// pi-backend حزمة CommonJS؛ في ESM يأتي الاستيراد الافتراضي ككائن { default: PiNetwork }
// لذلك نستخرج الكلاس بهذه الطريقة (تم اختبارها على الإصدار 0.1.3)
const PiNetwork = piPkg.default ?? piPkg;

const PI_API = 'https://api.minepi.com/v2';
const REWARD_AMOUNT = 0.01;                 // المبلغ ثابت في الخادم ولا يُقرأ من العميل أبداً
const COOLDOWN_SEC = 24 * 60 * 60;          // مطالبة واحدة لكل حساب كل 24 ساعة
const MAX_DAILY_CLAIMS = Number(process.env.A2U_MAX_DAILY_CLAIMS || 50); // سقف عام يومي يحمي محفظتك

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { accessToken } = req.body || {};
  if (!accessToken || typeof accessToken !== 'string') {
    return res.status(400).json({ error: 'Missing accessToken' });
  }

  // ---- فحص الإعدادات (تُسجَّل التفاصيل في الخادم فقط) ----
  const apiKey = process.env.PI_NETWORK_API_KEY;
  const walletSeed = process.env.PI_WALLET_SEED;
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

  if (!apiKey || !walletSeed || !walletSeed.startsWith('S') || !redisUrl || !redisToken) {
    console.error('Config error: need PI_NETWORK_API_KEY, PI_WALLET_SEED (starts with S), and Redis REST url/token');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  const redis = new Redis({ url: redisUrl, token: redisToken });

  // متغيرات الحالة لتحرير القفل عند الفشل
  let lockKey = null;
  let dayKey = null;
  let lockHeld = false;
  let dayCounted = false;

  try {
    // 1) التحقق من التوكن عبر خادم Pi واستخراج uid الموثّق
    const userRes = await fetch(`${PI_API}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!userRes.ok) {
      console.error('Token verification failed:', userRes.status, await userRes.text());
      return res.status(401).json({ error: 'Invalid or expired Pi session' });
    }
    const verifiedUid = (await userRes.json()).uid;
    if (!verifiedUid) {
      return res.status(401).json({ error: 'Unable to verify user identity' });
    }

    // 2) قفل ذري: SET NX يضمن أن طلباً واحداً فقط ينجح حتى لو وصل طلبان في نفس اللحظة
    lockKey = `a2u:claim:${verifiedUid}`;
    const acquired = await redis.set(lockKey, 'pending', { nx: true, ex: COOLDOWN_SEC });
    if (acquired !== 'OK') {
      return res.status(429).json({ error: 'Reward already claimed (or in progress) for this account within 24 hours' });
    }
    lockHeld = true;

    // 3) السقف العام اليومي
    dayKey = `a2u:day:${new Date().toISOString().slice(0, 10)}`;
    const count = await redis.incr(dayKey);
    dayCounted = true;
    if (count === 1) await redis.expire(dayKey, 2 * 24 * 60 * 60);
    if (count > MAX_DAILY_CLAIMS) {
      await release(redis, lockKey, dayKey, true, true);
      lockHeld = false; dayCounted = false;
      return res.status(429).json({ error: 'Daily reward limit reached, try tomorrow' });
    }

    const pi = new PiNetwork(apiKey, walletSeed);

    // 4) معالجة الدفعات العالقة الخاصة بهذا المستخدم فقط
    const incRes = await fetch(`${PI_API}/payments/incomplete_server_payments`, {
      headers: { Authorization: `Key ${apiKey}` }
    });
    if (incRes.ok) {
      const all = (await incRes.json()).incomplete_server_payments || [];
      const mine = all.filter(p => p.user_uid === verifiedUid || p.metadata?.uid === verifiedUid);

      let recovered = false;
      let stuckFailed = false;

      for (const p of mine) {
        try {
          const txid = p.transaction?.txid;
          if (txid) {
            // أُرسلت للبلوكتشين: الصحيح إكمالها لا إلغاؤها
            await pi.completePayment(p.identifier, txid);
            recovered = true;
          } else {
            // لم تُرسل: يمكن إلغاؤها بأمان
            const c = await fetch(`${PI_API}/payments/${p.identifier}/cancel`, {
              method: 'POST',
              headers: { Authorization: `Key ${apiKey}` }
            });
            if (!c.ok) {
              console.error('Cancel failed:', p.identifier, c.status, await c.text());
              stuckFailed = true;
            }
          }
        } catch (e) {
          console.error('Stuck payment error:', p.identifier, e?.response?.data || e?.message);
          stuckFailed = true;
        }
      }

      // أُكملت دفعة عالقة = هي مكافأة هذا المستخدم، لا ندفع مرة ثانية
      if (recovered && !stuckFailed) {
        await redis.set(lockKey, 'done', { ex: COOLDOWN_SEC });
        return res.status(200).json({ success: true, recovered: true, amount: REWARD_AMOUNT });
      }

      if (stuckFailed) {
        await release(redis, lockKey, dayKey, true, true);
        lockHeld = false; dayCounted = false;
        return res.status(409).json({ error: 'A previous payment is still pending, please retry in a minute' });
      }

      if (mine.length > 0) await new Promise(r => setTimeout(r, 1000));
    } else {
      console.error('Incomplete payments fetch failed:', incRes.status, await incRes.text());
    }

    // 5) دفعة A2U جديدة بمبلغ ثابت: إنشاء ← توقيع وإرسال ← إكمال
    const paymentId = await pi.createPayment({
      amount: REWARD_AMOUNT,
      memo: 'A2U Testnet Reward',
      metadata: { uid: verifiedUid, type: 'a2u_reward' },
      uid: verifiedUid
    });
    const txid = await pi.submitPayment(paymentId);
    await pi.completePayment(paymentId, txid);

    // نجاح: نثبّت القفل لمدة 24 ساعة من الآن ونحفظ سجلاً للتدقيق
    await redis.set(lockKey, 'done', { ex: COOLDOWN_SEC });
    await redis.set(`a2u:log:${paymentId}`, JSON.stringify({ uid: verifiedUid, txid, amount: REWARD_AMOUNT, at: new Date().toISOString() }), { ex: 90 * 24 * 60 * 60 });

    return res.status(200).json({ success: true, paymentId, txid, amount: REWARD_AMOUNT });

  } catch (error) {
    console.error('A2U internal error:', error?.response?.data ? JSON.stringify(error.response.data) : (error?.message || String(error)));

    // نحرر القفل ليتمكن المستخدم من إعادة المحاولة (الدفعة العالقة إن وُجدت تُعالج في المحاولة التالية)
    try {
      if (lockHeld || dayCounted) await release(redis, lockKey, dayKey, lockHeld, dayCounted);
    } catch (e) {
      console.error('Release error:', e?.message);
    }
    return res.status(500).json({ error: 'Unable to process A2U payment at this time' });
  }
}

async function release(redis, lockKey, dayKey, lock, day) {
  if (lock && lockKey) await redis.del(lockKey);
  if (day && dayKey) await redis.decr(dayKey);
}
