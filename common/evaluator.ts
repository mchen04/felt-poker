import type { Card, Rank, Suit } from "./cards";
import { rankChar } from "./cards";

export interface HandScore {
  tuple: number[];
  category: HandCategory;
  label: string;
}

export enum HandCategory {
  HighCard = 0,
  Pair = 1,
  TwoPair = 2,
  Trips = 3,
  Straight = 4,
  Flush = 5,
  FullHouse = 6,
  Quads = 7,
  StraightFlush = 8,
}

const SUIT_INDEX: Record<Suit, number> = { s: 0, h: 1, d: 2, c: 3 };

const STRAIGHT_HIGH = new Int8Array(8192);
const TOP5_PACKED = new Int32Array(8192);
const POPCOUNT_13 = new Uint8Array(8192);

for (let mask = 0; mask < 8192; mask++) {
  let pc = 0;
  let packed = 0;
  let shift = 16;
  for (let b = 12; b >= 0; b--) {
    if ((mask & (1 << b)) !== 0) {
      pc++;
      if (shift >= 0) {
        packed |= (b + 2) << shift;
        shift -= 4;
      }
    }
  }
  POPCOUNT_13[mask] = pc;
  TOP5_PACKED[mask] = packed;

  let sh = 0;
  for (let high = 12; high >= 4; high--) {
    const window = 0x1f << (high - 4);
    if ((mask & window) === window) {
      sh = high + 2;
      break;
    }
  }
  if (sh === 0 && (mask & 0x100f) === 0x100f) {
    sh = 5;
  }
  STRAIGHT_HIGH[mask] = sh;
}

const LOW_PACKED = new Int32Array(256).fill(-1);
for (let mask = 0; mask < 256; mask++) {
  let count = 0;
  const ranks: number[] = [];
  for (let b = 0; b < 8; b++) {
    if ((mask & (1 << b)) !== 0) {
      ranks.push(b + 1);
      count++;
      if (count === 5) break;
    }
  }
  if (count === 5) {
    LOW_PACKED[mask] =
      (ranks[4] << 16) |
      (ranks[3] << 12) |
      (ranks[2] << 8) |
      (ranks[1] << 4) |
      ranks[0];
  }
}

