// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// One HTTP listener on PORT: the Mini App's static files, a small JSON API, and a health check.
// Every /api call must carry Telegram WebApp initData (header "Authorization: tma <initData>"),
// validated with the bot token. The token itself is never logged or sent anywhere.

import { readFileSync, existsSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { TriviaGame } from './game';
import { validateInitData, ValidInitData } from './initData';
import type { DadUser, DadView } from './dadGame';
import { HomeView, START_KINDS, StartKind } from './home';

/** What the API needs from the bot: the live game (if any) and an optional upcoming game notice. */
export interface ArenaSource {
  current(): TriviaGame | null;
  upcoming(): { title: string; startsInMs: number; free: boolean } | null;
  /** Degens Against Decency (optional): the caller's private view, and their join / play / pick. */
  dadView?(u: DadUser): DadView | null;
  dadJoin?(u: DadUser): { ok: boolean; message: string };
  dadPlay?(u: DadUser, gameId: number, round: number, cardId: string): { ok: boolean; code?: string; message: string };
  dadPick?(u: DadUser, gameId: number, round: number, index: number): { ok: boolean; code?: string; message: string };
  /** Home screen (optional): every game's status for this user. `isAdmin` comes from isGroupAdmin() below. */
  home?(u: DadUser, isAdmin: boolean): HomeView;
  /** True when this Telegram user administers the bound game group (same check as the admin chat commands). */
  isGroupAdmin?(userId: number): Promise<boolean>;
  /** Admin start from the home screen. Same overlap rules as the chat commands. Returns an error, or null. */
  startGame?(kind: StartKind): string | null;
  /** Join an Open Tab countdown lobby from the Mini App (the group's Join free button, same lobby). */
  openTabJoin?(u: DadUser): { ok: boolean; message: string };
}

export interface WebServerOptions {
  botToken: string;
  source: ArenaSource;
  publicDir?: string;
  logoPath?: string;
  nowSec?: () => number;
}

const MAX_BODY = 2048;

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/privacy': { file: 'privacy.html', type: 'text/html; charset=utf-8' },
  '/privacy.html': { file: 'privacy.html', type: 'text/html; charset=utf-8' },
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function initDataFrom(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (typeof h === 'string' && h.startsWith('tma ')) return h.slice(4);
  return null;
}

export function createWebServer(opts: WebServerOptions): Server {
  const publicDir = opts.publicDir ?? join(__dirname, '..', 'public');
  const logoPath = opts.logoPath ?? join(__dirname, '..', 'assets', 'logo.jpg');
  const cache = new Map<string, Buffer>();
  const load = (p: string): Buffer | null => {
    if (cache.has(p)) return cache.get(p)!;
    if (!existsSync(p)) return null;
    const b = readFileSync(p);
    cache.set(p, b);
    return b;
  };

  const auth = (req: IncomingMessage): { ok: true; data: ValidInitData } | { ok: false; error: string } => {
    const r = validateInitData(initDataFrom(req), opts.botToken, opts.nowSec ? opts.nowSec() : undefined);
    return r.ok ? r : { ok: false, error: r.error };
  };

  const state = (data: ValidInitData) => {
    const game = opts.source.current();
    const user = { username: data.user.username, id: data.user.id };
    const me = { id: data.user.id, username: data.user.username ?? null, firstName: data.user.first_name ?? null };
    const dad = opts.source.dadView ? opts.source.dadView(user) : null;
    if (dad) return { me, game: null, upcoming: null, dad };
    if (!game || (!game.isRunning() && game.view(user).phase === 'done')) {
      return { me, game: null, upcoming: opts.source.upcoming() };
    }
    return { me, game: game.view(user), upcoming: null };
  };

  const homeState = async (data: ValidInitData) => {
    const user = { username: data.user.username, id: data.user.id };
    const isAdmin = opts.source.isGroupAdmin ? await opts.source.isGroupAdmin(data.user.id) : false;
    return { me: { id: data.user.id, username: data.user.username ?? null }, home: opts.source.home!(user, isAdmin) };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://local');
    const path = url.pathname;

    if (path === '/healthz') return sendJson(res, 200, { ok: true });

    if (path.startsWith('/api/')) {
      const a = auth(req);
      if (!a.ok) return sendJson(res, 401, { error: 'unauthorized', reason: a.error });

      if (path === '/api/state' && req.method === 'GET') return sendJson(res, 200, state(a.data));

      if (path === '/api/home' && req.method === 'GET') {
        if (!opts.source.home) return sendJson(res, 404, { error: 'not_found' });
        return sendJson(res, 200, await homeState(a.data));
      }

      if (path === '/api/admin/start' && req.method === 'POST') {
        const src = opts.source;
        if (!src.startGame || !src.isGroupAdmin) return sendJson(res, 404, { error: 'not_found' });
        // Admin is decided here from the signed initData user id, never from anything the client claims.
        if (!(await src.isGroupAdmin(a.data.user.id))) return sendJson(res, 403, { error: 'not_admin' });
        let body: { game?: unknown };
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch {
          return sendJson(res, 400, { error: 'bad_request' });
        }
        const kind = body.game;
        if (typeof kind !== 'string' || !(START_KINDS as readonly string[]).includes(kind)) return sendJson(res, 400, { error: 'bad_request' });
        const err = src.startGame(kind as StartKind);
        const out = { ok: !err, message: err ?? 'Started.', ...(src.home ? await homeState(a.data) : {}) };
        return sendJson(res, err ? 409 : 200, out);
      }

      if (path === '/api/join' && req.method === 'POST') {
        const game = opts.source.current();
        if (!game || !game.isRunning()) {
          // No trivia game running: an Open Tab countdown lobby is the other thing /api/join can mean.
          const lobby = opts.source.openTabJoin?.({ username: a.data.user.username, id: a.data.user.id });
          if (lobby) return sendJson(res, lobby.ok ? 200 : 409, { ...lobby, ...state(a.data) });
          return sendJson(res, 409, { error: 'no_game' });
        }
        const ok = game.join({ username: a.data.user.username, id: a.data.user.id });
        return sendJson(res, ok ? 200 : 403, ok ? state(a.data) : { error: a.data.user.username ? 'not_player' : 'no_username' });
      }

      if (path === '/api/answer' && req.method === 'POST') {
        let body: { roundId?: unknown; qIndex?: unknown; option?: unknown };
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch {
          return sendJson(res, 400, { error: 'bad_request' });
        }
        const roundId = Number(body.roundId);
        const qIndex = Number(body.qIndex);
        const option = Number(body.option);
        if (![roundId, qIndex, option].every(Number.isInteger)) return sendJson(res, 400, { error: 'bad_request' });
        const game = opts.source.current();
        if (!game || game.roundId !== roundId || !game.isRunning()) return sendJson(res, 409, { ok: false, code: 'wrong_round', message: 'This game is over.' });
        const r = game.submit({ username: a.data.user.username, id: a.data.user.id }, qIndex, option);
        const status = r.ok ? 200 : r.code === 'not_player' || r.code === 'no_username' ? 403 : r.code === 'invalid' ? 400 : 409;
        return sendJson(res, status, { ...r, state: state(a.data) });
      }
      if (path.startsWith('/api/dad/') && req.method === 'POST') {
        const src = opts.source;
        const user = { username: a.data.user.username, id: a.data.user.id };
        if (path === '/api/dad/join') {
          if (!src.dadJoin) return sendJson(res, 404, { error: 'not_found' });
          const r = src.dadJoin(user);
          return sendJson(res, r.ok ? 200 : 409, { ...r, state: state(a.data) });
        }
        let body: { gameId?: unknown; round?: unknown; cardId?: unknown; entry?: unknown };
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch {
          return sendJson(res, 400, { error: 'bad_request' });
        }
        const gameId = Number(body.gameId);
        const round = Number(body.round);
        if (!Number.isInteger(gameId) || !Number.isInteger(round)) return sendJson(res, 400, { error: 'bad_request' });
        if (path === '/api/dad/play' && src.dadPlay) {
          if (typeof body.cardId !== 'string' || !/^a\d{1,5}$/.test(body.cardId)) return sendJson(res, 400, { error: 'bad_request' });
          const r = src.dadPlay(user, gameId, round, body.cardId);
          return sendJson(res, r.ok ? 200 : 409, { ...r, state: state(a.data) });
        }
        if (path === '/api/dad/pick' && src.dadPick) {
          const entry = Number(body.entry);
          if (!Number.isInteger(entry)) return sendJson(res, 400, { error: 'bad_request' });
          const r = src.dadPick(user, gameId, round, entry);
          return sendJson(res, r.ok ? 200 : 409, { ...r, state: state(a.data) });
        }
      }
      return sendJson(res, 404, { error: 'not_found' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
    if (path === '/logo.jpg') {
      const b = load(logoPath);
      if (!b) return sendJson(res, 404, { error: 'not_found' });
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' });
      res.end(b);
      return;
    }
    const f = STATIC_FILES[path];
    if (!f) return sendJson(res, 404, { error: 'not_found' });
    const b = load(join(publicDir, f.file));
    if (!b) return sendJson(res, 404, { error: 'not_found' });
    res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(b);
  };

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'server_error' });
      else res.end();
    });
  });
}
