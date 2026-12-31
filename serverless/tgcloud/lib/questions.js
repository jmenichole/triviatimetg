// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Question bank access, topics and picking. Randomness only picks which questions appear and their
// order; it never touches scoring.

import { QUESTION_BANK } from './questionBank.js';

export const GENERAL = 'general';

export function validateQuestion(q) {
  return (
    q && typeof q.q === 'string' && q.q.trim() && Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= 6 &&
    Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length
  );
}

/** Topics in the bank with their counts. "General" here means the whole bank. */
export function listTopics(bank = QUESTION_BANK) {
  const map = new Map();
  for (const q of bank) {
    const key = String(q.category ?? '').trim().toLowerCase();
    if (!key || key === GENERAL) continue;
    const cur = map.get(key);
    if (cur) cur.count++;
    else map.set(key, { key, label: String(q.category).trim(), count: 1 });
  }
  return [{ key: GENERAL, label: 'General trivia', count: bank.length }, ...[...map.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))];
}

export function topicLabel(key, bank = QUESTION_BANK) {
  return listTopics(bank).find((t) => t.key === String(key ?? '').toLowerCase())?.label ?? 'General trivia';
}

export function topicQuestions(key, bank = QUESTION_BANK) {
  const k = String(key ?? '').trim().toLowerCase();
  if (!k || k === GENERAL) return bank.slice();
  return bank.filter((q) => String(q.category ?? '').trim().toLowerCase() === k);
}

function defaultRand(maxExclusive) {
  const c = globalThis.crypto;
  if (c?.getRandomValues) {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

export function shuffled(items, rand = defaultRand) {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Pick up to `count` question ids for a topic. Returns ids (stored on the game). */
export function pickQuestionIds(topic, count, rand = defaultRand, bank = QUESTION_BANK) {
  return shuffled(topicQuestions(topic, bank), rand).slice(0, Math.max(0, count)).map((q) => q.id);
}

/**
 * Pick up to `count` ids for a topic, unused ones first. `seen` is the ids this group already got for
 * the topic. When too few unused ones are left, the topic starts over: the leftovers come first and
 * the rest come from a fresh pass that skips them. Returns { ids, seen } with the seen list to save.
 */
export function pickFreshQuestionIds(topic, count, seen = [], rand = defaultRand, bank = QUESTION_BANK) {
  const want = Math.max(0, count);
  const pool = topicQuestions(topic, bank).map((q) => q.id);
  const inPool = new Set(pool);
  const seenSet = new Set((Array.isArray(seen) ? seen : []).map(Number).filter((id) => inPool.has(id)));
  const unused = shuffled(pool.filter((id) => !seenSet.has(id)), rand);
  if (unused.length >= want) {
    const ids = unused.slice(0, want);
    return { ids, seen: [...seenSet, ...ids] };
  }
  const first = unused;
  const taken = new Set(first);
  const rest = shuffled(pool.filter((id) => !taken.has(id)), rand).slice(0, want - first.length);
  return { ids: [...first, ...rest], seen: rest.slice() };
}

const BY_ID = new Map(QUESTION_BANK.map((q) => [q.id, q]));
export function questionById(id) {
  return BY_ID.get(Number(id)) ?? null;
}
