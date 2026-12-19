// ══════════════════════════════════════════
//   RTF Gaming Bot — 2 Instance (primary/webapp)
// ══════════════════════════════════════════
require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { connectDB, getSetting, setSetting, getUser, getBalance } = require('./db');
const { User, Bet, Device, Referral, Settings, Transaction } = require('./models');
const { state, ROUND_MODES, WIN_MULT, TAX_RATE, resultFor, isValidMode, currentRoundFor, endsAtFor } = require('./game');

const ROLE = process.env.ROLE || 'primary'; // 'primary' | 'webapp'
const IS_PRIMARY = ROLE === 'primary';
const TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = Number(process.env.ADMIN_ID);
const PORT = process.env.PORT || 3000;
const WEBAPP_URL = process.env.WEBAPP_URL || '';
const FORCE_CH = (process.env.CHANNELS || '').split(',').map(s => s.trim()).filter(Boolean);

if (!TOKEN || !ADMIN_ID) { console.error('BOT_TOKEN/ADMIN_ID missing'); process.exit(1); }

// Bot — polling सिर्फ primary
const bot = new TelegramBot(TOKEN, {
  polling: IS_PRIMARY ? {
    interval: 300, autoStart: true,
    params: { timeout: 10, allowed_updates: ['message', 'callback_query'] }
  } : false
});

