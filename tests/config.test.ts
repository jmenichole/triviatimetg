// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { pickRound, shuffled, loadQuestions } from '../src/questions';
import { bigAnnouncementText, FREE_TO_PLAY, rulesText, tipLine } from '../src/texts';

const cfg = loadConfig({ VAULT_USERNAME: '@TriviaVault' }, { requireToken: false });

describe('config defaults', () => {
  it('defaults the entry price to 0.25 USDC', () => {
    expect(cfg.defaults.entryPriceMicro).toBe(250_000);
  });
  it('has the documented defaults', () => {
    expect(cfg.defaults.cutBps).toBe(0);
    expect(cfg.defaults.questionsPerRound).toBe(10);
    expect(cfg.defaults.questionMs).toBe(15_000);
    expect(cfg.defaults.bigMinMicro).toBe(50_000_000);
    expect(cfg.defaults.bigCountdownMs).toBe(600_000);
    expect(cfg.defaults.bigSplitsBps).toEqual([10000]);
    expect(cfg.defaults.paidTopic).toBe('general');
    expect(cfg.vaultUsername).toBe('triviavault');
    expect(cfg.cctipUsername).toBe('cctip_bot');
    expect(cfg.lockerTag).toBe('#locker');
    expect(cfg.faucetTag).toBe('#faucet');
    expect(cfg.faucetDripMicro).toBe(100_000);
  });
  it('requires BOT_TOKEN by default and validates inputs', () => {
    expect(() => loadConfig({})).toThrow(/BOT_TOKEN/);
    expect(() => loadConfig({ BIG_GAME_SPLITS: '50,40' }, { requireToken: false })).toThrow();
    expect(() => loadConfig({ HOUSE_CUT_PERCENT: '80' }, { requireToken: false })).toThrow();
  });
});

describe('copy', () => {
  it('/rules states price, 18+, void where prohibited, skill, and free-to-play', () => {
    const t = rulesText(cfg.defaults, cfg);
    expect(t).toContain('0.25 USDC = 1 entry');
    expect(t).toContain('/tip 0.25 USDC @triviavault');
    expect(t).toContain('18+ only');
    expect(t).toContain('Void where prohibited');
    expect(t).toContain('skill contest');
    expect(t).toContain('score and speed');
    expect(t).toContain(FREE_TO_PLAY);
    expect(t).toContain('general trivia');
    expect(t).toContain('alternate topic');
    expect(t).toContain('Funders choose the topic');
    expect(t.toLowerCase()).not.toContain('forward');
    expect(t).toContain('paid in the group');
    expect(FREE_TO_PLAY).toBe('Free to play. No purchase necessary.');
  });
  it('the Big Game announcement says free to play', () => {
    const t = bigAnnouncementText({ roundId: 7, poolMicro: 50_000_000, token: 'USDC', msLeft: 600_000, joined: 0, splitsBps: [10000], questions: 10 });
    expect(t).toContain('Free to play. No purchase necessary.');
    expect(t).toContain('10:00');
  });
  it('builds a copyable payout line', () => {
    expect(tipLine('alice', 2_250_000, 'USDC')).toBe('/tip 2.25 USDC @alice');
  });
});

describe('question bank', () => {
  it('has 50 valid questions and a round of 10 distinct ones', () => {
    const bank = loadQuestions('data/questions.json');
    expect(bank).toHaveLength(50);
    const round = pickRound(bank, 10);
    expect(round).toHaveLength(10);
    expect(new Set(round.map((q) => q.q)).size).toBe(10);
  });
  it('shuffle is a permutation', () => {
    const out = shuffled([1, 2, 3, 4, 5], (n) => n - 1);
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});
