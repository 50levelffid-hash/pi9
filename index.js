// ══════════════════════════════════════════
//   RTF Gaming Bot — Node.js + MongoDB + WebApp
//   Single service: Bot + Mini-App HTTP server
// ══════════════════════════════════════════
require('dotenv').config();
const crypto      = require('crypto');
const express     = require('express');
const TelegramBot = require('node-telegram-bot-api');
const {
  connectDB, getSetting, setSetting, getUser, getBalance, clearUserCache
} = require('./db');
const { User, Bet, Transaction, Settings } = require('./models');
const {
  state, ROUND_MODES, WIN_MULT,
  resultFor, isValidMode, currentRoundFor, endsAtFor
} = require('./game');

// ── Config ──
const TOKEN       = process.env.BOT_TOKEN;
const ADMIN_ID    = Number(process.env.ADMIN_ID);
const PORT        = process.env.PORT || 3000;
const WEBAPP_URL  = process.env.WEBAPP_URL || '';
const FORCE_CH    = (process.env.CHANNELS || '').split(',').map(s => s.trim()).filter(Boolean);

if (!TOKEN || !ADMIN_ID) {
  console.error('BOT_TOKEN aur ADMIN_ID env vars set karo');
  process.exit(1);
}

// ── Bot init ──
const bot = new TelegramBot(TOKEN, {
  polling: {
    interval: 300,
    autoStart: true,
    params: { timeout: 10, allowed_updates: ['message', 'callback_query'] }
  }
});

// ══════════════════════════════════════════
//   TELEGRAM AUTH VALIDATION (WebApp)
// ══════════════════════════════════════════
function validateInitData(initData) {
  if (!initData || typeof initData !== 'string') return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (hash !== expectedHash) return null;
    const userStr = params.get('user');
    if (!userStr) return null;
    return JSON.parse(userStr);
  } catch (e) {
    return null;
  }
}

// ══════════════════════════════════════════
//   EXPRESS SERVER (mini-app + keep-alive)
// ══════════════════════════════════════════
const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static('public'));

app.get('/', (_, res) => res.json({ status: 'ok', bot: 'RTF Gaming', modes: ROUND_MODES }));

app.get('/health', (_, res) => res.json({ status: 'ok' }));

