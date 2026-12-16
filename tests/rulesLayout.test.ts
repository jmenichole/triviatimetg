// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// /rules stays skimmable: short visible summary and sections, long detail collapsed, legal lines exact.
import { describe, expect, it } from 'vitest';
import { LONG_DESCRIPTION, SHORT_DESCRIPTION } from '../src/bot';
import { loadConfig } from '../src/config';
import { dadRulesBlock } from '../src/dadTexts';
import { ADULTS_ONLY, FREE_TO_PLAY, rulesText, visibleText } from '../src/texts';

const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;
const cfg = loadConfig({ VAULT_USERNAME: '@TriviaVault' }, { requireToken: false });

function rules(poolMicro: number): string {
  const dad = dadRulesBlock({ target: 5, poolMicro, token: cfg.token, vaultUsername: cfg.vaultUsername, dadTag: cfg.dadTag });
  return rulesText(cfg.defaults, cfg, [dad]);
}

describe('/rules layout', () => {
  for (const pool of [0, 13_000_000]) {
    it(`keeps the visible part under 600 characters (DA&D pool ${pool})`, () => {
      expect(visibleText(rules(pool)).length).toBeLessThan(600);
    });
  }

  it('shows the hook, the legal line, and the entry line without expanding anything', () => {
    const v = visibleText(rules(0));
    expect(ADULTS_ONLY).toBe(
      '<b>18+ only. Void where prohibited.</b> This is a skill contest: the winner is decided by score and speed, never by chance.',
    );
    expect(v).toContain('18+ only. Void where prohibited. This is a skill contest: the winner is decided by score and speed, never by chance.');
    expect(v).toContain('Trivia for the chronically online. Most right answers wins, fastest time breaks ties.');
    expect(v).toContain(FREE_TO_PLAY);
    expect(v).toContain('/tip 0.25 USDC @triviavault');
    expect(v).toContain('1.00 USDC');
  });

  it('has one bold header per section, in order, each with at most three visible lines', () => {
    const t = rules(0);
    const headers = ['Paid rounds', 'Open Tab (free)', 'Degens Against Decency (free)', 'How it plays'];
    const at = headers.map((h) => t.indexOf(`<b>${h}</b>`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const section of t.split('\n\n').slice(1)) {
      const visible = section.replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/g, '').trim().split('\n');
      expect(visible.length).toBeLessThanOrEqual(4); // header + 3 lines
      expect(section).toMatch(/<blockquote expandable>[\s\S]+<\/blockquote>$/);
    }
  });

  it('keeps the detail (tip mechanics, sponsor tags, scoring, refunds) in the collapsed parts', () => {
    const t = rules(0);
    expect(t).toContain('The bot credits it from the wallet bot’s confirmation in this group.');
    expect(t).toContain('<code>/tip AMOUNT USDC @triviavault #opentab</code>');
    expect(t).toContain('<code>/tip AMOUNT USDC @triviavault #dad</code>');
    expect(t).toContain('Pot = all entries (no house cut). A round starts once the pot reaches 1.00 USDC.');
    expect(t).toContain('a game is announced with a 10-minute countdown');
    expect(t).toContain('Ties are broken by total answer time');
    expect(t).toContain('the prize is split evenly');
    expect(t).toContain('entries are refunded in the group');
    expect(t).toContain('the pool carries over to the next Open Tab');
    expect(t.toLowerCase()).not.toContain('forward');
    expect(t).not.toMatch(EMOJI);
    expect(t.length).toBeLessThan(4096 - 200); // Telegram message limit, with room for the status footer
  });

  it('states the house cut when there is one', () => {
    const t = rulesText({ ...cfg.defaults, cutBps: 500 }, cfg);
    expect(t).toContain('Pot = all entries minus a 5% house cut.');
  });

  it('does not call Degens Against Decency luck-free', () => {
    const dad = dadRulesBlock({ target: 5, poolMicro: 0, token: cfg.token, vaultUsername: cfg.vaultUsername, dadTag: cfg.dadTag });
    expect(dad.toLowerCase()).not.toMatch(/luck|rng|skill/);
  });
});

describe('bot profile text', () => {
  it('fits Telegram limits, has no emoji, and keeps the free-play line', () => {
    expect(SHORT_DESCRIPTION.length).toBeLessThanOrEqual(120);
    expect(LONG_DESCRIPTION.length).toBeLessThanOrEqual(512);
    expect(SHORT_DESCRIPTION).not.toMatch(EMOJI);
    expect(LONG_DESCRIPTION).not.toMatch(EMOJI);
    expect(LONG_DESCRIPTION).toContain(`Open Tab: someone else picked up the tab. ${FREE_TO_PLAY}`);
    expect(LONG_DESCRIPTION).toContain('18+');
    expect(SHORT_DESCRIPTION + LONG_DESCRIPTION).not.toMatch(/buy[- ]?in|tiltcheck/i);
  });
});
