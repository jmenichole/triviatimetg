// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// End-to-end runs of the engine on the in-memory store: sponsor -> fund -> lobby -> questions -> payout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as E from '../tgcloud/lib/engine.js';
import { handleCommand } from '../tgcloud/lib/commands.js';
import { questionById } from '../tgcloud/lib/questions.js';
import { drain, harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const CWALLET = { id: 7, is_bot: true, username: 'cctip_bot', first_name: 'Cwallet' };
const runners = {
  lobbyClose: (d, i) => E.closeLobby(d, i.gameId),
  openQuestion: (d, i) => E.openQuestion(d, i.gameId, i.q),
  closeQuestion: (d, i) => E.closeQuestion(d, i.gameId, i.q),
};

async function setup(extraSettings = {}) {
  const h = harness({ admins: [ADMIN] });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii', ...extraSettings });
  return h;
}

function forwardedTip(from, text, date = 1700000000) {
  return { message_id: 1, date: date + 5, chat: { id: from.id, type: 'private' }, from, text, forward_origin: { type: 'user', sender_user: CWALLET, date } };
}

async function sponsorAndFund(h, sponsor, amount, choices = []) {
  await E.startSponsorDraft(h.deps, sponsor, sponsor.id, amount);
  const g = (await h.store.findGames({ status: ['draft'] })).pop();
  for (const [f, v] of choices) assert.equal(await E.sponsorButton(h.deps, sponsor, g.id, f, v), 'Updated.');
  assert.equal(await E.sponsorButton(h.deps, sponsor, g.id, 'go', '1'), 'Locked. Now fund it.');
  const reply = await E.handleWalletMessage(h.deps, forwardedTip(sponsor, `${sponsor.username} tip details:\n\nUSDC +${amount / 1e6} Skaccii`));
  assert.match(reply, /is funded/);
  return h.store.getGame(g.id);
}

/** Answer the open question for each listed player: 'right' | 'wrong' | null, at `ms` into the timer. */
function answering(h, plan) {
  return async (job) => {
    if (job.name !== 'closeQuestion') return;
    const g = await h.store.getGame(job.input.gameId);
    const q = questionById(g.questionIds[job.input.q]);
    const wrong = (q.answer + 1) % q.options.length;
    const moves = plan(job.input.q) ?? [];
    for (const [u, how, ms] of moves) {
      if (!how) continue;
      const saved = h.clock.now();
      h.clock.advance(-(10_000 + 1000) + ms); // the close runs at 11s; answer at `ms` after open
      const code = await E.submitAnswer(h.deps, g.id, u, job.input.q, how === 'right' ? q.answer : wrong);
      h.clock.advance(saved - h.clock.now());
      assert.ok(['ok', 'eliminated', 'not_player'].includes(code), `answer code ${code}`);
    }
  };
}

test('sponsor setup shows the after-cut prize, and only the sponsor can press the buttons', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, 1, 10_000_000);
  const text = h.api.sent(1).pop();
  assert.match(text, /Prize after cut: 9\.30 USDC/);
  const g = (await h.store.findGames({ status: ['draft'] }))[0];
  assert.match(await E.sponsorButton(h.deps, user(2, 'rando'), g.id, 'c', '0'), /Not your game/);
  await E.sponsorButton(h.deps, jme, g.id, 'c', '0');
  assert.match(h.api.calls.filter((c) => c.method === 'editMessageText').pop().params.text, /Prize after cut: 10\.00 USDC/);
  await E.startSponsorDraft(h.deps, jme, 1, 9_000_000);
  assert.match(h.api.sent(1).pop(), /Minimum is 10\.00 USDC/);
});

