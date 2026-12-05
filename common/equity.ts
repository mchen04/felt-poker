import type { Card } from "./cards";
import { cardCode, makeDeck } from "./cards";
import {
  scoreBestCards,
  scoreOmahaCards,
  scoreLowCards,
  scoreOmahaLowCards,
} from "./evaluator";

export interface EquityPlayer {
  id: number;
  holeCards: Card[];
}

export interface EquityResult {
  equity: Map<number, number>;
  method: "exact" | "monte-carlo";
  samples: number;
  hiLoApproximated: boolean;
}

export interface EquityOptions {
  omaha: boolean;
  holeCount?: number;
  hiLo?: boolean;
  exactLimit?: number;
  mcSamples?: number;
  rng?: () => number;
}

const DEFAULT_EXACT_LIMIT = 200_000;
const DEFAULT_MC_SAMPLES = 20_000;

export function computeEquity(
  players: EquityPlayer[],
  boards: Card[][],
  dead: Card[],
  opts: EquityOptions
): EquityResult {
  const exactLimit = opts.exactLimit ?? DEFAULT_EXACT_LIMIT;
  const mcSamples = opts.mcSamples ?? DEFAULT_MC_SAMPLES;
  const equity = new Map<number, number>();
  for (const p of players) equity.set(p.id, 0);

  if (players.length === 0) {
    return { equity, method: "exact", samples: 0, hiLoApproximated: false };
  }
  if (players.length === 1) {
    equity.set(players[0].id, 1);
    return { equity, method: "exact", samples: 1, hiLoApproximated: false };
  }

  const deadSet = new Set<string>();
  for (const c of dead) deadSet.add(cardCode(c));
  for (const p of players) for (const c of p.holeCards) deadSet.add(cardCode(c));
  for (const b of boards) for (const c of b) deadSet.add(cardCode(c));

  const liveDeck = makeDeck().filter((c) => !deadSet.has(cardCode(c)));
  const needs = boards.map((b) => Math.max(0, 5 - b.length));
  const exactCost = needs.reduce((sum, need) => sum + choose(liveDeck.length, need), 0);

  const nPlayers = players.length;
  const shares = new Float64Array(nPlayers);
  const highWinners = new Int32Array(nPlayers);
  const lowWinners = new Int32Array(nPlayers);
  const boardBuf: Card[] = new Array(5);
  const hand7Buf: Card[] = new Array(7);

  if (exactCost <= exactLimit) {
    const n = enumerateExact(
      players,
      boards,
      needs,
      liveDeck,
      opts,
      shares,
      highWinners,
      lowWinners,
      boardBuf,
      hand7Buf
    );
    for (let i = 0; i < nPlayers; i++) {
      equity.set(players[i].id, shares[i] / n);
    }
    return { equity, method: "exact", samples: n, hiLoApproximated: false };
  }

  const rng = opts.rng;
  if (!rng) throw new Error("computeEquity: Monte-Carlo path requires opts.rng");
  const n = monteCarlo(
    players,
    boards,
    needs,
    liveDeck,
    opts,
    rng,
    mcSamples,
    shares,
    highWinners,
    lowWinners,
    boardBuf,
    hand7Buf
  );
  for (let i = 0; i < nPlayers; i++) {
    equity.set(players[i].id, shares[i] / n);
  }
  return { equity, method: "monte-carlo", samples: n, hiLoApproximated: false };
}

function enumerateExact(
  players: EquityPlayer[],
  boards: Card[][],
  needs: number[],
  liveDeck: Card[],
  opts: EquityOptions,
  shares: Float64Array,
  highWinners: Int32Array,
  lowWinners: Int32Array,
  boardBuf: Card[],
  hand7Buf: Card[]
): number {
  const nBoards = boards.length;
  const weight = 1 / nBoards;
  const deckLen = liveDeck.length;
  let completionsPerBoard = 1;

  for (let bi = 0; bi < nBoards; bi++) {
    const base = boards[bi];
    const baseLen = base.length;
    const need = needs[bi];
    for (let i = 0; i < baseLen; i++) boardBuf[i] = base[i];

    let count = 0;
    if (need === 0) {
      awardShareWeighted(players, boardBuf, opts, shares, highWinners, lowWinners, hand7Buf, weight);
      count = 1;
    } else if (need === 1) {
      for (let i = 0; i < deckLen; i++) {
        boardBuf[baseLen] = liveDeck[i];
        awardShareWeighted(players, boardBuf, opts, shares, highWinners, lowWinners, hand7Buf, weight);
        count++;
      }
    } else if (need === 2) {
      for (let i = 0; i < deckLen - 1; i++) {
        boardBuf[baseLen] = liveDeck[i];
        for (let j = i + 1; j < deckLen; j++) {
          boardBuf[baseLen + 1] = liveDeck[j];
          awardShareWeighted(players, boardBuf, opts, shares, highWinners, lowWinners, hand7Buf, weight);
          count++;
        }
      }
    } else {
      const idx = new Int32Array(need);
      for (let i = 0; i < need; i++) idx[i] = i;
      while (true) {
        for (let i = 0; i < need; i++) boardBuf[baseLen + i] = liveDeck[idx[i]];
        awardShareWeighted(players, boardBuf, opts, shares, highWinners, lowWinners, hand7Buf, weight);
        count++;
        let i = need - 1;
        while (i >= 0 && idx[i] === deckLen - need + i) i--;
        if (i < 0) break;
        idx[i]++;
        for (let j = i + 1; j < need; j++) idx[j] = idx[j - 1] + 1;
      }
    }
    completionsPerBoard = count || 1;
  }

  return completionsPerBoard;
}

