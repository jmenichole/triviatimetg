// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { Question } from '../src/questions';
import { funderTopicBank, listTopics, paidTopicBank } from '../src/topics';

const bank: Question[] = [
  { q: 'g1', options: ['a', 'b'], answer: 0, category: 'Geography' },
  { q: 'g2', options: ['a', 'b'], answer: 0, category: 'Geography' },
  { q: 's1', options: ['a', 'b'], answer: 0, category: 'Science' },
  { q: 'gen', options: ['a', 'b'], answer: 0, category: 'General' },
  { q: 'none', options: ['a', 'b'], answer: 0 },
];

describe('paid topics', () => {
  it('uses the whole bank for general trivia', () => {
    const pick = paidTopicBank(bank, 'general');
    expect(pick?.key).toBe('general');
    expect(pick?.label).toBe('General trivia');
    expect(pick?.questions).toHaveLength(bank.length);
  });

  it('uses one alternate category when a buy-in round asks for it', () => {
    const pick = paidTopicBank(bank, 'Science');
    expect(pick?.key).toBe('science');
    expect(pick?.label).toBe('Science');
    expect(pick?.questions.map((q) => q.q)).toEqual(['s1']);
  });

  it('treats an empty topic or the General category as general trivia', () => {
    expect(paidTopicBank(bank, 'General')?.key).toBe('general');
    expect(paidTopicBank(bank, '')?.key).toBe('general');
    expect(paidTopicBank(bank, undefined)?.questions).toHaveLength(bank.length);
  });

  it('rejects an unknown alternate topic', () => {
    expect(paidTopicBank(bank, 'Cooking')).toBeNull();
  });
});

describe('funder topics', () => {
  it('uses general trivia when no funder names a topic', () => {
    const pick = funderTopicBank(bank, []);
    expect(pick.key).toBe('general');
    expect(pick.label).toBe('General trivia');
    expect(pick.questions).toHaveLength(bank.length);
  });

  it('uses the union of the topics funders chose', () => {
    const pick = funderTopicBank(bank, ['science', 'Geography', 'science']);
    expect(pick.key).toBe('geography+science');
    expect(pick.label).toBe('Geography + Science');
    expect(pick.questions.map((q) => q.q).sort()).toEqual(['g1', 'g2', 's1']);
  });

  it('drops general and unknown names when a real topic was chosen', () => {
    const pick = funderTopicBank(bank, ['general', 'nope', 'science']);
    expect(pick.key).toBe('science');
    expect(pick.questions.map((q) => q.q)).toEqual(['s1']);
  });

  it('falls back to general trivia when every named topic is unknown', () => {
    const pick = funderTopicBank(bank, ['nope', 'general']);
    expect(pick.key).toBe('general');
    expect(pick.questions).toHaveLength(bank.length);
  });
});

describe('listTopics', () => {
  it('lists alternate categories and skips the general bucket', () => {
    expect(listTopics(bank).map((t) => t.key)).toEqual(['geography', 'science']);
    expect(listTopics(bank).find((t) => t.key === 'geography')?.count).toBe(2);
  });
});
