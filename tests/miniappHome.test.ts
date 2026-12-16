// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App home screen: the /api/home shape, the copy on each card (legal lines, entry and /tip line),
// and admin starts from the Mini App: signed initData only, admins only, and the same overlap rules
// as the chat commands (nothing starts while another game runs).
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriviaBot } from '../src/bot';
import { loadConfig } from '../src/config';
import { loadDeck } from '../src/dadDeck';
import { Store } from '../src/db';
import { buildHome, HOME_LEGAL, HomeInput, START_LABEL, STATUS_LABEL } from '../src/home';
import { signInitData } from '../src/initData';
import { MICRO } from '../src/money';
import { loadQuestions } from '../src/questions';
import { FREE_TO_PLAY } from '../src/texts';
import { ArenaSource, createWebServer } from '../src/webServer';

const EMOJI = /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

function input(over: Partial<HomeInput> = {}): HomeInput {
  return {
    token: 'USDC',
    vaultUsername: 'vault',
    hasUsername: true,
    isAdmin: false,
    busy: false,
    trivia: { entryPriceMicro: 250_000, minPotMicro: MICRO, potMicro: 500_000, entrants: 2, autoStart: true, autoStartInMs: null, myEntries: 1, live: null },
    openTab: { poolMicro: 12 * MICRO, minMicro: 50 * MICRO, splitsBps: [6000, 3000, 1000], countdownMin: 10, lobby: null, live: null },
    dad: { poolMicro: 0, target: 5, live: null },
    ...over,
  };
}

const card = (h: ReturnType<typeof buildHome>, id: string) => h.cards.find((c) => c.id === id)!;

