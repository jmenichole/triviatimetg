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

function loadSound(storage = {}, noise = false) {
  let contexts = 0;
  let noiseBuffers = 0;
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
  // With noise: the pinball click path (buffer + filter). Without: the plain-oscillator fallback.
  if (noise) {
    Object.assign(win.AudioContext.prototype, {
      sampleRate: 48000,
      createBuffer(_ch, len) { noiseBuffers++; return { getChannelData: () => new Float32Array(len) }; },
      createBufferSource() { return { connect() {}, start() {} }; },
      createBiquadFilter() { return { type: '', frequency: { setValueAtTime() {} }, connect() {} }; },
    });
  }
  vm.runInNewContext(fs.readFileSync(path.join(pub, 'sound.js'), 'utf8'), { window: win, globalThis: win });
  return { S: win.TiltSound, storage, contexts: () => contexts, noiseBuffers: () => noiseBuffers };
}

test('Mini App sounds: off by default, no audio touched while off, toggle persists', () => {
  const { S, storage, contexts } = loadSound();
  assert.equal(S.enabled(), false);
  for (const n of ['tick', 'flipper', 'correct', 'wrong', 'win']) assert.equal(S.play(n), false);
  S.unlock();
  assert.equal(contexts(), 0, 'no AudioContext while sounds are off');
  assert.equal(S.setEnabled(true), true);
  assert.equal(storage[S.KEY], '1');
  for (const n of ['tick', 'flipper', 'correct', 'wrong', 'win']) assert.equal(S.play(n), true, n);
  assert.equal(S.setEnabled(false), false);
  assert.equal(loadSound(storage).S.enabled(), false);
  assert.equal(loadSound({ [S.KEY]: '1' }).S.enabled(), true);
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.match(html, /id="sound-btn"[^>]*aria-pressed="false"/);
});

test('Mini App sounds: pinball set (flipper, bumper, tilt, knocker) plays on full Web Audio and on the fallback', () => {
  const full = loadSound({}, true);
  full.S.setEnabled(true);
  for (const n of ['tick', 'flipper', 'correct', 'wrong', 'win']) assert.equal(full.S.play(n), true, n);
  assert.ok(full.noiseBuffers() > 0, 'mechanical clicks use a noise buffer');
  assert.equal(full.S.play('nope'), false);
  const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  assert.match(js, /Sound\.play\('flipper'\)/);
});

test('Mini App state: a finished game shows winners with amounts and the player\'s own line, then times out', async () => {
  const h = harness({ admins: [900] });
  await h.store.setGroup(-1001);
  await h.store.saveSettings({ vaultUsername: 'skaccii' });
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, jme.id, 10_000_000);
  const draft = (await h.store.findGames({ status: ['draft'] })).pop();
  await E.sponsorButton(h.deps, jme, draft.id, 'go', '1');
  await E.adminOnlineAnswer(h.deps, user(900, 'boss'), draft.id, true);
  await E.handleWalletMessage(h.deps, { message_id: 1, date: 1700000005, chat: { id: 1, type: 'private' }, from: jme, text: 'jmenichole tip details:\n\nUSDC +10 Skaccii', forward_origin: { type: 'user', sender_user: { id: 7, is_bot: true, username: 'cctip_bot' }, date: 1700000000 } });
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, draft.id, u);
  await drain(h, {
    lobbyClose: (d, i) => E.closeLobby(d, i.gameId),
    adminCheck: (d, i) => E.adminCheckTimeout(d, i.gameId),
  adminCheck: (d, i) => E.adminCheckTimeout(d, i.gameId),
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
  assert.deepEqual(winner.game.result.winners, [{ username: '@ann', amount: '10.00 USDC' }]);
  assert.equal(winner.game.result.mine.won, true);
  assert.equal(winner.game.result.mine.amount, '10.00 USDC');
  const loser = await E.playerView(h.deps, c, null);
  assert.equal(loser.game.result.mine.won, false);
  assert.equal(loser.game.result.mine.amount, null);
  assert.ok(loser.game.result.mine.rank > 1);
  const watcher = await E.playerView(h.deps, user(99, 'lurker'), null);
  assert.equal(watcher.game.result.mine, null);
  h.clock.advance(E.RESULTS_SHOW_MS + 1000);
  assert.equal((await E.playerView(h.deps, a, null)).game, null, 'results stop showing after a while');
});

test('Mini App pinball look: local logo, DMD numbers, drain lane, TILT lamp, HIGH SCORE board, no confetti', () => {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(pub, 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  // Header logo is a small local PNG (256px, web-sized).
  assert.match(html, /<img class="logo" src="\/logo\.png"/);
  const png = fs.readFileSync(path.join(pub, 'logo.png'));
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  assert.ok(png.length < 64 * 1024, `logo.png is ${png.length} bytes`);
  // Score, timer and pot on the dot-matrix display.
  for (const id of ['my-score', 'timer', 'lobby-prize', 'lobby-countdown', 'res-dmd']) {
    assert.match(html, new RegExp(`class="[^"]*\\bdmd\\b[^"]*" id="${id}"|id="${id}" class="[^"]*\\bdmd\\b`), `${id} is a DMD`);
  }
  assert.match(css, /\.dmd\s*{[^}]*mask-image/);
  // Countdown ring is gone; the lane with a ball and a drain replaces it.
  assert.doesNotMatch(html, /ring-fill|ring-wrap|confetti/);
  assert.doesNotMatch(js, /confetti|ring-fill/);
  assert.match(html, /id="lane"/);
  assert.match(html, /id="ball"/);
  assert.equal((html.match(/<i><\/i>/g) ?? []).length, 10, 'ten lane lamps');
  assert.match(js, /paintLane/);
  // Wrong answer lights TILT; right answer is a bumper flash and the score racks up.
  assert.match(html, /id="tilt-lamp"[^>]*>TILT</);
  assert.match(js, /tilt\(true\)/);
  assert.match(js, /score-rack/);
  assert.match(css, /\.opt\.pop\s*{\s*animation:\s*bumper/);
  // Winner gets HIGH SCORE and a lit REPLAY lamp instead of confetti.
  assert.match(js, /'HIGH SCORE' : 'GAME OVER'/);
  assert.match(html, /id="replay-lamp"[^>]*>REPLAY</);
  // Motion stays optional: reduced motion kills animation and the shake is skipped in JS.
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*{\s*\*, \*::before, \*::after { animation: none !important; transition: none !important; }/);
  assert.match(js, /if \(!reduceMotion\) {[^}]*classList\.add\('shake'\)/);
});

test('Mini App: every text file in public/ carries the copyright line', () => {
  for (const f of files) {
    const text = fs.readFileSync(path.join(pub, f), 'utf8');
    assert.match(text.split('\n')[0], /Copyright \(c\) 2026 Jamie Vargas\. All rights reserved\./, f);
  }
});
