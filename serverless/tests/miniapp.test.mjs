// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App front end: no outside assets, sounds start off, the brand lives in one place, and the
// state endpoint carries a finished game's winners for the results screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as E from '../tgcloud/lib/engine.js';
import { questionById } from '../tgcloud/lib/questions.js';
import { BRAND_NAME } from '../tgcloud/lib/brand.js';
import { drain, harness, user } from './harness.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const files = fs.readdirSync(pub).filter((f) => /\.(html|js|css|svg|json)$/.test(f));
// Telegram's own Mini App SDK is the one allowed outside script (Mini Apps must load it from telegram.org).
const ALLOWED = new Set(['https://telegram.org/js/telegram-web-app.js']);

test('Mini App: no external URLs, CDNs or web fonts in public/', () => {
  assert.ok(files.length >= 4);
  for (const f of files) {
    const text = fs.readFileSync(path.join(pub, f), 'utf8');
    const urls = text.match(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)<>]*/gi) ?? [];
    for (const u of urls) assert.ok(ALLOWED.has(u), `${f} references ${u}`);
    assert.doesNotMatch(text, /@import|@font-face\s*{[^}]*url\(\s*["']?https?:/i, `${f} pulls outside CSS/fonts`);
  }
  assert.ok(!fs.existsSync(path.join(pub, 'logo.jpg')), 'old logo is gone');
});

test('Mini App: no emojis in the front end', () => {
  for (const f of files) {
    const text = fs.readFileSync(path.join(pub, f), 'utf8');
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `${f} has an emoji`);
  }
});

test('Mini App: brand name is not hardcoded in public/ (it comes from the state endpoint)', () => {
  for (const f of files) {
    const text = fs.readFileSync(path.join(pub, f), 'utf8');
    assert.ok(!text.toLowerCase().includes(BRAND_NAME.toLowerCase()), `${f} hardcodes the brand`);
  }
});

function loadSound(storage = {}) {
  let contexts = 0;
  const win = {
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    AudioContext: class {
      constructor() { contexts++; this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      createOscillator() { return { frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(pub, 'sound.js'), 'utf8'), { window: win, globalThis: win });
  return { S: win.TiltSound, storage, contexts: () => contexts };
}

test('Mini App sounds: off by default, no audio touched while off, toggle persists', () => {
  const { S, storage, contexts } = loadSound();
  assert.equal(S.enabled(), false);
  for (const n of ['tick', 'correct', 'wrong', 'win']) assert.equal(S.play(n), false);
  S.unlock();
  assert.equal(contexts(), 0, 'no AudioContext while sounds are off');
  assert.equal(S.setEnabled(true), true);
  assert.equal(storage[S.KEY], '1');
  for (const n of ['tick', 'correct', 'wrong', 'win']) assert.equal(S.play(n), true, n);
  assert.equal(S.setEnabled(false), false);
  assert.equal(loadSound(storage).S.enabled(), false);
  assert.equal(loadSound({ [S.KEY]: '1' }).S.enabled(), true);
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.match(html, /id="sound-btn"[^>]*aria-pressed="false"/);
});

test('Mini App state: a finished game shows winners with amounts and the player\'s own line, then times out', async () => {
  const h = harness({ admins: [900] });
  await h.store.setGroup(-1001);
  await h.store.saveSettings({ vaultUsername: 'skaccii' });
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, jme.id, 10_000_000);
  const draft = (await h.store.findGames({ status: ['draft'] })).pop();
  await E.sponsorButton(h.deps, jme, draft.id, 'q', '5');
  await E.sponsorButton(h.deps, jme, draft.id, 'go', '1');
  await E.handleWalletMessage(h.deps, { message_id: 1, date: 1700000005, chat: { id: 1, type: 'private' }, from: jme, text: 'jmenichole tip details:\n\nUSDC +10 Skaccii', forward_origin: { type: 'user', sender_user: { id: 7, is_bot: true, username: 'cctip_bot' }, date: 1700000000 } });
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, draft.id, u);
  await drain(h, {
    lobbyClose: (d, i) => E.closeLobby(d, i.gameId),
    openQuestion: (d, i) => E.openQuestion(d, i.gameId, i.q),
    closeQuestion: (d, i) => E.closeQuestion(d, i.gameId, i.q),
  }, {
    beforeTask: async (job) => {
      if (job.name !== 'closeQuestion') return;
      const g = await h.store.getGame(job.input.gameId);
      const q = questionById(g.questionIds[job.input.q]);
      const saved = h.clock.now();
      h.clock.advance(-10_000);
      await E.submitAnswer(h.deps, g.id, a, job.input.q, q.answer);
      await E.submitAnswer(h.deps, g.id, c, job.input.q, (q.answer + 1) % q.options.length);
      h.clock.advance(saved - h.clock.now());
    },
  });
  const winner = await E.playerView(h.deps, a, null);
  assert.equal(winner.game.status, 'finished');
  assert.equal(winner.game.sponsor, '@jmenichole');
  assert.deepEqual(winner.game.result.winners, [{ username: '@ann', amount: '9.30 USDC' }]);
  assert.equal(winner.game.result.mine.won, true);
  assert.equal(winner.game.result.mine.amount, '9.30 USDC');
  const loser = await E.playerView(h.deps, c, null);
  assert.equal(loser.game.result.mine.won, false);
  assert.equal(loser.game.result.mine.amount, null);
  assert.ok(loser.game.result.mine.rank > 1);
  const watcher = await E.playerView(h.deps, user(99, 'lurker'), null);
  assert.equal(watcher.game.result.mine, null);
  h.clock.advance(E.RESULTS_SHOW_MS + 1000);
  assert.equal((await E.playerView(h.deps, a, null)).game, null, 'results stop showing after a while');
});
