// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degens Against Decency deck: prompt cards (with a _____ blank) and answer cards, kept in
// data/dad-deck.json so the copy can change without touching code. Validated on load.

import { randomInt } from 'node:crypto';
import fs from 'node:fs';

export const BLANK = '_____';

export interface DadCard {
  id: string;
  text: string;
}

export interface DadDeck {
  prompts: DadCard[];
  answers: DadCard[];
}

/** Random number in [0, 1). Injected so tests can make the shuffle predictable. */
export type Rng = () => number;

export const cryptoRng: Rng = () => randomInt(0, 2 ** 32) / 2 ** 32;

/** Fisher-Yates shuffle into a new array. */
export function shuffle<T>(items: readonly T[], rng: Rng = cryptoRng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

function cleanList(raw: unknown, what: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(`dad deck: "${what}" must be a non-empty array`);
  const seen = new Set<string>();
  return raw.map((v, i) => {
    if (typeof v !== 'string' || !v.trim()) throw new Error(`dad deck: ${what}[${i}] must be text`);
    const t = v.trim();
    if (t.length > 160) throw new Error(`dad deck: ${what}[${i}] is too long`);
    if (EMOJI.test(t)) throw new Error(`dad deck: ${what}[${i}] has an emoji`);
    const k = t.toLowerCase();
    if (seen.has(k)) throw new Error(`dad deck: duplicate ${what} card "${t}"`);
    seen.add(k);
    return t;
  });
}

export function validateDeck(raw: unknown): DadDeck {
  const r = (raw ?? {}) as { prompts?: unknown; answers?: unknown };
  const prompts = cleanList(r.prompts, 'prompts');
  const answers = cleanList(r.answers, 'answers');
  return {
    prompts: prompts.map((text, i) => ({ id: `p${i}`, text })),
    answers: answers.map((text, i) => ({ id: `a${i}`, text })),
  };
}

export function loadDeck(file: string): DadDeck {
  return validateDeck(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The prompt with the answer dropped into the blank (or tacked on when the prompt has no blank). */
export function fillPrompt(prompt: string, answer: string): string {
  const a = answer.replace(/\.$/, '');
  return prompt.includes(BLANK) ? prompt.replace(BLANK, a) : `${prompt} ${a}`;
}