export function compareScore(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

function categoryLabel(category: HandCategory, tiebreak: number[]): string {
  const name = (r: number) => rankChar(r as Rank);
  const plural = (r: number) => name(r) + "s";
  switch (category) {
    case HandCategory.StraightFlush:
      return tiebreak[0] === 14 ? "Royal Flush" : `Straight Flush, ${name(tiebreak[0])}-high`;
    case HandCategory.Quads:
      return `Four of a Kind, ${plural(tiebreak[0])}`;
    case HandCategory.FullHouse:
      return `Full House, ${plural(tiebreak[0])} full of ${plural(tiebreak[1])}`;
    case HandCategory.Flush:
      return `Flush, ${name(tiebreak[0])}-high`;
    case HandCategory.Straight:
      return `Straight, ${name(tiebreak[0])}-high`;
    case HandCategory.Trips:
      return `Three of a Kind, ${plural(tiebreak[0])}`;
    case HandCategory.TwoPair:
      return `Two Pair, ${plural(tiebreak[0])} and ${plural(tiebreak[1])}`;
    case HandCategory.Pair:
      return `Pair of ${plural(tiebreak[0])}`;
    case HandCategory.HighCard:
      return `${name(tiebreak[0])}-high`;
  }
}

function scoreToHandScore(packed: number): HandScore {
  const category = (packed >>> 20) as HandCategory;
  const r0 = (packed >>> 16) & 0xf;
  const r1 = (packed >>> 12) & 0xf;
  const r2 = (packed >>> 8) & 0xf;
  const r3 = (packed >>> 4) & 0xf;
  const r4 = packed & 0xf;

  let tiebreak: number[];
  switch (category) {
    case HandCategory.StraightFlush:
    case HandCategory.Straight:
      tiebreak = [r0];
      break;
    case HandCategory.Quads:
    case HandCategory.FullHouse:
      tiebreak = [r0, r1];
      break;
    case HandCategory.Trips:
    case HandCategory.TwoPair:
      tiebreak = [r0, r1, r2];
      break;
    case HandCategory.Pair:
      tiebreak = [r0, r1, r2, r3];
      break;
    default:
      tiebreak = [r0, r1, r2, r3, r4];
      break;
  }

  return {
    tuple: [category, ...tiebreak],
    category,
    label: categoryLabel(category, tiebreak),
  };
}

const SCRATCH_COUNTS = new Uint8Array(15);

export function score5Cards(c0: Card, c1: Card, c2: Card, c3: Card, c4: Card): number {
  const r0 = c0.rank;
  const r1 = c1.rank;
  const r2 = c2.rank;
  const r3 = c3.rank;
  const r4 = c4.rank;

  const mask =
    (1 << (r0 - 2)) |
    (1 << (r1 - 2)) |
    (1 << (r2 - 2)) |
    (1 << (r3 - 2)) |
    (1 << (r4 - 2));

  const s0 = c0.suit;
  const isFlush = c1.suit === s0 && c2.suit === s0 && c3.suit === s0 && c4.suit === s0;

  if (POPCOUNT_13[mask] === 5) {
    const sh = STRAIGHT_HIGH[mask];
    if (isFlush) {
      return sh > 0
        ? (HandCategory.StraightFlush << 20) | (sh << 16)
        : (HandCategory.Flush << 20) | TOP5_PACKED[mask];
    }
    if (sh > 0) return (HandCategory.Straight << 20) | (sh << 16);
    return (HandCategory.HighCard << 20) | TOP5_PACKED[mask];
  }

  SCRATCH_COUNTS[r0]++;
  SCRATCH_COUNTS[r1]++;
  SCRATCH_COUNTS[r2]++;
  SCRATCH_COUNTS[r3]++;
  SCRATCH_COUNTS[r4]++;

  let quad = 0;
  let trip = 0;
  let pairHi = 0;
  let pairLo = 0;
  let k0 = 0;
  let k1 = 0;
  let k2 = 0;

  let m = mask;
  while (m !== 0) {
    const bit = 31 - Math.clz32(m);
    const r = bit + 2;
    const cnt = SCRATCH_COUNTS[r];
    if (cnt === 4) quad = r;
    else if (cnt === 3) trip = r;
    else if (cnt === 2) {
      if (pairHi === 0) pairHi = r;
      else pairLo = r;
    } else if (cnt === 1) {
      if (k0 === 0) k0 = r;
      else if (k1 === 0) k1 = r;
      else k2 = r;
    }
    m ^= 1 << bit;
  }

  SCRATCH_COUNTS[r0] = 0;
  SCRATCH_COUNTS[r1] = 0;
  SCRATCH_COUNTS[r2] = 0;
  SCRATCH_COUNTS[r3] = 0;
  SCRATCH_COUNTS[r4] = 0;

  if (quad > 0) return (HandCategory.Quads << 20) | (quad << 16) | (k0 << 12);
  if (trip > 0 && pairHi > 0) return (HandCategory.FullHouse << 20) | (trip << 16) | (pairHi << 12);
  if (isFlush) return (HandCategory.Flush << 20) | TOP5_PACKED[mask];
  if (trip > 0) return (HandCategory.Trips << 20) | (trip << 16) | (k0 << 12) | (k1 << 8);
  if (pairLo > 0) return (HandCategory.TwoPair << 20) | (pairHi << 16) | (pairLo << 12) | (k0 << 8);
  return (HandCategory.Pair << 20) | (pairHi << 16) | (k0 << 12) | (k1 << 8) | (k2 << 4);
}

export function evaluate5(cards: Card[]): HandScore {
  if (cards.length !== 5) throw new Error("evaluate5 requires exactly 5 cards");
  return scoreToHandScore(score5Cards(cards[0], cards[1], cards[2], cards[3], cards[4]));
}

export function scoreBestCards(cards: Card[], len = cards.length): number {
  if (len === 5) return score5Cards(cards[0], cards[1], cards[2], cards[3], cards[4]);

  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let allMask = 0;

  for (let i = 0; i < len; i++) {
    const c = cards[i];
    const r = c.rank;
    const bit = 1 << (r - 2);
    allMask |= bit;
    SCRATCH_COUNTS[r]++;
    const si = SUIT_INDEX[c.suit];
    if (si === 0) s0 |= bit;
    else if (si === 1) s1 |= bit;
    else if (si === 2) s2 |= bit;
    else s3 |= bit;
  }

  let flushMask = 0;
  if (POPCOUNT_13[s0] >= 5) flushMask = s0;
  else if (POPCOUNT_13[s1] >= 5) flushMask = s1;
  else if (POPCOUNT_13[s2] >= 5) flushMask = s2;
  else if (POPCOUNT_13[s3] >= 5) flushMask = s3;

  if (flushMask !== 0) {
    const sfHigh = STRAIGHT_HIGH[flushMask];
    if (sfHigh > 0) {
      for (let i = 0; i < len; i++) SCRATCH_COUNTS[cards[i].rank] = 0;
      return (HandCategory.StraightFlush << 20) | (sfHigh << 16);
    }
  }

  let quad = 0;
  let tripHi = 0;
  let tripLo = 0;
  let pairHi = 0;
  let pairLo = 0;

  let m = allMask;
  while (m !== 0) {
    const bit = 31 - Math.clz32(m);
    const r = bit + 2;
    const cnt = SCRATCH_COUNTS[r];
    if (cnt === 4) {
      if (quad === 0) quad = r;
    } else if (cnt === 3) {
      if (tripHi === 0) tripHi = r;
      else if (tripLo === 0) tripLo = r;
    } else if (cnt === 2) {
      if (pairHi === 0) pairHi = r;
      else if (pairLo === 0) pairLo = r;
    }
    m ^= 1 << bit;
  }

  for (let i = 0; i < len; i++) SCRATCH_COUNTS[cards[i].rank] = 0;

  if (quad > 0) {
    const rem = allMask ^ (1 << (quad - 2));
    const kicker = 31 - Math.clz32(rem) + 2;
    return (HandCategory.Quads << 20) | (quad << 16) | (kicker << 12);
  }

  if (tripHi > 0 && (tripLo > 0 || pairHi > 0)) {
    const over = tripLo > pairHi ? tripLo : pairHi;
    return (HandCategory.FullHouse << 20) | (tripHi << 16) | (over << 12);
  }

  if (flushMask !== 0) {
    return (HandCategory.Flush << 20) | TOP5_PACKED[flushMask];
  }

  const sh = STRAIGHT_HIGH[allMask];
  if (sh > 0) {
    return (HandCategory.Straight << 20) | (sh << 16);
  }

  if (tripHi > 0) {
    let rem = allMask ^ (1 << (tripHi - 2));
    const k0Bit = 31 - Math.clz32(rem);
    rem ^= 1 << k0Bit;
    const k1Bit = 31 - Math.clz32(rem);
    return (HandCategory.Trips << 20) | (tripHi << 16) | ((k0Bit + 2) << 12) | ((k1Bit + 2) << 8);
  }

  if (pairLo > 0) {
    const rem = allMask ^ (1 << (pairHi - 2)) ^ (1 << (pairLo - 2));
    const kicker = 31 - Math.clz32(rem) + 2;
    return (HandCategory.TwoPair << 20) | (pairHi << 16) | (pairLo << 12) | (kicker << 8);
  }

  if (pairHi > 0) {
    let rem = allMask ^ (1 << (pairHi - 2));
    const k0Bit = 31 - Math.clz32(rem);
    rem ^= 1 << k0Bit;
    const k1Bit = 31 - Math.clz32(rem);
    rem ^= 1 << k1Bit;
    const k2Bit = 31 - Math.clz32(rem);
    return (
      (HandCategory.Pair << 20) |
      (pairHi << 16) |
      ((k0Bit + 2) << 12) |
      ((k1Bit + 2) << 8) |
      ((k2Bit + 2) << 4)
    );
  }

  return (HandCategory.HighCard << 20) | TOP5_PACKED[allMask];
}

function* combinations<T>(arr: T[], k: number): Generator<T[]> {
  const n = arr.length;
  if (k > n) return;
  const idx = Array.from({ length: k }, (_, i) => i);
  while (true) {
    yield idx.map((i) => arr[i]);
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i]++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
}

export function evaluateBest(cards: Card[]): HandScore {
  if (cards.length < 5) throw new Error("need at least 5 cards");
  return scoreToHandScore(scoreBestCards(cards, cards.length));
}

export function scoreOmahaCards(hole: Card[], board: Card[], holeCount = 2): number {
  const hn = hole.length;
  const bn = board.length;
  if (holeCount === 2) {
    if (hn < 2 || bn < 3) return -1;
    let best = -1;
    for (let h0 = 0; h0 < hn - 1; h0++) {
      const ch0 = hole[h0];
      for (let h1 = h0 + 1; h1 < hn; h1++) {
        const ch1 = hole[h1];
        for (let b0 = 0; b0 < bn - 2; b0++) {
          const cb0 = board[b0];
          for (let b1 = b0 + 1; b1 < bn - 1; b1++) {
            const cb1 = board[b1];
            for (let b2 = b1 + 1; b2 < bn; b2++) {
              const s = score5Cards(ch0, ch1, cb0, cb1, board[b2]);
              if (s > best) best = s;
            }
          }
        }
      }
    }
    return best;
  }

  const boardCount = 5 - holeCount;
  let best = -1;
  for (const h of combinations(hole, holeCount)) {
    for (const b of combinations(board, boardCount)) {
      const c = h.concat(b);
      const s = score5Cards(c[0], c[1], c[2], c[3], c[4]);
      if (s > best) best = s;
    }
  }
  return best;
}

export function evaluateOmaha(hole: Card[], board: Card[], holeCount = 2): HandScore {
  const best = scoreOmahaCards(hole, board, holeCount);
  if (best < 0) throw new Error("evaluateOmaha: not enough cards");
  return scoreToHandScore(best);
}

function lowBit(rank: Rank): number {
  const r = rank === 14 ? 1 : rank;
  return r <= 8 ? 1 << (r - 1) : 0;
}

export function scoreLowCards(cards: Card[], len = cards.length): number {
  let mask = 0;
  for (let i = 0; i < len; i++) {
    mask |= lowBit(cards[i].rank);
  }
  return LOW_PACKED[mask];
}

function unpackLow(packed: number): number[] {
  return [
    (packed >>> 16) & 0xf,
    (packed >>> 12) & 0xf,
    (packed >>> 8) & 0xf,
    (packed >>> 4) & 0xf,
    packed & 0xf,
  ];
}

export function evaluateLow5(cards: Card[]): number[] | null {
  const packed = scoreLowCards(cards, cards.length);
  return packed < 0 ? null : unpackLow(packed);
}

export function scoreOmahaLowCards(hole: Card[], board: Card[], holeCount = 2): number {
  const hn = hole.length;
  const bn = board.length;
  if (holeCount === 2) {
    if (hn < 2 || bn < 3) return -1;
    let best = -1;
    for (let h0 = 0; h0 < hn - 1; h0++) {
      const mh0 = lowBit(hole[h0].rank);
      if (mh0 === 0) continue;
      for (let h1 = h0 + 1; h1 < hn; h1++) {
        const mh1 = lowBit(hole[h1].rank);
        if (mh1 === 0 || mh1 === mh0) continue;
        const mh = mh0 | mh1;
        for (let b0 = 0; b0 < bn - 2; b0++) {
          const mb0 = lowBit(board[b0].rank);
          if (mb0 === 0) continue;
          for (let b1 = b0 + 1; b1 < bn - 1; b1++) {
            const mb1 = lowBit(board[b1].rank);
            if (mb1 === 0 || mb1 === mb0) continue;
            const mb01 = mb0 | mb1;
            for (let b2 = b1 + 1; b2 < bn; b2++) {
              const mb2 = lowBit(board[b2].rank);
              if (mb2 === 0) continue;
              const s = LOW_PACKED[mh | mb01 | mb2];
              if (s >= 0 && (best < 0 || s < best)) best = s;
            }
          }
        }
      }
    }
    return best;
  }

  const boardCount = 5 - holeCount;
  let best = -1;
  for (const h of combinations(hole, holeCount)) {
    for (const b of combinations(board, boardCount)) {
      const s = scoreLowCards(h.concat(b));
      if (s >= 0 && (best < 0 || s < best)) best = s;
    }
  }
  return best;
}

export function evaluateOmahaLow(hole: Card[], board: Card[], holeCount = 2): number[] | null {
  const best = scoreOmahaLowCards(hole, board, holeCount);
  return best < 0 ? null : unpackLow(best);
}

export function compareLow(a: number[], b: number[]): number {
  for (let i = 0; i < 5; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export { combinations };