// ── Auth ──
function validateInitData(initData) {
  if (!initData || typeof initData !== 'string') return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`).join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (hash !== expectedHash) return null;
    const userStr = params.get('user');
    if (!userStr) return null;
    return JSON.parse(userStr);
  } catch (e) { return null; }
}

// ── Express ──
const app = express();
app.use(express.json({ limit: '256kb' }));

// ✅ Static files बिना कैश के (ताकि नया UI तुरंत लोड हो)
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: false }));

// ✅ Home page पर सीधे Mini-App (index.html) खोले
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/health', (_, res) => res.json({ status: 'ok', role: ROLE }));

// ── Helpers ──
const userState = new Map();
function getUS(uid) { if (!userState.has(uid)) userState.set(uid, {}); return userState.get(uid); }
function clearUS(uid) { userState.delete(uid); }
async function sendMsg(chatId, text, opts = {}) {
  try { return await bot.sendMessage(chatId, text, opts); } catch (e) { return null; }
}
function calcDepositBonus(amt) { return amt >= 100 ? Math.floor(amt / 100) * 5 : 0; }

// ── GET /api/state ──
app.get('/api/state', async (req, res) => {
  try {
    const user = validateInitData(req.query.initData || '');
    if (!user) return res.status(401).json({ error: 'invalid_auth' });
    const uid = String(user.id);
    const mode = Number(req.query.mode);
    if (!isValidMode(mode)) return res.status(400).json({ error: 'invalid_mode' });

    const u = await getUser(uid, user);
    const round = currentRoundFor(mode);
    const endsAt = endsAtFor(mode, round);

    const forceMode = (await getSetting('force_result_mode')) || false;
    const history = [];
    for (let r = round - 1; r > round - 6; r--) {
      const stored = await Settings.findOne({ key: `result_${mode}_${r}` });
      if (stored && stored.value) history.push(stored.value);
      else history.push(resultFor(mode, r, forceMode));
    }

    res.json({
      uid, mode, round, period: String(round), endsAt,
      secondsLeft: Math.ceil((endsAt - Date.now()) / 1000),
      balance: {
        bonus: u.bonus || 0,
        winning: u.winning || 0,
        total: (u.bonus || 0) + (u.winning || 0)
      },
      history,
      forceResultMode: !!forceMode
    });
  } catch (e) {
    console.error('[API /state]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── POST /api/bet ──
app.post('/api/bet', async (req, res) => {
  try {
    const { initData, mode, round, choice, choice_type, amount } = req.body || {};
    const user = validateInitData(initData);
    if (!user) return res.status(401).json({ error: 'invalid_auth' });

    const uid = String(user.id);
    const m = Number(mode);
    const amt = Math.floor(Number(amount));
    if (!isValidMode(m)) return res.status(400).json({ error: 'invalid_mode' });
    if (!Number.isFinite(amt) || amt < 1) return res.status(400).json({ error: 'invalid_amount' });

    const validChoices = ['Big','Small','red','green','violet','0','1','2','3','4','5','6','7','8','9'];
    if (!validChoices.includes(choice)) return res.status(400).json({ error: 'invalid_choice' });
    if (!['bigsmall','colour','number'].includes(choice_type)) return res.status(400).json({ error: 'invalid_choice_type' });

    const currentRound = currentRoundFor(m);
    if (Number(round) !== currentRound) return res.status(400).json({ error: 'wrong_round', currentRound });

    const endsAt = endsAtFor(m, currentRound);
    if (Math.ceil((endsAt - Date.now()) / 1000) <= 5) return res.status(400).json({ error: 'too_late' });

    const existing = await Bet.findOne({ uid, mode: m, round: currentRound, choice, settled: false });
    if (existing) return res.status(400).json({ error: 'already_bet' });

    const u = await User.findOne({ uid });
    if (!u) return res.status(404).json({ error: 'user_not_found' });
    if (u.banned) return res.status(403).json({ error: 'banned' });

    const total = (u.bonus || 0) + (u.winning || 0);
    if (total < amt) return res.status(400).json({ error: 'insufficient_balance', balance: total });

    // Deduction: BONUS → WINNING
    let rem = amt;
    const stake_from = { bonus: 0, winning: 0 };
    for (const key of ['bonus', 'winning']) {
      if (rem <= 0) break;
      const use = Math.min(u[key] || 0, rem);
      u[key] -= use;
      stake_from[key] = use;
      rem -= use;
    }
    await u.save();

    const tax = Math.round(amt * TAX_RATE * 100) / 100;
    const amountAfterTax = Math.round((amt - tax) * 100) / 100;
    const orderNo = 'RTF' + Date.now() + Math.floor(Math.random() * 10000);

    const bet = await Bet.create({
      uid, round: currentRound, mode: m,
      choice, choice_type, amount: amt,
      amount_after_tax: amountAfterTax, tax,
      stake_from, result: 'pending', payout: 0,
      source: 'webapp', settled: false, order_no: orderNo
    });

    res.json({
      ok: true,
      bet: {
        id: bet._id, order_no: orderNo,
        round: currentRound, choice, amount: amt,
        mode: m, tax, amount_after_tax: amountAfterTax
      },
      balance: {
        bonus: u.bonus, winning: u.winning,
        total: u.bonus + u.winning
      }
    });
  } catch (e) {
    console.error('[API /bet]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── GET /api/result ──
app.get('/api/result', async (req, res) => {
  try {
    const mode = Number(req.query.mode);
    const round = Number(req.query.round);
    if (!isValidMode(mode)) return res.status(400).json({ error: 'invalid_mode' });
    if (!Number.isFinite(round)) return res.status(400).json({ error: 'invalid_round' });
    if (endsAtFor(mode, round) > Date.now()) return res.status(400).json({ error: 'round_not_finished' });
    const result = await computeResultForRound(mode, round);
    res.json(result);
  } catch (e) {
    console.error('[API /result]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── GET /api/my-bets ── (✅ Mode-wise + Last 10 only)
app.get('/api/my-bets', async (req, res) => {
  try {
    const user = validateInitData(req.query.initData || '');
    if (!user) return res.status(401).json({ error: 'invalid_auth' });
    const uid = String(user.id);
    const mode = Number(req.query.mode) || 30;
    const bets = await Bet.find({ uid, mode }).sort({ created_at: -1 }).limit(10).lean();
    res.json({ bets });
  } catch (e) {
    console.error('[API /my-bets]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── POST /api/device-verify (silent background) ──
app.post('/api/device-verify', async (req, res) => {
  try {
    const { initData, fingerprint } = req.body || {};
    const user = validateInitData(initData);
    if (!user) return res.status(401).json({ error: 'invalid_auth' });
    if (!fingerprint || typeof fingerprint !== 'string' || fingerprint.length < 16) {
      return res.status(400).json({ error: 'invalid_fingerprint' });
    }

    const uid = String(user.id);
    const u = await getUser(uid, user);

    // Same device किसी और user के लिए?
    const existingDevice = await Device.findOne({ device_hash: fingerprint, uid: { $ne: uid } });

    if (existingDevice) {
      await Device.findOneAndUpdate(
        { device_hash: fingerprint, uid },
        { $set: { last_seen: new Date(), ip: req.ip, user_agent: req.headers['user-agent'] } },
        { upsert: true }
      );

      const ref = await Referral.findOne({ referred_uid: uid, status: 'pending' });
      if (ref) {
        ref.status = 'failed_device';
        ref.device_hash = fingerprint;
        await ref.save();

        const referredUser = await User.findOne({ uid });
        const referrer = await User.findOne({ uid: ref.referrer_uid });
        if (referrer) {
          await sendMsg(ref.referrer_uid,
            `⚠️ Referral Failed\n━━━━━━━━━━━━━━━━\n👤 @${referredUser?.username || uid}\n❌ Device verification failed\n🔒 Same device detected\n💰 ₹1 bonus नहीं मिलेगा`
          );
        }
      }

      await User.updateOne({ uid }, { device_verified: false, device_hash: fingerprint });
      return res.json({ verified: false, reason: 'same_device' });
    }

    // New device
    await Device.findOneAndUpdate(
      { device_hash: fingerprint, uid },
      {
        $set: { last_seen: new Date(), ip: req.ip, user_agent: req.headers['user-agent'] },
        $setOnInsert: { first_seen: new Date() }
      },
      { upsert: true }
    );
    await User.updateOne({ uid }, {
      device_verified: true, device_hash: fingerprint, device_verified_at: new Date()
    });

    // Pending referral verify
    const ref = await Referral.findOne({ referred_uid: uid, status: 'pending' });
    if (ref && !ref.instant_bonus_given) {
      ref.status = 'verified';
      ref.verified_at = new Date();
      ref.device_hash = fingerprint;
      ref.instant_bonus_given = true;
      await ref.save();

      await User.updateOne({ uid: ref.referrer_uid }, { $inc: { bonus: 1 } });

      await sendMsg(ref.referrer_uid,
        `🎉 Referral Confirmed!\n━━━━━━━━━━━━━━━━\n👤 @${user.username || uid}\n💰 +₹1 bonus added!\n💎 ₹300 deposit → ₹50 more`
      );
      await sendMsg(ADMIN_ID,
        `📢 New Referral\n━━━━━━━━━━━━━━━━\n👤 Referrer: ${ref.referrer_uid}\n👤 Referred: ${uid} (@${user.username || 'N/A'})\n💰 ₹1 instant bonus दिया`
      );
    }

    res.json({ verified: true });
  } catch (e) {
    console.error('[API /device-verify]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── Result computation (consistent, DB-stored) ──
async function computeResultForRound(mode, round) {
  const storedKey = `result_${mode}_${round}`;
  const stored = await Settings.findOne({ key: storedKey });
  if (stored && stored.value) return stored.value;

  const forceMode = (await getSetting('force_result_mode')) || false;
  const autoResult = resultFor(mode, round, forceMode);
  let finalResult = autoResult;

  if (forceMode) {
    const bets = await Bet.find({ mode, round }).lean();
    if (bets.length) {
      let bigT = 0, smallT = 0, redT = 0, greenT = 0, violetT = 0;
      for (const b of bets) {
        if (b.choice_type === 'bigsmall') {
          if (b.choice === 'Big') bigT += b.amount; else smallT += b.amount;
        } else if (b.choice_type === 'colour') {
          if (b.choice === 'red') redT += b.amount;
          else if (b.choice === 'green') greenT += b.amount;
          else violetT += b.amount;
        }
      }
      const finalBS = bigT < smallT ? 'Big' : (smallT < bigT ? 'Small' : autoResult.bigSmall);
      const candidates = [];
      for (let n = 0; n <= 9; n++) {
        const bs = n >= 5 ? 'Big' : 'Small';
        if (bs !== finalBS) continue;
        const col = (n === 0 || n === 5) ? 'violet' : (n % 2 === 0 ? 'red' : 'green');
        candidates.push({ n, col });
      }
      const colBet = { red: redT, green: greenT, violet: violetT };
      let pick = candidates[0];
      let minBet = colBet[pick.col];
      for (const c of candidates) {
        if (colBet[c.col] < minBet) { minBet = colBet[c.col]; pick = c; }
      }
      finalResult = {
        mode, round, period: String(round),
        number: pick.n, colour: pick.col, bigSmall: finalBS
      };
    }
  }

  await Settings.findOneAndUpdate(
    { key: storedKey },
    { value: finalResult },
    { upsert: true }
  );
  return finalResult;
}

// ── Settlement (✅ 1.92x direct on amount) ──
async function settleRound(mode, round, result) {
  const pending = await Bet.find({ mode, round, settled: false, result: 'pending' });
  if (!pending.length) return;

  for (const bet of pending) {
    let won = false, mult = 1;
    if (bet.choice_type === 'bigsmall') {
      won = bet.choice === result.bigSmall;
      mult = WIN_MULT.bigsmall; // 1.92
    } else if (bet.choice_type === 'colour') {
      won = bet.choice === result.colour;
      mult = bet.choice === 'violet' ? WIN_MULT.violet : WIN_MULT.colour;
    } else if (bet.choice_type === 'number') {
      won = String(bet.choice) === String(result.number);
      mult = WIN_MULT.number;
    }

    // ✅ सीधे bet.amount (₹1) पर 1.92 = ₹1.92
    const baseAmt = bet.amount;
    const totalReturn = won ? Math.round(baseAmt * mult * 100) / 100 : 0;

    bet.result = won ? 'win' : 'loss';
    bet.payout = totalReturn;
    bet.settled = true;
    await bet.save();

    if (won) {
      await User.updateOne({ uid: bet.uid }, { $inc: { winning: totalReturn } });
    }
  }
}

// ── Settlement loop (DB lock, 2 instances safe) ──
async function settlementLoop() {
  if (state.settlementRunning) return;
  state.settlementRunning = true;
  try {
    const now = Date.now();
    const lock = await Settings.findOne({ key: 'settlement_lock' });
    if (lock && now - (lock.value || 0) < 14000) return;
    await Settings.findOneAndUpdate({ key: 'settlement_lock' }, { value: now }, { upsert: true });

    for (const mode of ROUND_MODES) {
      const currentRound = currentRoundFor(mode);
      for (let offset = 1; offset <= 5; offset++) {
        const round = currentRound - offset;
        const pendingCount = await Bet.countDocuments({ mode, round, settled: false, result: 'pending' });
        if (pendingCount === 0) continue;
        const result = await computeResultForRound(mode, round);
        await settleRound(mode, round, result);
      }
    }
  } catch (e) {
    console.error('[settlement loop]', e.message);
  } finally {
    state.settlementRunning = false;
  }
}

// ══════════════════════════════════════════
//   PRIVATE CHANNEL AUTO-LINK (12 Hours)
// ══════════════════════════════════════════

async function refreshChannelLinks() {
  if (!IS_PRIMARY) return;
  const channels = await getForceChannels();
  if (!channels.length) return;

  const linkMap = (await getSetting('channel_links')) || {};
  const now = Date.now();
  let updated = false;

  for (const ch of channels) {
    if (!linkMap[ch] || (now - linkMap[ch].created) > 12 * 3600 * 1000) {
      try {
        if (linkMap[ch]?.link) {
          try {
            const inviteLink = linkMap[ch].link.split('/').pop();
            await bot.revokeChatInviteLink(ch, inviteLink);
          } catch (e) { /* ignore */ }
        }
        const res = await bot.createChatInviteLink(ch, {
          member_limit: 1,
          expire_date: Math.floor(Date.now() / 1000) + 12 * 3600
        });
        linkMap[ch] = { link: res.invite_link, created: now };
        updated = true;
      } catch (e) {
        console.error(`[Channel Link Error] ${ch}:`, e.message);
      }
    }
  }
  if (updated) await setSetting('channel_links', linkMap);
}

// ══════════════════════════════════════════
//   BOT HANDLERS (सिर्फ primary पर)
// ══════════════════════════════════════════

async function getForceChannels() {
  let channels = await getSetting('force_channels');
  if (!channels || !Array.isArray(channels) || channels.length === 0) {
    if (FORCE_CH.length) { await setSetting('force_channels', FORCE_CH); return FORCE_CH; }
    return [];
  }
  return channels;
}

async function checkChannels(userId) {
  const channels = await getForceChannels();
  const missing = [];
  for (const ch of channels) {
    try {
      const member = await bot.getChatMember(ch, userId);
      if (!['member', 'administrator', 'creator'].includes(member.status)) missing.push(ch);
    } catch (e) {
      if (/user not found|participant/i.test(e.message || '')) missing.push(ch);
    }
  }
  return missing;
}

async function sendForceJoin(chatId, missing) {
  await refreshChannelLinks();
  const linkMap = (await getSetting('channel_links')) || {};
  const buttons = missing.map((ch, i) => {
    const link = linkMap[ch]?.link || `https://t.me/${ch.replace('@', '')}`;
    return [{ text: `📢 Join Channel ${i + 1}`, url: link }];
  });
  buttons.push([{ text: '✅ I Joined', callback_data: 'check_join' }]);
  await sendMsg(chatId,
    '╔═══〔 🔥 JOIN REQUIRED 〕═══╗\n🚀 Bot use karne ke liye sabhi channels join karo!\n\n👉 Neeche diye links se join karo\n✅ Join karne ke baad "I Joined" dabao\n╚══════════════════════╝',
    { reply_markup: { inline_keyboard: buttons } }
  );
}