// ── GET /api/state?mode=X&initData=... ──
// Returns user balance, current round, endsAt, history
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

    // Last 10 history
    const history = [];
    for (let r = round - 1; r > round - 11; r--) {
      history.push(resultFor(mode, r));
    }

    const forceResult = state.forceResultMode || (await getSetting('force_result_mode')) || false;

    res.json({
      uid,
      mode,
      round,
      period: String(round),
      endsAt,
      secondsLeft: Math.ceil((endsAt - Date.now()) / 1000),
      balance: {
        deposit: u.deposit || 0,
        bonus: u.bonus || 0,
        winning: u.winning || 0,
        total: await getBalance(u),
        referral: u.referral || 0
      },
      history,
      forceResultMode: !!forceResult
    });
  } catch (e) {
    console.error('[API /state]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── POST /api/bet ──
// Body: { initData, mode, round, choice, choice_type, amount }
// Deducts from User wallet (deposit → bonus → winning), creates Bet doc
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
    if (!['Big','Small','red','green','violet','0','1','2','3','4','5','6','7','8','9'].includes(choice)) {
      return res.status(400).json({ error: 'invalid_choice' });
    }
    if (!['bigsmall','colour','number'].includes(choice_type)) {
      return res.status(400).json({ error: 'invalid_choice_type' });
    }
    if (choice_type === 'bigsmall' && !['Big','Small'].includes(choice)) {
      return res.status(400).json({ error: 'choice_type_mismatch' });
    }
    if (choice_type === 'colour' && !['red','green','violet'].includes(choice)) {
      return res.status(400).json({ error: 'choice_type_mismatch' });
    }
    if (choice_type === 'number' && !/^[0-9]$/.test(choice)) {
      return res.status(400).json({ error: 'choice_type_mismatch' });
    }

    const currentRound = currentRoundFor(m);
    if (Number(round) !== currentRound) return res.status(400).json({ error: 'wrong_round', currentRound });

    const endsAt = endsAtFor(m, currentRound);
    const secondsLeft = Math.ceil((endsAt - Date.now()) / 1000);
    if (secondsLeft <= 5) return res.status(400).json({ error: 'too_late' });

    // Duplicate bet check — same uid+mode+round+choice
    const existing = await Bet.findOne({ uid, mode: m, round: currentRound, settled: false });
    if (existing) return res.status(400).json({ error: 'already_bet' });

    const u = await User.findOne({ uid });
    if (!u) return res.status(404).json({ error: 'user_not_found' });
    if (u.banned) return res.status(403).json({ error: 'banned' });

    const total = (u.deposit || 0) + (u.bonus || 0) + (u.winning || 0);
    if (total < amt) return res.status(400).json({ error: 'insufficient_balance', balance: total });

    // Deduct from deposit → bonus → winning
    let rem = amt;
    const stake_from = { deposit: 0, bonus: 0, winning: 0 };
    for (const key of ['deposit', 'bonus', 'winning']) {
      if (rem <= 0) break;
      const use = Math.min(u[key] || 0, rem);
      u[key] -= use;
      stake_from[key] = use;
      rem -= use;
    }
    await u.save();
    clearUserCache(uid);

    const bet = await Bet.create({
      uid, round: currentRound, mode: m,
      choice, choice_type, amount: amt, stake_from,
      result: 'pending', payout: 0, source: 'webapp', settled: false
    });

    res.json({
      ok: true,
      bet: { id: bet._id, round: currentRound, choice, amount: amt, mode: m },
      balance: {
        deposit: u.deposit, bonus: u.bonus, winning: u.winning,
        total: u.deposit + u.bonus + u.winning, referral: u.referral || 0
      }
    });
  } catch (e) {
    console.error('[API /bet]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── GET /api/result?mode=X&round=Y ──
// Returns result + settlement status for that round
// Auto-settles pending bets for that round when called (server-side authoritative)
app.get('/api/result', async (req, res) => {
  try {
    const mode = Number(req.query.mode);
    const round = Number(req.query.round);
    if (!isValidMode(mode)) return res.status(400).json({ error: 'invalid_mode' });
    if (!Number.isFinite(round)) return res.status(400).json({ error: 'invalid_round' });

    const endsAt = endsAtFor(mode, round);
    if (endsAt > Date.now()) return res.status(400).json({ error: 'round_not_finished' });

    // Determine result (force-mode aware)
    const result = await computeResultForRound(mode, round);
    res.json(result);
  } catch (e) {
    console.error('[API /result]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── GET /api/my-bets?initData=... ──
app.get('/api/my-bets', async (req, res) => {
  try {
    const user = validateInitData(req.query.initData || '');
    if (!user) return res.status(401).json({ error: 'invalid_auth' });
    const uid = String(user.id);
    const bets = await Bet.find({ uid }).sort({ created_at: -1 }).limit(30).lean();
    res.json({ bets });
  } catch (e) {
    console.error('[API /my-bets]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── POST /api/convert-ref ──
app.post('/api/convert-ref', async (req, res) => {
  try {
    const user = validateInitData(req.body?.initData || '');
    if (!user) return res.status(401).json({ error: 'invalid_auth' });
    const uid = String(user.id);
    const u = await User.findOne({ uid });
    if (!u || (u.referral || 0) <= 0) return res.json({ ok: false, reason: 'no_referral' });
    const amt = u.referral;
    u.winning += amt;
    u.referral = 0;
    await u.save();
    clearUserCache(uid);
    res.json({ ok: true, converted: amt, balance: { deposit: u.deposit, bonus: u.bonus, winning: u.winning, total: u.deposit + u.bonus + u.winning } });
  } catch (e) {
    console.error('[API /convert-ref]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ══════════════════════════════════════════
//   RESULT COMPUTATION + SETTLEMENT
// ══════════════════════════════════════════

// Determine result for a round — accounts for force-mode
// Force-mode ON: whichever side has MORE bet amount, OTHER side wins
// Force-mode OFF: auto-generated FNV result
async function computeResultForRound(mode, round) {
  const autoResult = resultFor(mode, round);

  const forceMode = state.forceResultMode || (await getSetting('force_result_mode')) || false;
  if (!forceMode) return autoResult;

  // Force mode: count bet totals per side
  const bets = await Bet.find({ mode, round, settled: false }).lean();
  if (!bets.length) return autoResult;

  let bigTotal = 0, smallTotal = 0, redTotal = 0, greenTotal = 0, violetTotal = 0;
  const numberTotals = {};
  for (const b of bets) {
    if (b.choice_type === 'bigsmall') {
      if (b.choice === 'Big') bigTotal += b.amount; else smallTotal += b.amount;
    } else if (b.choice_type === 'colour') {
      if (b.choice === 'red') redTotal += b.amount;
      else if (b.choice === 'green') greenTotal += b.amount;
      else if (b.choice === 'violet') violetTotal += b.amount;
    } else if (b.choice_type === 'number') {
      numberTotals[b.choice] = (numberTotals[b.choice] || 0) + b.amount;
    }
  }

  // Force result: flip based on bet imbalance
  // Big/Small: kam bet wali jeetegi
  let finalBigSmall = autoResult.bigSmall;
  if (bigTotal !== smallTotal) {
    finalBigSmall = bigTotal < smallTotal ? 'Big' : 'Small';
  }

  // Colour: pick colour with least bet (kam bet wala)
  // But we need consistency — colour determined by number in auto.
  // Force-mode → pick number that satisfies finalBigSmall + least colour bet
  // Simplify: use original number if it matches; else pick from lowest-bet side
  let finalNumber = autoResult.number;
  let finalColour = autoResult.colour;

  // If colour and bigSmall disagree on force-mode, adjust
  // Find a number with finalBigSmall that matches finalColour chosen
  const numberChoices = [];
  for (let n = 0; n <= 9; n++) {
    const bs = n >= 5 ? 'Big' : 'Small';
    const col = n === 0 || n === 5 ? 'violet' : (n % 2 === 0 ? 'red' : 'green');
    if (bs === finalBigSmall) numberChoices.push({ n, col });
  }

  // Pick colour with lowest bet among available colours in numberChoices
  if (numberChoices.length) {
    const colourBet = { red: redTotal, green: greenTotal, violet: violetTotal };
    let pick = numberChoices[0];
    let minBet = colourBet[pick.col] ?? Infinity;
    for (const nc of numberChoices) {
      const b = colourBet[nc.col] ?? Infinity;
      if (b < minBet) { minBet = b; pick = nc; }
    }
    finalNumber = pick.n;
    finalColour = pick.col;
  }

  return {
    mode, round, period: String(round),
    number: finalNumber,
    colour: finalColour,
    bigSmall: finalBigSmall
  };
}

// Settle all pending bets for a completed round
async function settleRound(mode, round, result) {
  const pending = await Bet.find({ mode, round, settled: false, result: 'pending' });
  if (!pending.length) return;

  for (const bet of pending) {
    let won = false;
    let mult = 1;
    if (bet.choice_type === 'bigsmall') {
      won = bet.choice === result.bigSmall;
      mult = WIN_MULT.bigsmall;
    } else if (bet.choice_type === 'colour') {
      won = bet.choice === result.colour;
      mult = bet.choice === 'violet' ? WIN_MULT.violet : WIN_MULT.colour;
    } else if (bet.choice_type === 'number') {
      won = String(bet.choice) === String(result.number);
      mult = WIN_MULT.number;
    }

    const totalReturn = won ? Math.floor(bet.amount * mult) : 0;

    bet.result = won ? 'win' : 'loss';
    bet.payout = totalReturn;
    bet.settled = true;
    await bet.save();

    if (won) {
      await User.updateOne({ uid: bet.uid }, { $inc: { winning: totalReturn } });
      clearUserCache(bet.uid);
      Transaction.create({
        uid: bet.uid, type: 'bet_win', amount: totalReturn,
        status: 'approved', admin_note: `mode=${mode} round=${round}`
      }).catch(() => {});
    } else {
      Transaction.create({
        uid: bet.uid, type: 'bet_loss', amount: bet.amount,
        status: 'approved', admin_note: `mode=${mode} round=${round}`
      }).catch(() => {});
    }
  }
}

// Settlement loop — every 10 seconds, check completed rounds that still have pending bets
async function settlementLoop() {
  if (state.settlementRunning) return;
  state.settlementRunning = true;
  try {
    for (const mode of ROUND_MODES) {
      const currentRound = currentRoundFor(mode);
      // Settle last 5 completed rounds (safety window)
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
//   TELEGRAM BOT — FORCE JOIN + MENU
// ══════════════════════════════════════════

async function getForceChannels() {
  let channels = await getSetting('force_channels');
  if (!channels || !Array.isArray(channels) || channels.length === 0) {
    if (FORCE_CH.length) {
      await setSetting('force_channels', FORCE_CH);
      return FORCE_CH;
    }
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
    } catch { missing.push(ch); }
  }
  return missing;
}

async function sendForceJoin(chatId, missing) {
  const buttons = missing.map((ch, i) => ([{
    text: `📢 Join Channel ${i + 1}`,
    url: `https://t.me/${ch.replace('@', '')}`
  }]));
  buttons.push([{ text: '✅ I Joined', callback_data: 'check_join' }]);
  await sendMsg(chatId,
    '╔═══〔 🔥 JOIN REQUIRED 〕═══╗\n🚀 Bot use karne ke liye sabhi channels join karo!\n\n👉 Neeche diye links se join karo\n✅ Join karne ke baad "I Joined" dabao\n╚══════════════════════╝',
    { reply_markup: { inline_keyboard: buttons } }
  );
}

// ══════════════════════════════════════════
//   HELPERS
// ══════════════════════════════════════════

function calcDepositBonus(amt) {
  if (amt >= 100) return Math.floor(amt / 100) * 5;
  return 0;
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
  return async (...args) => {
    try { await fn(...args); }
    catch (e) { console.error('Handler error:', e.message); }
  };
}

async function sendMsg(chatId, text, opts = {}) {
  try { return await bot.sendMessage(chatId, text, opts); }
  catch (e) { /* ignore */ }
}

function sendMsgFF(chatId, text, opts = {}) {
  bot.sendMessage(chatId, text, opts).catch(() => {});
}

const WELCOME_TEXT = (name, uid, username) => `✨━━━━━━━━━━━━━━━━━━━━━━━━━━━✨
🎭  RTF GAMING COLOUR PREDICTION
✨━━━━━━━━━━━━━━━━━━━━━━━━━━━✨

👋 Welcome ${name} 🎉

🆔 ID: ${uid}
👤 Name: ${name}
🏷️ Username: @${username || 'N/A'}

━━━━━━━━━━━━━━━━━━━━━━
💎 DEPOSIT BONUS
━━━━━━━━━━━━━━━━━━━━━━
💰 Min ₹10  (no bonus)
💰 ₹100 → 🎁 ₹5 Bonus
💰 ₹200 → 🎁 ₹10 Bonus
💰 ₹500 → 🎁 ₹25 Bonus

━━━━━━━━━━━━━━━━━━━━━━
⚠️ RULES
━━━━━━━━━━━━━━━━━━━━━━
🎮 Min Bet: ₹1
💸 Min Withdrawal: ₹50
🛡️ Play responsibly

👑 OWNER: @RTFGAMMING
📢 CHANNEL: @RTFGAMINGHACK0
✨ READY TO WIN BIG ✨`;

// ── User state map ──
const userState = new Map();
function getUS(uid) { if (!userState.has(uid)) userState.set(uid, {}); return userState.get(uid); }
function clearUS(uid) { userState.set(uid, {}); }

// ══════════════════════════════════════════
//   /START
// ══════════════════════════════════════════

bot.onText(/\/start(?:\s+(.+))?/, safe(async (msg, match) => {
  const uid  = String(msg.from.id);
  const from = msg.from;
  const ref  = match?.[1] || null;

  const missing = await checkChannels(msg.from.id);
  const isNew   = !(await User.findOne({ uid }));

  if (isNew && ref && ref !== uid) {
    const refUser = await User.findOne({ uid: ref });
    if (refUser) getUS(uid).pendingRef = ref;
  }

  if (missing.length) return await sendForceJoin(msg.chat.id, missing);

  await getUser(uid, from);

  if (isNew && getUS(uid).pendingRef) {
    await sendMsg(msg.chat.id, WELCOME_TEXT(from.first_name, from.id, from.username), { reply_markup: mainKb() });
    return await sendContactRequest(msg.chat.id);
  }

  await sendMsg(msg.chat.id, WELCOME_TEXT(from.first_name, from.id, from.username), { reply_markup: mainKb() });
}));

async function sendContactRequest(chatId) {
  await sendMsg(chatId,
    '📱 Referral confirm karne ke liye apna contact share karo:\n(Neeche wala button dabao)',
    { reply_markup: { keyboard: [[{ text: '📱 Share My Contact', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } }
  );
}

// ══════════════════════════════════════════
//   MENU HANDLERS
// ══════════════════════════════════════════

async function showBalance(chatId, uid) {
  const u = await User.findOne({ uid });
  if (!u) return sendMsg(chatId, '❌ /start karo pehle');
  const total = await getBalance(u);
  await sendMsg(chatId,
    `💰 BALANCE DETAILS\n━━━━━━━━━━━━━━━━━━\n🏦 Deposit (Play):     ₹${u.deposit}\n🎁 Bonus (Play):       ₹${u.bonus}\n💸 Winning (Withdraw): ₹${u.winning}\n👥 Referral:           ₹${u.referral}\n━━━━━━━━━━━━━━━━━━\n💰 TOTAL: ₹${total}`,
    { reply_markup: { inline_keyboard: [[{ text: '🔄 Convert Referral → Winning', callback_data: 'convert_ref' }]] } }
  );
}

async function startDeposit(chatId, uid) {
  getUS(uid).step = 'dep_amount';
  await sendMsg(chatId, '💰 Kitna deposit karna hai? (min ₹10)');
}

async function startWithdraw(chatId, uid) {
  getUS(uid).step = 'wd_amount';
  await sendMsg(chatId, '💸 Withdrawal amount enter karo (min ₹50):');
}

async function dailyBonus(chatId, uid, from) {
  const u = await getUser(uid, from);
  const today = new Date().toISOString().split('T')[0];
  if (u.last_bonus === today) return sendMsg(chatId, '❌ Aaj ka bonus le chuke ho. Kal aana! 😊');
  const bonusAmount = Number(await getSetting('daily_bonus')) || 3;
  u.bonus += bonusAmount;
  u.last_bonus = today;
  await u.save();
  clearUserCache(uid);
  await sendMsg(chatId, `🎁 ₹${bonusAmount} daily bonus add ho gaya!`);
}

async function showRefer(chatId, uid) {
  const u = await User.findOne({ uid });
  if (!u) return sendMsg(chatId, '❌ /start karo pehle');
  const botInfo = await bot.getMe();
  const link = `https://t.me/${botInfo.username}?start=${uid}`;
  await sendMsg(chatId,
    `👥 YOUR REFERRAL\n━━━━━━━━━━━━━━━━\n🔗 Your Link:\n${link}\n\n👥 Confirmed Referrals: ${u.referral_count}\n💰 Referral Balance: ₹${u.referral}\n\nℹ️ Jab naya user aapki link se aaye aur\ncontact share kare → aapko ₹1 milega!`,
    { reply_markup: { inline_keyboard: [[{ text: '🔄 Convert Referral → Winning', callback_data: 'convert_ref' }]] } }
  );
}

async function showLeaderboard(chatId) {
  const users = await User.aggregate([
    { $addFields: { totalBalance: { $add: ['$deposit', '$bonus', '$winning'] } } },
    { $sort: { totalBalance: -1 } },
    { $limit: 10 }
  ]);
  if (!users.length) return sendMsg(chatId, '📊 Abhi koi data nahi hai!');
  let text = '🏆 TOP 10 LEADERBOARD\n━━━━━━━━━━━━━━━━━━━━\n';
  const medals = ['🥇','🥈','🥉','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'];
  users.forEach((u, i) => {
    const total = (u.deposit || 0) + (u.bonus || 0) + (u.winning || 0);
    text += `${medals[i]} ${u.name || 'Unknown'}\n    💰 Total: ₹${total} | 💸 Winning: ₹${u.winning || 0}\n`;
  });
  text += '━━━━━━━━━━━━━━━━━━━━';
  await sendMsg(chatId, text);
}

// ══════════════════════════════════════════
//   MESSAGE ROUTER
// ══════════════════════════════════════════

bot.on('message', safe(async (msg) => {
  if (!msg.from) return;
  const uid    = String(msg.from.id);
  const chatId = msg.chat.id;
  const from   = msg.from;

  // Ban check
  if (String(from.id) !== String(ADMIN_ID)) {
    const checkUser = await User.findOne({ uid });
    if (checkUser && checkUser.banned) {
      return sendMsg(chatId, '🚫 Aapko is bot se ban kar diya gaya hai. Admin se contact karo.');
    }
  }

  // Contact share
  if (msg.contact) {
    if (String(msg.contact.user_id) !== uid)
      return sendMsg(chatId, '❌ Apna hi contact share karo', { reply_markup: mainKb() });
    const u = await User.findOne({ uid });
    if (!u) return;
    if (u.phone) return sendMsg(chatId, '✅ Already verified!', { reply_markup: mainKb() });
    u.phone = msg.contact.phone_number;
    await u.save();
    const us = getUS(uid);
    if (us.pendingRef) {
      const refUser = await User.findOne({ uid: us.pendingRef });
      if (refUser) {
        refUser.referral += 1;
        refUser.referral_count += 1;
        await refUser.save();
        clearUserCache(us.pendingRef);
        const referredByLabel = refUser.username ? `@${refUser.username}` : (refUser.name || refUser.uid);
        await User.findOneAndUpdate({ uid }, { referred_by: referredByLabel });
        await sendMsg(us.pendingRef,
          `🎉 REFERRAL CONFIRMED!\n━━━━━━━━━━━━━━━━\n👤 ${u.name} ne join kiya!\n💰 +₹1 Referral Balance add ho gaya!\n━━━━━━━━━━━━━━━━\n👥 Total Referrals: ${refUser.referral_count}\n💵 Total Referral Balance: ₹${refUser.referral}`
        );
      }
      delete us.pendingRef;
    }
    return sendMsg(chatId, `✅ Contact verified! Welcome ${from.first_name}!\nAb aap game khel sakte ho! 🎮`, { reply_markup: mainKb() });
  }

  // Admin: broadcast capture
  if (String(from.id) === String(ADMIN_ID) && getUS(uid).step === 'broadcast_wait') {
    const us = getUS(uid);
    const totalUsers = await User.countDocuments({ banned: { $ne: true } });
    if (totalUsers === 0) { clearUS(uid); return sendMsg(chatId, '❌ Koi active user nahi hai.'); }
    us.step = 'broadcast_confirm';
    us.broadcastFromChat = chatId;
    us.broadcastMsgId = msg.message_id;
    return sendMsg(chatId,
      `📢 Preview upar hai.\n👥 ${totalUsers} users ko jayega.\n\nConfirm karo:`,
      { reply_markup: { inline_keyboard: [
        [{ text: '✅ Sabko Bhejo', callback_data: 'broadcast_confirm_yes' }, { text: '❌ Cancel', callback_data: 'broadcast_confirm_no' }]
      ] } }
    );
  }

  if (!msg.text) return;
  const txt = msg.text.trim();

  // Admin: QR set
  if (msg.photo && String(from.id) === String(ADMIN_ID)) {
    const us = getUS(uid);
    if (us.step === 'set_qr') {
      const fileId = msg.photo[msg.photo.length - 1].file_id;
      await setSetting('qr_file_id', fileId);
      clearUS(uid);
      return sendMsg(chatId, '✅ QR Code saved!');
    }
  }

  // Menu buttons — force-join check
  const menuButtons = ['🎮 Play Game','💰 Balance','➕ Deposit','➖ Withdraw','👥 Refer','🎁 Daily Bonus','🏆 Leaderboard','❓ Help'];
  if (menuButtons.includes(txt) && String(from.id) !== String(ADMIN_ID)) {
    const missing = await checkChannels(from.id);
    if (missing.length) return await sendForceJoin(chatId, missing);
  }

  // ── PLAY GAME → WebApp ──
  if (txt === '🎮 Play Game') {
    if (!WEBAPP_URL) return sendMsg(chatId, '⚠️ WebApp URL configure nahi hai. Admin se contact karo.');
    return sendMsg(chatId,
      '🎮 RTF Colour Prediction\n\nNeeche button se mini-app kholo aur khelo:',
      {
        reply_markup: {
          inline_keyboard: [[
            { text: '🎨 Open Mini-App', web_app: { url: WEBAPP_URL } }
          ]]
        }
      }
    );
  }

  if (txt === '💰 Balance')        return showBalance(chatId, uid);
  if (txt === '➕ Deposit')        return startDeposit(chatId, uid);
  if (txt === '➖ Withdraw')       return startWithdraw(chatId, uid);
  if (txt === '👥 Refer')          return showRefer(chatId, uid);
  if (txt === '🎁 Daily Bonus')    return dailyBonus(chatId, uid, from);
  if (txt === '🏆 Leaderboard')    return showLeaderboard(chatId);
  if (txt === '❓ Help') {
    return sendMsg(chatId,
      `📖 HELP\n━━━━━━━━━━━━━━━━━━━━\n🎮 Play Game — Mini-app kholo\n💰 Balance — Apna balance dekho\n➕ Deposit — Fake coins add karo\n➖ Withdraw — Winning nikaalo (min ₹50)\n👥 Refer — Referral link\n🎁 Daily Bonus — ₹3 roz\n🏆 Leaderboard — Top players\n\n📞 Support: @RTFGAMMING`
    );
  }

  // ── State machine ──
  const us = getUS(uid);

  if (us.step === 'dep_amount') {
    const amt = parseInt(txt);
    if (isNaN(amt) || amt < 10) return sendMsg(chatId, '❌ Minimum ₹10 deposit karo');
    us.depAmount = amt;
    us.step = 'dep_screenshot';
    const bonus = calcDepositBonus(amt);
    const upi = await getSetting('upi_id') || process.env.DEFAULT_UPI_ID;
    const qr = await getSetting('qr_file_id');
    const msgText = `💳 PAYMENT DETAILS\n━━━━━━━━━━━━━━━━\n💵 Amount: ₹${amt}\n🎁 Bonus: ₹${bonus}\n━━━━━━━━━━━━━━━━\n📱 UPI ID:\n\`${upi}\`\n━━━━━━━━━━━━━━━━\n📸 Pay karke screenshot bhejo`;
    if (qr) await bot.sendPhoto(chatId, qr, { caption: msgText, parse_mode: 'Markdown' });
    else await sendMsg(chatId, msgText, { parse_mode: 'Markdown' });
    return;
  }

  if (us.step === 'wd_amount') {
    const amt = parseInt(txt);
    if (isNaN(amt) || amt < 50) return sendMsg(chatId, '❌ Min ₹50 withdraw karo');
    const u = await User.findOne({ uid });
    if (!u || u.winning < amt) return sendMsg(chatId, `❌ Winning balance kam hai: ₹${u?.winning || 0}`);
    us.wdAmount = amt;
    us.step = 'wd_upi';
    return sendMsg(chatId, '📱 Apna UPI ID bhejo:');
  }

  if (us.step === 'wd_upi') {
    const upiAddr = txt;
    const amt = us.wdAmount;
    const u = await User.findOne({ uid });
    if (!u || u.winning < amt) return sendMsg(chatId, '❌ Balance nahi hai');
    u.winning -= amt;
    await u.save();
    clearUserCache(uid);
    const txn = await Transaction.create({ uid, type: 'withdrawal', amount: amt, upi_id: upiAddr, status: 'pending' });
    const forwardCh = await getSetting('forward_channel');
    const adminKb = { inline_keyboard: [[
      { text: '✅ Pay', callback_data: `w_ok_${uid}_${amt}_${txn._id}` },
      { text: '❌ Reject', callback_data: `w_no_${uid}_${amt}_${txn._id}` },
      { text: '👤 Profile', callback_data: `profile_${uid}` }
    ]] };
    const wdText = `💸 WITHDRAWAL REQUEST\n━━━━━━━━━━━━━━━━\n👤 ${u.name}  |  @${u.username || 'N/A'}\n🆔 ID: ${uid}\n💵 Amount: ₹${amt}\n📱 UPI: ${upiAddr}`;
    await sendMsg(ADMIN_ID, wdText, { reply_markup: adminKb });
    if (forwardCh) await sendMsg(forwardCh, wdText + '\n\n⚠️ Approval sirf admin de sakta hai.');
    clearUS(uid);
    return sendMsg(chatId, '⏳ Withdrawal request bhej di! Admin process karega.');
  }

  // Admin states
  if (us.step === 'set_upi' && String(from.id) === String(ADMIN_ID)) {
    await setSetting('upi_id', txt);
    clearUS(uid);
    return sendMsg(chatId, `✅ UPI updated: ${txt}`);
  }
  if (us.step === 'set_fwd_ch' && String(from.id) === String(ADMIN_ID)) {
    await setSetting('forward_channel', txt);
    clearUS(uid);
    return sendMsg(chatId, `✅ Forward channel: ${txt}`);
  }
  if (us.step === 'set_daily_bonus' && String(from.id) === String(ADMIN_ID)) {
    const amt = parseFloat(txt);
    if (isNaN(amt) || amt < 0) return sendMsg(chatId, '❌ Valid amount enter karo.');
    await setSetting('daily_bonus', amt);
    clearUS(uid);
    return sendMsg(chatId, `✅ Daily bonus: ₹${amt}`);
  }
  if (us.step === 'add_channel' && String(from.id) === String(ADMIN_ID)) {
    let ch = txt.trim();
    if (!ch.startsWith('@') && !ch.startsWith('-')) ch = '@' + ch;
    const current = (await getSetting('force_channels')) || [];
    if (current.includes(ch)) return sendMsg(chatId, `❌ ${ch} already in list.`);
    current.push(ch);
    await setSetting('force_channels', current);
    clearUS(uid);
    return sendMsg(chatId, `✅ Channel ${ch} added.`);
  }
  if (us.step === 'dm_uid' && String(from.id) === String(ADMIN_ID)) {
    let tUid = txt.trim();
    if (tUid.startsWith('@')) {
      const found = await User.findOne({ username: tUid.slice(1) });
      if (!found) return sendMsg(chatId, '❌ Username nahi mila.');
      tUid = found.uid;
    }
    const found = await User.findOne({ uid: tUid });
    if (!found) return sendMsg(chatId, '❌ User not found.');
    us.step = 'dm_msg';
    us.dmTargetUid = tUid;
    return sendMsg(chatId, `✅ User: ${found.name} (${tUid})\n\n📝 Ab message type karo:`);
  }
  if (us.step === 'dm_msg' && String(from.id) === String(ADMIN_ID)) {
    const tUid = us.dmTargetUid;
    const ok = await sendMsg(tUid, `📩 Admin ka message:\n\n${txt}`);
    clearUS(uid);
    return sendMsg(chatId, ok ? `✅ Bhej diya!` : `❌ Failed.`);
  }
  if (us.step === 'bal_uid' && String(from.id) === String(ADMIN_ID)) {
    let tUid = txt.trim();
    if (tUid.startsWith('@')) {
      const found = await User.findOne({ username: tUid.slice(1) });
      if (!found) return sendMsg(chatId, '❌ Username nahi mila.');
      tUid = found.uid;
    }
    const found = await User.findOne({ uid: tUid });
    if (!found) return sendMsg(chatId, '❌ User not found.');
    us.step = 'bal_action';
    us.balTargetUid = tUid;
    const total = await getBalance(found);
    return sendMsg(chatId,
      `👤 ${found.name} (${tUid})\n🏦 Deposit: ₹${found.deposit} | 🎁 Bonus: ₹${found.bonus} | 💸 Winning: ₹${found.winning}\n💰 Total: ₹${total}\n\n📝 Format: <wallet> <+/-amount>\nExample: winning +500 | deposit -200`
    );
  }
  if (us.step === 'bal_action' && String(from.id) === String(ADMIN_ID)) {
    const parts = txt.trim().split(/\s+/);
    if (parts.length !== 2) return sendMsg(chatId, '❌ Format: winning +500');
    const wallet = parts[0].toLowerCase();
    if (!['deposit','bonus','winning'].includes(wallet)) return sendMsg(chatId, '❌ Wallet: deposit / bonus / winning');
    const change = parseFloat(parts[1]);
    if (isNaN(change)) return sendMsg(chatId, '❌ Amount invalid.');
    const tUid = us.balTargetUid;
    const u = await User.findOne({ uid: tUid });
    if (!u) return sendMsg(chatId, '❌ User not found.');
    const before = u[wallet];
    u[wallet] = Math.max(0, u[wallet] + change);
    await u.save();
    clearUserCache(tUid);
    clearUS(uid);
    const sign = change >= 0 ? '+' : '';
    await sendMsg(tUid, `💰 Admin ne balance update kiya:\n${wallet}: ₹${before} → ₹${u[wallet]}`);
    return sendMsg(chatId, `✅ Done!\n${tUid} ka ${wallet}: ₹${before} → ₹${u[wallet]} (${sign}${change})`);
  }
  if (us.step === 'ban_uid' && String(from.id) === String(ADMIN_ID)) {
    let tUid = txt.trim();
    if (tUid.startsWith('@')) {
      const found = await User.findOne({ username: tUid.slice(1) });
      if (!found) return sendMsg(chatId, '❌ Username nahi mila.');
      tUid = found.uid;
    }
    const u = await User.findOne({ uid: tUid });
    if (!u) return sendMsg(chatId, '❌ User not found.');
    u.banned = true;
    await u.save();
    clearUserCache(tUid);
    clearUS(uid);
    await sendMsg(tUid, '🚫 Aapko ban kar diya gaya hai.');
    return sendMsg(chatId, `✅ Ban ho gaya!\n👤 ${u.name} (${tUid})`);
  }
}));

// ── Photo handler for deposit screenshot ──
bot.on('photo', safe(async (msg) => {
  const uid = String(msg.from.id);
  const chatId = msg.chat.id;
  const us = getUS(uid);

  if (String(msg.from.id) === String(ADMIN_ID) && us.step === 'set_qr') {
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    await setSetting('qr_file_id', fileId);
    clearUS(uid);
    return sendMsg(chatId, '✅ QR Code saved!');
  }

  if (us.step === 'dep_screenshot') {
    const amt = us.depAmount;
    const bonus = calcDepositBonus(amt);
    const u = await User.findOne({ uid });
    if (!u || !amt) return sendMsg(chatId, '❌ Amount missing, restart karo');
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    const txn = await Transaction.create({ uid, type: 'deposit', amount: amt, screenshot_file_id: fileId, status: 'pending' });
    await bot.forwardMessage(ADMIN_ID, chatId, msg.message_id);
    const adminKb = { inline_keyboard: [[
      { text: '✅ Approve', callback_data: `d_ok_${uid}_${amt}_${txn._id}` },
      { text: '❌ Reject', callback_data: `d_no_${uid}_${txn._id}` },
      { text: '👤 Profile', callback_data: `profile_${uid}` }
    ]] };
    const depText = `💰 DEPOSIT REQUEST\n━━━━━━━━━━━━━━━━\n👤 ${u.name}  |  @${u.username || 'N/A'}\n🆔 ID: ${uid}\n💵 Amount: ₹${amt}\n🎁 Bonus: ₹${bonus}`;
    await sendMsg(ADMIN_ID, depText, { reply_markup: adminKb });
    const forwardCh = await getSetting('forward_channel');
    if (forwardCh) {
      await bot.forwardMessage(forwardCh, chatId, msg.message_id);
      await sendMsg(forwardCh, depText + '\n\n⚠️ Approval sirf admin de sakta hai.');
    }
    clearUS(uid);
    return sendMsg(chatId, '⏳ Screenshot bhej diya! Admin approve karega.');
  }
}));

// ══════════════════════════════════════════
//   CALLBACK QUERY HANDLER
// ══════════════════════════════════════════

bot.on('callback_query', safe(async (q) => {
  const uid = String(q.from.id);
  const chatId = q.message.chat.id;
  const msgId = q.message.message_id;
  const cb = q.data;

  // Check join
  if (cb === 'check_join') {
    const missing = await checkChannels(q.from.id);
    if (missing.length) return bot.answerCallbackQuery(q.id, { text: '❌ Pehle sabhi channels join karo!', show_alert: true });
    await bot.answerCallbackQuery(q.id);
    const u = await getUser(uid, q.from);
    const us = getUS(uid);
    if (us.pendingRef) return sendContactRequest(chatId);
    await sendMsg(chatId, WELCOME_TEXT(q.from.first_name, q.from.id, q.from.username), { reply_markup: mainKb() });
    return;
  }

  // Force-join check for non-admin
  if (q.from.id !== ADMIN_ID) {
    const missing = await checkChannels(q.from.id);
    if (missing.length) {
      await bot.answerCallbackQuery(q.id, { text: '❌ Pehle channels join karo!', show_alert: true });
      await sendForceJoin(chatId, missing);
      return;
    }
  }

  // Convert referral
  if (cb === 'convert_ref') {
    await bot.answerCallbackQuery(q.id);
    const u = await User.findOne({ uid });
    if (!u || u.referral <= 0) return bot.answerCallbackQuery(q.id, { text: '❌ Referral balance nahi', show_alert: true });
    const refAmt = u.referral;
    u.winning += refAmt;
    u.referral = 0;
    await u.save();
    clearUserCache(uid);
    return bot.editMessageText(`✅ ₹${refAmt} referral → Winning me convert ho gaya!`, { chat_id: chatId, message_id: msgId });
  }

  // Profile
  if (cb.startsWith('profile_')) {
    await bot.answerCallbackQuery(q.id);
    const tUid = cb.slice(8);
    const u = await User.findOne({ uid: tUid });
    if (!u) return sendMsg(chatId, '❌ User not found');
    const total = await getBalance(u);
    return sendMsg(chatId,
      `👤 USER PROFILE\n━━━━━━━━━━━━━━━━\n🆔 ID: ${tUid}\n👤 ${u.name}\n🏷️ @${u.username || 'N/A'}\n📱 ${u.phone || 'Not verified'}\n👥 Referred By: ${u.referred_by || 'Direct'}\n━━━━━━━━━━━━━━━━\n🏦 Deposit: ₹${u.deposit}\n🎁 Bonus:   ₹${u.bonus}\n💸 Winning: ₹${u.winning}\n👥 Referral: ₹${u.referral}\n💰 Total:   ₹${total}\n━━━━━━━━━━━━━━━━\n📅 Last Bonus: ${u.last_bonus || 'Never'}\n👥 Referrals Made: ${u.referral_count}`
    );
  }

  // Deposit approve
  if (cb.startsWith('d_ok_')) {
    if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin nahi ho', show_alert: true });
    await bot.answerCallbackQuery(q.id);
    const parts = cb.split('_');
    const tUid = parts[2], amt = parseInt(parts[3]), txnId = parts[4];
    const bonus = calcDepositBonus(amt);
    const u = await User.findOne({ uid: tUid });
    if (!u) return sendMsg(chatId, '❌ User not found');
    u.deposit += amt;
    u.bonus += bonus;
    await u.save();
    clearUserCache(tUid);
    if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'approved' });
    await sendMsg(tUid, `✅ DEPOSIT APPROVED!\n💵 ₹${amt}\n🎁 Bonus: ₹${bonus}\n💰 Total Added: ₹${amt + bonus}`);
    return bot.editMessageText(`✅ Deposit ₹${amt} approved for ${tUid}`, { chat_id: chatId, message_id: msgId });
  }

  // Deposit reject
  if (cb.startsWith('d_no_')) {
    if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin nahi ho', show_alert: true });
    await bot.answerCallbackQuery(q.id);
    const parts = cb.split('_');
    const tUid = parts[2], txnId = parts[3];
    if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'rejected' });
    await sendMsg(tUid, '❌ Deposit reject. @RTFGAMMING se contact karo.');
    return bot.editMessageText('❌ Deposit rejected', { chat_id: chatId, message_id: msgId });
  }

  // Withdraw approve
  if (cb.startsWith('w_ok_')) {
    if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin nahi ho', show_alert: true });
    await bot.answerCallbackQuery(q.id);
    const parts = cb.split('_');
    const tUid = parts[2], amt = parseInt(parts[3]), txnId = parts[4];
    if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'approved' });
    await sendMsg(tUid, `✅ Withdrawal ₹${amt} complete! UPI check karo.`);
    return bot.editMessageText(`✅ Withdrawal ₹${amt} paid to ${tUid}`, { chat_id: chatId, message_id: msgId });
  }

  // Withdraw reject
  if (cb.startsWith('w_no_')) {
    if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin nahi ho', show_alert: true });
    await bot.answerCallbackQuery(q.id);
    const parts = cb.split('_');
    const tUid = parts[2], amt = parseInt(parts[3]), txnId = parts[4];
    const u = await User.findOne({ uid: tUid });
    if (u) { u.winning += amt; await u.save(); clearUserCache(tUid); }
    if (txnId) await Transaction.findByIdAndUpdate(txnId, { status: 'rejected' });
    await sendMsg(tUid, `❌ Withdrawal reject. ₹${amt} wapas add ho gaya.`);
    return bot.editMessageText('❌ Withdrawal rejected, amount refunded', { chat_id: chatId, message_id: msgId });
  }

  // ── Admin panel callbacks ──
  if (q.from.id !== ADMIN_ID) return bot.answerCallbackQuery(q.id, { text: '❌ Admin nahi ho', show_alert: true });
  await bot.answerCallbackQuery(q.id);

  if (cb === 'set_upi') { getUS(uid).step = 'set_upi'; return sendMsg(chatId, '📱 Naya UPI ID bhejo:'); }
  if (cb === 'set_qr') { getUS(uid).step = 'set_qr'; return sendMsg(chatId, '🖼️ QR Code image bhejo:'); }
  if (cb === 'set_fwd_ch') { getUS(uid).step = 'set_fwd_ch'; return sendMsg(chatId, '📢 Forward channel ID ya @username bhejo:'); }
  if (cb === 'set_daily_bonus') { getUS(uid).step = 'set_daily_bonus'; return sendMsg(chatId, '💰 Daily bonus amount enter karo (e.g. 5):'); }

  if (cb === 'manage_channels') {
    const channels = await getForceChannels();
    let text = '📢 FORCE-JOIN CHANNELS:\n';
    if (channels.length === 0) text += '(None)\n';
    else channels.forEach((ch, i) => { text += `${i+1}. ${ch}\n`; });
    const buttons = [];
    if (channels.length > 0) {
      channels.forEach((ch, i) => {
        buttons.push([{ text: `❌ Remove ${ch}`, callback_data: `remove_ch_${i}` }]);
      });
    }
    buttons.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
    buttons.push([{ text: '🔙 Back', callback_data: 'admin_back' }]);
    return sendMsg(chatId, text, { reply_markup: { inline_keyboard: buttons } });
  }
  if (cb.startsWith('remove_ch_')) {
    const idx = parseInt(cb.split('_')[2]);
    const channels = await getForceChannels();
    if (idx < 0 || idx >= channels.length) return sendMsg(chatId, '❌ Invalid.');
    const removed = channels.splice(idx, 1);
    await setSetting('force_channels', channels);
    return sendMsg(chatId, `✅ Removed ${removed[0]}`);
  }
  if (cb === 'add_channel') { getUS(uid).step = 'add_channel'; return sendMsg(chatId, '📢 Channel @username bhejo:'); }
  if (cb === 'admin_back') return showAdminPanel(chatId);

  if (cb === 'admin_dm') { getUS(uid).step = 'dm_uid'; return sendMsg(chatId, '📩 Kis user ko message?\n\nUID ya @username bhejo:'); }
  if (cb === 'admin_balance_edit') { getUS(uid).step = 'bal_uid'; return sendMsg(chatId, '💰 Kiska balance edit?\n\nUID ya @username bhejo:'); }
  if (cb === 'admin_ban_user') { getUS(uid).step = 'ban_uid'; return sendMsg(chatId, '🚫 Kise ban?\n\nUID ya @username bhejo:'); }

  if (cb === 'admin_broadcast') {
    getUS(uid).step = 'broadcast_wait';
    return sendMsg(chatId,
      '📢 BROADCAST\n━━━━━━━━━━━━━━━━\nJo bhi bhejoge — text, photo, video, GIF, sticker — sabhi users ko forward ho jayega.\n\nCancel: /admin'
    );
  }
  if (cb === 'broadcast_confirm_yes') {
    const srcChatId = getUS(uid).broadcastFromChat;
    const srcMsgId  = getUS(uid).broadcastMsgId;
    clearUS(uid);
    if (!srcMsgId) return sendMsg(chatId, '❌ Broadcast expired.');
    const targets = await User.find({ banned: { $ne: true } }, 'uid').lean();
    if (targets.length === 0) return sendMsg(chatId, '❌ Koi active user nahi.');
    return runBroadcast(chatId, srcChatId, srcMsgId, targets);
  }
  if (cb === 'broadcast_confirm_no') { clearUS(uid); return sendMsg(chatId, '❌ Cancelled.'); }

  // ── Force result toggle ──
  if (cb === 'toggle_force_result') {
    const current = state.forceResultMode || (await getSetting('force_result_mode')) || false;
    const next = !current;
    state.forceResultMode = next;
    await setSetting('force_result_mode', next);
    const status = next ? '🟢 ON (Kam-bet wali side jeetegi)' : '🔴 OFF (Auto-generated result)';
    return sendMsg(chatId, `🎯 Force Result Mode: ${status}`);
  }

  // ── Admin: view mini-app current round bets ──
  if (cb === 'admin_view_webapp_bets') {
    return showWebappBets(chatId);
  }

  if (cb === 'admin_stats') {
    const totalUsers = await User.countDocuments();
    const bannedCount = await User.countDocuments({ banned: true });
    const agg = await User.aggregate([{ $group: { _id: null, dep: { $sum: '$deposit' }, win: { $sum: '$winning' }, bon: { $sum: '$bonus' } } }]);
    const totals = agg[0] || { dep: 0, win: 0, bon: 0 };
    const totalBets = await Bet.countDocuments();
    const todayStart = new Date(Date.now() - 24 * 3600 * 1000);
    const todayBets = await Bet.countDocuments({ created_at: { $gte: todayStart } });
    return sendMsg(chatId,
      `📊 FULL STATS\n━━━━━━━━━━━━━━━━\n👥 Total Users: ${totalUsers}\n🚫 Banned: ${bannedCount}\n🏦 Total Deposits: ₹${totals.dep}\n💸 Total Winnings: ₹${totals.win}\n🎁 Total Bonus: ₹${totals.bon}\n━━━━━━━━━━━━━━━━\n🎲 Total Bets: ${totalBets}\n📅 Today's Bets: ${todayBets}`
    );
  }
  if (cb === 'admin_backup') {
    const users = await User.find({}, '-__v').lean();
    const buf = Buffer.from(JSON.stringify(users, null, 2));
    await bot.sendDocument(ADMIN_ID, buf, {}, { filename: `rtf_backup_${Date.now()}.json`, contentType: 'application/json' });
    return sendMsg(chatId, '✅ Backup bhej diya!');
  }
}));

// ══════════════════════════════════════════
//   ADMIN: VIEW WEBAPP CURRENT ROUND BETS
// ══════════════════════════════════════════

async function showWebappBets(chatId) {
  let text = '🎮 MINI-APP CURRENT ROUND BETS\n━━━━━━━━━━━━━━━━━━━━\n\n';
  let anyData = false;
  for (const mode of ROUND_MODES) {
    const round = currentRoundFor(mode);
    const bets = await Bet.find({ mode, round, settled: false }).lean();
    if (!bets.length) continue;
    anyData = true;
    let bigT = 0, smallT = 0, redT = 0, greenT = 0, violetT = 0;
    const numberT = {};
    for (const b of bets) {
      if (b.choice_type === 'bigsmall') {
        if (b.choice === 'Big') bigT += b.amount; else smallT += b.amount;
      } else if (b.choice_type === 'colour') {
        if (b.choice === 'red') redT += b.amount;
        else if (b.choice === 'green') greenT += b.amount;
        else if (b.choice === 'violet') violetT += b.amount;
      } else if (b.choice_type === 'number') {
        numberT[b.choice] = (numberT[b.choice] || 0) + b.amount;
      }
    }
    text += `📅 Mode: ${mode}s | Round: ${round}\n`;
    text += `Total Bets: ${bets.length}\n`;
    text += `🔵 Big: ₹${bigT} | 🔴 Small: ₹${smallT}\n`;
    text += `🟥 Red: ₹${redT} | 🟩 Green: ₹${greenT} | 🟣 Violet: ₹${violetT}\n`;
    if (Object.keys(numberT).length) {
      text += `Numbers: ${Object.entries(numberT).map(([k,v]) => `${k}→₹${v}`).join(', ')}\n`;
    }
    text += '\n';
  }
  if (!anyData) text += '<i>Koi active bet nahi hai abhi.</i>';
  await sendMsg(chatId, text);
}

// ══════════════════════════════════════════
//   ADMIN: BROADCAST
// ══════════════════════════════════════════

async function runBroadcast(adminChatId, srcChatId, srcMsgId, users) {
  await sendMsg(adminChatId, `🚀 Broadcast shuru... (${users.length} users)`);
  let sent = 0, failed = 0, blocked = 0;
  const BATCH_SIZE = 25;
  for (let i = 0; i < users.length; i += BATCH_SIZE) {
    const batch = users.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map(async (u) => {
      try {
        await bot.copyMessage(u.uid, srcChatId, srcMsgId);
        sent++;
      } catch (e) {
        const desc = e.response?.body?.description || e.message || '';
        if (/blocked|deactivated|not found|chat not found|kicked/i.test(desc)) blocked++;
        else failed++;
      }
    }));
    if (i + BATCH_SIZE < users.length) await new Promise(r => setTimeout(r, 1000));
  }
  await sendMsg(adminChatId,
    `✅ BROADCAST COMPLETE\n━━━━━━━━━━━━━━━━\n📤 Sent: ${sent}\n🚫 Blocked: ${blocked}\n❌ Failed: ${failed}\n👥 Total: ${users.length}`
  );
}

// ══════════════════════════════════════════
//   ADMIN PANEL
// ══════════════════════════════════════════

async function showAdminPanel(chatId) {
  const s = await Settings.find({}).lean();
  const settingsMap = Object.fromEntries(s.map(x => [x.key, x.value]));
  const dailyBonus = settingsMap.daily_bonus || 3;
  const channels = (await getForceChannels()).join(', ') || '(None)';
  const forceMode = state.forceResultMode ? '🟢 ON (Kam bet jeetegi)' : '🔴 OFF (Auto result)';

  const totalBets = await Bet.countDocuments({ settled: false });
  const totalUsers = await User.countDocuments();

  await sendMsg(chatId,
    `⚙️ ADMIN PANEL\n━━━━━━━━━━━━━━━━\n👥 Users: ${totalUsers}\n🎲 Pending Bets: ${totalBets}\n🃏 Force Result: ${forceMode}\n━━━━━━━━━━━━━━━━\n📱 UPI: ${settingsMap.upi_id || process.env.DEFAULT_UPI_ID}\n🖼️ QR: ${settingsMap.qr_file_id ? '✅' : '❌'}\n📢 Forward Ch: ${settingsMap.forward_channel || '❌'}\n💰 Daily Bonus: ₹${dailyBonus}\n📢 Force Channels: ${channels}\n━━━━━━━━━━━━━━━━`,
    { reply_markup: { inline_keyboard: [
      [{ text: '📱 UPI', callback_data: 'set_upi' }, { text: '🖼️ QR', callback_data: 'set_qr' }],
      [{ text: '📢 Forward Ch', callback_data: 'set_fwd_ch' }, { text: '💰 Daily Bonus', callback_data: 'set_daily_bonus' }],
      [{ text: '📢 Manage Channels', callback_data: 'manage_channels' }],
      [{ text: state.forceResultMode ? '🟢 Force Result: ON' : '🔴 Force Result: OFF', callback_data: 'toggle_force_result' }],
      [{ text: '🎲 View Mini-App Bets', callback_data: 'admin_view_webapp_bets' }],
      [{ text: '📊 Stats', callback_data: 'admin_stats' }, { text: '💾 Backup DB', callback_data: 'admin_backup' }],
      [{ text: '📩 DM User', callback_data: 'admin_dm' }, { text: '💰 Edit Balance', callback_data: 'admin_balance_edit' }],
      [{ text: '🚫 Ban User', callback_data: 'admin_ban_user' }, { text: '📢 Broadcast', callback_data: 'admin_broadcast' }]
    ] } }
  );
}

// ══════════════════════════════════════════
//   ADMIN COMMANDS
// ══════════════════════════════════════════

bot.onText(/\/admin/, safe(async (msg) => {
  if (msg.from.id !== ADMIN_ID) return sendMsg(msg.chat.id, '❌ Admin nahi ho');
  await showAdminPanel(msg.chat.id);
}));

bot.onText(/\/ban (.+)/, safe(async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return sendMsg(msg.chat.id, '❌ Admin nahi ho');
  let tUid = match[1].trim();
  if (tUid.startsWith('@')) {
    const found = await User.findOne({ username: tUid.slice(1) });
    if (!found) return sendMsg(msg.chat.id, '❌ Username nahi mila');
    tUid = found.uid;
  }
  const u = await User.findOne({ uid: tUid });
  if (!u) return sendMsg(msg.chat.id, '❌ User not found');
  u.banned = true;
  await u.save();
  clearUserCache(tUid);
  await sendMsg(tUid, '🚫 Aapko ban kar diya gaya hai.');
  sendMsg(msg.chat.id, `✅ Ban: ${u.name} (${tUid})`);
}));

bot.onText(/\/unban (.+)/, safe(async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return sendMsg(msg.chat.id, '❌ Admin nahi ho');
  let tUid = match[1].trim();
  if (tUid.startsWith('@')) {
    const found = await User.findOne({ username: tUid.slice(1) });
    if (!found) return sendMsg(msg.chat.id, '❌ Username nahi mila');
    tUid = found.uid;
  }
  const u = await User.findOne({ uid: tUid });
  if (!u) return sendMsg(msg.chat.id, '❌ User not found');
  u.banned = false;
  await u.save();
  clearUserCache(tUid);
  await sendMsg(tUid, '✅ Ban hata diya gaya. Ab use kar sakte ho.');
  sendMsg(msg.chat.id, `✅ Unban: ${u.name} (${tUid})`);
}));

bot.onText(/\/all (.+)/, safe(async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  const text = match[1];
  const users = await User.find({}, 'uid');
  let sent = 0, failed = 0;
  for (const u of users) {
    const ok = await sendMsg(u.uid, text);
    ok ? sent++ : failed++;
    await new Promise(r => setTimeout(r, 50));
  }
  sendMsg(msg.chat.id, `📢 Done\n✅ Sent: ${sent}\n❌ Failed: ${failed}`);
}));

bot.onText(/\/send (.+)/, safe(async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  const parts = match[1].split(' ');
  const target = parts[0];
  const text = parts.slice(1).join(' ');
  let tUid = target;
  if (target.startsWith('@')) {
    const u = await User.findOne({ username: target.slice(1) });
    if (!u) return sendMsg(msg.chat.id, '❌ Username not found');
    tUid = u.uid;
  }
  const ok = await sendMsg(tUid, text);
  sendMsg(msg.chat.id, ok ? '✅ Sent' : '❌ Failed');
}));

bot.onText(/\/add (.+)/, safe(async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  const [uid, amtStr, wallet] = match[1].split(' ');
  const amt = parseInt(amtStr);
  if (!['deposit','bonus','winning'].includes(wallet)) return sendMsg(msg.chat.id, '❌ /add <uid> <amount> <deposit|bonus|winning>');
  const u = await User.findOne({ uid });
  if (!u) return sendMsg(msg.chat.id, '❌ User not found');
  u[wallet] += amt;
  await u.save();
  clearUserCache(uid);
  await sendMsg(uid, `💰 Admin ne ₹${amt} ${wallet} me add kiya!`);
  sendMsg(msg.chat.id, `✅ ₹${amt} added to ${uid} ${wallet}`);
}));

bot.onText(/\/daily/, safe(async (msg) => {
  const uid = String(msg.from.id);
  await dailyBonus(msg.chat.id, uid, msg.from);
}));

// ══════════════════════════════════════════
//   STARTUP
// ══════════════════════════════════════════

(async () => {
  await connectDB();

  // Load force-result flag from DB into memory
  const forceFlag = await getSetting('force_result_mode');
  state.forceResultMode = !!forceFlag;

  // Start settlement loop (runs every 10 seconds)
  setInterval(settlementLoop, 10000);
  console.log('✅ Settlement loop started (every 10s)');

  // Start Express server
  app.listen(PORT, () => {
    console.log(`✅ HTTP server on port ${PORT}`);
    console.log(`🌐 Mini-App URL: ${WEBAPP_URL || '(not configured)'}`);
  });

  console.log('✅ RTF Gaming Bot + Mini-App running...');
  console.log(`🎯 Force Result Mode: ${state.forceResultMode ? 'ON' : 'OFF'}`);
})();