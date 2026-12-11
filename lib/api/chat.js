// api/chat.js
const { store, PLANS, FREE_IP_DAILY, featuresOf, verifyAuth, getPlan, dayInfo, cors, ADMINS } = require('../lib/store');
const MAX_CHARS = 4000;
const estTokens = (chars) => Math.ceil(chars / 2);

const textOf = (c) => typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n') : '';

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const uid = verifyAuth(req);
  if (!uid) return res.status(401).json({ error: 'auth' });

  const { plan, until } = await getPlan(uid);
  const P = PLANS[plan];
  const body = req.body || {};

  const isThinking = body.modes && body.modes.think;
  if (isThinking && !featuresOf(plan).thinking) {
    return res.status(403).json({ error: 'feature', feature: 'thinking', plan: 'Pro', message: 'Доступно только на Pro и Ultra' });
  }

  let msgs = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, content: textOf(m.content) }))
    .filter((m) => m.content);
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== 'user') return res.status(400).json({ error: 'no_message' });
  if (last.content.length > MAX_CHARS) return res.status(413).json({ error: 'too_long', max: MAX_CHARS });
  msgs = msgs.slice(-P.memory).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  const sys = String(body.system || body.systemPrompt || '').slice(0, 2000);
  if (sys) msgs.unshift({ role: 'system', content: sys });

  const { day, resetAt } = dayInfo();
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  
  const activeModel = isThinking && P.proModel ? P.proModel : P.model;
  const activeLimit = isThinking && P.proLimit ? P.proLimit : P.daily;
  const limitKey = isThinking ? `usage_pro:${uid}:${day}` : `usage:${uid}:${day}`;
  const ipKey = isThinking ? `ipusage_pro:${ip}:${day}` : `ipusage:${ip}:${day}`;

  const keys = [[limitKey, activeLimit]];
  if (plan === 'free') keys.push([ipKey, FREE_IP_DAILY]);

  const used = Math.max(...await Promise.all(keys.map(async ([k, lim]) => (Number(await store.get(k)) || 0) + (activeLimit - lim))));
  const remaining = activeLimit - used;
  const estIn = estTokens(msgs.reduce((n, m) => n + m.content.length, 0));
  const maxTokens = Math.min(P.maxOut, remaining - estIn);
  
  const limitBody = { error: 'limit', message: 'Дневной лимит токенов исчерпан', limit: activeLimit, used: Math.min(used, activeLimit), resetAt };
  if (maxTokens < 256) return res.status(429).json(limitBody);

  const reserve = estIn + maxTokens;
  const after = await Promise.all(keys.map(([k]) => store.incrBy(k, reserve, 172800)));
  if (after.some((n, i) => n > keys[i][1])) {
    await Promise.all(keys.map(([k]) => store.incrBy(k, -reserve)));
    return res.status(429).json(limitBody);
  }
  const refund = (n) => Promise.all(keys.map(([k]) => store.incrBy(k, n))).catch(() => {});

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let up;
  try {
    up = await fetch('https://plusvibeapi.ru/v1/chat/completions', {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY },
      body: JSON.stringify({ model: activeModel, messages: msgs, stream: true, stream_options: { include_usage: true }, max_tokens: maxTokens }),
    });
  } catch (e) { await refund(-reserve); return res.status(502).json({ error: 'upstream' }); }
  if (!up.ok) { await refund(-reserve); return res.status(502).json({ error: 'upstream', status: up.status }); }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'X-Plan, X-Plan-Features, X-Usage-Limit, X-Usage-Remaining, X-Usage-Reset',
    'X-Plan': plan, 'X-Plan-Features': JSON.stringify(featuresOf(plan)),
    'X-Usage-Limit': String(activeLimit), 'X-Usage-Remaining': String(Math.max(0, remaining)), 'X-Usage-Reset': resetAt,
  });

  let buf = '', total = null;
  try {
    for await (const chunk of up.body) {
      buf += Buffer.from(chunk).toString('utf8');
      const lines = buf.split('\n'); buf = lines.pop();
      for (const ln of lines) {
        if (!ln.startsWith('data:')) continue;
        const d = ln.slice(5).trim();
        if (!d || d === '[DONE]') continue;
        let j; try { j = JSON.parse(d); } catch (e) { continue; }
        if (j.usage && j.usage.total_tokens) total = j.usage.total_tokens;
        const t = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (t) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n');
      }
    }
  } catch (e) {}

  if (total != null) { await refund(total - reserve); }
  const spent = total != null ? total : reserve;
  if (!res.writableEnded) {
    const left = Math.max(0, remaining - spent);
    res.write('event: usage\ndata: ' + JSON.stringify({ limit: activeLimit, remaining: left, resetAt }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  }
};
