// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Free test rounds: the owner runs a full round (questions, timer, scoring, results) with no money.
// A test round is never written to the rounds table, so it cannot mix with paid or Big Game accounting:
// no balances charged, no pot, no house cut, no payout rows, nothing in /pending, nothing to recover.

/** Every game title for a test round starts with this; cancel and Big Game checks key off it. */
export const TEST_ROUND_TITLE = 'Test round';

/** Shown at the start and the end of every test round. */
export const TEST_ROUND_BANNER = 'Test round. No entry, no prize, no excuses.';

/**
 * In-memory round IDs for test rounds. They sit far above any real autoincrement ID, so a stale
 * answer button or Mini App call from a test round can never match a paid round or a Big Game.
 */
export const TEST_ROUND_ID_BASE = 900_000_000;

export class TestRoundIds {
  private n = 0;
  next(): number {
    this.n = (this.n + 1) % 99_000_000;
    return TEST_ROUND_ID_BASE + this.n;
  }
}

export function isTestRoundId(id: number): boolean {
  return id > TEST_ROUND_ID_BASE;
}

export function isTestTitle(title: string): boolean {
  return title.startsWith(TEST_ROUND_TITLE);
}

/** The group message that opens a test round. */
export function testRoundIntro(opts: { questions: number; seconds: number; miniApp: boolean; leadSeconds: number }): string {
  const lines = [`<b>${TEST_ROUND_BANNER}</b>`, `${opts.questions} questions, ${opts.seconds}s each. Anyone here can play.`];
  lines.push(opts.miniApp ? `Tap <b>Play now</b> to open the game. First question in ${opts.leadSeconds}s.` : 'Tap an answer under each question.');
  return lines.join('\n');
}

export const TEST_ROUND_CANCELLED = `<b>Test round cancelled.</b>\nNothing was charged, so nothing to refund.`;
export const TEST_ROUND_ENDED = `<b>${TEST_ROUND_BANNER}</b>\nNothing was charged and nothing gets paid.`;
