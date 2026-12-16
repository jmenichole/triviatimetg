// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degens Against Decency through grammY with a fake Telegram API (same style as testRound.test.ts):
// admin-only start, Mini App only, min players, timeouts, no overlap with trivia, cancel, and money:
// players are never charged, and the only payout ever written comes from the DA&D sponsor pool.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriviaBot } from '../src/bot';
import { loadConfig } from '../src/config';
import { loadDeck } from '../src/dadDeck';
import { DAD_NEEDS_MINIAPP } from '../src/dadTexts';
import { Store } from '../src/db';
import { loadQuestions } from '../src/questions';
import { applyTip } from '../src/tipLedger';
import { parseTipCommand } from '../src/tipParser';
import { FREE_TO_PLAY } from '../src/texts';

const ADMIN = 7;
const GROUP = -100123;
const PLAYERS = [11, 12, 13];
const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

function seeded(seed = 7): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setup(env: Record<string, string> = {}) {
  const config = loadConfig({
    BOT_TOKEN: '1:test',
    ADMIN_IDS: String(ADMIN),
    VAULT_USERNAME: 'vault',
    GROUP_CHAT_ID: String(GROUP),
    PUBLIC_URL: 'https://arena.example.com',
    MINIAPP_LEAD_SECONDS: '1',
    QUESTIONS_PER_ROUND: '2',
    QUESTION_SECONDS: '5',
    DAD_LOBBY_SECONDS: '30',
    DAD_SUBMIT_SECONDS: '20',
    DAD_JUDGE_SECONDS: '20',
    ...env,
  });
  const store = Store.open(':memory:');
  const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'), { dadDeck: loadDeck('data/dad-deck.json'), rng: seeded(), dadBetweenMs: 10 });
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  tb.bot.botInfo = { id: 1, is_bot: true, first_name: 'Degen Arena', username: 'arena_bot' } as never;
  tb.bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'getChatAdministrators') return { ok: true, result: [{ status: 'creator', user: { id: ADMIN, is_bot: false, first_name: 'A' } }] } as never;
    const result = method === 'sendMessage' ? { message_id: calls.length, date: 0, chat: { id: GROUP, type: 'supergroup' } } : true;
    return { ok: true, result } as never;
  });
  let updateId = 0;
  const from = (id: number) => ({ id, is_bot: false, first_name: 'U', username: `user${id}` });
  const groupChat = { id: GROUP, type: 'supergroup', title: 'Arena' };
  const say = async (userId: number, text: string, inGroup = true) => {
    const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      message: { message_id: 1000 + updateId, date: 0, chat: inGroup ? groupChat : { id: userId, type: 'private', first_name: 'U' }, from: from(userId), text, entities },
    } as never);
  };
  const tap = async (userId: number, data: string) => {
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      callback_query: { id: String(updateId), from: from(userId), chat_instance: 'x', data, message: { message_id: 50, date: 0, chat: groupChat, text: 'x' } },
    } as never);
  };
  const sent = () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text ?? ''));
  const lastText = () => sent()[sent().length - 1] ?? '';
  const toasts = () => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.payload.text ?? ''));
  const count = (table: string) => (store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const accounting = () => ({ rounds: count('rounds'), roundPlayers: count('round_players'), payouts: count('payouts'), pool: store.poolBalance(), dadPool: store.dadPoolBalance() });
  const u = (id: number) => ({ id, username: `user${id}` });
  const dad = () => tb.currentDad();

  /** /dad, three players join, admin taps Start now. */
  const startGame = async (args = '') => {
    await say(ADMIN, `/dad${args ? ` ${args}` : ''}`);
    const g = dad()!;
    for (const p of PLAYERS) await tap(p, `dj:${g.gameId}`);
    await tap(ADMIN, `ds:${g.gameId}`);
    await vi.advanceTimersByTimeAsync(1);
    return g;
  };
  /** Every non-judge plays their first card. */
  const allPlay = (except: number[] = []) => {
    const g = dad()!;
    for (const p of PLAYERS) {
      if (except.includes(p)) continue;
      const v = g.view(u(p));
      if (v.isJudge) continue;
      expect(tb.dadPlay(u(p), g.gameId, v.round, v.hand[0].id).ok).toBe(true);
    }
  };
  const judgeId = () => {
    const name = dad()!.game.judge()!.username;
    return Number(name.replace('user', ''));
  };
  return { tb, store, config, calls, say, tap, sent, lastText, toasts, accounting, u, dad, startGame, allPlay, judgeId };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('starting Degens Against Decency', () => {
  it('refuses non-admins: /dad, Start now, and the /settings button', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.say(11, '/dad');
    expect(t.lastText()).toBe('Admins only.');
    await t.tap(11, 'st:d');
    expect(t.toasts()).toContain('Admins only.');
    expect(t.dad()).toBeNull();
    await t.say(ADMIN, '/dad');
    const g = t.dad()!;
    for (const p of PLAYERS) await t.tap(p, `dj:${g.gameId}`);
    await t.tap(11, `ds:${g.gameId}`);
    expect(t.toasts().pop()).toBe('Admins only.');
    expect(g.game.phase).toBe('lobby');
    g.cancel();
  });

  it('is refused in chat mode with a clear reason', async () => {
    const t = setup({ PUBLIC_URL: '' });
    await t.say(ADMIN, '/dad');
    expect(t.lastText()).toBe(DAD_NEEDS_MINIAPP);
    expect(t.dad()).toBeNull();
  });

  it('opens from /settings, says free to play, and shows the prize', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.tap(ADMIN, 'st:d');
    expect(t.toasts()).toContain('Degens Against Decency lobby is up in the group.');
    const lobby = t.lastText();
    expect(lobby).toContain(FREE_TO_PLAY);
    expect(lobby).toContain('Prize: bragging rights');
    expect(lobby).toContain('#dad');
    expect(lobby).not.toMatch(/buy[- ]?in/i);
    t.dad()!.cancel();
  });

  it('needs 3 players: Start now refuses, and the lobby timer calls it off', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.say(ADMIN, '/dad');
    const g = t.dad()!;
    await t.tap(11, `dj:${g.gameId}`);
    await t.tap(12, `dj:${g.gameId}`);
    await t.tap(ADMIN, `ds:${g.gameId}`);
    expect(t.toasts().pop()).toBe('Need 3 players. Have 2.');
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.sent().some((x) => x.startsWith('Only 2 joined. Need 3.'))).toBe(true);
    expect(t.dad()).toBeNull();
  });

  it('cannot start during a trivia round, and trivia cannot start during it', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.say(ADMIN, '/testround');
    await t.say(ADMIN, '/dad');
    expect(t.lastText()).toBe('A game is already in progress.');
    expect(t.dad()).toBeNull();
    t.tb.current()!.cancel();
    await vi.advanceTimersByTimeAsync(10);
    await t.say(ADMIN, '/dad');
    expect(t.dad()?.isActive()).toBe(true);
    await t.say(ADMIN, '/testround');
    expect(t.lastText()).toBe('A game is already in progress.');
    expect(t.tb.startPaidRound()).toBe('A game is already in progress.');
    t.dad()!.cancel();
  });

  it('sets and remembers the target score', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.say(ADMIN, '/dad 99');
    expect(t.lastText()).toContain('Usage: /dad 5');
    await t.say(ADMIN, '/dad 7');
    expect(t.dad()!.game.target).toBe(7);
    t.dad()!.cancel();
    await t.say(ADMIN, '/dad');
    expect(t.dad()!.game.target).toBe(7);
    t.dad()!.cancel();
  });
});