function mainKb() {
  return {
    keyboard: [
      [{ text: '🎮 Play Game' }, { text: '💰 Balance' }],
      ['➕ Deposit', '➖ Withdraw'],
      ['👥 Refer', '🎁 Daily Bonus'],
      ['🏆 Leaderboard', '❓ Help']
    ],
    resize_keyboard: true
  };
}
function safe(fn) {
  return async (...args) => { try { await fn(...args); } catch (e) { console.error('Handler error:', e.message); } };
}

const WELCOME_TEXT = (name, uid) => `✨━━━━━━━━━━━━━━━━━━━━━━━━━━━✨
🎭  RTF GAMING COLOUR PREDICTION
✨━━━━━━━━━━━━━━━━━━━━━━━━━━━✨

👋 Welcome ${name} 🎉

🆔 ID: ${uid}

━━━━━━━━━━━━━━━━━━━━━━
💎 DEPOSIT BONUS
━━━━━━━━━━━━━━━━━━━━━━
💰 Min ₹10
💰 ₹100 → 🎁 ₹5 Bonus
💰 ₹300 → 🎁 Referrer को ₹50!

━━━━━━━━━━━━━━━━━━━━━━
🎁 REFERRAL
━━━━━━━━━━━━━━━━━━━━━━
🔗 Refer ₹1 Instant
💎 ₹300 deposit → ₹50 Bonus
🔒 Device Verification ON

✨ READY TO WIN BIG ✨`;

