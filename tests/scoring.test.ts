// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { AnswerRecord, canAnswer, computeStandings, groupTies } from '../src/scoring';

const T = 15_000;
const a = (username: string, qIndex: number, correct: boolean, ms: number): AnswerRecord => ({ username, qIndex, correct, ms });

describe('computeStandings', () => {
  it('ranks by correct answers first', () => {
    const s = computeStandings(['ann', 'ben'], [a('ann', 0, true, 9000), a('ann', 1, true, 9000), a('ben', 0, true, 100), a('ben', 1, false, 100)], 2, T);
    expect(s.map((x) => x.username)).toEqual(['ann', 'ben']);
    expect(s[0].score).toBe(2);
  });

  it('breaks score ties by total answer time (fastest wins)', () => {
    const s = computeStandings(['ann', 'ben'], [a('ann', 0, true, 4000), a('ann', 1, false, 3000), a('ben', 0, true, 2000), a('ben', 1, false, 2500)], 2, T);
    expect(s[0].username).toBe('ben');
    expect(s[0].totalMs).toBe(4500);
    expect(s[1].totalMs).toBe(7000);
  });

  it('counts unanswered questions as the full timer, so skipping is never faster', () => {
    const s = computeStandings(['ann', 'ben'], [a('ann', 0, true, 1000), a('ben', 0, true, 1000), a('ben', 1, false, 14000)], 2, T);
    expect(s.find((x) => x.username === 'ann')!.totalMs).toBe(16000);
    expect(s[0].username).toBe('ben');
  });

  it('keeps only the first answer per player per question and ignores non-players', () => {
    const s = computeStandings(['ann'], [a('ann', 0, false, 500), a('ann', 0, true, 600), a('zed', 0, true, 1)], 1, T);
    expect(s).toHaveLength(1);
    expect(s[0].score).toBe(0);
  });

  it('clamps answer times to the timer', () => {
    const s = computeStandings(['ann'], [a('ann', 0, true, 99_999)], 1, T);
    expect(s[0].totalMs).toBe(T);
  });

  it('groups exact ties to the millisecond', () => {
    const s = computeStandings(['ann', 'ben', 'cat'], [a('ann', 0, true, 1234), a('ben', 0, true, 1234), a('cat', 0, true, 1235)], 1, T);
    const g = groupTies(s);
    expect(g.map((x) => x.map((y) => y.username))).toEqual([['ann', 'ben'], ['cat']]);
  });

  it('is deterministic regardless of input order', () => {
    const ans = [a('ann', 0, true, 1000), a('ben', 0, true, 900), a('cat', 0, false, 100)];
    const s1 = computeStandings(['ann', 'ben', 'cat'], ans, 1, T);
    const s2 = computeStandings(['cat', 'ben', 'ann'], [...ans].reverse(), 1, T);
    expect(s1).toEqual(s2);
  });
});

describe('canAnswer', () => {
  const base = { active: true, currentQ: 2, open: true, players: new Set(['ann', 'ben']), answered: new Set(['ben']) };
  it('accepts a registered player once per question', () => {
    expect(canAnswer(base, 'Ann', 2)).toBe('ok');
    expect(canAnswer(base, 'ben', 2)).toBe('already');
  });
  it('rejects non-players, missing usernames, stale and closed questions', () => {
    expect(canAnswer(base, 'zed', 2)).toBe('not_player');
    expect(canAnswer(base, undefined, 2)).toBe('not_player');
    expect(canAnswer(base, 'ann', 1)).toBe('stale');
    expect(canAnswer({ ...base, open: false }, 'ann', 2)).toBe('closed');
    expect(canAnswer({ ...base, active: false }, 'ann', 2)).toBe('closed');
  });
});
