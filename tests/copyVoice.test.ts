// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// House rules for copy: no emoji in anything a player or admin sees, "entry" never "buy-in",
// the legal Big Game line stays word for word, and bot descriptions fit Telegram's limits.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LONG_DESCRIPTION, SHORT_DESCRIPTION } from '../src/bot';
import { FREE_TO_PLAY } from '../src/texts';

const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;
// tipParser reads wallet bot messages, which do contain emoji and arrows; it never writes copy.
const SKIP = new Set(['tipParser.ts']);

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir)
    .filter((f) => ext.test(f) && !SKIP.has(f))
    .map((f) => join(dir, f));
}

describe('copy voice', () => {
  it('has no emoji in source, Mini App, or README', () => {
    const all = [...files('src', /\.ts$/), ...files('public', /\.(html|js|css)$/), 'README.md', 'data/dad-deck.json'];
    const hits = all.flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((line, i) => ({ f, i: i + 1, line }))
        .filter((x) => EMOJI.test(x.line)),
    );
    expect(hits.map((h) => `${h.f}:${h.i}`)).toEqual([]);
  });

  it('says entry, never buy-in, in player-facing files', () => {
    for (const f of ['src/texts.ts', 'src/welcome.ts', 'src/settingsMenu.ts', 'src/testRound.ts', 'src/dadTexts.ts', 'src/home.ts', 'data/dad-deck.json', 'public/app.js', 'public/index.html']) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/buy[- ]?in|bought in/i);
    }
  });

  it('keeps the legal free-to-play line exact', () => {
    expect(FREE_TO_PLAY).toBe('Free to play. No purchase necessary.');
  });

  it('keeps descriptions within Telegram limits', () => {
    expect(SHORT_DESCRIPTION.length).toBeLessThanOrEqual(120);
    expect(LONG_DESCRIPTION.length).toBeLessThanOrEqual(512);
    expect(SHORT_DESCRIPTION + LONG_DESCRIPTION).not.toMatch(EMOJI);
  });
});
