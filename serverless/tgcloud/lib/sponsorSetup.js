// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure rules for a sponsored game's setup: the DM interview (topic, length, payout, amount) and the
// prize. No house cut: the prize is the full amount.

import { QUESTION_MIN, SPONSOR_OPTIONS } from './config.js';
import { listTopics, topicQuestions } from './questions.js';

export function defaultSetup(amountMicro = 0) {
  const length = SPONSOR_OPTIONS.lengths.find((x) => x.def).v;
  return { amountMicro: amountMicro ?? 0, winMode: 'top', tieRule: 'split', maxPlayers: SPONSOR_OPTIONS.maxPlayers, questionCount: length, topic: 'general' };
}

/** Validate a sponsor amount. Returns an error code or null. */
export function amountError(amountMicro, minMicro) {
  if (amountMicro === null || amountMicro === undefined || !Number.isFinite(amountMicro)) return 'bad_amount';
  if (amountMicro < minMicro) return 'under_min';
  return null;
}

/** The interview's payout answer for a setup: last | top3 | top. */
export function payOf(setup) {
  if (setup.winMode === 'last') return 'last';
  if (setup.winMode === 'top3') return 'top3';
  return 'top';
}

/**
 * Apply one interview answer. Fields: o topic, q length, w payout, a amount (micro).
 * Returns the new setup, or null when the value is not allowed. `pickTopic` resolves "Surprise me".
 */
export function applyChoice(setup, field, value, { minMicro = 0, pickTopic } = {}) {
  const s = { ...setup };
  switch (field) {
    case 'o': {
      if (value === 'any') {
        s.topic = pickTopic ? pickTopic() : 'general';
        return s;
      }
      const t = sponsorTopics().find((x) => x.key === String(value).toLowerCase());
      if (!t) return null;
      s.topic = t.key;
      return s;
    }
    case 'q': {
      const n = Number(value);
      if (!SPONSOR_OPTIONS.lengths.some((x) => x.v === n)) return null;
      s.questionCount = n;
      return s;
    }
    case 'w':
      if (value === 'last') Object.assign(s, { winMode: 'last', tieRule: 'fastest' });
      else if (value === 'top3') Object.assign(s, { winMode: 'top3', tieRule: 'split' });
      else if (value === 'top') Object.assign(s, { winMode: 'top', tieRule: 'split' });
      else return null;
      return s;
    case 'a': {
      const n = Number(value);
      if (amountError(n, minMicro)) return null;
      s.amountMicro = n;
      return s;
    }
    default:
      return null;
  }
}

/** Topics a sponsor can pick: ones with enough questions for the shortest game. */
export function sponsorTopics() {
  return listTopics().filter((t) => t.count >= QUESTION_MIN);
}

/** Questions actually available for the topic (a small topic caps the count). */
export function effectiveQuestionCount(setup) {
  return Math.min(setup.questionCount, topicQuestions(setup.topic).length);
}

/** What the sponsor sees before funding. The prize is the whole amount: no house cut. */
export function preview(setup) {
  return { grossMicro: setup.amountMicro, cutMicro: 0, prizeMicro: setup.amountMicro, questions: effectiveQuestionCount(setup) };
}
