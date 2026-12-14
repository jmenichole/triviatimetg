// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import { randomInt } from 'node:crypto';
import fs from 'node:fs';

export interface Question {
  q: string;
  options: string[];
  answer: number; // index into options
  category?: string;
}

export function validateQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) throw new Error('questions file must be a JSON array');
  return raw.map((item, i) => {
    const q = item as Question;
    if (typeof q.q !== 'string' || !q.q.trim()) throw new Error(`question ${i}: missing "q"`);
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) throw new Error(`question ${i}: needs 2-6 options`);
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) throw new Error(`question ${i}: bad answer index`);
    if (new Set(q.options.map((o) => o.trim().toLowerCase())).size !== q.options.length) throw new Error(`question ${i}: duplicate options`);
    return q;
  });
}

export function loadQuestions(file: string): Question[] {
  return validateQuestions(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/**
 * Fisher-Yates shuffle using crypto randomness. Randomness only ever chooses which questions
 * appear and in what order; it never touches scoring or who wins.
 */
export function shuffled<T>(items: readonly T[], rand: (maxExclusive: number) => number = randomInt): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pickRound(bank: Question[], count: number): Question[] {
  return shuffled(bank).slice(0, Math.min(count, bank.length));
}
