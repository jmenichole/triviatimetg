// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount } from '../src/money';
import { allocatePrizes, computePot, entriesFor, paidRoundReady, parseSplits } from '../src/pot';
import { Standing } from '../src/scoring';

const PRICE = 250_000; // 0.25 USDC default
const st = (username: string, score: number, totalMs: number): Standing => ({ username, score, totalMs, answered: 10 });

describe('money', () => {
  it('parses and formats exactly', () => {
    expect(parseAmount('0.25')).toBe(250_000);
    expect(parseAmount('1,000.5')).toBe(1_000_500_000);
    expect(parseAmount('abc')).toBeNull();
    expect(formatAmount(250_000)).toBe('0.25');
    expect(formatAmount(1_000_000)).toBe('1.00');
    expect(formatAmount(1_234_567)).toBe('1.234567');
  });
});

describe('computePot', () => {
  it('sums entries with no house cut by default', () => {
    expect(computePot(4, PRICE, 0)).toEqual({ entrants: 4, grossMicro: 1_000_000, cutMicro: 0, potMicro: 1_000_000 });
  });
  it('subtracts a house cut in basis points', () => {
    const p = computePot(10, PRICE, 1000); // 10%
    expect(p.grossMicro).toBe(2_500_000);
    expect(p.cutMicro).toBe(250_000);
    expect(p.potMicro).toBe(2_250_000);
  });
  it('floors the cut and never loses a micro-unit', () => {
    const p = computePot(3, 333_333, 333); // 3.33%
    expect(p.cutMicro + p.potMicro).toBe(p.grossMicro);
  });
  it('rejects an invalid cut', () => {
    expect(() => computePot(1, PRICE, 10001)).toThrow();
  });
});

describe('paidRoundReady', () => {
  it('needs the pot to reach the minimum', () => {
    expect(paidRoundReady(3, PRICE, 0, 1_000_000)).toBe(false); // 0.75 < 1.00
    expect(paidRoundReady(4, PRICE, 0, 1_000_000)).toBe(true); // 1.00
    expect(paidRoundReady(4, PRICE, 1000, 1_000_000)).toBe(false); // 0.90 after 10% cut
    expect(paidRoundReady(0, PRICE, 0, 0)).toBe(false);
  });
});

describe('entriesFor', () => {
  it('converts a balance to whole 0.25 entries with leftover credit', () => {
    expect(entriesFor(1_000_000, PRICE)).toEqual({ entries: 4, leftoverMicro: 0 });
    expect(entriesFor(600_000, PRICE)).toEqual({ entries: 2, leftoverMicro: 100_000 });
    expect(entriesFor(100_000, PRICE)).toEqual({ entries: 0, leftoverMicro: 100_000 });
  });
});

describe('allocatePrizes', () => {
  it('winner takes all in a paid round', () => {
    const r = allocatePrizes([st('ann', 8, 40_000), st('ben', 7, 30_000)], 2_250_000, [10000], 2);
    expect(r.awards).toEqual([{ username: 'ann', amountMicro: 2_250_000, place: 1 }]);
    expect(r.remainderMicro).toBe(0);
  });
  it('speed breaks a score tie', () => {
    const r = allocatePrizes([st('ben', 8, 39_999), st('ann', 8, 40_000)], 1_000_000, [10000], 2);
    expect(r.awards.map((a) => a.username)).toEqual(['ben']);
  });
  it('splits evenly on an exact tie, flooring to payout decimals', () => {
    const r = allocatePrizes([st('ann', 8, 40_000), st('ben', 8, 40_000), st('cat', 8, 40_000)], 1_000_000, [10000], 2);
    expect(r.awards.map((a) => a.amountMicro)).toEqual([330_000, 330_000, 330_000]);
    expect(r.remainderMicro).toBe(10_000);
  });
  it('applies top-3 splits', () => {
    const r = allocatePrizes([st('a', 9, 1), st('b', 8, 1), st('c', 7, 1), st('d', 6, 1)], 100_000_000, [6000, 3000, 1000], 2);
    expect(r.awards.map((x) => [x.username, x.amountMicro, x.place])).toEqual([
      ['a', 60_000_000, 1],
      ['b', 30_000_000, 2],
      ['c', 10_000_000, 3],
    ]);
  });
  it('a tie across places shares those places evenly', () => {
    const r = allocatePrizes([st('a', 9, 1), st('b', 8, 5), st('c', 8, 5), st('d', 6, 1)], 100_000_000, [6000, 3000, 1000], 2);
    expect(r.awards.map((x) => [x.username, x.amountMicro, x.place])).toEqual([
      ['a', 60_000_000, 1],
      ['b', 20_000_000, 2],
      ['c', 20_000_000, 2],
    ]);
  });
  it('requires at least one correct answer; unused places become remainder', () => {
    const r = allocatePrizes([st('a', 3, 1), st('b', 0, 1)], 50_000_000, [6000, 3000, 1000], 2);
    expect(r.awards).toEqual([{ username: 'a', amountMicro: 30_000_000, place: 1 }]);
    expect(r.remainderMicro).toBe(20_000_000);
    expect(allocatePrizes([st('a', 0, 1)], 1_000_000, [10000], 2).awards).toEqual([]);
  });
});

describe('parseSplits', () => {
  it('accepts valid descending splits totalling 100', () => {
    expect(parseSplits('100')).toEqual([10000]);
    expect(parseSplits('60 30 10')).toEqual([6000, 3000, 1000]);
    expect(parseSplits('50,30,20')).toEqual([5000, 3000, 2000]);
  });
  it('rejects bad splits', () => {
    expect(parseSplits('50 40')).toBeNull();
    expect(parseSplits('10 30 60')).toBeNull();
    expect(parseSplits('25 25 25 25')).toBeNull();
    expect(parseSplits('abc')).toBeNull();
  });
});
