// api/admin.js
const { store, PLANS, cors } = require('../lib/store');

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  
  const adminKey = req.headers['x-admin-key'];
  if (adminKey !== process.env.ADMIN_KEY) {
    return res.status(403).json({ error: 'forbidden' });
  }

  const { uid, plan } = req.query;

  if (!uid || !plan) return res.status(400).json({ error: 'bad_request' });
  if (!PLANS[plan]) return res.status(400).json({ error: 'bad_plan' });

  await store.set('plan:' + uid, JSON.stringify({ plan, until: Date.now() + 100 * 365 * 24 * 3600 * 1000 }));
  res.status(200).json({ ok: true, plan });
};