test('top score game: 3 players, tie on top splits, results credit the sponsor, admin gets tip lines, paid post after /markpaid', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  const g = await sponsorAndFund(h, jme, 10_000_000, [['q', '5']]);
  assert.equal(g.status, 'lobby');
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) assert.equal((await E.joinGame(h.deps, g.id, u)).code, 'ok');
  assert.equal((await E.joinGame(h.deps, g.id, a)).code, 'already');
  await drain(h, runners, {
    beforeTask: answering(h, () => [[a, 'right', 2000], [b, 'right', 1000], [c, 'wrong', 500]]),
  });
  const done = await h.store.getGame(g.id);
  assert.equal(done.status, 'finished');
  const payouts = await h.store.listPayouts({ gameId: g.id });
  assert.deepEqual(payouts.map((p) => [p.username, p.amountMicro, p.kind]).sort(), [['ann', 4_650_000, 'prize'], ['bo', 4_650_000, 'prize']]);
  const groupPosts = h.api.sent(GROUP);
  assert.ok(groupPosts.some((t) => /is live\.<\/b>.*\nBall 1 launches in \d+s\./s.test(t)), 'round start says Ball 1');
  const result = groupPosts.find((t) => t.includes('FINAL SCORE'));
  assert.match(result, /Sponsored by @jmenichole/);
  assert.match(result, /@ann: 4\.65 USDC/);
  assert.match(h.api.sent(ADMIN).pop(), /\/tip 4\.65 USDC @bo/);
  for (const p of payouts) await E.markPaid(h.deps, p.id);
  const paid = h.api.sent(GROUP).pop();
  assert.match(paid, /paid/);
  assert.match(paid, /@ann: 4\.65 USDC/);
  assert.match(paid, /Sponsored by @jmenichole/);
});

test('last one right: wrong answers are eliminated; all remaining miss -> fastest takes all', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  const g = await sponsorAndFund(h, jme, 20_000_000, [['m', 'last'], ['t', 'fastest'], ['c', '0'], ['q', '10']]);
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  await drain(h, runners, {
    beforeTask: answering(h, (q) => (q === 0 ? [[a, 'right', 3000], [b, 'right', 1000], [c, 'wrong', 500]] : q === 1 ? [[a, 'wrong', 1000], [b, 'wrong', 4000]] : [])),
  });
  const done = await h.store.getGame(g.id);
  assert.equal(done.status, 'finished');
  assert.equal(done.playedCount, 2);
  const pl = await h.store.listPlayers(g.id);
  assert.equal(pl.find((p) => p.username === 'cy').alive, false);
  const payouts = await h.store.listPayouts({ gameId: g.id });
  // ann: 3000 + 1000 = 4000ms; bo: 1000 + 4000 = 5000ms -> ann is fastest, takes the whole 20.00 (cut off)
  assert.deepEqual(payouts.map((p) => [p.username, p.amountMicro]), [['ann', 20_000_000]]);
});

test('last one right: one survivor wins as soon as everyone else is out', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000, [['m', 'last']]);
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  await drain(h, runners, { beforeTask: answering(h, () => [[a, 'right', 5000], [b, 'wrong', 1000], [c, null]]) });
  const done = await h.store.getGame(g.id);
  assert.equal(done.playedCount, 1);
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro]), [['ann', 9_300_000]]);
});

test('fewer than 3 players: game is cancelled and the sponsor gets a full refund line', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000);
  await E.joinGame(h.deps, g.id, user(11, 'ann'));
  await E.joinGame(h.deps, g.id, user(12, 'bo'));
  await drain(h, runners);
  assert.equal((await h.store.getGame(g.id)).status, 'cancelled');
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro, p.kind]), [['jmenichole', 10_000_000, 'refund']]);
  assert.match(h.api.sent(GROUP).pop(), /full refund/);
});

test('crash: a stalled game is failed by the sweep, sponsor refunded and invited to run it back', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000);
  for (const u of [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  h.queue.length = 0; // the platform lost the task
  h.clock.advance(E.STALL_MS + 1000);
  await E.sweep(h.deps);
  assert.equal((await h.store.getGame(g.id)).status, 'failed');
  const msg = h.api.sent(GROUP).pop();
  assert.match(msg, /broke on our end/);
  assert.match(msg, /full refund/);
  assert.match(msg, /Run it back/);
  assert.equal((await h.store.listPayouts({ gameId: g.id }))[0].amountMicro, 10_000_000);
});