describe('home cards (copy and states)', () => {
  it('has three cards, the 18+ line, and the exact free-to-play line on both free games', () => {
    const h = buildHome(input());
    expect(h.cards.map((c) => c.id)).toEqual(['trivia', 'opentab', 'dad']);
    expect(HOME_LEGAL).toBe('18+ only. Void where prohibited. This is a skill contest: the winner is decided by score and speed, never by chance.');
    expect(h.legal).toBe(HOME_LEGAL);
    expect(card(h, 'opentab').legal).toBe('Free to play. No purchase necessary.');
    expect(card(h, 'dad').legal).toBe(FREE_TO_PLAY);
    expect(card(h, 'trivia').legal).toBeNull();
    for (const c of h.cards) {
      expect(c.howTo.length).toBeGreaterThanOrEqual(2);
      expect(c.howTo.length).toBeLessThanOrEqual(3);
      for (const line of c.howTo) expect(line.length).toBeLessThanOrEqual(70);
    }
  });

  it('shows the Trivia entry price and the /tip line, never a forwarded receipt, never buy-in or emoji', () => {
    const h = buildHome(input());
    const t = card(h, 'trivia');
    expect(t.pay).toEqual({
      line: 'Entry: 0.25 USDC. Paste in the group:',
      code: '/tip 0.25 USDC @vault',
      note: 'The bot credits it from the wallet bot’s confirmation. Nothing else to do.',
    });
    const all = JSON.stringify([buildHome(input({ isAdmin: true })), buildHome(input({ isAdmin: true, busy: true }))]);
    expect(all).not.toMatch(/forward|receipt/i);
    expect(all).not.toMatch(/buy[- ]?in/i);
    expect(all).not.toMatch(EMOJI);
    expect(all).not.toMatch(/tiltcheck/i);
  });

  it('idle: Not running with pot, pool, prize facts and no player action', () => {
    const h = buildHome(input());
    expect(h.cards.every((c) => c.status === 'idle' && c.statusLabel === 'Not running' && c.action === null)).toBe(true);
    expect(card(h, 'trivia').facts).toEqual(['Pot: 0.50 USDC', '2 entrants', 'You: 1 entry']);
    expect(card(h, 'trivia').detail).toBe('Starts itself once the pot hits 1.00 USDC.');
    expect(card(h, 'opentab').facts).toEqual(['Pool: 12.00 USDC / 50.00 USDC']);
    expect(card(h, 'opentab').detail).toBe('Needs 38.00 USDC more to start.');
    expect(card(h, 'dad').facts).toEqual(['Prize: bragging rights']);
  });

  it('lobby, countdown and live states pick the right action', () => {
    const lobby = buildHome(
      input({
        trivia: { ...input().trivia, autoStartInMs: 20_000 },
        openTab: { ...input().openTab, lobby: { msLeft: 90_000, joined: 4, poolMicro: 50 * MICRO, iJoined: false } },
        dad: { poolMicro: 5 * MICRO, target: 5, live: { phase: 'lobby', players: 2, round: 0, canJoin: true, isPlayer: false } },
      }),
    );
    expect(card(lobby, 'trivia')).toMatchObject({ status: 'countdown', statusLabel: STATUS_LABEL.countdown, countdownMs: 20_000, action: null });
    expect(card(lobby, 'opentab')).toMatchObject({ status: 'countdown', countdownMs: 90_000, facts: ['Pool: 50.00 USDC', '4 joined'], action: { kind: 'join', api: 'trivia' } });
    expect(card(lobby, 'dad')).toMatchObject({ status: 'lobby', statusLabel: 'Lobby open', facts: ['Prize: 5.00 USDC, sponsored', '2 joined'], action: { kind: 'join', api: 'dad' } });

    const live = buildHome(
      input({
        trivia: { ...input().trivia, live: { title: 'Round #3', test: false, phase: 'question', qIndex: 2, total: 10, players: 4, potMicro: MICRO, eligible: true, canJoin: false, nextInMs: null } },
        dad: { poolMicro: 0, target: 5, live: { phase: 'submitting', players: 4, round: 2, canJoin: false, isPlayer: false } },
      }),
    );
    expect(card(live, 'trivia')).toMatchObject({ status: 'live', statusLabel: 'Live now', detail: 'Round #3. Q3/10.', action: { kind: 'open', label: 'Open game' } });
    expect(card(live, 'trivia').facts.slice(0, 2)).toEqual(['Pot: 1.00 USDC', '4 players']);
    expect(card(live, 'dad')).toMatchObject({ status: 'live', action: null, detail: 'Round 2. Players only.' });

    const test = buildHome(input({ trivia: { ...input().trivia, live: { title: 'Test round', test: true, phase: 'lobby', qIndex: -1, total: 2, players: 0, potMicro: null, eligible: false, canJoin: true, nextInMs: 900 } } }));
    expect(card(test, 'trivia')).toMatchObject({ status: 'lobby', action: { kind: 'join', label: 'Join free' } });
  });

  it('admin controls: only for admins, Open Tab start only at the threshold, none while busy', () => {
    expect(buildHome(input()).cards.some((c) => c.admin)).toBe(false);
    const a = buildHome(input({ isAdmin: true }));
    expect(card(a, 'trivia').admin).toEqual({ starts: [{ kind: 'test', label: START_LABEL.test }], note: 'Paid round needs 0.50 USDC more in the pot.' });
    expect(card(a, 'opentab').admin).toEqual({ starts: [], note: 'Start unlocks at 50.00 USDC. Needs 38.00 USDC more.' });
    expect(card(a, 'dad').admin!.starts.map((s) => s.label)).toEqual(['Start Degens Against Decency']);
    const ready = buildHome(input({ isAdmin: true, trivia: { ...input().trivia, potMicro: MICRO, entrants: 4 }, openTab: { ...input().openTab, poolMicro: 50 * MICRO } }));
    expect(card(ready, 'trivia').admin!.starts.map((s) => s.label)).toEqual(['Start trivia round', 'Test round (free)']);
    expect(card(ready, 'opentab').admin!.starts.map((s) => s.kind)).toEqual(['opentab']);
    const busy = buildHome(input({ isAdmin: true, busy: true }));
    expect(busy.cards.every((c) => c.admin!.starts.length === 0 && /Another game is running/.test(c.admin!.note!))).toBe(true);
  });
});

// ---------------- HTTP: /api/home and /api/admin/start ----------------

const TOKEN = '123456:TEST-token-not-real';
let closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers) c();
  closers = [];
  vi.useRealTimers();
});

