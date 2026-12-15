// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Paid rounds play general trivia or one alternate category. Big Game funders name the categories.

import { Question } from './questions';

export const GENERAL_TOPIC = 'general';

export interface TopicPick {
  key: string;
  label: string;
  questions: Question[];
}

export interface TopicInfo {
  key: string;
  label: string;
  count: number;
}

export function normalizeTopic(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

function categoryKey(q: Question): string {
  return (q.category ?? '').trim().toLowerCase();
}

/** Alternate categories in the bank. "General" is the whole bank, not its own topic. */
export function listTopics(bank: readonly Question[]): TopicInfo[] {
  const map = new Map<string, TopicInfo>();
  for (const q of bank) {
    const key = categoryKey(q);
    if (!key || key === GENERAL_TOPIC) continue;
    const cur = map.get(key);
    if (cur) cur.count += 1;
    else map.set(key, { key, label: (q.category ?? key).trim(), count: 1 });
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Question set for a buy-in round.
 * `general` (or blank) is the whole bank. Any other known category is the alternate topic.
 * Unknown names return null so the caller can keep the previous setting.
 */
export function paidTopicBank(bank: readonly Question[], topic: string | null | undefined): TopicPick | null {
  const key = normalizeTopic(topic);
  if (!key || key === GENERAL_TOPIC) return { key: GENERAL_TOPIC, label: 'General trivia', questions: bank.slice() };
  const questions = bank.filter((q) => categoryKey(q) === key);
  if (!questions.length) return null;
  return { key, label: (questions[0].category ?? key).trim(), questions };
}

/**
 * Question set for a Big Game. Each funder may name one category; the game uses the union.
 * A missing list, "general", or only unknown names stays on the full bank.
 */
export function funderTopicBank(bank: readonly Question[], topics: readonly string[]): TopicPick {
  const known = new Set(listTopics(bank).map((t) => t.key));
  const wanted = new Set<string>();
  for (const raw of topics) {
    const key = normalizeTopic(raw);
    if (key && key !== GENERAL_TOPIC && known.has(key)) wanted.add(key);
  }
  if (wanted.size === 0) return { key: GENERAL_TOPIC, label: 'General trivia', questions: bank.slice() };
  const chosen = listTopics(bank).filter((t) => wanted.has(t.key));
  return {
    key: chosen.map((t) => t.key).join('+'),
    label: chosen.map((t) => t.label).join(' + '),
    questions: bank.filter((q) => wanted.has(categoryKey(q))),
  };
}
