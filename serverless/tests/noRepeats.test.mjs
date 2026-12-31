// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Questions do not repeat in a group until its topic runs out: unused ids first, then the topic
// starts over. Covers the picker and both free (pot) and sponsored rounds in the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../tgcloud/lib/engine.js';
import { pickFreshQuestionIds, topicQuestions } from '../tgcloud/lib/questions.js';
import { harness } from './harness.mjs';

const GROUP = -1001;
const OTHER = -2002;
const bank = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, q: `Q${i + 1}`, options: ['a', 'b'], answer: 0, category: i < 6 ? 'Science' : 'Art' }));
const first = () => 0; // always pick the first remaining item, so tests are deterministic

test('picker: unused ids first and the seen list grows', () => {
  const a = pickFreshQuestionIds('science', 4, [], first, bank);
  assert.equal(a.ids.length, 4);
  assert.deepEqual(a.seen.sort(), a.ids.slice().sort());
  const b = pickFreshQuestionIds('science', 2, a.seen, first, bank);
  assert.equal(b.ids.length, 2);
  for (const id of b.ids) assert.ok(!a.ids.includes(id), `repeat ${id}`);
  assert.equal(b.seen.length, 6);
});

test('picker: when a topic runs out, leftovers come first and the topic resets', () => {
  const seen = [1, 2, 3, 4, 5];
  const r = pickFreshQuestionIds('science', 3, seen, first, bank);
  assert.equal(r.ids[0], 6);
  assert.equal(new Set(r.ids).size, 3);
  assert.ok(!r.seen.includes(6), 'the leftover belongs to the old pass');
  assert.equal(r.seen.length, 2);
  assert.deepEqual(r.seen, r.ids.slice(1));
});

test('picker: exact run-out keeps the full seen list, next pick resets', () => {
  const r = pickFreshQuestionIds('art', 4, [], first, bank);
  assert.equal(r.seen.length, 4);
  const n = pickFreshQuestionIds('art', 2, r.seen, first, bank);
  assert.equal(n.ids.length, 2);
  assert.equal(n.seen.length, 2);
});

test('picker: ignores stale or foreign ids in the seen list', () => {
  const r = pickFreshQuestionIds('art', 2, [1, 2, 999], first, bank);
  assert.equal(r.ids.length, 2);
  for (const id of r.ids) assert.ok(id >= 7);
  assert.ok(!r.seen.includes(999) && !r.seen.includes(1));
});

test('picker: asking for more than the topic holds returns every id once', () => {
  const r = pickFreshQuestionIds('art', 9, [], first, bank);
  assert.equal(r.ids.length, 4);
  assert.equal(new Set(r.ids).size, 4);
});

async function runRound(h, { kind, chatId, topic, questionCount }) {
  const g = await h.store.createGame({ kind, status: 'lobby', chatId, winMode: 'top', tieRule: 'split', maxPlayers: 50, questionCount, topic, amountMicro: 0, cutMicro: 0, prizeMicro: 0, applyCut: false });
  await h.store.addPlayer(g.id, { userId: 11, username: 'ann', name: 'ann' });
  const ok = await E.startGame(h.deps, g.id);
  assert.ok(ok, 'round started');
  return (await h.store.getGame(g.id)).questionIds;
}

for (const kind of ['pot', 'sponsored']) {
  test(`${kind} rounds: no repeats in a group until the topic runs out, then it resets`, async () => {
    const h = harness();
    const size = topicQuestions('science').length;
    assert.ok(size >= 5, 'bank has a science topic');
    const per = Math.min(5, size);
    const used = new Set();
    const rounds = Math.floor(size / per);
    for (let i = 0; i < rounds; i++) {
      const ids = await runRound(h, { kind, chatId: GROUP, topic: 'science', questionCount: per });
      for (const id of ids) {
        assert.ok(!used.has(id), `question ${id} repeated in round ${i + 1}`);
        used.add(id);
      }
    }
    const seenBefore = await h.store.getSeenQuestions(GROUP, 'science');
    assert.equal(seenBefore.length, rounds * per);
    const next = await runRound(h, { kind, chatId: GROUP, topic: 'science', questionCount: per });
    assert.equal(next.length, per);
    assert.equal(new Set(next).size, per, 'no repeats inside one round');
    const leftovers = topicQuestions('science').map((q) => q.id).filter((id) => !used.has(id));
    for (const id of leftovers) assert.ok(next.includes(id), `unused question ${id} comes first`);
    const seenAfter = await h.store.getSeenQuestions(GROUP, 'science');
    assert.ok(seenAfter.length <= per, 'seen list was reset');
  });
}

test('seen lists are per group and per topic', async () => {
  const h = harness();
  const a = await runRound(h, { kind: 'pot', chatId: GROUP, topic: 'science', questionCount: 3 });
  const b = await runRound(h, { kind: 'pot', chatId: OTHER, topic: 'science', questionCount: 3 });
  assert.deepEqual(b, a, 'a fresh group starts its own pass (same deterministic pick)');
  await runRound(h, { kind: 'pot', chatId: GROUP, topic: 'general', questionCount: 3 });
  assert.equal((await h.store.getSeenQuestions(GROUP, 'science')).length, 3);
  assert.equal((await h.store.getSeenQuestions(GROUP, 'general')).length, 3);
  assert.equal((await h.store.getSeenQuestions(OTHER, 'science')).length, 3);
});

test('a seen-list read failure does not stop the round', async () => {
  const h = harness();
  h.store.getSeenQuestions = async () => { throw new Error('kv down'); };
  const ids = await runRound(h, { kind: 'pot', chatId: GROUP, topic: 'science', questionCount: 3 });
  assert.equal(ids.length, 3);
});
