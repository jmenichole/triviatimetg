// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degens Against Decency round logic and deck: judge rotation, judge never plays, full hand after
// judging, anonymous shuffled answers, scoring to the target, player limits, and deck hygiene.
import { describe, expect, it } from 'vitest';
import { BLANK, DadDeck, fillPrompt, loadDeck, validateDeck } from '../src/dadDeck';
import { clampTarget, DAD_MAX_PLAYERS, DadGame, HAND_SIZE, JUDGE_NOTE } from '../src/dadGame';
import { splitDadPool } from '../src/dadRunner';

/** Small seeded RNG so shuffles are repeatable. */
function seeded(seed = 42): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const deck: DadDeck = loadDeck('data/dad-deck.json');
const P = (id: number) => ({ id, username: `p${id}` });

function started(n = 3, target = 5, seed = 1): DadGame {
  const g = new DadGame(1, deck, { target, rng: seeded(seed) });
  for (let i = 1; i <= n; i++) g.join(P(i));
  expect(g.startRound().ok).toBe(true);
  return g;
}

/** Every non-judge plays their first card. */
function everyonePlays(g: DadGame): void {
  for (const p of g.players) if (p.id !== g.judge()!.id) expect(g.submit(p, g.round, g.hand(p.id)[0].id).ok).toBe(true);
}

describe('deck', () => {
  it('loads from the data file with real content', () => {
    expect(deck.prompts.length).toBeGreaterThanOrEqual(60);
    expect(deck.answers.length).toBeGreaterThanOrEqual(150);
  });

  it('has no emoji, no buy-in, no outside brand, and blanks in prompts', () => {
    const all = [...deck.prompts, ...deck.answers].map((c) => c.text).join('\n');
    expect(all).not.toMatch(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u);
    expect(all).not.toMatch(/buy[- ]?in|tiltcheck|discord/i);
    expect(deck.prompts.every((p) => p.text.includes(BLANK))).toBe(true);
  });

  it('rejects broken decks', () => {
    expect(() => validateDeck({ prompts: [], answers: ['x'] })).toThrow();
    expect(() => validateDeck({ prompts: ['a _____'], answers: ['x', 'X'] })).toThrow(/duplicate/);
  });

  it('fills the blank', () => {
    expect(fillPrompt('My villain origin story is _____.', 'a Limewire virus')).toBe('My villain origin story is a Limewire virus.');
  });
});

describe('lobby', () => {
  it('needs 3 players to start', () => {
    const g = new DadGame(1, deck);
    g.join(P(1));
    g.join(P(2));
    expect(g.canStart()).toBe(false);
    expect(g.startRound().ok).toBe(false);
    g.join(P(3));
    expect(g.startRound().ok).toBe(true);
  });

  it('caps the table, needs a username, and closes once dealt', () => {
    const g = new DadGame(1, deck);
    for (let i = 1; i <= DAD_MAX_PLAYERS; i++) expect(g.join(P(i))).toBe('joined');
    expect(g.join(P(99))).toBe('full');
    expect(g.join(P(1))).toBe('already');
    expect(new DadGame(2, deck).join({ id: 5 })).toBe('no_username');
    g.startRound();
    expect(g.join(P(100))).toBe('closed');
  });

  it('clamps the target to 1-15', () => {
    expect(clampTarget(0)).toBe(1);
    expect(clampTarget(99)).toBe(15);
    expect(clampTarget('x')).toBe(5);
  });
});

