// lib/store.js
const crypto = require('crypto');
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const mem = global.__kortexMem || (global.__kortexMem = new Map());

// Теперь админы берутся из переменной окружения Vercel (ADMINS)
// Если ее нет, по умолчанию там будет 'admin'
const ADMINS = (process.env.ADMINS || 'admin').split(',').map(s => s.trim());

async function redis(cmd) {
  const r = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + KV_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error('store ' + r.status);
  return (await r.json()).result;
}
const live = (k) => { const e = mem.get(k); if (e && e.exp && e.exp < Date.now()) { mem.delete(k); return null; } return e || null; };

const store = {
  async get(k) { if (KV_URL) return redis(['GET', k]); const e = live(k); return e ? e.v : null; },
  async set(k, v, ttlSec, nx) {
    if (KV_URL) {
      const cmd = ['SET', k, String(v)];
      if (ttlSec) cmd.push('EX', ttlSec);
      if (nx) cmd.push('NX');
      return (await redis(cmd)) === 'OK';
    }
    if (nx && live(k)) return false;
    mem.set(k, { v: String(v), exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
    return true;
  },
  async incrBy(k, delta, ttlSec) {
    if (KV_URL) {
      const n = await redis(['INCRBY', k, Math.round(delta)]);
      if (ttlSec) await redis(['EXPIRE', k, ttlSec]);
      return n;
    }
    const e = live(k); const n = (e ? Number(e.v) : 0) + Math.round(delta);
    mem.set(k, { v: String(n), exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
    return n;
  },
};

const PLANS = {
  free:  { price: 0,   daily: 30000,  memory: 20,  model: 'deepseek-v4.1-flash', maxOut: 2048 },
  light: { price: 149, daily: 150000, memory: 50,  model: 'deepseek-v4.1-flash', maxOut: 4096 },
  pro:   { price: 299, daily: 300000, memory: 100, model: 'deepseek-v4.1-flash', proLimit: 50000, proModel: 'deepseek-v4-pro-0813', maxOut: 8192 },
  ultra: { price: 599, daily: 600000, memory: 200, model: 'deepseek-v4.1-flash', proLimit: 150000, proModel: 'deepseek-v4-pro-0813', maxOut: 8192 },
};
const FREE_IP_DAILY = PLANS.free.daily * 3;
const featuresOf = (plan) => ({ thinking: plan === 'pro' || plan === 'ultra', files: true, images: true, search: true });

const SECRET = () => process.env.AUTH_SECRET || process.env.YOOMONEY_SECRET || 'dev-secret';
const validUid = (u) => /^u[a-f0-9]{24}$/.test(u || '');
const signToken = (uid) => crypto.createHmac('sha256', SECRET()).update(uid).digest('hex');
function verifyAuth(req) {
  const m = /^Bearer (u[a-f0-9]{24})\.([a-f0-9]{64})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const a = Buffer.from(m[2]), b = Buffer.from(signToken(m[1]));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? m[1] : null;
}

async function getPlan(uid) {
  // Если твой ID добавлен в переменную ADMINS на Vercel — ты всегда Ultra
  if (ADMINS.includes(uid)) return { plan: 'ultra', until: Date.now() + 1000 * 365 * 24 * 3600 * 1000 };
  
  let p = null;
  try { p = JSON.parse(await store.get('plan:' + uid)); } catch (e) {}
  if (!p || !PLANS[p.plan] || p.until < Date.now()) return { plan: 'free', until: null };
  return p;
}

function dayInfo() {
  const msk = Date.now() + 3 * 3600e3, d = new Date(msk);
  const day = d.toISOString().slice(0, 10);
  const resetAt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - 3 * 3600e3).toISOString();
  return { day, resetAt };
}

function cors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'X-Plan, X-Plan-Features, X-Usage-Limit, X-Usage-Remaining, X-Usage-Reset');
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}

module.exports = { store, PLANS, FREE_IP_DAILY, featuresOf, validUid, signToken, verifyAuth, getPlan, dayInfo, cors, ADMINS };
