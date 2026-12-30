// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure rules for a sponsored game's setup: what the sponsor may pick, and what the prize will be.

import { QUESTION_MAX, QUESTION_MIN, SPONSOR_OPTIONS } from './config.js';
import { cutFor } from './prizes.js';
import { listTopics, topicQuestions } from './questions.js';

export function defaultSetup(amountMicro) {
  return { amountMicro, winMode: 'top', tieRule: 'split', maxPlayers: 25, questionCount: 10, topic: 'general', applyCut: true };
}

/** Validate a sponsor amount. Returns an error code or null. */
export function amountError(amountMicro, minMicro) {
  if (amountMicro === null || amountMicro === undefined || !Number.isFinite(amountMicro)) return 'bad_amount';
  if (amountMicro < minMicro) return 'under_min';
  return null;
}

/** Apply one setup choice. Returns the new setup, or null when the value is not allowed. */
export function applyChoice(setup, field, value) {
  const s = { ...setup };
  switch (field) {
    case 'm':
      if (!SPONSOR_OPTIONS.winModes.includes(value)) return null;
      s.winMode = value;
      return s;
    case 't':
      if (!SPONSOR_OPTIONS.tieRules.includes(value)) return null;
      s.tieRule = value;
      return s;
    case 'p': {
      const n = Number(value);
      if (!SPONSOR_OPTIONS.maxPlayers.includes(n)) return null;
      s.maxPlayers = n;
      return s;
    }
    case 'q': {
      const n = Number(value);
      if (!Number.isInteger(n) || n < QUESTION_MIN || n > QUESTION_MAX) return null;
      s.questionCount = n;
      return s;
    }
    case 'o': {
      const t = sponsorTopics().find((x) => x.key === String(value).toLowerCase());
      if (!t) return null;
      s.topic = t.key;
      return s;
    }
    case 'c':
      if (value !== '1' && value !== '0') return null;
      s.applyCut = value === '1';
      return s;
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

/** What the sponsor sees before funding: the after-cut prize. */
export function preview(setup, cutBps) {
  const c = cutFor(setup.amountMicro, cutBps, setup.applyCut);
  return { ...c, questions: effectiveQuestionCount(setup) };
}