if (IS_PRIMARY) {
  // ── /start ──
  bot.onText(/\/start(?:\s+(.+))?/, safe(async (msg, match) => {
    const uid = String(msg.from.id);
    const from = msg.from;
    const ref = match?.[1] || null;
    const missing = await checkChannels(msg.from.id);
    const isNew = !(await User.findOne({ uid }));

    if (isNew && ref && ref !== uid) {
      const refUser = await User.findOne({ uid: ref });
      if (refUser) getUS(uid).pendingRef = ref;
    }

    if (missing.length) return await sendForceJoin(msg.chat.id, missing);

    await getUser(uid, from);

    if (isNew && ref && ref !== uid) {
      const existingRef = await Referral.findOne({ referred_uid: uid });
      if (!existingRef) {
        await Referral.create({ referrer_uid: ref, referred_uid: uid, status: 'pending' });
        await User.findOneAndUpdate({ uid }, { referred_by: ref });
        await sendMsg(ADMIN_ID,
          `📢 New Referral Attempt\n━━━━━━━━━━━━━━━━\n👤 Referrer: ${ref}\n👤 Referred: ${uid} (@${from.username || 'N/A'})\n⏳ Device verification pending`
        );
      }
    }

    await sendMsg(msg.chat.id, WELCOME_TEXT(from.first_name, from.id), { reply_markup: mainKb() });
  }));

  // ── Messages ──
  bot.on('message', safe(async (msg) => {
    if (!msg.from) return;
    const uid = String(msg.from.id);
    const chatId = msg.chat.id;
    const from = msg.from;

    if (String(from.id) !== String(ADMIN_ID)) {
      const checkUser = await User.findOne({ uid });
      if (checkUser && checkUser.banned) return sendMsg(chatId, '🚫 बैन');
    }

    if (!msg.text) return;
    const txt = msg.text.trim();
    const menuButtons = ['🎮 Play Game','💰 Balance','➕ Deposit','➖ Withdraw','👥 Refer','🎁 Daily Bonus','🏆 Leaderboard','❓ Help'];
    if (menuButtons.includes(txt) && String(from.id) !== String(ADMIN_ID)) {
      const missing = await checkChannels(from.id);
      if (missing.length) return await sendForceJoin(chatId, missing);
    }

    if (txt === '🎮 Play Game') {
      if (!WEBAPP_URL) return sendMsg(chatId, '⚠️ WEBAPP_URL missing');
      return sendMsg(chatId, '🎮 RTF Colour Prediction\n\nMini-app open करो:',
        { reply_markup: { inline_keyboard: [[{ text: '🎨 Open Mini-App', web_app: { url: WEBAPP_URL } }]] } });
    }

    if (txt === '💰 Balance') {
      const u = await User.findOne({ uid });
      if (!u) return sendMsg(chatId, '❌ /start करो');
      const total = await getBalance(u);
      return sendMsg(chatId,
        `💰 BALANCE DETAILS\n━━━━━━━━━━━━━━━━━━\n💸 Winning (Withdrawable): ₹${u.winning}\n🎁 Bonus: ₹${u.bonus}\n━━━━━━━━━━━━━━━━━━\n💰 TOTAL: ₹${total}`);
    }

    if (txt === '➕ Deposit') { getUS(uid).step = 'dep_amount'; return sendMsg(chatId, '💰 कितना deposit? (min ₹10)'); }
    if (txt === '➖ Withdraw') { getUS(uid).step = 'wd_amount'; return sendMsg(chatId, '💸 Withdrawal amount (min ₹50):'); }

    if (txt === '👥 Refer') {
      const u = await User.findOne({ uid });
      if (!u) return sendMsg(chatId, '❌ /start करो');
      const botInfo = await bot.getMe();
      const link = `https://t.me/${botInfo.username}?start=${uid}`;
      const verifiedCount = await Referral.countDocuments({ referrer_uid: uid, status: 'verified' });
      return sendMsg(chatId,
        `🎁 REFER & EARN\n━━━━━━━━━━━━━━━━━━━━\n🔗 Your Link:\n${link}\n\n💰 Refer ₹1 Instant!\n   (device verify के बाद)\n\n💎 ₹300 Deposit → ₹50 Bonus\n   (सिर्फ 1 बार per referral)\n\n🔒 Device Verification ON\n⚠️ Same device = No reward\n\n📊 Stats:\n👥 Verified Referrals: ${verifiedCount}`);
    }

    if (txt === '🎁 Daily Bonus') {
      const u = await getUser(uid, from);
      const today = new Date().toISOString().split('T')[0];
      if (u.last_bonus === today) return sendMsg(chatId, '❌ आज का bonus ले चुके हो!');
      const bonusAmount = Number(await getSetting('daily_bonus')) || 3;
      u.bonus += bonusAmount;
      u.last_bonus = today;
      await u.save();
      return sendMsg(chatId, `🎁 ₹${bonusAmount} daily bonus add हो गया! (Bonus wallet में)`);
    }

    if (txt === '🏆 Leaderboard') {
      const users = await User.aggregate([
        { $addFields: { totalBalance: { $add: ['$bonus', '$winning'] } } },
        { $sort: { totalBalance: -1 } }, { $limit: 10 }
      ]);
      if (!users.length) return sendMsg(chatId, '📊 कोई data नहीं');
      let text = '🏆 TOP 10\n━━━━━━━━━━━━━━━━━━━━\n';
      const medals = ['🥇','🥈','🥉','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'];
      users.forEach((u, i) => { text += `${medals[i]} ${u.name || 'Unknown'}\n💰 ₹${u.totalBalance}\n`; });
      return sendMsg(chatId, text);
    }

    if (txt === '❓ Help') return sendMsg(chatId, `📖 HELP\n🎮 Play — Mini-app\n💰 Balance\n➕ Deposit\n➖ Withdraw (min ₹50)\n👥 Refer\n🎁 Daily Bonus\n\n📞 @RTFGAMMING`);

    const us = getUS(uid);
    if (us.step === 'dep_amount') {
      const amt = parseInt(txt);
      if (isNaN(amt) || amt < 10) return sendMsg(chatId, '❌ Min ₹10');
      us.depAmount = amt; us.step = 'dep_screenshot';
      const bonus = calcDepositBonus(amt);
      const upi = await getSetting('upi_id') || process.env.DEFAULT_UPI_ID;
      const qr = await getSetting('qr_file_id');
      const msgText = `💳 PAYMENT\n━━━━━━━━━━━━━━━━\n💵 Amount: ₹${amt}\n🎁 Bonus: ₹${bonus}\n📱 UPI: \`${upi}\`\n📸 Pay करके screenshot भेजो`;
      if (qr) await bot.sendPhoto(chatId, qr, { caption: msgText, parse_mode: 'Markdown' });
      else await sendMsg(chatId, msgText, { parse_mode: 'Markdown' });
      return;
    }
    if (us.step === 'wd_amount') {
      const amt = parseInt(txt);
      if (isNaN(amt) || amt < 50) return sendMsg(chatId, '❌ Min ₹50');
      const u = await User.findOne({ uid });
      if (!u || u.winning < amt) return sendMsg(chatId, `❌ Winning कम: ₹${u?.winning || 0}`);
      us.wdAmount = amt; us.step = 'wd_upi';
      return sendMsg(chatId, '📱 UPI ID भेजो:');
    }
    if (us.step === 'wd_upi') {
      const upiAddr = txt;
      const amt = us.wdAmount;
      const u = await User.findOne({ uid });
      if (!u || u.winning < amt) return sendMsg(chatId, '❌ Balance नहीं');
      u.winning -= amt; await u.save();
      const txn = await Transaction.create({ uid, type: 'withdrawal', amount: amt, upi_id: upiAddr, status: 'pending' });
      const adminKb = { inline_keyboard: [[
        { text: '✅ Pay', callback_data: `w_ok_${uid}_${amt}_${txn._id}` },
        { text: '❌ Reject', callback_data: `w_no_${uid}_${amt}_${txn._id}` }
      ]] };
      await sendMsg(ADMIN_ID, `💸 WITHDRAWAL\n👤 ${u.name} @${u.username || 'N/A'}\n🆔 ${uid}\n💵 ₹${amt}\n📱 ${upiAddr}`, { reply_markup: adminKb });
      clearUS(uid);
      return sendMsg(chatId, '⏳ Request भेज दी!');
    }

    if (us.step === 'set_upi' && String(from.id) === String(ADMIN_ID)) {
      await setSetting('upi_id', txt); clearUS(uid); return sendMsg(chatId, `✅ UPI: ${txt}`);
    }
    if (us.step === 'set_fwd_ch' && String(from.id) === String(ADMIN_ID)) {
      await setSetting('forward_channel', txt); clearUS(uid); return sendMsg(chatId, `✅ Forward: ${txt}`);
    }
    if (us.step === 'set_daily_bonus' && String(from.id) === String(ADMIN_ID)) {
      const amt = parseFloat(txt); if (isNaN(amt) || amt < 0) return sendMsg(chatId, '❌ Invalid');
      await setSetting('daily_bonus', amt); clearUS(uid); return sendMsg(chatId, `✅ Daily: ₹${amt}`);
    }
    if (us.step === 'add_channel' && String(from.id) === String(ADMIN_ID)) {
      let ch = txt.trim(); if (!ch.startsWith('@') && !ch.startsWith('-')) ch = '@' + ch;
      const current = (await getSetting('force_channels')) || [];
      if (current.includes(ch)) return sendMsg(chatId, '❌ Already');
      current.push(ch); await setSetting('force_channels', current); clearUS(uid);
      await refreshChannelLinks();
      return sendMsg(chatId, `✅ ${ch} added & link generated`);
    }
    if (us.step === 'dm_uid' && String(from.id) === String(ADMIN_ID)) {
      let tUid = txt.trim();
      if (tUid.startsWith('@')) { const f = await User.findOne({ username: tUid.slice(1) }); if (!f) return sendMsg(chatId, '❌'); tUid = f.uid; }
      const found = await User.findOne({ uid: tUid }); if (!found) return sendMsg(chatId, '❌ User');
      us.step = 'dm_msg'; us.dmTargetUid = tUid; return sendMsg(chatId, `✅ ${found.name} (${tUid})\nMessage type करो:`);
    }
    if (us.step === 'dm_msg' && String(from.id) === String(ADMIN_ID)) {
      const ok = await sendMsg(us.dmTargetUid, `📩 Admin:\n\n${txt}`); clearUS(uid); return sendMsg(chatId, ok ? '✅' : '❌');
    }
    if (us.step === 'bal_uid' && String(from.id) === String(ADMIN_ID)) {
      let tUid = txt.trim();
      if (tUid.startsWith('@')) { const f = await User.findOne({ username: tUid.slice(1) }); if (!f) return sendMsg(chatId, '❌'); tUid = f.uid; }
      const found = await User.findOne({ uid: tUid }); if (!found) return sendMsg(chatId, '❌ User');
      us.step = 'bal_action'; us.balTargetUid = tUid;
      return sendMsg(chatId, `👤 ${found.name} (${tUid})\n🎁 Bonus: ₹${found.bonus} | 💸 Winning: ₹${found.winning}\n\nFormat: <wallet> <+/-amount>\nExample: bonus +500 | winning -200`);
    }
    if (us.step === 'bal_action' && String(from.id) === String(ADMIN_ID)) {
      const parts = txt.trim().split(/\s+/);
      if (parts.length !== 2) return sendMsg(chatId, '❌ Format: bonus +500');
      const wallet = parts[0].toLowerCase();
      if (!['bonus','winning'].includes(wallet)) return sendMsg(chatId, '❌ Wallet: bonus / winning');
      const change = parseFloat(parts[1]); if (isNaN(change)) return sendMsg(chatId, '❌ Amount');
      const u = await User.findOne({ uid: us.balTargetUid }); if (!u) return sendMsg(chatId, '❌');
      const before = u[wallet]; u[wallet] = Math.max(0, u[wallet] + change); await u.save();
      clearUS(uid);
      return sendMsg(chatId, `✅ ${us.balTargetUid} ${wallet}: ₹${before} → ₹${u[wallet]}`);
    }
    if (us.step === 'ban_uid' && String(from.id) === String(ADMIN_ID)) {
      let tUid = txt.trim();
      if (tUid.startsWith('@')) { const f = await User.findOne({ username: tUid.slice(1) }); if (!f) return sendMsg(chatId, '❌'); tUid = f.uid; }
      const u = await User.findOne({ uid: tUid }); if (!u) return sendMsg(chatId, '❌ User');
      u.banned = true; await u.save(); clearUS(uid);
      return sendMsg(chatId, `✅ Ban: ${u.name} (${tUid})`);
    }
  }));

  // ── Photo ──
  bot.on('photo', safe(async (msg) => {
    const uid = String(msg.from.id); const chatId = msg.chat.id; const us = getUS(uid);
    if (String(msg.from.id) === String(ADMIN_ID) && us.step === 'set_qr') {
      const fileId = msg.photo[msg.photo.length - 1].file_id;
      await setSetting('qr_file_id', fileId); clearUS(uid); return sendMsg(chatId, '✅ QR saved!');
    }
    if (us.step === 'dep_screenshot') {
      const amt = us.depAmount; const bonus = calcDepositBonus(amt);
      const u = await User.findOne({ uid }); if (!u || !amt) return sendMsg(chatId, '❌ Restart');
      const fileId = msg.photo[msg.photo.length - 1].file_id;
      const txn = await Transaction.create({ uid, type: 'deposit', amount: amt, screenshot_file_id: fileId, status: 'pending' });
      await bot.forwardMessage(ADMIN_ID, chatId, msg.message_id);
      const adminKb = { inline_keyboard: [[
        { text: '✅ Approve', callback_data: `d_ok_${uid}_${amt}_${txn._id}` },
        { text: '❌ Reject', callback_data: `d_no_${uid}_${txn._id}` },
        { text: '👤 Profile', callback_data: `profile_${uid}` }
      ]] };
      await sendMsg(ADMIN_ID, `💰 DEPOSIT\n👤 ${u.name} @${u.username || 'N/A'}\n🆔 ${uid}\n💵 ₹${amt}\n🎁 Bonus: ₹${bonus}`, { reply_markup: adminKb });
      clearUS(uid);
      return sendMsg(chatId, '⏳ Screenshot भेज दिया!');
    }
  }));

  // ── Callback ──
  bot.on('callback_query', safe(async (q) => {
    const uid = String(q.from.id); const chatId = q.message.chat.id; const msgId = q.message.message_id; const cb = q.data;

    if (cb === 'check_join') {
      const missing = await checkChannels(q.from.id);
      if (missing.length) return bot.answerCallbackQuery(q.id, { text: '❌ Join करो!', show_alert: true });
      await bot.answerCallbackQuery(q.id);
      await getUser(uid, q.from);
      return sendMsg(chatId, WELCOME_TEXT(q.from.first_name, q.from.id), { reply_markup: mainKb() });
    }

    if (q.from.id !== ADMIN_ID) {
      const missing = await checkChannels(q.from.id);
      if (missing.length) { await bot.answerCallbackQuery(q.id, { text: '❌ Join!', show_alert: true }); await sendForceJoin(chatId, missing); return; }
    }

    if (cb.startsWith('profile_')) {
      await bot.answerCallbackQuery(q.id);
      const tUid = cb.slice(8); const u = await User.findOne({ uid: tUid }); if (!u) return;
      const total = await getBalance(u);
      return sendMsg(chatId, `👤 ${u.name}\n🆔 ${tUid}\n🏷️ @${u.username || 'N/A'}\n🎁 Bonus: ₹${u.bonus}\n💸 Winning: ₹${u.winning}\n💰 Total: ₹${total}\n📅 Last Bonus: ${u.last_bonus}`);
    }

    if (cb.startsWith('d_ok_')) {
      if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌', show_alert: true });
      await bot.answerCallbackQuery(q.id);
      const parts = cb.split('_'); const tUid = parts[2]; const amt = parseInt(parts[3]); const txnId = parts[4];
      const bonus = calcDepositBonus(amt);
      const u = await User.findOne({ uid: tUid }); if (!u) return sendMsg(chatId, '❌');
      u.bonus += amt + bonus;
      u.total_deposit_ever += amt;
      await u.save();
      if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'approved' });

      if (amt >= 300) {
        const ref = await Referral.findOne({ referred_uid: tUid, status: 'verified' });
        if (ref && !ref.milestone_bonus_given) {
          await User.updateOne({ uid: ref.referrer_uid }, { $inc: { bonus: 50 } });
          ref.milestone_bonus_given = true; ref.milestone_deposit = amt; await ref.save();
          await sendMsg(ref.referrer_uid, `🎉 Milestone Bonus!\n👤 @${u.username || tUid}\n💵 Deposit: ₹${amt}\n💰 +₹50 bonus!`);
          await sendMsg(ADMIN_ID, `💰 Milestone\n👤 Referrer: ${ref.referrer_uid}\n👤 Referred: ${tUid}\n💵 ₹${amt} → ₹50 दिया`);
        }
      }

      await sendMsg(tUid, `✅ DEPOSIT APPROVED!\n💵 ₹${amt}\n🎁 Bonus: ₹${bonus}\n💰 Total Added: ₹${amt + bonus}`);
      return bot.editMessageText(`✅ Deposit ₹${amt} approved for ${tUid}`, { chat_id: chatId, message_id: msgId });
    }

    if (cb.startsWith('d_no_')) {
      if (q.from.id !== ADMIN_ID) return;
      await bot.answerCallbackQuery(q.id);
      const parts = cb.split('_'); const tUid = parts[2]; const txnId = parts[3];
      if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'rejected' });
      await sendMsg(tUid, '❌ Deposit reject');
      return bot.editMessageText('❌ Rejected', { chat_id: chatId, message_id: msgId });
    }

    if (cb.startsWith('w_ok_')) {
      if (q.from.id !== ADMIN_ID) return;
      await bot.answerCallbackQuery(q.id);
      const parts = cb.split('_'); const tUid = parts[2]; const amt = parseInt(parts[3]); const txnId = parts[4];
      if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'approved' });
      await sendMsg(tUid, `✅ Withdrawal ₹${amt} complete!`);
      return bot.editMessageText(`✅ Paid ₹${amt} to ${tUid}`, { chat_id: chatId, message_id: msgId });
    }

    if (cb.startsWith('w_no_')) {
      if (q.from.id !== ADMIN_ID) return;
      await bot.answerCallbackQuery(q.id);
      const parts = cb.split('_'); const tUid = parts[2]; const amt = parseInt(parts[3]); const txnId = parts[4];
      const u = await User.findOne({ uid: tUid }); if (u) { u.winning += amt; await u.save(); }
      if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'rejected' });
      await sendMsg(tUid, `❌ Reject. ₹${amt} वापस।`);
      return bot.editMessageText('❌ Rejected, refunded', { chat_id: chatId, message_id: msgId });
    }

    if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin', show_alert: true });
    await bot.answerCallbackQuery(q.id);

    if (cb === 'set_upi') { getUS(uid).step = 'set_upi'; return sendMsg(chatId, '📱 UPI:'); }
    if (cb === 'set_qr') { getUS(uid).step = 'set_qr'; return sendMsg(chatId, '🖼️ QR:'); }
    if (cb === 'set_fwd_ch') { getUS(uid).step = 'set_fwd_ch'; return sendMsg(chatId, '📢 Forward:'); }
    if (cb === 'set_daily_bonus') { getUS(uid).step = 'set_daily_bonus'; return sendMsg(chatId, '💰 Daily Bonus:'); }
    if (cb === 'manage_channels') {
      const channels = await getForceChannels();
      let text = '📢 CHANNELS (Private channels के लिए ID डालें):\n'; channels.forEach((ch, i) => { text += `${i+1}. ${ch}\n`; });
      const buttons = channels.map((ch, i) => ([{ text: `❌ Remove ${ch}`, callback_data: `remove_ch_${i}` }]));
      buttons.push([{ text: '➕ Add', callback_data: 'add_channel' }], [{ text: '🔙 Back', callback_data: 'admin_back' }]);
      return sendMsg(chatId, text, { reply_markup: { inline_keyboard: buttons } });
    }
    if (cb.startsWith('remove_ch_')) {
      const idx = parseInt(cb.split('_')[2]);
      const channels = await getForceChannels();
      if (idx < 0 || idx >= channels.length) return sendMsg(chatId, '❌');
      const removed = channels.splice(idx, 1); await setSetting('force_channels', channels);
      return sendMsg(chatId, `✅ Removed ${removed[0]}`);
    }
    if (cb === 'add_channel') { getUS(uid).step = 'add_channel'; return sendMsg(chatId, '📢 Channel ID या @username:'); }
    if (cb === 'admin_back') return showAdminPanel(chatId);
    if (cb === 'admin_dm') { getUS(uid).step = 'dm_uid'; return sendMsg(chatId, '📩 UID/@:'); }
    if (cb === 'admin_balance_edit') { getUS(uid).step = 'bal_uid'; return sendMsg(chatId, '💰 UID/@:'); }
    if (cb === 'admin_ban_user') { getUS(uid).step = 'ban_uid'; return sendMsg(chatId, '🚫 UID/@:'); }
    if (cb === 'admin_broadcast') { getUS(uid).step = 'broadcast_wait'; return sendMsg(chatId, '📢 Broadcast — जो भेजना है भेजो। Cancel: /admin'); }
    if (cb === 'broadcast_confirm_yes') {
      const us = getUS(uid); const srcChatId = us.broadcastFromChat; const srcMsgId = us.broadcastMsgId;
      clearUS(uid); if (!srcMsgId) return sendMsg(chatId, '❌ Expired');
      const targets = await User.find({ banned: { $ne: true } }, 'uid').lean();
      return runBroadcast(chatId, srcChatId, srcMsgId, targets);
    }
    if (cb === 'broadcast_confirm_no') { clearUS(uid); return sendMsg(chatId, '❌ Cancel'); }
    if (cb === 'toggle_force_result') {
      const current = (await getSetting('force_result_mode')) || false;
      const next = !current;
      state.forceResultMode = next;
      await setSetting('force_result_mode', next);
      return sendMsg(chatId, `🎯 Force Result: ${next ? '🟢 ON' : '🔴 OFF'}`);
    }
    if (cb === 'admin_view_webapp_bets') return showWebappBets(chatId);
    if (cb === 'admin_stats') {
      const totalUsers = await User.countDocuments();
      const totalBets = await Bet.countDocuments();
      const todayStart = new Date(Date.now() - 24 * 3600 * 1000);
      const todayBets = await Bet.countDocuments({ created_at: { $gte: todayStart } });
      const totalRefs = await Referral.countDocuments({ status: 'verified' });
      return sendMsg(chatId, `📊 STATS\n👥 Users: ${totalUsers}\n🎲 Bets: ${totalBets}\n📅 Today: ${todayBets}\n👥 Ref: ${totalRefs}`);
    }
    if (cb === 'admin_backup') {
      const users = await User.find({}, '-__v').lean();
      const buf = Buffer.from(JSON.stringify(users, null, 2));
      await bot.sendDocument(ADMIN_ID, buf, {}, { filename: `backup_${Date.now()}.json`, contentType: 'application/json' });
      return sendMsg(chatId, '✅ Backup sent');
    }
    // ✅ Update All Balances Button
    if (cb === 'admin_update_all_balances') {
      await sendMsg(chatId, '🔄 सभी यूजर्स का बैलेंस अपडेट किया जा रहा है...');
      const users = await User.find({}, 'uid bonus winning').lean();
      let updatedCount = 0;
      for (const u of users) {
        await User.updateOne({ uid: u.uid }, { $set: { bonus: Math.round((u.bonus || 0) * 100) / 100, winning: Math.round((u.winning || 0) * 100) / 100 } });
        updatedCount++;
      }
      return sendMsg(chatId, `✅ सभी ${updatedCount} यूजर्स का बैलेंस अपडेट हो गया!`);
    }
  }));

  // Admin broadcast capture
  bot.on('message', safe(async (msg) => {
    if (!msg.from || String(msg.from.id) !== String(ADMIN_ID)) return;
    const us = getUS(String(msg.from.id));
    if (us.step === 'broadcast_wait') {
      const totalUsers = await User.countDocuments({ banned: { $ne: true } });
      if (!totalUsers) return sendMsg(msg.chat.id, '❌ No users');
      us.step = 'broadcast_confirm';
      us.broadcastFromChat = msg.chat.id;
      us.broadcastMsgId = msg.message_id;
      return sendMsg(msg.chat.id, `📢 Preview above\n👥 ${totalUsers} users`,
        { reply_markup: { inline_keyboard: [[
          { text: '✅ Send', callback_data: 'broadcast_confirm_yes' },
          { text: '❌ Cancel', callback_data: 'broadcast_confirm_no' }
        ]] } });
    }
  }));

  // Admin commands
  bot.onText(/\/admin/, safe(async (msg) => { if (msg.from.id !== ADMIN_ID) return; await showAdminPanel(msg.chat.id); }));
  bot.onText(/\/ban (.+)/, safe(async (msg, m) => {
    if (msg.from.id !== ADMIN_ID) return;
    let tUid = m[1].trim();
    if (tUid.startsWith('@')) { const f = await User.findOne({ username: tUid.slice(1) }); if (!f) return; tUid = f.uid; }
    const u = await User.findOne({ uid: tUid }); if (!u) return;
    u.banned = true; await u.save();
    sendMsg(tUid, '🚫 बैन'); sendMsg(msg.chat.id, `✅ Ban: ${u.name}`);
  }));
  bot.onText(/\/unban (.+)/, safe(async (msg, m) => {
    if (msg.from.id !== ADMIN_ID) return;
    let tUid = m[1].trim();
    if (tUid.startsWith('@')) { const f = await User.findOne({ username: tUid.slice(1) }); if (!f) return; tUid = f.uid; }
    const u = await User.findOne({ uid: tUid }); if (!u) return;
    u.banned = false; await u.save();
    sendMsg(tUid, '✅ Unban'); sendMsg(msg.chat.id, `✅ Unban: ${u.name}`);
  }));
  bot.onText(/\/add (.+)/, safe(async (msg, m) => {
    if (msg.from.id !== ADMIN_ID) return;
    const [uid, amtStr, wallet] = m[1].split(' ');
    const amt = parseInt(amtStr);
    if (!['bonus','winning'].includes(wallet)) return sendMsg(msg.chat.id, '❌ /add <uid> <amt> <bonus|winning>');
    const u = await User.findOne({ uid }); if (!u) return sendMsg(msg.chat.id, '❌ User');
    u[wallet] += amt; await u.save();
    sendMsg(msg.chat.id, `✅ ₹${amt} → ${uid} ${wallet}`);
  }));
  bot.onText(/\/daily/, safe(async (msg) => {
    const uid = String(msg.from.id); const u = await getUser(uid, msg.from);
    const today = new Date().toISOString().split('T')[0];
    if (u.last_bonus === today) return sendMsg(msg.chat.id, '❌ आज ले लिया');
    const amt = Number(await getSetting('daily_bonus')) || 3;
    u.bonus += amt; u.last_bonus = today; await u.save();
    sendMsg(msg.chat.id, `🎁 ₹${amt} added`);
  }));
}

