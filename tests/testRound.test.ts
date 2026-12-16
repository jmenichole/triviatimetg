// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Free test rounds driven through grammY with a fake Telegram API (same style as botCommands.test.ts):
// admin-only, start with zero entrants, never touch balances or payouts, refuse while a game runs,
// and start from the /settings button too.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriviaBot } from '../src/bot';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { loadQuestions } from '../src/questions';
import { TEST_ROUND_BANNER, TEST_ROUND_ID_BASE } from '../src/testRound';

const ADMIN = 7;
const PLAYER = 8;
const GROUP = -100123;

function setup(env: Record<string, string> = {}) {
  const config = loadConfig({
    BOT_TOKEN: '1:test',
    ADMIN_IDS: String(ADMIN),
    VAULT_USERNAME: 'vault',
    GROUP_CHAT_ID: String(GROUP),
    QUESTIONS_PER_ROUND: '2',
    QUESTION_SECONDS: '5',
    ...env,
  });
  const store = Store.open(':memory:');
  const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'));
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
  const accounting = () => ({
    rounds: (store.db.prepare('SELECT COUNT(*) AS n FROM rounds').get() as { n: number }).n,
    roundPlayers: (store.db.prepare('SELECT COUNT(*) AS n FROM round_players').get() as { n: number }).n,
    payouts: (store.db.prepare('SELECT COUNT(*) AS n FROM payouts').get() as { n: number }).n,
    pool: store.poolBalance(),
  });
  return { tb, store, config, calls, say, tap, sent, lastText, toasts, accounting };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('/testround', () => {
  it('refuses non-admins and starts nothing', async () => {
    const t = setup();
    await t.say(PLAYER, '/testround');
    expect(t.lastText()).toBe('Admins only.');
    expect(t.tb.current()).toBeNull();
  });

  it('is group only', async () => {
    const t = setup();
    await t.say(ADMIN, '/testround', false);
    expect(t.lastText()).toBe('Run this in the game group.');
    expect(t.tb.current()).toBeNull();
  });

  it('starts right away with zero entrants and ignores the minimum pot', async () => {
    const t = setup();
    expect(t.store.entrants(t.store.settings(t.config.defaults).entryPriceMicro)).toHaveLength(0);
    await t.say(ADMIN, '/testround');
    const g = t.tb.current();
    expect(g?.isRunning()).toBe(true);
    expect(g?.roundId).toBeGreaterThan(TEST_ROUND_ID_BASE);
    expect(g?.players.size).toBe(0);
    expect(t.sent().some((x) => x.includes(TEST_ROUND_BANNER))).toBe(true);
    expect(t.sent().join('\n')).not.toMatch(/buy-in/i);
    g!.cancel();
    await vi.waitFor(() => expect(t.tb.current()).toBeNull());
  });

  it('runs a full chat-mode round: anyone answers, no balance change, no pot, no payouts', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.store.addBalance('user8', 1_000_000); // a player with credit must keep it
    t.store.addBalance('user9', 250_000);
    await t.say(ADMIN, '/testround');
    const g = t.tb.current()!;
    await vi.advanceTimersByTimeAsync(10);
    // PLAYER never paid an entry and still plays (chat buttons).
    await t.tap(PLAYER, `a:${g.roundId}:0:0`);
    expect(t.toasts().pop()).toContain('Locked in');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.tb.current()).toBeNull();
    const all = t.sent().join('\n');
    expect(all).toContain('Test round results');
    expect(all).toContain('@user8');
    expect(t.lastText()).toContain(TEST_ROUND_BANNER);
    expect(all).not.toContain('Paid in the group');
    expect(t.store.balance('user8')).toBe(1_000_000);
    expect(t.store.balance('user9')).toBe(250_000);
    expect(t.accounting()).toEqual({ rounds: 0, roundPlayers: 0, payouts: 0, pool: 0 });
    expect(t.store.pendingPayouts()).toHaveLength(0);
    await t.say(ADMIN, '/pending');
    expect(t.lastText()).toBe('No pending payouts.');
  });

  it('refuses while a game is already running', async () => {
    const t = setup();
    await t.say(ADMIN, '/testround');
    const first = t.tb.current();
    await t.say(ADMIN, '/testround');
    expect(t.lastText()).toBe('A game is already in progress.');
    expect(t.tb.current()).toBe(first);
    first!.cancel();
    await vi.waitFor(() => expect(t.tb.current()).toBeNull());
  });

  it('/cancelround cancels a test round without refunds', async () => {
    const t = setup();
    t.store.addBalance('user8', 500_000);
    await t.say(ADMIN, '/testround');
    await t.say(ADMIN, '/cancelround');
    expect(t.sent()).toContain('Cancelling the test round. Nothing was charged.');
    await vi.waitFor(() => expect(t.tb.current()).toBeNull());
    expect(t.sent().some((x) => x.includes('Test round cancelled'))).toBe(true);
    expect(t.sent().join('\n')).not.toContain('Refunded in the group');
    expect(t.store.balance('user8')).toBe(500_000);
    expect(t.accounting()).toEqual({ rounds: 0, roundPlayers: 0, payouts: 0, pool: 0 });
  });
});

describe('/settings test round button', () => {
  it('starts a test round for admins', async () => {
    const t = setup();
    await t.tap(ADMIN, 'st:t');
    expect(t.toasts()).toContain('Test round started in the group.');
    expect(t.tb.current()?.isRunning()).toBe(true);
    expect(t.sent().some((x) => x.includes(TEST_ROUND_BANNER))).toBe(true);
    await t.tap(ADMIN, 'st:t');
    expect(t.toasts()).toContain('A game is already in progress.');
    t.tb.current()!.cancel();
    await vi.waitFor(() => expect(t.tb.current()).toBeNull());
  });

  it('refuses non-admins', async () => {
    const t = setup();
    await t.tap(PLAYER, 'st:t');
    expect(t.toasts()).toContain('Admins only.');
    expect(t.tb.current()).toBeNull();
  });
});

describe('Mini App test round', () => {
  it('treats any valid user as eligible and answers through the API path', async () => {
    vi.useFakeTimers();
    const t = setup({ PUBLIC_URL: 'https://arena.example.com', MINIAPP_LEAD_SECONDS: '1' });
    await t.say(ADMIN, '/testround');
    const g = t.tb.current()!;
    expect(g.mode).toBe('miniapp');
    const stranger = { username: 'stranger', id: 4242 };
    expect(g.view(stranger).canJoin).toBe(true);
    await vi.advanceTimersByTimeAsync(1_100); // lead time over, Q1 open
    expect(g.submit(stranger, 0, 0).ok).toBe(true);
    expect(g.view(stranger).eligible).toBe(true);
    expect(g.submit({ id: 5 }, 0, 0).code).toBe('no_username');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.tb.current()).toBeNull();
    expect(t.sent().join('\n')).toContain('@stranger');
    expect(t.accounting()).toEqual({ rounds: 0, roundPlayers: 0, payouts: 0, pool: 0 });
  });
});
