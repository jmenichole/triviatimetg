// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { GameApi, GameOptions, TriviaGame } from '../src/game';
import { Question } from '../src/questions';

const qs: Question[] = [
  { q: '1+1?', options: ['1', '2', '3', '4'], answer: 1 },
  { q: '2+2?', options: ['4', '5', '6', '7'], answer: 0 },
];

function fakeApi() {
  const sent: string[] = [];
  const api: GameApi = {
    sendMessage: async (_c, text) => {
      sent.push(text);
      return { message_id: sent.length };
    },
    editMessageText: async () => true,
  };
  return { api, sent };
}

/** A controllable clock so timing checks are exact. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, set: (v: number) => (t = v), add: (d: number) => (t += d) };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function miniGame(players: string[], timerMs: number, opts: Partial<GameOptions> = {}) {
  const { api, sent } = fakeApi();
  const c = clock();
  const g = new TriviaGame(api, -100, 9, 'Round #9', players, qs, timerMs, { mode: 'miniapp', gapMs: 10, now: c.now, ...opts });
  return { g, c, sent };
}

describe('Mini App game: server-owned timing', () => {
  it('measures response time on the server and refuses answers after the timer', async () => {
    const { g, c } = miniGame(['ann', 'ben'], 15_000);
    const run = g.run();
    await wait(5);
    const opened = c.now();
    c.set(opened + 4_200);
    expect(g.submit({ username: 'ann' }, 0, 1).ok).toBe(true);
    c.set(opened + 15_000);
    expect(g.submit({ username: 'ben' }, 0, 1).ok).toBe(true); // exactly at the limit still counts
    g.cancel();
    const res = await run;
    expect(res.cancelled).toBe(true);
    // ann's time is the server delta, not anything the client said
    expect(res.standings.find((s) => s.username === 'ann')!.totalMs).toBe(4_200 + 15_000);
  });

  it('rejects an answer that arrives after 15 s even if the question is still nominally open', async () => {
    const { g, c } = miniGame(['ann'], 15_000);
    const run = g.run();
    await wait(5);
    c.add(15_001);
    expect(g.submit({ username: 'ann' }, 0, 1)).toMatchObject({ ok: false, code: 'closed' });
    g.cancel();
    await run;
  });

  it('closes the question when the server timer ends and rejects stale question indexes', async () => {
    const { g } = miniGame(['ann'], 40);
    const run = g.run();
    await wait(5);
    expect(g.submit({ username: 'ann' }, 1, 0)).toMatchObject({ ok: false, code: 'stale' });
    await wait(60); // Q1 closed, Q2 open
    expect(g.submit({ username: 'ann' }, 0, 1)).toMatchObject({ ok: false, code: 'stale' });
    expect(g.submit({ username: 'ann' }, 1, 0).ok).toBe(true);
    await run;
    expect(g.submit({ username: 'ann' }, 1, 0)).toMatchObject({ ok: false, code: 'closed' });
  });

  it('waits leadMs before question 1 and does not accept answers in the lobby', async () => {
    const { g } = miniGame(['ann'], 1_000, { leadMs: 60 });
    const run = g.run();
    await wait(5);
    expect(g.view({ username: 'ann' }).phase).toBe('lobby');
    expect(g.view({ username: 'ann' }).question).toBeNull();
    expect(g.submit({ username: 'ann' }, 0, 1).ok).toBe(false);
    await wait(80);
    expect(g.view({ username: 'ann' }).phase).toBe('question');
    g.cancel();
    await run;
  });

  it('does not post questions to the group in Mini App mode', async () => {
    const { g, sent } = miniGame(['ann'], 20);
    await g.run();
    expect(sent).toEqual([]);
  });
});

describe('Mini App game: one answer per question', () => {
  it('keeps only the first answer from each player on each question', async () => {
    const { g } = miniGame(['ann'], 1_000);
    const run = g.run();
    await wait(5);
    expect(g.submit({ username: 'Ann' }, 0, 0).ok).toBe(true);
    expect(g.submit({ username: 'ann' }, 0, 1)).toMatchObject({ ok: false, code: 'already' });
    expect(g.view({ username: 'ann' }).myAnswer).toBe(0);
    g.cancel();
    const res = await run;
    expect(res.standings[0].score).toBe(0); // the first (wrong) answer stands
  });

  it('rejects out-of-range and non-integer options without using up the answer', async () => {
    const { g } = miniGame(['ann'], 1_000);
    const run = g.run();
    await wait(5);
    expect(g.submit({ username: 'ann' }, 0, 7)).toMatchObject({ ok: false, code: 'invalid' });
    expect(g.submit({ username: 'ann' }, 0, 1.5)).toMatchObject({ ok: false, code: 'invalid' });
    expect(g.submit({ username: 'ann' }, 0, 1).ok).toBe(true);
    g.cancel();
    await run;
  });
});

describe('Mini App game: eligibility', () => {
  it('only credited paid-round players can answer', async () => {
    const { g } = miniGame(['ann'], 1_000);
    const run = g.run();
    await wait(5);
    expect(g.isEligible({ username: 'ann', id: 1 })).toBe(true);
    expect(g.isEligible({ username: 'zed', id: 2 })).toBe(false);
    expect(g.submit({ username: 'zed', id: 2 }, 0, 1)).toMatchObject({ ok: false, code: 'not_player' });
    expect(g.submit({ id: 3 }, 0, 1)).toMatchObject({ ok: false, code: 'no_username' });
    expect(g.join({ username: 'zed', id: 2 })).toBe(false);
    expect(g.view({ username: 'zed' })).toMatchObject({ eligible: false, canJoin: false });
    g.cancel();
    await run;
  });

  it('refuses a credited username when the Telegram user ID does not match the entry', async () => {
    const { g } = miniGame(['ann'], 1_000, { playerIds: new Map([['ann', 111]]) });
    const run = g.run();
    await wait(5);
    expect(g.submit({ username: 'ann', id: 222 }, 0, 1)).toMatchObject({ ok: false, code: 'not_player' });
    expect(g.submit({ username: 'ann', id: 111 }, 0, 1).ok).toBe(true);
    g.cancel();
    await run;
  });

  it('a free Big Game lets anyone with a username join and answer, and records them', async () => {
    const { g } = miniGame([], 1_000, { openJoin: true });
    expect(g.isEligible({ username: 'early' })).toBe(false); // not running yet
    const run = g.run();
    await wait(5);
    expect(g.view({ username: 'zed', id: 5 })).toMatchObject({ eligible: false, canJoin: true });
    expect(g.submit({ username: 'zed', id: 5 }, 0, 1).ok).toBe(true);
    expect(g.join({ username: 'amy', id: 6 })).toBe(true);
    expect(g.submit({ id: 7 }, 0, 1)).toMatchObject({ ok: false, code: 'no_username' });
    expect([...g.lateJoiners()]).toEqual([
      ['zed', 5],
      ['amy', 6],
    ]);
    g.cancel();
    const res = await run;
    expect(res.standings.map((s) => s.username).sort()).toEqual(['amy', 'zed']);
  });
});

describe('Mini App game: what the client sees', () => {
  it('never includes the correct answer while a question is open, and reveals it after it closes', async () => {
    const { g } = miniGame(['ann'], 40, { gapMs: 200 });
    const run = g.run();
    await wait(5);
    g.submit({ username: 'ann' }, 0, 1);
    const open = g.view({ username: 'ann' });
    expect(open.phase).toBe('question');
    expect(open.reveal).toBeNull();
    expect(JSON.stringify(open)).not.toMatch(/"answer"/);
    expect(open.myScore).toBe(0); // score only counts closed questions
    await wait(60);
    const closed = g.view({ username: 'ann' });
    expect(closed.phase).toBe('reveal');
    expect(closed.reveal).toEqual({ answer: 1, correctCount: 1 });
    expect(closed.myScore).toBe(1);
    g.cancel();
    await run;
  });
});