// ══════════════════════════════════════════
//   HELPERS
// ══════════════════════════════════════════

async function showWebappBets(chatId) {
  let text = '🎮 CURRENT ROUND BETS\n━━━━━━━━━━━━━━━━\n\n';
  let anyData = false;
  for (const mode of ROUND_MODES) {
    const round = currentRoundFor(mode);
    const bets = await Bet.find({ mode, round, settled: false }).lean();
    if (!bets.length) continue;
    anyData = true;
    let bigT = 0, smallT = 0, redT = 0, greenT = 0, violetT = 0;
    for (const b of bets) {
      if (b.choice_type === 'bigsmall') { if (b.choice === 'Big') bigT += b.amount; else smallT += b.amount; }
      else if (b.choice_type === 'colour') { if (b.choice === 'red') redT += b.amount; else if (b.choice === 'green') greenT += b.amount; else violetT += b.amount; }
    }
    text += `Mode ${mode}s | Round ${round}\nBets: ${bets.length}\nBig ₹${bigT} | Small ₹${smallT}\nRed ₹${redT} | Green ₹${greenT} | Violet ₹${violetT}\n\n`;
  }
  if (!anyData) text += 'कोई active bet नहीं';
  await sendMsg(chatId, text);
}

async function runBroadcast(adminChatId, srcChatId, srcMsgId, users) {
  await sendMsg(adminChatId, `🚀 Broadcast (${users.length})`);
  let sent = 0, failed = 0, blocked = 0;
  for (let i = 0; i < users.length; i += 25) {
    const batch = users.slice(i, i + 25);
    await Promise.all(batch.map(async (u) => {
      try { await bot.copyMessage(u.uid, srcChatId, srcMsgId); sent++; }
      catch (e) { const d = e.response?.body?.description || e.message || ''; if (/blocked|deactivated|not found|chat not found|kicked/i.test(d)) blocked++; else failed++; }
    }));
    if (i + 25 < users.length) await new Promise(r => setTimeout(r, 1000));
  }
  await sendMsg(adminChatId, `✅ Done\n📤 ${sent}\n🚫 ${blocked}\n❌ ${failed}`);
}

