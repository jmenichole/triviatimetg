// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerGate, computeStandings, eliminationStep, topScoreGroup } from '../tgcloud/lib/scoring.js';
import { isTooNewAccount, seatCheck } from '../tgcloud/lib/accounts.js';

const P = [{ userId: 1, username: 'a', joinedAt: 1 }, { userId: 2, username: 'b', joinedAt: 2 }, { userId: 3, username: 'c', joinedAt: 3 }];

test('standings: score, then total time; a skipped question costs the full timer; first answer counts', () => {
  const answers = [
    { userId: 1, qIndex: 0, correct: true, ms: 2000 },
    { userId: 1, qIndex: 0, correct: false, ms: 100 }, // second tap ignored
    { userId: 1, qIndex: 1, correct: true, ms: 3000 },
    { userId: 2, qIndex: 0, correct: true, ms: 1000 },
    { userId: 2, qIndex: 1, correct: true, ms: 1000 },
    { userId: 3, qIndex: 0, correct: true, ms: 99999 }, // clamped to timer
  ];
  const s = computeStandings(P, answers, 2, 10_000);
  assert.deepEqual(s.map((r) => [r.userId, r.score, r.totalMs]), [[2, 2, 2000], [1, 2, 5000], [3, 1, 20000]]);
  assert.deepEqual(topScoreGroup(s).map((r) => r.userId), [2, 1]);
});

test('elimination: continue, last standing, all missed, out of questions', () => {
  assert.deepEqual(eliminationStep([1, 2, 3], [1, 2], false), { alive: [1, 2], done: false, finalists: [], reason: 'continue' });
  assert.deepEqual(eliminationStep([1, 2, 3], [3], false), { alive: [3], done: true, finalists: [3], reason: 'last_standing' });
  assert.deepEqual(eliminationStep([1, 2], [], false), { alive: [1, 2], done: true, finalists: [1, 2], reason: 'all_missed' });
  assert.deepEqual(eliminationStep([1, 2, 3], [1, 3], true), { alive: [1, 3], done: true, finalists: [1, 3], reason: 'out_of_questions' });
  // A right answer from someone already out does not bring them back.
  assert.deepEqual(eliminationStep([1, 2], [3, 1], false).alive, [1]);
});

test('answer gate: 10 seconds, one answer, players only, alive only', () => {
  const base = { isPlayer: true, isAlive: true, phase: 'question', currentQ: 2, qIndex: 2, openedAtMs: 1000, nowMs: 5000, timerMs: 10_000, alreadyAnswered: false, option: 1, optionCount: 4 };
  assert.equal(answerGate(base), 'ok');
  assert.equal(answerGate({ ...base, nowMs: 11_001 }), 'closed');
  assert.equal(answerGate({ ...base, nowMs: 11_000 }), 'ok');
  assert.equal(answerGate({ ...base, alreadyAnswered: true }), 'already');
  assert.equal(answerGate({ ...base, isPlayer: false }), 'not_player');
  assert.equal(answerGate({ ...base, isAlive: false }), 'eliminated');
  assert.equal(answerGate({ ...base, qIndex: 1 }), 'stale');
  assert.equal(answerGate({ ...base, phase: 'reveal' }), 'closed');
  assert.equal(answerGate({ ...base, option: 4 }), 'invalid');
});

test('too-new accounts: id above the cutoff is refused; 0 turns it off', () => {
  assert.equal(isTooNewAccount(8_100_000_000, 8_000_000_000), true);
  assert.equal(isTooNewAccount(123456, 8_000_000_000), false);
  assert.equal(isTooNewAccount(9_999_999_999, 0), false);
});

test('seat check: one per account, username required, full and closed lobbies', () => {
  const user = { id: 5, username: 'x', is_bot: false };
  const base = { user, cutoff: 8_000_000_000, alreadyIn: false, playerCount: 2, maxPlayers: 10, open: true };
  assert.equal(seatCheck(base), 'ok');
  assert.equal(seatCheck({ ...base, alreadyIn: true }), 'already');
  assert.equal(seatCheck({ ...base, user: { ...user, username: undefined } }), 'no_username');
  assert.equal(seatCheck({ ...base, user: { ...user, id: 8_500_000_000 } }), 'too_new');
  assert.equal(seatCheck({ ...base, playerCount: 10 }), 'full');
  assert.equal(seatCheck({ ...base, open: false }), 'closed');
  assert.equal(seatCheck({ ...base, user: { ...user, is_bot: true } }), 'bot');
});