async function serve(source: ArenaSource, botToken = TOKEN) {
  const server = createWebServer({ botToken, source });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function authFor(token: string) {
  return (id: number, username: string | null = `user${id}`) => ({
    Authorization: `tma ${signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(username ? { id, username } : { id }) }, token)}`,
    'Content-Type': 'application/json',
  });
}

describe('/api/home and /api/admin/start', () => {
  const ADMIN = 7;
  function fake() {
    const started: string[] = [];
    const source: ArenaSource = {
      current: () => null,
      upcoming: () => null,
      home: (_u, isAdmin) => buildHome(input({ isAdmin })),
      isGroupAdmin: async (id) => id === ADMIN,
      startGame: (kind) => {
        if (started.length) return 'A game is already in progress.';
        started.push(kind);
        return null;
      },
    };
    return { source, started };
  }
  const auth = authFor(TOKEN);

  it('returns the home view; admin fields only for admins', async () => {
    const { source } = fake();
    const base = await serve(source);
    const player = await (await fetch(`${base}/api/home`, { headers: auth(11) })).json();
    expect(player.me).toEqual({ id: 11, username: 'user11' });
    expect(player.home.isAdmin).toBe(false);
    expect(player.home.legal).toBe(HOME_LEGAL);
    expect(player.home.cards).toHaveLength(3);
    for (const c of player.home.cards) {
      expect(Object.keys(c)).toEqual(expect.arrayContaining(['id', 'name', 'free', 'howTo', 'status', 'statusLabel', 'detail', 'countdownMs', 'facts', 'pay', 'legal', 'action']));
      expect(c.admin).toBeUndefined();
    }
    const admin = await (await fetch(`${base}/api/home`, { headers: auth(ADMIN) })).json();
    expect(admin.home.isAdmin).toBe(true);
    expect(admin.home.cards.every((c: { admin?: unknown }) => !!c.admin)).toBe(true);
  });

  it('rejects missing or forged initData on both endpoints', async () => {
    const { source, started } = fake();
    const base = await serve(source);
    expect((await fetch(`${base}/api/home`)).status).toBe(401);
    expect((await fetch(`${base}/api/admin/start`, { method: 'POST', body: '{"game":"test"}' })).status).toBe(401);
    // Signed with the wrong bot token, claiming to be the admin.
    const forged = authFor('999:other-token')(ADMIN);
    const r = await fetch(`${base}/api/admin/start`, { method: 'POST', headers: forged, body: '{"game":"test"}' });
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ reason: 'bad_hash' });
    expect(started).toEqual([]);
  });

  it('non-admins get 403 and nothing starts; admins start; bad kinds are 400', async () => {
    const { source, started } = fake();
    const base = await serve(source);
    const post = (id: number, body: unknown) => fetch(`${base}/api/admin/start`, { method: 'POST', headers: auth(id), body: JSON.stringify(body) });
    const no = await post(11, { game: 'test' });
    expect(no.status).toBe(403);
    expect(await no.json()).toEqual({ error: 'not_admin' });
    expect(started).toEqual([]);
    expect((await post(ADMIN, { game: 'nope' })).status).toBe(400);
    expect((await post(ADMIN, {})).status).toBe(400);
    const ok = await post(ADMIN, { game: 'test' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, home: { isAdmin: true } });
    const again = await post(ADMIN, { game: 'dad' });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, message: 'A game is already in progress.' });
    expect(started).toEqual(['test']);
  });
});

// ---------------- Real bot behind the server: overlap rules and Open Tab ----------------

