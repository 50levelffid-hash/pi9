// ══════════════════════════════════════════
//   100 RESULTS LIST (Normal Mode)
//   आपकी दी गई list + 2 random (99, 100)
// ══════════════════════════════════════════

// 0 = violet/small, 1 = green/small, 2 = red/small, 3 = green/small, 4 = red/small
// 5 = violet/big, 6 = red/big, 7 = green/big, 8 = red/big, 9 = green/big

const RESULTS_LIST = [
  3, 1, 4, 5, 8, 8, 3, 7, 6, 2,     // 1-10
  2, 3, 9, 8, 3, 7, 9, 8, 4, 9,     // 11-20
  6, 0, 7, 6, 1, 1, 4, 2, 0, 2,     // 21-30
  9, 4, 5, 9, 2, 7, 5, 9, 9, 8,     // 31-40
  9, 5, 4, 1, 1, 3, 6, 4, 8, 1,     // 41-50
  5, 9, 5, 8, 8, 0, 8, 0, 6, 9,     // 51-60
  3, 8, 8, 4, 3, 0, 9, 5, 3, 9,     // 61-70
  5, 2, 5, 0, 3, 2, 1, 3, 2, 1,     // 71-80
  5, 6, 4, 5, 1, 8, 2, 6, 5, 8,     // 81-90
  5, 1, 1, 8, 8, 2, 5, 9, 7, 4      // 91-100 (99=7, 100=4 random)
];

function colourOf(num) {
  if (num === 0 || num === 5) return 'violet';
  return num % 2 === 0 ? 'red' : 'green';
}

function bigSmallOf(num) {
  return num >= 5 ? 'Big' : 'Small';
}

// Round के हिसाब से result निकालो (circular reload)
function resultFromList(round) {
  const idx = Math.abs(Number(round)) % RESULTS_LIST.length;
  const num = RESULTS_LIST[idx];
  return {
    number: num,
    colour: colourOf(num),
    bigSmall: bigSmallOf(num)
  };
}

module.exports = { RESULTS_LIST, resultFromList, colourOf, bigSmallOf };
