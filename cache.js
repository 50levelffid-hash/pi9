// 2 instances पर node-cache useless → DB ही cache
const { User } = require('./models');

async function getCachedUser(uid) {
  try { return await User.findOne({ uid }); }
  catch (e) { console.error('❌ getUser DB error:', e.message); return null; }
}
function clearUserCache(uid) { /* no-op */ }
function setCachedUser(uid, userDoc) { /* no-op */ }
function getCacheStats() { return {}; }

module.exports = { getCachedUser, clearUserCache, setCachedUser, getCacheStats };