describe('playing', () => {
  it('runs rounds: hands private, judge rotates, anonymous answers, picks score, winner at target', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.store.addBalance('user11', 1_000_000); // players with trivia credit keep every cent
    const g = await t.startGame('3');
    expect(g.game.phase).toBe('submitting');
    const judges: number[] = [];
    for (let r = 0; r < 20 && t.dad(); r++) {
      const j = t.judgeId();
      judges.push(j);
      expect(t.dad()!.view(t.u(j)).hand).toEqual([]);
      expect(t.dad()!.view(t.u(j)).note).toBe("You're judging this round.");
      t.allPlay();
      await vi.advanceTimersByTimeAsync(1);
      const judging = t.lastText();
      expect(judging).toContain('pick the funniest');
      for (const p of PLAYERS) if (p !== j) expect(judging).not.toContain(`@user${p}`);
      // a non-judge cannot pick
      const other = PLAYERS.find((p) => p !== j)!;
      await t.tap(other, `dp:${g.gameId}:${g.game.round}:0`);
      expect(t.toasts().pop()).toBe('Only the judge picks.');
      await t.tap(j, `dp:${g.gameId}:${g.game.round}:0`);
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(t.dad()).toBeNull();
    expect(judges.slice(0, 4)).toEqual([11, 12, 13, 11].slice(0, Math.min(4, judges.length)));
    expect(judges.length).toBeGreaterThanOrEqual(3);
    const all = t.sent().join('\n');
    expect(all).toContain('Winner:');
    expect(all).toMatch(/wins Degens Against Decency\./);
    expect(all).not.toMatch(EMOJI);
    expect(all).not.toMatch(/buy[- ]?in/i);
    // Empty sponsor pool: bragging rights only, no money rows at all.
    expect(t.accounting()).toEqual({ rounds: 0, roundPlayers: 0, payouts: 0, pool: 0, dadPool: 0 });
    expect(t.store.balance('user11')).toBe(1_000_000);
  });

  it('submission timeout skips non-submitters; judge timeout scores nobody', async () => {
    vi.useFakeTimers();
    const t = setup();
    const g = await t.startGame();
    const j = t.judgeId();
    const lazy = PLAYERS.find((p) => p !== j)!;
    t.allPlay([lazy]);
    expect(g.game.phase).toBe('submitting');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(g.game.phase).toBe('judging');
    expect(g.game.entryTexts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(t.sent()).toContain('Judge went AFK. Nobody scores. Next round.');
    expect([...g.game.scores.values()].every((s) => s === 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(g.game.round).toBe(2);
    expect(t.judgeId()).not.toBe(j);
    // The old judge now holds a full hand.
    expect(g.view(t.u(j)).hand).toHaveLength(7);
    g.cancel();
  });

  it('two dead rounds end the game', async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.startGame();
    await vi.advanceTimersByTimeAsync(20_001);
    await vi.advanceTimersByTimeAsync(20);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(t.sent()).toContain('Two dead rounds in a row. Game over.');
    await vi.advanceTimersByTimeAsync(20);
    expect(t.dad()).toBeNull();
    expect(t.lastText()).toContain('Nobody scored');
  });

  it('/cancelround stops it; the sponsor pool stays', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.store.dadPoolAdd(5_000_000, 'sponsor:@x');
    await t.startGame();
    await t.say(ADMIN, '/cancelround');
    expect(t.sent()).toContain('Cancelling Degens Against Decency. Nobody paid to play, so nothing to refund.');
    expect(t.dad()).toBeNull();
    expect(t.store.dadPoolBalance()).toBe(5_000_000);
    expect(t.store.pendingPayouts()).toHaveLength(0);
  });

  it('plays through the Mini App API too', async () => {
    vi.useFakeTimers();
    const t = setup();
    const g = await t.startGame();
    const j = t.judgeId();
    const p = PLAYERS.find((x) => x !== j)!;
    const card = g.view(t.u(p)).hand[0];
    expect(t.tb.dadPlay(t.u(j), g.gameId, 1, g.game.hand(j)[0].id).code).toBe('judge');
    expect(t.tb.dadPlay(t.u(p), g.gameId + 1, 1, card.id).ok).toBe(false);
    expect(t.tb.dadPlay(t.u(p), g.gameId, 1, card.id).ok).toBe(true);
    expect(t.tb.dadView(t.u(p))!.mySubmission).toBe(card.text);
    g.cancel();
  });
});

describe('sponsored prize', () => {
  it('a #dad sponsor tip fills the DA&D pool only: no balance, no entries, no Big Game pool', async () => {
    const t = setup();
    await t.say(ADMIN, '/credit @sponsor 10 #dad');
    expect(t.lastText()).toContain('sponsored 10.00');
    expect(t.lastText()).toContain('Degens Against Decency prize');
    expect(t.store.dadPoolBalance()).toBe(10_000_000);
    expect(t.store.poolBalance()).toBe(0);
    expect(t.store.balance('sponsor')).toBe(0);
    // A player's own "/tip ... #dad" marks the matching confirmation as a DA&D sponsor tip.
    const cmd = parseTipCommand('/tip 3 USDC @vault #dad', { vaultUsername: 'vault', dadTag: '#dad' });
    expect(cmd?.dadTagged).toBe(true);
    t.store.addPendingTag('fan', 3_000_000, Date.now(), null, 'dad');
    const out = applyTip(t.store, t.store.settings(t.config.defaults), { sender: 'fan', recipient: 'vault', amountMicro: 3_000_000, token: 'USDC', tagged: false }, 'k1', 'direct');
    expect(out.status).toBe('dad_sponsor');
    expect(t.store.dadPoolBalance()).toBe(13_000_000);
    expect(t.store.balance('fan')).toBe(0);
    // The rules show the prize and the legal line.
    await t.say(11, '/rules');
    expect(t.lastText()).toContain('Prize: 13.00 USDC, sponsored');
    expect(t.lastText()).toContain(FREE_TO_PLAY);
  });

  it('winner gets the whole pool as a pending payout; /pending and /markpaid work; players never charged', async () => {
    vi.useFakeTimers();
    const t = setup();
    for (const p of PLAYERS) t.store.addBalance(`user${p}`, 500_000);
    await t.say(ADMIN, '/credit @sponsor 10 #dad');
    const g = await t.startGame('1');
    expect(t.sent().some((x) => x.includes('Prize: 10.00 USDC, sponsored.'))).toBe(true);
    const j = t.judgeId();
    t.allPlay();
    await vi.advanceTimersByTimeAsync(1);
    await t.tap(j, `dp:${g.gameId}:1:0`);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.dad()).toBeNull();
    const winner = g.game.winners()[0].username;
    const rows = t.store.pendingPayouts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ username: winner, amount_micro: 10_000_000, kind: 'prize' });
    expect(t.store.round(rows[0].round_id)?.kind).toBe('dad');
    expect(t.store.dadPoolBalance()).toBe(0);
    expect(t.store.poolBalance()).toBe(0);
    for (const p of PLAYERS) expect(t.store.balance(`user${p}`)).toBe(500_000);
    const charged = t.store.db.prepare('SELECT COALESCE(SUM(charged_micro),0) AS s FROM round_players').get() as { s: number };
    expect(charged.s).toBe(0);
    expect(t.sent().join('\n')).toContain(`@${winner}: 10.00 USDC`);
    await t.say(ADMIN, '/pending');
    expect(t.lastText()).toContain(`/tip 10.00 USDC @${winner}`);
    await t.say(ADMIN, `/markpaid ${rows[0].round_id}`);
    expect(t.lastText()).toContain('1 payout marked paid');
    expect(t.store.pendingPayouts()).toHaveLength(0);
  });

  it('exact tie splits the pool', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.store.dadPoolAdd(10_000_000, 'sponsor:@x');
    const g = await t.startGame('5');
    // Round 1: judge user11, both others play, judge picks one.
    t.allPlay();
    await vi.advanceTimersByTimeAsync(1);
    await t.tap(11, `dp:${g.gameId}:1:0`);
    await vi.advanceTimersByTimeAsync(20);
    const first = g.game.last!.winner!.id;
    // Round 2: judge user12. Only a player who has not scored plays, so the judge's only pick gives them a point.
    const second = [11, 13].find((p) => p !== first)!;
    t.allPlay(PLAYERS.filter((p) => p !== second));
    await vi.advanceTimersByTimeAsync(20_001);
    await t.tap(12, `dp:${g.gameId}:2:0`);
    await vi.advanceTimersByTimeAsync(20);
    // Two dead rounds: game over with a 1-1 tie.
    await vi.advanceTimersByTimeAsync(20_001);
    await vi.advanceTimersByTimeAsync(20);
    await vi.advanceTimersByTimeAsync(20_001);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.dad()).toBeNull();
    expect(t.sent().join('\n')).toContain('Tie:');
    const rows = t.store.pendingPayouts();
    expect(rows.map((r) => r.amount_micro)).toEqual([5_000_000, 5_000_000]);
    expect(new Set(rows.map((r) => r.username))).toEqual(new Set([`user${first}`, `user${second}`]));
    expect(t.store.dadPoolBalance()).toBe(0);
  });

  it('empty pool: bragging rights, no payout rows', async () => {
    vi.useFakeTimers();
    const t = setup();
    const g = await t.startGame('1');
    t.allPlay();
    await vi.advanceTimersByTimeAsync(1);
    await t.tap(t.judgeId(), `dp:${g.gameId}:1:0`);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.dad()).toBeNull();
    expect(t.accounting()).toEqual({ rounds: 0, roundPlayers: 0, payouts: 0, pool: 0, dadPool: 0 });
    expect(t.sent().join('\n')).not.toContain('Paid in the group');
  });
});
