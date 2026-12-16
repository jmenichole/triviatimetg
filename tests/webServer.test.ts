// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GameApi, TriviaGame } from '../src/game';
import { signInitData } from '../src/initData';
import { Question } from '../src/questions';
import { ArenaSource, createWebServer } from '../src/webServer';

const TOKEN = '123456:TEST-token-not-real';
const qs: Question[] = [{ q: 'Capital of France?', options: ['Rome', 'Paris', 'Oslo', 'Bern'], answer: 1 }];
const api: GameApi = { sendMessage: async () => ({ message_id: 1 }), editMessageText: async () => true };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function auth(username: string | undefined, id: number, authDate = Math.floor(Date.now() / 1000)) {
  const user = JSON.stringify(username ? { id, username } : { id });
  return { Authorization: `tma ${signInitData({ auth_date: String(authDate), user }, TOKEN)}` };
}

let closeFn: (() => void) | null = null;
afterEach(() => closeFn?.());

async function serve(source: ArenaSource) {
  const server = createWebServer({ botToken: TOKEN, source });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closeFn = () => server.close();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Mini App HTTP server', () => {
  it('serves the app, the logo and a health check without auth', async () => {
    const base = await serve({ current: () => null, upcoming: () => null });
    const html = await fetch(`${base}/`);
    expect(html.status).toBe(200);
    const body = await html.text();
    expect(body).toContain('telegram-web-app.js');
    expect(body.startsWith('<!-- Copyright (c) 2026 Jamie Vargas')).toBe(true);
    expect((await fetch(`${base}/app.js`)).status).toBe(200);
    expect((await fetch(`${base}/logo.jpg`)).headers.get('content-type')).toBe('image/jpeg');
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true });
    expect((await fetch(`${base}/../package.json`)).status).toBe(404);
  });

  it('rejects every API call without valid, fresh initData', async () => {
    const base = await serve({ current: () => null, upcoming: () => null });
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    expect((await fetch(`${base}/api/state`, { headers: { Authorization: 'tma auth_date=1&hash=00' } })).status).toBe(401);
    const stale = await fetch(`${base}/api/state`, { headers: auth('ann', 1, Math.floor(Date.now() / 1000) - 3700) });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toMatchObject({ reason: 'expired' });
    const bad = await fetch(`${base}/api/answer`, { method: 'POST', body: '{}' });
    expect(bad.status).toBe(401);
    const ok = await fetch(`${base}/api/state`, { headers: auth('ann', 1) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ game: null, me: { id: 1, username: 'ann' } });
  });

  it('plays a question end to end: eligibility, one answer, no early answer leak', async () => {
    const game = new TriviaGame(api, -1, 3, 'Round #3', ['ann'], qs, 2_000, { mode: 'miniapp', gapMs: 10 });
    const base = await serve({ current: () => game, upcoming: () => null });
    const run = game.run();
    await wait(10);

    const st = await (await fetch(`${base}/api/state`, { headers: auth('ann', 1) })).json();
    expect(st.game).toMatchObject({ phase: 'question', eligible: true, question: { q: 'Capital of France?' } });
    expect(st.game.reveal).toBeNull();
    expect(JSON.stringify(st)).not.toMatch(/"answer"/);

    const post = (h: Record<string, string>, body: unknown) =>
      fetch(`${base}/api/answer`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const outsider = await post(auth('zed', 2), { roundId: 3, qIndex: 0, option: 1 });
    expect(outsider.status).toBe(403);
    const wrongRound = await post(auth('ann', 1), { roundId: 99, qIndex: 0, option: 1 });
    expect(wrongRound.status).toBe(409);
    const first = await post(auth('ann', 1), { roundId: 3, qIndex: 0, option: 1 });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true });
    const second = await post(auth('ann', 1), { roundId: 3, qIndex: 0, option: 2 });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, code: 'already' });
    expect((await post(auth('ann', 1), { roundId: 3, qIndex: 'x', option: 1 })).status).toBe(400);

    game.cancel();
    await run;
  });

  it('shows an upcoming Big Game when nothing is running', async () => {
    const base = await serve({ current: () => null, upcoming: () => ({ title: 'Big Game #4', startsInMs: 120_000, free: true }) });
    const st = await (await fetch(`${base}/api/state`, { headers: auth('ann', 1) })).json();
    expect(st.upcoming).toEqual({ title: 'Big Game #4', startsInMs: 120_000, free: true });
  });
});
