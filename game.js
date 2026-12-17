// ── RTF Gaming — Game Engine (mini-app focus) ──
// Result sequence HATA diya. Result ab FNV-hash based auto-generate hota hai.
// Force result mode state.abhi bhi game.js me rakha hai — admin panel se toggle.

const ROUND_MODES = [30, 60, 180, 300]; // seconds
const WIN_MULT = {
  bigsmall: 2,       // Big/Small → 2x
  colour: 2,         // red/green → 2x
  violet: 4.5,       // violet → 4.5x
  number: 9          // exact number → 9x
};

// ── Shared mutable state (single process) ──
const state = {
  forceResultMode: false,  // true = kam bet wali side jeetegi (jab admin OFF kare)
  settlementRunning: false
};

// ── Deterministic result generator (FNV-1a based) ──
function resultFor(mode, round) {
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
  const colour = num === 0 || num === 5 ? 'violet' : (num % 2 === 0 ? 'red' : 'green');
  const bigSmall = num >= 5 ? 'Big' : 'Small';
  return {
    mode,
    round,
    period: String(round),
    number: num,
    colour,
    bigSmall
  };
}

function isValidMode(m) {
  return ROUND_MODES.includes(Number(m));
}

function currentRoundFor(mode) {
  const ms = Number(mode) * 1000;
  return Math.floor(Date.now() / ms);
}

function endsAtFor(mode, round) {
  return (round + 1) * Number(mode) * 1000;
}

module.exports = {
  state,
  ROUND_MODES,
  WIN_MULT,
  resultFor,
  isValidMode,
  currentRoundFor,
  endsAtFor
};