async function showAdminPanel(chatId) {
  const s = await Settings.find({}).lean();
  const m = Object.fromEntries(s.map(x => [x.key, x.value]));
  const dailyBonus = m.daily_bonus || 3;
  const channels = (await getForceChannels()).join(', ') || '(None)';
  const forceMode = m.force_result_mode ? '🟢 ON' : '🔴 OFF';
  const totalBets = await Bet.countDocuments({ settled: false });
  const totalUsers = await User.countDocuments();
  await sendMsg(chatId,
    `⚙️ ADMIN PANEL\n━━━━━━━━━━━━━━━━\n👥 Users: ${totalUsers}\n🎲 Pending Bets: ${totalBets}\n🃏 Force: ${forceMode}\n📱 UPI: ${m.upi_id || process.env.DEFAULT_UPI_ID}\n🖼️ QR: ${m.qr_file_id ? '✅' : '❌'}\n📢 Forward: ${m.forward_channel || '❌'}\n💰 Daily Bonus: ₹${dailyBonus}\n📢 Channels: ${channels}`,
    { reply_markup: { inline_keyboard: [
      [{ text: '📱 UPI', callback_data: 'set_upi' }, { text: '🖼️ QR', callback_data: 'set_qr' }],
      [{ text: '📢 Forward', callback_data: 'set_fwd_ch' }, { text: '💰 Daily', callback_data: 'set_daily_bonus' }],
      [{ text: '📢 Manage Channels', callback_data: 'manage_channels' }],
      [{ text: m.force_result_mode ? '🟢 Force: ON' : '🔴 Force: OFF', callback_data: 'toggle_force_result' }],
      [{ text: '🎲 View Bets', callback_data: 'admin_view_webapp_bets' }],
      [{ text: '📊 Stats', callback_data: 'admin_stats' }, { text: '💾 Backup', callback_data: 'admin_backup' }],
      [{ text: '🔄 Update All Balances', callback_data: 'admin_update_all_balances' }],
      [{ text: '📩 DM', callback_data: 'admin_dm' }, { text: '💰 Edit Bal', callback_data: 'admin_balance_edit' }],
      [{ text: '🚫 Ban', callback_data: 'admin_ban_user' }, { text: '📢 Broadcast', callback_data: 'admin_broadcast' }]
    ] } });
}

// ══════════════════════════════════════════
//   STARTUP
// ══════════════════════════════════════════

(async () => {
  await connectDB();
  const forceFlag = await getSetting('force_result_mode');
  state.forceResultMode = !!forceFlag;

  if (IS_PRIMARY) {
    setInterval(settlementLoop, 15000);
    console.log(`✅ Settlement loop (15s) — ROLE=${ROLE}`);
    // ✅ हर 10 मिनट में चैनल लिंक चेक/रिफ्रेश करें (12 घंटे पुराने लिंक रिफ्रेश होंगे)
    await refreshChannelLinks();
    setInterval(refreshChannelLinks, 10 * 60 * 1000);
  }

  app.listen(PORT, () => {
    console.log(`✅ HTTP on ${PORT} — ROLE=${ROLE}`);
    console.log(`🌐 WEBAPP_URL: ${WEBAPP_URL || '(not set)'}`);
  });
  console.log(`✅ RTF Gaming running — ROLE=${ROLE}`);
})();