describe('admin starts against the real bot', () => {
  const ADMIN = 7;
  const GROUP = -100123;
  const BOT_TOKEN = '1:test';

  async function setup(env: Record<string, string> = {}) {
    const config = loadConfig({
      BOT_TOKEN,
      ADMIN_IDS: String(ADMIN),
      VAULT_USERNAME: 'vault',
      GROUP_CHAT_ID: String(GROUP),
      PUBLIC_URL: 'https://arena.example.com',
      MINIAPP_LEAD_SECONDS: '30',
      QUESTIONS_PER_ROUND: '2',
      QUESTION_SECONDS: '5',
      DAD_LOBBY_SECONDS: '30',
      ...env,
    });
    const store = Store.open(':memory:');
    const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'), { dadDeck: loadDeck('data/dad-deck.json') });
    tb.bot.botInfo = { id: 1, is_bot: true, first_name: 'Degen Arena', username: 'arena_bot' } as never;
    let n = 0;
    tb.bot.api.config.use(async (_prev, method) => {
      n++;
      if (method === 'getChatAdministrators') return { ok: true, result: [{ status: 'creator', user: { id: 99, is_bot: false, first_name: 'G' } }] } as never;
      const result = method === 'sendMessage' ? { message_id: n, date: 0, chat: { id: GROUP, type: 'supergroup' } } : true;
      return { ok: true, result } as never;
    });
    const base = await serve(tb, BOT_TOKEN);
    const auth = authFor(BOT_TOKEN);
    const post = (id: number, path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: auth(id), body: JSON.stringify(body) });
    const home = async (id: number) => (await (await fetch(`${base}/api/home`, { headers: auth(id) })).json()).home;
    closers.push(() => {
      tb.cancelGame('round');
      tb.cancelGame('big');
      tb.currentDad()?.cancel();
    });
    return { tb, store, post, home };
  }

  it('uses the group admin check: ADMIN_IDS and Telegram group admins pass, players do not', async () => {
    const t = await setup();
    expect(await t.tb.isGroupAdmin(ADMIN)).toBe(true);
    expect(await t.tb.isGroupAdmin(99)).toBe(true);
    expect(await t.tb.isGroupAdmin(11)).toBe(false);
    expect((await t.post(11, '/api/admin/start', { game: 'dad' })).status).toBe(403);
    expect(t.tb.currentDad()).toBeNull();
  });

  it('refuses every start while another game runs', async () => {
    const t = await setup();
    const r = await t.post(ADMIN, '/api/admin/start', { game: 'test' });
    expect(r.status).toBe(200);
    expect(t.tb.current()?.isRunning()).toBe(true);
    const h = (await r.json()).home;
    expect(h.cards[0]).toMatchObject({ id: 'trivia', status: 'lobby', statusLabel: 'Lobby open' });
    expect((await t.home(11)).cards[0]).toMatchObject({ status: 'lobby', facts: ['Free. No pot, no payouts.', '0 players in', 'You: 0 entries'], action: { kind: 'join', label: 'Join free' } });
    expect(h.cards.every((c: { admin: { starts: unknown[] } }) => c.admin.starts.length === 0)).toBe(true);
    for (const game of ['test', 'trivia', 'dad', 'opentab']) {
      const again = await t.post(ADMIN, '/api/admin/start', { game });
      expect(again.status).toBe(409);
      expect((await again.json()).message).toMatch(/already in progress|needs/);
    }
    expect(t.tb.currentDad()).toBeNull();
    // A player joins the free test round from the home card's Join and is now in the game.
    const join = await t.post(11, '/api/join');
    expect(join.status).toBe(200);
    expect((await t.home(11)).cards[0].action).toMatchObject({ kind: 'open', label: 'Open game' });
  });

  it('Open Tab: refused below the threshold with what is needed, starts at it, joinable from the Mini App', async () => {
    const t = await setup();
    t.store.poolAdd(20 * MICRO, 'tip');
    const low = await t.post(ADMIN, '/api/admin/start', { game: 'opentab' });
    expect(low.status).toBe(409);
    expect((await low.json()).message).toBe('Open Tab pool is 20.00 USDC; it needs 30.00 more to start.');
    expect((await t.home(ADMIN)).cards[1].admin).toEqual({ starts: [], note: 'Start unlocks at 50.00 USDC. Needs 30.00 USDC more.' });

    t.store.poolAdd(30 * MICRO, 'tip');
    expect((await t.home(ADMIN)).cards[1].admin.starts.map((s: { label: string }) => s.label)).toEqual(['Start Open Tab']);
    const ok = await t.post(ADMIN, '/api/admin/start', { game: 'opentab' });
    expect(ok.status).toBe(200);
    await vi.waitFor(() => expect(t.tb.upcoming()).not.toBeNull());
    // Nothing else may start during the countdown.
    expect((await t.post(ADMIN, '/api/admin/start', { game: 'dad' })).status).toBe(409);

    const before = (await t.home(11)).cards[1];
    expect(before).toMatchObject({ status: 'countdown', legal: FREE_TO_PLAY, facts: ['Pool: 50.00 USDC', '0 joined'], action: { kind: 'join' } });
    expect((await t.post(11, '/api/join')).status).toBe(200);
    const after = (await t.home(11)).cards[1];
    expect(after.facts).toEqual(['Pool: 50.00 USDC', '1 joined']);
    expect(after.action).toBeNull();
  });

  it('DA&D from the home screen opens a lobby; the card shows it with Join and the free line', async () => {
    const t = await setup();
    const r = await t.post(ADMIN, '/api/admin/start', { game: 'dad' });
    expect(r.status).toBe(200);
    expect(t.tb.currentDad()?.isActive()).toBe(true);
    const c = (await t.home(11)).cards[2];
    expect(c).toMatchObject({ id: 'dad', status: 'lobby', statusLabel: 'Lobby open', legal: 'Free to play. No purchase necessary.', action: { kind: 'join', api: 'dad' } });
    expect((await t.post(ADMIN, '/api/admin/start', { game: 'test' })).status).toBe(409);
  });
});
