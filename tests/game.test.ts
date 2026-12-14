// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { GameApi, TriviaGame } from '../src/game';
import { Question } from '../src/questions';

const qs: Question[] = [
  { q: '1+1?', options: ['1', '2', '3', '4'], answer: 1 },
  { q: '2+2?', options: ['4', '5', '6', '7'], answer: 0 },
];

function fakeApi() {
  let id = 0;
  const sent: string[] = [];
  const api: GameApi = {
    sendMessage: async (_c, text) => {
      sent.push(text);
      return { message_id: ++id };
    },
    editMessageText: async () => true,
  };
  return { api, sent };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('TriviaGame', () => {
  it('only registered players can answer, once per question, and the winner is by score then speed', async () => {
    const { api } = fakeApi();
    const g = new TriviaGame(api, -100, 1, 'Test', ['ann', 'ben'], qs, 120, 10);
    const run = g.run();
    await wait(20);
    expect(g.answer('zed', 0, 1)).toMatch(/not in this game/);
    expect(g.answer(undefined, 0, 1)).toMatch(/username/);
    expect(g.answer('ann', 0, 1)).toMatch(/Locked in/);
    expect(g.answer('ann', 0, 2)).toMatch(/already/);
    await wait(30);
    expect(g.answer('ben', 0, 1)).toMatch(/Locked in/);
    await wait(130); // question 2 now
    expect(g.answer('ben', 0, 1)).toMatch(/Time is up/);
    expect(g.answer('ben', 1, 0)).toMatch(/Locked in/);
    expect(g.answer('ann', 1, 0)).toMatch(/Locked in/);
    const res = await run;
    expect(res.cancelled).toBe(false);
    expect(res.standings[0].score).toBe(2);
    expect(res.standings[1].score).toBe(2);
    // ann answered Q1 ~30ms sooner; Q2 ben answered first by microseconds, so check totals decide.
    expect(res.standings[0].totalMs).toBeLessThanOrEqual(res.standings[1].totalMs);
  });

  it('can be cancelled mid-question', async () => {
    const { api } = fakeApi();
    const g = new TriviaGame(api, -100, 2, 'Test', ['ann'], qs, 5_000, 10);
    const run = g.run();
    await wait(20);
    g.cancel();
    const res = await run;
    expect(res.cancelled).toBe(true);
  });
});