test('one seat per account; too-new accounts and no-username accounts are refused', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000);
  assert.equal((await E.joinGame(h.deps, g.id, user(8_500_000_000, 'fresh'))).code, 'too_new');
  assert.equal((await E.joinGame(h.deps, g.id, { id: 20, first_name: 'Nameless', is_bot: false })).code, 'no_username');
  assert.equal((await E.joinGame(h.deps, g.id, user(21, 'ok'))).code, 'ok');
  assert.equal((await E.joinGame(h.deps, g.id, user(21, 'ok_renamed'))).code, 'already');
});

test('max players: the lobby starts the moment it fills', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000, [['p', '10']]);
  for (let i = 0; i < 10; i++) await E.joinGame(h.deps, g.id, user(100 + i, `p${i}`));
  assert.equal((await h.store.getGame(g.id)).status, 'running');
  assert.equal((await E.joinGame(h.deps, g.id, user(200, 'late'))).code, 'closed');
});

test('wallet forwards: someone else\'s confirmation is refused; a duplicate is not counted twice; plain tips are entries', async () => {
  const h = await setup();
  const r1 = await E.handleWalletMessage(h.deps, forwardedTip(user(5, 'thief'), 'jmenichole tip details:\n\nUSDC +10 Skaccii'));
  assert.match(r1, /someone else's tip/);
  const bo = user(12, 'bo');
  const tip = forwardedTip(bo, 'bo tip details:\n\nUSDC +0.5 Skaccii', 1700000100);
  assert.match(await E.handleWalletMessage(h.deps, tip), /Balance: 0\.50 USDC/);
  assert.match(await E.handleWalletMessage(h.deps, tip), /Already counted/);
  const fake = { ...tip, forward_origin: undefined, from: bo };
  assert.equal(await E.handleWalletMessage(h.deps, fake), null); // a typed copy is not a confirmation
});

test('vault payout confirmation marks the matching pending payout paid', async () => {
  const h = await setup();
  const [p] = await h.store.addPayouts([{ gameId: 1, userId: 11, username: 'ann', amountMicro: 4_650_000, kind: 'prize' }]);
  await h.store.createGame({ kind: 'sponsored', status: 'finished', chatId: GROUP, sponsorUsername: 'jmenichole' });
  const r = await E.handleWalletMessage(h.deps, forwardedTip(user(ADMIN, 'skaccii'), 'Skaccii tip details:\n\nUSDC +4.65 ann'));
  assert.match(r, new RegExp(`payout #${p.id}`));
  assert.equal((await h.store.listPayouts({ status: 'pending' })).length, 0);
});

test('paid round: entries charged, 7% cut, top score wins', async () => {
  const h = await setup({ minPotMicro: 500_000 });
  const players = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of players) {
    await h.store.upsertUser({ id: u.id, username: u.username, name: u.username });
    await h.store.addBalance(u.id, 300_000);
  }
  const r = await E.startPaidRound(h.deps);
  assert.equal(r.ok, true);
  const g = (await h.store.findGames({ status: ['running'] }))[0];
  assert.equal(g.prizeMicro, 697_500); // 0.75 - 7%
  assert.equal((await h.store.getUser(11)).balanceMicro, 50_000);
  await drain(h, runners, { beforeTask: answering(h, () => [[players[0], 'right', 1000], [players[1], 'wrong', 1000]]) });
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro]), [['ann', 690_000]]);
});

test('answers after 10 seconds are refused; one answer per question', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000);
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  await E.openQuestion(h.deps, g.id, 0);
  assert.equal(await E.submitAnswer(h.deps, g.id, a, 0, 0), 'ok');
  assert.equal(await E.submitAnswer(h.deps, g.id, a, 0, 1), 'already');
  h.clock.advance(10_001);
  assert.equal(await E.submitAnswer(h.deps, g.id, b, 0, 0), 'closed');
  assert.equal(await E.submitAnswer(h.deps, g.id, user(50, 'outsider'), 0, 0), 'not_player');
});