describe('rounds', () => {
  it('rotates the judge in join order', () => {
    const g = started(4);
    const judges: number[] = [];
    for (let r = 0; r < 5; r++) {
      judges.push(g.judge()!.id);
      everyonePlays(g);
      g.closeSubmissions();
      g.judgeTimedOut();
      g.startRound();
    }
    expect(judges).toEqual([1, 2, 3, 4, 1]);
  });

  it('the judge cannot submit and sees no hand', () => {
    const g = started();
    const judge = g.judge()!;
    const r = g.submit(judge, g.round, g.hand(judge.id)[0].id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('judge');
    const v = g.view(judge);
    expect(v.isJudge).toBe(true);
    expect(v.hand).toEqual([]);
    expect(v.note).toBe(JUDGE_NOTE);
    expect(g.view(P(2)).hand).toHaveLength(HAND_SIZE);
  });

  it('the judge keeps a full hand server side and gets it back when the role rotates', () => {
    const g = started();
    const judge = g.judge()!;
    const before = g.hand(judge.id).map((c) => c.id);
    everyonePlays(g);
    g.closeSubmissions();
    g.pick(judge, g.round, 0);
    expect(g.hand(judge.id).map((c) => c.id)).toEqual(before);
    g.startRound();
    expect(g.judge()!.id).not.toBe(judge.id);
    const v = g.view(judge);
    expect(v.isJudge).toBe(false);
    expect(v.hand).toHaveLength(HAND_SIZE);
    // Players who played drew back up too.
    for (const p of g.players) expect(g.hand(p.id)).toHaveLength(HAND_SIZE);
  });

  it('never deals the same card twice at once', () => {
    const g = started(10);
    for (let r = 0; r < 30; r++) {
      const ids = g.players.flatMap((p) => g.hand(p.id).map((c) => c.id));
      expect(new Set(ids).size).toBe(ids.length);
      everyonePlays(g);
      g.closeSubmissions();
      g.judgeTimedOut();
      if (g.phase !== 'between') break;
      g.startRound();
    }
  });

  it('rejects a second card, a card not in hand, and a stale round', () => {
    const g = started();
    const p = g.players.find((x) => x.id !== g.judge()!.id)!;
    expect(g.submit(p, g.round, 'a99999').ok).toBe(false);
    expect(g.submit(p, g.round + 1, g.hand(p.id)[0].id).ok).toBe(false);
    expect(g.submit(p, g.round, g.hand(p.id)[0].id).ok).toBe(true);
    expect(g.submit(p, g.round, g.hand(p.id)[0].id).ok).toBe(false);
    expect(g.submit(P(77), g.round, 'a1').ok).toBe(false);
  });

  it('shows the judge shuffled answers with no names', () => {
    // Over many seeds the first answer is not always the first submitter's: the order is shuffled.
    const firstIsFirstSubmitter: boolean[] = [];
    for (let seed = 1; seed <= 12; seed++) {
      const g = started(6, 5, seed);
      const order: string[] = [];
      for (const p of g.players) {
        if (p.id === g.judge()!.id) continue;
        const c = g.hand(p.id)[0];
        order.push(fillPrompt(g.prompt!.text, c.text));
        g.submit(p, g.round, c.id);
      }
      expect(g.closeSubmissions()).toBe(5);
      const v = g.view(g.judge()!);
      expect([...v.entries].sort()).toEqual([...order].sort());
      firstIsFirstSubmitter.push(v.entries[0] === order[0]);
      // Nothing in the answer list points at a player.
      const blob = JSON.stringify(v.entries);
      for (const p of g.players) expect(blob).not.toContain(`p${p.id}"`);
      expect(v.entries.every((e) => typeof e === 'string')).toBe(true);
    }
    expect(firstIsFirstSubmitter.some((x) => !x)).toBe(true);
  });

  it('only the judge picks; the owner scores 1; first to the target wins', () => {
    const g = started(3, 2);
    for (let r = 0; r < 10 && g.phase !== 'over'; r++) {
      everyonePlays(g);
      g.closeSubmissions();
      const other = g.players.find((p) => p.id !== g.judge()!.id)!;
      expect(g.pick(other, g.round, 0).ok).toBe(false);
      const res = g.pick(g.judge()!, g.round, 0);
      expect(res.ok).toBe(true);
      if (g.phase === 'between') g.startRound();
    }
    expect(g.phase).toBe('over');
    const winners = g.winners();
    expect(winners).toHaveLength(1);
    expect(g.scores.get(winners[0].id)).toBe(2);
    const total = [...g.scores.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(2);
  });

  it('judge timeout scores nobody; no answers skips the round', () => {
    const g = started();
    everyonePlays(g);
    g.closeSubmissions();
    g.judgeTimedOut();
    expect([...g.scores.values()].every((s) => s === 0)).toBe(true);
    expect(g.last?.skipped).toBe('judge_timeout');
    g.startRound();
    expect(g.closeSubmissions()).toBe(0);
    expect(g.last?.skipped).toBe('no_answers');
    expect(g.phase).toBe('between');
  });
});

describe('DA&D prize split', () => {
  const w = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, username: `W${i}` }));

  it('whole pool to one winner', () => {
    expect(splitDadPool(10_000_000, w(1), 2)).toEqual({ awards: [{ username: 'w0', amountMicro: 10_000_000, place: 1 }], remainderMicro: 0 });
  });

  it('exact tie splits evenly; rounding dust stays behind', () => {
    const r = splitDadPool(1_000_000, w(3), 2);
    expect(r.awards.map((a) => a.amountMicro)).toEqual([330_000, 330_000, 330_000]);
    expect(r.remainderMicro).toBe(10_000);
  });

  it('empty pool or no winner pays nothing', () => {
    expect(splitDadPool(0, w(2), 2).awards).toEqual([]);
    expect(splitDadPool(5_000_000, [], 2)).toEqual({ awards: [], remainderMicro: 5_000_000 });
  });
});
