// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degens Against Decency over the Mini App API: initData-signed calls see only their own hand,
// the judge sees none, and play / pick / join go through the game. Plus the old-database migration.
import { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDeck } from '../src/dadDeck';
import { DadGame } from '../src/dadGame';
import { Store } from '../src/db';
import { signInitData } from '../src/initData';
import { ArenaSource, createWebServer } from '../src/webServer';

const TOKEN = '123456:TEST-token-not-real';
const auth = (id: number) => ({
  Authorization: `tma ${signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, username: `p${id}` }) }, TOKEN)}`,
  'Content-Type': 'application/json',
});

let closeFn: (() => void) | null = null;
afterEach(() => closeFn?.());

describe('DA&D Mini App API', () => {
  it('serves private hands and routes play and pick', async () => {
    const g = new DadGame(5, loadDeck('data/dad-deck.json'));
    const source: ArenaSource = {
      current: () => null,
      upcoming: () => null,
      dadView: (u) => (g.isActive() ? g.view(u) : null),
      dadJoin: (u) => ({ ok: g.join(u) === 'joined', message: 'x' }),
      dadPlay: (u, gid, round, cardId) => (gid === g.gameId ? g.submit(u, round, cardId) : { ok: false, message: 'over' }),
      dadPick: (u, gid, round, i) => (gid === g.gameId ? g.pick(u, round, i) : { ok: false, message: 'over' }),
    };
    const server = createWebServer({ botToken: TOKEN, source });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    closeFn = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (id: number, path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: auth(id), body: JSON.stringify(body) });

    for (const id of [1, 2, 3]) expect((await post(id, '/api/dad/join', {})).status).toBe(200);
    g.startRound();
    const judge = await (await fetch(`${base}/api/state`, { headers: auth(1) })).json();
    expect(judge.dad.isJudge).toBe(true);
    expect(judge.dad.hand).toEqual([]);
    expect(judge.dad.note).toBe("You're judging this round.");
    const p2 = await (await fetch(`${base}/api/state`, { headers: auth(2) })).json();
    expect(p2.dad.hand).toHaveLength(7);
    expect(JSON.stringify(p2)).not.toContain(JSON.stringify(g.hand(3)[0].text));
    expect((await post(2, '/api/dad/play', { gameId: 5, round: 1, cardId: 'nope' })).status).toBe(400);
    expect((await post(1, '/api/dad/play', { gameId: 5, round: 1, cardId: g.hand(1)[0].id })).status).toBe(409);
    expect((await post(2, '/api/dad/play', { gameId: 5, round: 1, cardId: p2.dad.hand[0].id })).status).toBe(200);
    expect((await post(3, '/api/dad/play', { gameId: 5, round: 1, cardId: g.hand(3)[0].id })).status).toBe(200);
    g.closeSubmissions();
    expect((await post(2, '/api/dad/pick', { gameId: 5, round: 1, entry: 0 })).status).toBe(409);
    expect((await post(1, '/api/dad/pick', { gameId: 5, round: 1, entry: 0 })).status).toBe(200);
    expect([...g.scores.values()].reduce((a, b) => a + b, 0)).toBe(1);
  });
});

describe('database migration', () => {
  it('upgrades an old rounds table so dad rounds fit, keeping old rows', () => {
    const file = `/tmp/dad-migrate-${process.pid}-${Date.now()}.db`;
    const old = new Database(file);
    old.exec(`CREATE TABLE rounds (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('paid','big')), status TEXT NOT NULL,
      entry_price_micro INTEGER NOT NULL DEFAULT 0, cut_bps INTEGER NOT NULL DEFAULT 0, gross_micro INTEGER NOT NULL DEFAULT 0,
      pot_micro INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, ended_at INTEGER);
      CREATE TABLE pending_tags (id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, amount_micro INTEGER NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO rounds(kind,status,created_at) VALUES('paid','completed',1);`);
    old.close();
    const s = Store.open(file);
    expect(s.round(1)?.kind).toBe('paid');
    const id = s.createRound({ kind: 'dad', status: 'completed' });
    expect(s.round(id)?.kind).toBe('dad');
    s.addPendingTag('a', 1, Date.now(), null, 'dad');
    expect(s.takePendingTag('a', 1, 60_000).pool).toBe('dad');
    s.db.close();
  });
});
