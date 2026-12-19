const mongoose = require('mongoose');

// ── User ──
const userSchema = new mongoose.Schema({
  uid: { type: String, required: true, unique: true, index: true },
  name: { type: String, default: 'Unknown' },
  username: { type: String, default: null },
  bonus: { type: Number, default: 0 },       // deposit + daily + referral
  winning: { type: Number, default: 0 },     // withdrawable
  total_deposit_ever: { type: Number, default: 0 },
  last_bonus: { type: String, default: '0' },
  referred_by: { type: String, default: null },
  device_verified: { type: Boolean, default: false },
  device_hash: { type: String, default: null },
  device_verified_at: { type: Date, default: null },
  banned: { type: Boolean, default: false },
  created_at: { type: Date, default: Date.now }
});
userSchema.index({ username: 1 });

// ── Bet ──
const betSchema = new mongoose.Schema({
  uid: { type: String, required: true, index: true },
  round: { type: Number, required: true },
  mode: { type: Number, default: 30, index: true },
  choice: { type: String, required: true },
  choice_type: { type: String, required: true },
  amount: { type: Number, required: true },
  amount_after_tax: { type: Number, default: 0 },
  tax: { type: Number, default: 0 },
  stake_from: {
    bonus: { type: Number, default: 0 },
    winning: { type: Number, default: 0 }
  },
  result: { type: String, enum: ['win', 'loss', 'pending'], default: 'pending' },
  payout: { type: Number, default: 0 },
  source: { type: String, enum: ['telegram', 'webapp'], default: 'webapp' },
  settled: { type: Boolean, default: false, index: true },
  order_no: { type: String, default: null },
  created_at: { type: Date, default: Date.now }
});

// ✅ Basic & Query Indexes
betSchema.index({ mode: 1, round: 1 });
betSchema.index({ uid: 1, created_at: -1 });
betSchema.index({ settled: 1, mode: 1, round: 1 });

// ✅ Mode-wise History Fast Query + Last 10 (UI के लिए)
betSchema.index({ uid: 1, mode: 1, created_at: -1 });

// ✅ 24 Hours Auto-Delete (TTL Index)
betSchema.index({ created_at: 1 }, { expireAfterSeconds: 86400 });

// ── Device ──
const deviceSchema = new mongoose.Schema({
  device_hash: { type: String, required: true, index: true },
  uid: { type: String, required: true, index: true },
  first_seen: { type: Date, default: Date.now },
  last_seen: { type: Date, default: Date.now },
  ip: { type: String, default: null },
  user_agent: { type: String, default: null }
});
deviceSchema.index({ device_hash: 1, uid: 1 }, { unique: true });

// ── Referral ──
const referralSchema = new mongoose.Schema({
  referrer_uid: { type: String, required: true, index: true },
  referred_uid: { type: String, required: true, unique: true },
  status: {
    type: String,
    enum: ['pending', 'verified', 'failed_device', 'failed_join'],
    default: 'pending'
  },
  instant_bonus_given: { type: Boolean, default: false },
  milestone_bonus_given: { type: Boolean, default: false },
  milestone_deposit: { type: Number, default: 0 },
  device_hash: { type: String, default: null },
  created_at: { type: Date, default: Date.now },
  verified_at: { type: Date, default: null }
});
referralSchema.index({ referrer_uid: 1, status: 1 });

// ── Settings ──
const settingsSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: null }
});

// ── Transaction ──
const transactionSchema = new mongoose.Schema({
  uid: { type: String, required: true, index: true },
  type: { type: String, enum: ['deposit', 'withdrawal', 'bet_win', 'bet_loss', 'bonus', 'referral'], required: true },
  amount: { type: Number, required: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  upi_id: { type: String, default: null },
  screenshot_file_id: { type: String, default: null },
  admin_note: { type: String, default: null },
  created_at: { type: Date, default: Date.now }
});

// ✅ Transactions भी 24 घंटे या 7 दिन बाद साफ करने हों तो यहाँ TTL लगा सकते हैं (optional)
// transactionSchema.index({ created_at: 1 }, { expireAfterSeconds: 604800 }); // 7 days

module.exports = {
  User: mongoose.model('User', userSchema),
  Bet: mongoose.model('Bet', betSchema),
  Device: mongoose.model('Device', deviceSchema),
  Referral: mongoose.model('Referral', referralSchema),
  Settings: mongoose.model('Settings', settingsSchema),
  Transaction: mongoose.model('Transaction', transactionSchema)
};