function monteCarlo(
  players: EquityPlayer[],
  boards: Card[][],
  needs: number[],
  liveDeck: Card[],
  opts: EquityOptions,
  rng: () => number,
  mcSamples: number,
  shares: Float64Array,
  highWinners: Int32Array,
  lowWinners: Int32Array,
  boardBuf: Card[],
  hand7Buf: Card[]
): number {
  const nBoards = boards.length;
  const weight = 1 / nBoards;
  const work = liveDeck.slice();
  const deckLen = work.length;

  for (let s = 0; s < mcSamples; s++) {
    for (let bi = 0; bi < nBoards; bi++) {
      const base = boards[bi];
      const baseLen = base.length;
      const need = needs[bi];
      for (let i = 0; i < baseLen; i++) boardBuf[i] = base[i];
      for (let i = 0; i < need; i++) {
        const j = i + Math.floor(rng() * (deckLen - i));
        const tmp = work[i];
        work[i] = work[j];
        work[j] = tmp;
        boardBuf[baseLen + i] = work[i];
      }
      awardShareWeighted(players, boardBuf, opts, shares, highWinners, lowWinners, hand7Buf, weight);
    }
  }
  return mcSamples;
}

function awardShareWeighted(
  players: EquityPlayer[],
  fullBoard: Card[],
  opts: EquityOptions,
  shares: Float64Array,
  highWinners: Int32Array,
  lowWinners: Int32Array,
  hand7Buf: Card[],
  weight: number
) {
  const nPlayers = players.length;
  const isOmaha = opts.omaha;
  const holeCount = opts.holeCount ?? 2;

  if (!isOmaha) {
    hand7Buf[2] = fullBoard[0];
    hand7Buf[3] = fullBoard[1];
    hand7Buf[4] = fullBoard[2];
    hand7Buf[5] = fullBoard[3];
    hand7Buf[6] = fullBoard[4];
  }

  let bestHigh = -1;
  let highCount = 0;

  for (let i = 0; i < nPlayers; i++) {
    const hole = players[i].holeCards;
    let score: number;
    if (isOmaha) {
      score = scoreOmahaCards(hole, fullBoard, holeCount);
    } else if (hole.length === 2) {
      hand7Buf[0] = hole[0];
      hand7Buf[1] = hole[1];
      score = scoreBestCards(hand7Buf, 7);
    } else {
      const combined = hole.concat(fullBoard);
      score = scoreBestCards(combined, combined.length);
    }

    if (score > bestHigh) {
      bestHigh = score;
      highWinners[0] = i;
      highCount = 1;
    } else if (score === bestHigh) {
      highWinners[highCount++] = i;
    }
  }

  if (!opts.hiLo) {
    const share = weight / highCount;
    for (let i = 0; i < highCount; i++) shares[highWinners[i]] += share;
    return;
  }

  let bestLow = -1;
  let lowCount = 0;
  for (let i = 0; i < nPlayers; i++) {
    const hole = players[i].holeCards;
    let low: number;
    if (isOmaha) {
      low = scoreOmahaLowCards(hole, fullBoard, holeCount);
    } else if (hole.length === 2) {
      hand7Buf[0] = hole[0];
      hand7Buf[1] = hole[1];
      low = scoreLowCards(hand7Buf, 7);
    } else {
      const combined = hole.concat(fullBoard);
      low = scoreLowCards(combined, combined.length);
    }

    if (low < 0) continue;
    if (bestLow < 0 || low < bestLow) {
      bestLow = low;
      lowWinners[0] = i;
      lowCount = 1;
    } else if (low === bestLow) {
      lowWinners[lowCount++] = i;
    }
  }

  const hasLow = lowCount > 0;
  const highShare = (hasLow ? weight / 2 : weight) / highCount;
  for (let i = 0; i < highCount; i++) shares[highWinners[i]] += highShare;
  if (hasLow) {
    const lowShare = weight / 2 / lowCount;
    for (let i = 0; i < lowCount; i++) shares[lowWinners[i]] += lowShare;
  }
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  k = Math.min(k, n - k);
  let result = 1;
  for (let i = 0; i < k; i++) result = (result * (n - i)) / (i + 1);
  return Math.round(result);
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
