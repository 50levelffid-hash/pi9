// ══════════════════════════════════════════
//   USER CACHE — node-cache, 5 min TTL
// ══════════════════════════════════════════
const NodeCache = require('node-cache');
const { User } = require('./models');

const CACHE_TTL = 300; // seconds (5 minutes)

const userCache = new NodeCache({ stdTTL: CACHE_TTL, checkperiod: 60, useClones: false });

async function getCachedUser(uid) {
  const cached = userCache.get(uid);
  if (cached) return cached;

  try {
    const user = await User.findOne({ uid });
    if (user) userCache.set(uid, user);
    return user;
  } catch (e) {
    console.error('❌ getCachedUser DB error:', e.message);
    return null;
  }
}

function clearUserCache(uid) { userCache.del(uid); }
function setCachedUser(uid, userDoc) { userCache.set(uid, userDoc); }
function getCacheStats() { return userCache.getStats(); }

module.exports = { CACHE_TTL, getCachedUser, clearUserCache, setCachedUser, getCacheStats };