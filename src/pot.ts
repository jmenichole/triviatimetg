// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure pot math and prize allocation.

import { floorToDecimals, mulBps } from './money';
import { groupTies, Standing } from './scoring';

export interface PotBreakdown {
  entrants: number;
  grossMicro: number;
  cutMicro: number;
  potMicro: number;
}

/** Pot = entrants x entry price, minus the house cut (basis points, floored). */
export function computePot(entrants: number, entryPriceMicro: number, cutBps: number): PotBreakdown {
  if (entrants < 0 || entryPriceMicro < 0) throw new Error('negative input');
  if (cutBps < 0 || cutBps > 10000) throw new Error('cut must be 0-10000 bps');
  const grossMicro = entrants * entryPriceMicro;
  const cutMicro = mulBps(grossMicro, cutBps);
  return { entrants, grossMicro, cutMicro, potMicro: grossMicro - cutMicro };
}

/** A paid round may start only when there is at least one entrant and the pot meets the minimum. */
export function paidRoundReady(entrants: number, entryPriceMicro: number, cutBps: number, minPotMicro: number): boolean {
  if (entrants < 1) return false;
  return computePot(entrants, entryPriceMicro, cutBps).potMicro >= minPotMicro;
}

/** How many whole entries a balance buys, and what is left over. */
export function entriesFor(balanceMicro: number, entryPriceMicro: number): { entries: number; leftoverMicro: number } {
  if (entryPriceMicro <= 0) return { entries: 0, leftoverMicro: balanceMicro };
  const entries = Math.floor(balanceMicro / entryPriceMicro);
  return { entries, leftoverMicro: balanceMicro - entries * entryPriceMicro };
}

export interface Award {
  username: string;
  amountMicro: number;
  place: number; // 1-based place of the tie group
}

export interface Allocation {
  awards: Award[];
  allocatedMicro: number;
  remainderMicro: number; // unallocated: rounding dust and unused split places
}

/**
 * Allocate a prize pool by place.
 * - Only players with at least one correct answer are eligible.
 * - splitsBps[i] is the share for place i+1 (e.g. [10000] = winner takes all; [6000,3000,1000]).
 * - An exact tie group occupying places p..p+k-1 shares the sum of those places' splits evenly.
 * - Each award is floored to `decimals` so the /tip line is sendable; dust stays as remainder.
 */
export function allocatePrizes(sorted: Standing[], poolMicro: number, splitsBps: number[], decimals: number): Allocation {
  const eligible = sorted.filter((s) => s.score > 0);
  const groups = groupTies(eligible);
  const awards: Award[] = [];
  let place = 1;
  for (const g of groups) {
    if (place > splitsBps.length) break;
    let shareBps = 0;
    for (let i = place - 1; i < place - 1 + g.length; i++) shareBps += splitsBps[i] ?? 0;
    if (shareBps > 0) {
      const groupMicro = mulBps(poolMicro, shareBps);
      const each = floorToDecimals(Math.floor(groupMicro / g.length), decimals);
      if (each > 0) for (const p of g) awards.push({ username: p.username, amountMicro: each, place });
    }
    place += g.length;
  }
  const allocatedMicro = awards.reduce((s, a) => s + a.amountMicro, 0);
  return { awards, allocatedMicro, remainderMicro: poolMicro - allocatedMicro };
}

/** Validate a top-N split list given in percent ("60,30,10"); returns bps or null. */
export function parseSplits(input: string): number[] | null {
  const parts = input.split(/[\s,\/]+/).filter(Boolean);
  if (parts.length < 1 || parts.length > 3) return null;
  const bps: number[] = [];
  for (const p of parts) {
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?%?$/.exec(p);
    if (!m) return null;
    bps.push(Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')));
  }
  if (bps.reduce((a, b) => a + b, 0) !== 10000) return null;
  for (let i = 1; i < bps.length; i++) if (bps[i] > bps[i - 1]) return null; // lower places never get more
  return bps;
}
