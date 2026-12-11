// api/pay/status.js
const { cors, verifyAuth, getPlan, featuresOf } = require('../../lib/store');

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  const uid = verifyAuth(req);
  if (!uid) return res.status(401).json({ error: 'auth' });
  const { plan, until } = await getPlan(uid);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ plan, until, features: featuresOf(plan) });
};
