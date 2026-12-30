// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure prize math: house cut, the per-winner floor, splits and refunds.

import { floorToDecimals, mulBps } from './money.js';
import { compareSpeed, topScoreGroup } from './scoring.js';

/** Sponsored game: the sponsor decides whether the house cut applies. Paid rounds always apply it. */
export function cutFor(amountMicro, cutBps, applyCut = true) {
  if (amountMicro < 0) throw new Error('negative amount');
  if (cutBps < 0 || cutBps > 10000) throw new Error('cut must be 0-10000 bps');
  const cutMicro = applyCut ? mulBps(amountMicro, cutBps) : 0;
  return { grossMicro: amountMicro, cutMicro, prizeMicro: amountMicro - cutMicro };
}

/** Paid round pot = entrants x price - cut. */
export function paidPot(entrants, priceMicro, cutBps) {
  return { entrants, ...cutFor(entrants * priceMicro, cutBps, true) };
}

/**
 * Split a prize among tied winners with a floor per winner.
 * - Even split, floored to `decimals`, when each share is at least the floor.
 * - Otherwise only the fastest k tied players are paid, k = floor(prize / floor) (at least 1),
 *   and they split it evenly.
 * tied: standings-like rows with totalMs/joinedAt/userId. Returns { awards, allocatedMicro, remainderMicro, trimmed }.
 */
export function splitWithFloor(tied, prizeMicro, floorMicro, decimals = 2) {
  if (!tied.length || prizeMicro <= 0) return { awards: [], allocatedMicro: 0, remainderMicro: Math.max(0, prizeMicro), trimmed: false };
  const ordered = tied.slice().sort(compareSpeed);
  let n = ordered.length;
  let trimmed = false;
  if (floorMicro > 0 && Math.floor(prizeMicro / n) < floorMicro) {
    n = Math.max(1, Math.min(n, Math.floor(prizeMicro / floorMicro)));
    trimmed = n < ordered.length;
  }
  const each = floorToDecimals(Math.floor(prizeMicro / n), decimals);
  const awards = each > 0 ? ordered.slice(0, n).map((s) => ({ userId: s.userId, username: s.username, amountMicro: each })) : [];
  const allocatedMicro = awards.reduce((t, a) => t + a.amountMicro, 0);
  return { awards, allocatedMicro, remainderMicro: prizeMicro - allocatedMicro, trimmed };
}

/** Top-score mode: everyone tied on the top score splits (floor rule applies). */
export function topScoreAwards(standings, prizeMicro, floorMicro, decimals = 2) {
  return splitWithFloor(topScoreGroup(standings), prizeMicro, floorMicro, decimals);
}

/**
 * Last-one-right result. finalists: userIds left at the end. tieRule: 'split' | 'fastest'.
 * A finalist needs at least one correct answer to win; if none has one, nobody wins.
 */
export function eliminationAwards(standings, finalistIds, tieRule, prizeMicro, floorMicro, decimals = 2) {
  const ids = new Set(finalistIds.map(String));
  const finalists = standings.filter((s) => ids.has(String(s.userId)) && s.score > 0);
  if (!finalists.length) return { awards: [], allocatedMicro: 0, remainderMicro: prizeMicro, trimmed: false };
  const pool = tieRule === 'fastest' ? [finalists.slice().sort(compareSpeed)[0]] : finalists;
  return splitWithFloor(pool, prizeMicro, floorMicro, decimals);
}