test('Mini App view never leaks the open answer', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000);
  const a = user(11, 'ann');
  for (const u of [a, user(12, 'bo'), user(13, 'cy')]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  await E.openQuestion(h.deps, g.id, 0);
  const v = await E.playerView(h.deps, a, g.id);
  assert.equal(v.brand, 'Tilt Games');
  assert.equal(v.game.reveal, null);
  assert.ok(!JSON.stringify(v).includes('"answer"'));
  assert.equal(v.game.sponsor, '@jmenichole');
});

test('admin commands: /set and /markpaid are admin-only; /settings lists values', async () => {
  const h = await setup();
  const msg = (from, text) => ({ message_id: 1, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text });
  await handleCommand(h.deps, msg(user(5, 'rando'), '/set cut 5'));
  assert.equal(h.api.sent(GROUP).pop(), 'Admins only.');
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/set cut 5'));
  assert.equal(h.api.sent(GROUP).pop(), 'House cut: 5%');
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/set vaultname Skaccii Vault'));
  assert.match(h.api.sent(GROUP).pop(), /Skaccii Vault/);
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/settings'));
  assert.match(h.api.sent(GROUP).pop(), /House cut: 5%/);
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/start@other_bot'));
  assert.match(h.api.sent(GROUP).pop(), /House cut/); // command for another bot is ignored
});

test('nobody right: no winner, sponsor refunded in full', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 12_000_000, [['q', '5']]);
  const ps = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of ps) await E.joinGame(h.deps, g.id, u);
  await drain(h, runners, { beforeTask: answering(h, () => ps.map((u) => [u, 'wrong', 1000])) });
  assert.match(h.api.sent(GROUP).find((t) => t.includes('FINAL SCORE')), /full refund/);
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro, p.kind]), [['jmenichole', 12_000_000, 'refund']]);
});

test('real "tipped:" forward: only the vault line is credited when one /tip hit several people', async () => {
  const h = await setup();
  const serina = user(31, 'Serina99');
  const r = await E.handleWalletMessage(h.deps, forwardedTip(serina, '@Serina99 tipped:\nUSDC +1 @MiaEricson\nUSDC +0.25 @skaccii', 1700000200));
  assert.match(r, /0\.25 USDC credited/);
  assert.match(r, /Balance: 0\.25 USDC/);
  assert.match(await E.handleWalletMessage(h.deps, forwardedTip(serina, '@Serina99 tipped:\nUSDC +1 @MiaEricson', 1700000300)), /Couldn't read that as a tip to the vault/);
});

test('one vault /tip to several winners marks each matching payout paid', async () => {
  const h = await setup();
  const [a, b] = await h.store.addPayouts([
    { gameId: 1, userId: 11, username: 'ann', amountMicro: 2_500_000, kind: 'prize' },
    { gameId: 1, userId: 12, username: 'bo', amountMicro: 2_500_000, kind: 'prize' },
  ]);
  await h.store.createGame({ kind: 'sponsored', status: 'finished', chatId: GROUP, sponsorUsername: 'jmenichole' });
  const r = await E.handleWalletMessage(h.deps, forwardedTip(user(ADMIN, 'skaccii'), '@skaccii tipped:\nUSDC +2.5 @ann\nUSDC +2.5 @bo'));
  assert.match(r, new RegExp(`payout #${a.id}, payout #${b.id}`));
  assert.equal((await h.store.listPayouts({ status: 'pending' })).length, 0);
});

test('pinball flavor stays in the headers: round start says Ball 1, results say FINAL SCORE', async () => {
  const T = await import('../tgcloud/lib/texts.js');
  const g = { id: 7, questionCount: 5, playedCount: 5, kind: 'paid' };
  const s = { token: 'USDC' };
  const t = T.resultText(g, s, [{ username: 'ann', score: 3, totalMs: 4200 }], [], null);
  assert.match(t.split('\n')[0], /^<b>FINAL SCORE · Game #7<\/b>$/);
  const src = fs.readFileSync(new URL('../tgcloud/lib/engine.js', import.meta.url), 'utf8');
  assert.match(src, /Ball 1 launches in \$\{lead\}s\./);
});
