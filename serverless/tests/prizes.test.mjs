// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../tgcloud/lib/prizes.js';
import { eliminationAwards, splitWithFloor, topNAwards, topScoreAwards } from '../tgcloud/lib/prizes.js';
import { defaultSetup, preview } from '../tgcloud/lib/sponsorSetup.js';
import { formatAmount, parseAmount, mulBps } from '../tgcloud/lib/money.js';

const FLOOR = 250_000;
const row = (userId, score, totalMs, joinedAt = 0) => ({ userId, username: `u${userId}`, score, totalMs, joinedAt });

test('no house cut: a $10 sponsor puts up a 10.00 prize, and the cut helpers are gone', () => {
  assert.equal(P.cutFor, undefined);
  assert.equal(P.paidPot, undefined);
  assert.deepEqual(preview(defaultSetup(10_000_000)).prizeMicro, 10_000_000);
  assert.equal(preview(defaultSetup(25_000_000)).cutMicro, 0);
});

test('top 3 split: the first three on score, then time, share it; zero scores never win', () => {
  const st = [row(1, 5, 9000), row(2, 4, 1000), row(3, 4, 2000), row(4, 4, 3000), row(5, 0, 10)];
  assert.deepEqual(topNAwards(st, 3, 9_000_000, FLOOR).awards.map((a) => [a.userId, a.amountMicro]), [[2, 3_000_000], [3, 3_000_000], [1, 3_000_000]]);
  assert.deepEqual(topNAwards([row(1, 2, 5), row(2, 0, 1)], 3, 1_000_000, FLOOR).awards.map((a) => a.userId), [1]);
});

test('money helpers', () => {
  assert.equal(parseAmount('10'), 10_000_000);
  assert.equal(parseAmount('$0.25'), 250_000);
  assert.equal(parseAmount('1,000.5'), 1_000_500_000);
  assert.equal(parseAmount('abc'), null);
  assert.equal(formatAmount(9_300_000), '9.30');
  assert.equal(mulBps(1_000_000, 700), 70_000);
});

test('even split when every share clears the floor', () => {
  const r = splitWithFloor([row(1, 5, 3000), row(2, 5, 2000), row(3, 5, 4000)], 1_000_000, FLOOR);
  assert.equal(r.awards.length, 3);
  assert.ok(r.awards.every((a) => a.amountMicro === 330_000));
  assert.equal(r.remainderMicro, 10_000);
  assert.equal(r.trimmed, false);
});

test('floor: a split under 0.25 each goes to the fastest tied players, as many as the floor allows', () => {
  const tied = [row(1, 5, 5000), row(2, 5, 1000), row(3, 5, 3000), row(4, 5, 2000), row(5, 5, 4000)];
  const r = splitWithFloor(tied, 1_000_000, FLOOR); // 1.00 / 5 = 0.20 < 0.25 -> 4 fastest at 0.25
  assert.deepEqual(r.awards.map((a) => a.userId), [2, 4, 3, 5]);
  assert.ok(r.awards.every((a) => a.amountMicro === 250_000));
  assert.equal(r.trimmed, true);
  const r2 = splitWithFloor(tied.slice(0, 3), 600_000, FLOOR); // 0.60 / 3 = 0.20 -> 2 fastest at 0.30
  assert.deepEqual(r2.awards.map((a) => [a.userId, a.amountMicro]), [[2, 300_000], [3, 300_000]]);
});

test('floor: a prize under the floor still goes to the single fastest', () => {
  const r = splitWithFloor([row(1, 1, 900), row(2, 1, 800)], 200_000, FLOOR);
  assert.deepEqual(r.awards.map((a) => [a.userId, a.amountMicro]), [[2, 200_000]]);
});

test('floor tie on time: earlier join wins the seat, deterministic', () => {
  const r = splitWithFloor([row(1, 3, 1000, 50), row(2, 3, 1000, 10), row(3, 3, 1000, 30)], 500_000, FLOOR);
  assert.deepEqual(r.awards.map((a) => a.userId), [2, 3]);
});

test('top score: everyone tied on the top score splits, speed does not break the tie', () => {
  const st = [row(1, 4, 9000), row(2, 4, 1000), row(3, 3, 500), row(4, 0, 100)];
  const r = topScoreAwards(st, 9_300_000, FLOOR);
  assert.deepEqual(r.awards.map((a) => [a.userId, a.amountMicro]), [[2, 4_650_000], [1, 4_650_000]]);
});

test('top score: nobody right, nobody wins', () => {
  assert.equal(topScoreAwards([row(1, 0, 1), row(2, 0, 2)], 9_300_000, FLOOR).awards.length, 0);
});

test('elimination awards: split vs fastest takes all, and finalists need a correct answer', () => {
  const st = [row(1, 3, 6000), row(2, 3, 4000), row(3, 1, 2000)];
  assert.deepEqual(eliminationAwards(st, [1, 2], 'split', 10_000_000, FLOOR).awards.map((a) => [a.userId, a.amountMicro]), [[2, 5_000_000], [1, 5_000_000]]);
  assert.deepEqual(eliminationAwards(st, [1, 2], 'fastest', 10_000_000, FLOOR).awards.map((a) => [a.userId, a.amountMicro]), [[2, 10_000_000]]);
  assert.equal(eliminationAwards([row(1, 0, 1), row(2, 0, 2)], [1, 2], 'split', 10_000_000, FLOOR).awards.length, 0);
});
