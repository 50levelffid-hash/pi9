// ══════════════════════════════════════════
//   RTF Gaming — Game Engine
//   Normal: 100-list | Force: कम bet वाली side
//   Tax: 4% | Win: 1.92x (violet 4.32x, num 8.64x)
// ══════════════════════════════════════════
const { resultFromList } = require('./results_list');

const ROUND_MODES = [30, 60, 180, 300];

// Win multipliers (tax-adjusted, BDG style)
const WIN_MULT = {
  bigsmall: 1.92,
  colour: 1.92,
  violet: 4.32,
  number: 8.64
};

const TAX_RATE = 0.04; // 4%

// Shared state (per process)
const state = {
  forceResultMode: false,
  settlementRunning: false
};

// Auto result (force mode OFF -> list; ON -> FNV fallback)
function resultFor(mode, round, forceMode = false) {
  if (!forceMode) {
    const r = resultFromList(round);
    return {
      mode, round, period: String(round),
      number: r.number,
      colour: r.colour,
      bigSmall: r.bigSmall
    };
  }
  // FNV fallback (force mode में settlement override करेगा)
  let h = 2166136261;
  const s = 'rtf-colour-' + mode + '-' + round;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  const num = Math.abs(h) % 10;
  const colour = (num === 0 || num === 5) ? 'violet' : (num % 2 === 0 ? 'red' : 'green');
  const bigSmall = num >= 5 ? 'Big' : 'Small';
  return { mode, round, period: String(round), number: num, colour, bigSmall };
}

function isValidMode(m) { return ROUND_MODES.includes(Number(m)); }
function currentRoundFor(mode) { return Math.floor(Date.now() / (Number(mode) * 1000)); }
function endsAtFor(mode, round) { return (round + 1) * Number(mode) * 1000; }

module.exports = {
  state, ROUND_MODES, WIN_MULT, TAX_RATE,
  resultFor, isValidMode, currentRoundFor, endsAtFor
};
