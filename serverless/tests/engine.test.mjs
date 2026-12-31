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
  adminCheck: (d, i) => E.adminCheckTimeout(d, i.gameId),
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
  for (const [f, v] of choices) assert.equal(await E.sponsorButton(h.deps, sponsor, g.id, f, v), 'Got it.');
  assert.equal(await E.sponsorButton(h.deps, sponsor, g.id, 'go', '1'), 'Checking for an admin.');
  assert.match(await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true), /tip line/);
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

test('sponsor interview: topic, length, payout, prize, one question at a time, then a summary; only the sponsor can tap', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, 1, null);
  const first = h.api.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 1).pop().params;
  assert.match(first.text, /1 of 4: Topic\? Default: General\./);
  const labels = (kb) => kb.inline_keyboard.flat().map((b) => b.text);
  assert.ok(labels(first.reply_markup).includes('[General]'), 'default is marked');
  assert.ok(labels(first.reply_markup).includes('Surprise me'));
  const g = (await h.store.findGames({ status: ['draft'] }))[0];
  assert.match(await E.sponsorButton(h.deps, user(2, 'rando'), g.id, 'q', '15'), /Not your game/);
  const lastEdit = () => h.api.calls.filter((c) => c.method === 'editMessageText').pop().params;
  assert.match(await E.sponsorButton(h.deps, jme, g.id, 'o', 'any'), /^Surprise: /);
  assert.match(lastEdit().text, /2 of 4: How long\?/);
  assert.deepEqual(labels(lastEdit().reply_markup).slice(0, 3), ['[Short 10]', 'Medium 15', 'Long 20']);
  await E.sponsorButton(h.deps, jme, g.id, 'q', '20');
  assert.match(lastEdit().text, /3 of 4: How should winners get paid\?/);
  assert.match(lastEdit().text, /Winner takes all: miss once/);
  assert.match(lastEdit().text, /Top 3 split: /);
  assert.ok(labels(lastEdit().reply_markup).includes('[Top score splits]'));
  await E.sponsorButton(h.deps, jme, g.id, 'w', 'top3');
  assert.match(lastEdit().text, /4 of 4: Prize\? Min 10\.00 USDC/);
  assert.deepEqual(labels(lastEdit().reply_markup).slice(0, 3), ['[10.00 USDC]', '25.00 USDC', '50.00 USDC']);
  assert.equal(await E.sponsorButton(h.deps, jme, g.id, 'a', '5000000'), 'Not an option.');
  await E.sponsorButton(h.deps, jme, g.id, 'a', '25000000');
  const sum = lastEdit();
  assert.match(sum.text, /Payout: Top 3 split/);
  assert.match(sum.text, /Prize: 25\.00 USDC\. All of it\. No house cut\./);
  assert.deepEqual(labels(sum.reply_markup), ['Confirm', 'Change', 'Cancel']);
  await E.sponsorButton(h.deps, jme, g.id, 'ch', '1');
  assert.match(lastEdit().text, /1 of 4: Topic/);
  assert.equal(await E.sponsorButton(h.deps, jme, g.id, 'go', '1'), 'Checking for an admin.');
  await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true);
  const locked = await h.store.getGame(g.id);
  assert.deepEqual([locked.status, locked.winMode, locked.amountMicro, locked.prizeMicro, locked.cutMicro], ['awaiting_funds', 'top3', 25_000_000, 25_000_000, 0]);
  await E.startSponsorDraft(h.deps, jme, 1, 9_000_000);
  assert.match(h.api.sent(1).pop(), /Minimum is 10\.00 USDC/);
});

test('sponsor interview: a typed amount in DM sets the prize and shows the summary', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, 1, null);
  const dm = (text) => ({ message_id: 5, date: 1, chat: { id: 1, type: 'private' }, from: jme, text });
  assert.equal(await E.sponsorTypedAmount(h.deps, dm('hello')), false);
  assert.equal(await E.sponsorTypedAmount(h.deps, dm('7')), true);
  assert.match(h.api.sent(1).pop(), /Minimum is 10\.00 USDC/);
  assert.equal(await E.sponsorTypedAmount(h.deps, dm('$37')), true);
  assert.match(h.api.sent(1).pop(), /Prize: 37\.00 USDC/);
  assert.equal((await h.store.findGames({ status: ['draft'] }))[0].amountMicro, 37_000_000);
  assert.equal(await E.sponsorTypedAmount(h.deps, { ...dm('40'), from: user(3, 'other') }), false);
});

test('top score game: 3 players, tie on top splits, results credit the sponsor, admin gets tip lines, paid post after /markpaid', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  const g = await sponsorAndFund(h, jme, 10_000_000);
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
  assert.deepEqual(payouts.map((p) => [p.username, p.amountMicro, p.kind]).sort(), [['ann', 5_000_000, 'prize'], ['bo', 5_000_000, 'prize']]);
  const groupPosts = h.api.sent(GROUP);
  assert.ok(groupPosts.some((t) => /is live\.<\/b>.*\nBall 1 launches in \d+s\./s.test(t)), 'round start says Ball 1');
  const result = groupPosts.find((t) => t.includes('FINAL SCORE'));
  assert.match(result, /Sponsored by @jmenichole/);
  assert.match(result, /@ann: 5\.00 USDC/);
  assert.match(h.api.sent(ADMIN).pop(), /<code>\/tip 5\.00 USDC @(bo @ann|ann @bo)<\/code>/, 'one multi-user line');
  for (const p of payouts) await E.markPaid(h.deps, p.id);
  const paid = h.api.sent(GROUP).pop();
  assert.match(paid, /paid/);
  assert.match(paid, /@ann: 5\.00 USDC/);
  assert.match(paid, /Sponsored by @jmenichole/);
});

test('last one right: wrong answers are eliminated; all remaining miss -> fastest takes all', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  const g = await sponsorAndFund(h, jme, 20_000_000, [['w', 'last']]);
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
  // ann: 3000 + 1000 = 4000ms; bo: 1000 + 4000 = 5000ms -> ann is fastest, takes the whole 20.00 (no cut)
  assert.deepEqual(payouts.map((p) => [p.username, p.amountMicro]), [['ann', 20_000_000]]);
});

test('last one right: one survivor wins as soon as everyone else is out', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 10_000_000, [['w', 'last']]);
  const [a, b, c] = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of [a, b, c]) await E.joinGame(h.deps, g.id, u);
  await E.closeLobby(h.deps, g.id);
  await drain(h, runners, { beforeTask: answering(h, () => [[a, 'right', 5000], [b, 'wrong', 1000], [c, null]]) });
  const done = await h.store.getGame(g.id);
  assert.equal(done.playedCount, 1);
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro]), [['ann', 10_000_000]]);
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

test('sponsor Start button: sent by DM when the lobby opens; starts early with enough players, refuses with too few', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  const g = await sponsorAndFund(h, jme, 10_000_000);
  const dm = h.api.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 1).pop().params;
  assert.match(dm.text, /Tap Start once 3\+ are in/);
  assert.deepEqual(dm.reply_markup.inline_keyboard[0][0], { text: 'Start', callback_data: `ss:${g.id}` });
  await E.joinGame(h.deps, g.id, user(11, 'ann'));
  assert.equal(await E.sponsorStart(h.deps, jme, g.id), 'Need 3 players. Have 1.');
  assert.match(await E.sponsorStart(h.deps, user(11, 'ann'), g.id), /Only the sponsor/);
  await E.joinGame(h.deps, g.id, user(12, 'bo'));
  await E.joinGame(h.deps, g.id, user(13, 'cy'));
  assert.equal(await E.sponsorStart(h.deps, jme, g.id), 'Starting.');
  assert.equal((await h.store.getGame(g.id)).status, 'running');
});

test('wallet forwards: someone else\'s confirmation is refused; a duplicate is not counted twice; plain tips go in the pot', async () => {
  const h = await setup();
  const r1 = await E.handleWalletMessage(h.deps, forwardedTip(user(5, 'thief'), 'jmenichole tip details:\n\nUSDC +10 Skaccii'));
  assert.match(r1, /someone else's tip/);
  const bo = user(12, 'bo');
  const tip = forwardedTip(bo, 'bo tip details:\n\nUSDC +0.5 Skaccii', 1700000100);
  assert.match(await E.handleWalletMessage(h.deps, tip), /0\.50 USDC added to the prize pot/);
  assert.equal(await h.store.getPot(), 500_000);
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

test('free round: free lobby, the winner takes the pot, the remainder and later tips roll over', async () => {
  const h = await setup();
  await h.store.addPot(1_005_000);
  const r = await E.startPotRound(h.deps);
  assert.equal(r.ok, true);
  const g = (await h.store.findGames({ status: ['lobby'] }))[0];
  assert.equal(g.kind, 'pot');
  const lobby = h.api.sent(GROUP).pop();
  assert.match(lobby, /Free to play\. No purchase necessary\./);
  assert.match(lobby, /Prize pot: 1\.005 USDC/);
  const players = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of players) assert.equal((await E.joinGame(h.deps, g.id, u)).code, 'ok');
  await h.store.addPot(250_000); // tipped while the lobby was open: still counts for this round
  await E.closeLobby(h.deps, g.id);
  assert.equal((await h.store.getGame(g.id)).prizeMicro, 1_255_000);
  await drain(h, runners, { beforeTask: answering(h, () => [[players[0], 'right', 1000], [players[1], 'wrong', 1000]]) });
  assert.deepEqual((await h.store.listPayouts({ gameId: g.id })).map((p) => [p.username, p.amountMicro]), [['ann', 1_250_000]]);
  assert.equal(await h.store.getPot(), 5_000, 'sub-cent remainder stays in the pot');
});

test('free round with an empty pot runs for glory; nobody right or cancelled leaves the pot alone', async () => {
  const h = await setup();
  await E.startPotRound(h.deps);
  const g = (await h.store.findGames({ status: ['lobby'] }))[0];
  assert.match(h.api.sent(GROUP).pop(), /Prize pot: empty\. Playing for glory\./);
  const players = [user(11, 'ann'), user(12, 'bo'), user(13, 'cy')];
  for (const u of players) await E.joinGame(h.deps, g.id, u);
  await drain(h, runners, { beforeTask: answering(h, () => [[players[1], 'right', 1000]]) });
  assert.match(h.api.sent(GROUP).find((t) => t.includes('FINAL SCORE')), /Glory to @bo/);
  assert.equal((await h.store.listPayouts({ gameId: g.id })).length, 0);

  await h.store.addPot(3_000_000);
  await E.startPotRound(h.deps);
  const g2 = (await h.store.findGames({ status: ['lobby'] }))[0];
  for (const u of players) await E.joinGame(h.deps, g2.id, u);
  await drain(h, runners, { beforeTask: answering(h, () => players.map((u) => [u, 'wrong', 1000])) });
  assert.match(h.api.sent(GROUP).find((t) => t.includes(`Game #${g2.id}`) && t.includes('FINAL SCORE')), /pot rolls over/);
  assert.equal(await h.store.getPot(), 3_000_000);
  await E.startPotRound(h.deps);
  const g3 = (await h.store.findGames({ status: ['lobby'] }))[0];
  await E.cancelGame(h.deps, g3.id, 'admin');
  assert.match(h.api.sent(GROUP).pop(), /pot stays put/);
  assert.equal(await h.store.getPot(), 3_000_000);
});

test('pot tips: a #tiltgamesprizepot tip goes in the pot even with a sponsor game open; untagged funds the game', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, 1, 10_000_000);
  const g = (await h.store.findGames({ status: ['draft'] })).pop();
  await E.sponsorButton(h.deps, jme, g.id, 'go', '1');
  await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true);
  const tagged = await E.handleWalletMessage(h.deps, forwardedTip(jme, '@jmenichole tipped:\nUSDC +10 @skaccii #tiltgamesprizepot', 1700000400));
  assert.match(tagged, /added to the prize pot/);
  assert.equal(await h.store.getPot(), 10_000_000);
  assert.equal((await h.store.getGame(g.id)).status, 'awaiting_funds');
  const plain = await E.handleWalletMessage(h.deps, forwardedTip(jme, '@jmenichole tipped:\nUSDC +12 @skaccii', 1700000500));
  assert.match(plain, /Game #\d+ is funded/);
  assert.match(plain, /Extra 2\.00 USDC went in the prize pot/);
  assert.equal(await h.store.getPot(), 12_000_000);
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
  await handleCommand(h.deps, msg(user(5, 'rando'), '/set tip 5'));
  assert.equal(h.api.sent(GROUP).pop(), 'Admins only.');
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/set tip 5'));
  assert.equal(h.api.sent(GROUP).pop(), 'Pot tip line: 5.00 USDC');
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/set cut 5'));
  assert.match(h.api.sent(GROUP).pop(), /^Keys: /, 'no house cut setting any more');
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/set vaultname Skaccii Vault'));
  assert.match(h.api.sent(GROUP).pop(), /Skaccii Vault/);
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/settings'));
  assert.match(h.api.sent(GROUP).pop(), /tip line 5\.00 USDC/);
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/start@other_bot'));
  assert.match(h.api.sent(GROUP).pop(), /tip line/); // command for another bot is ignored
  await handleCommand(h.deps, msg(user(ADMIN, 'boss'), '/credit 2.5'));
  assert.equal(h.api.sent(GROUP).pop(), 'Added 2.50 USDC to the prize pot. Pot: 2.50 USDC.');
});

test('nobody right: no winner, sponsor refunded in full', async () => {
  const h = await setup();
  const g = await sponsorAndFund(h, user(1, 'jmenichole'), 12_000_000);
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
  assert.match(r, /0\.25 USDC added to the prize pot/);
  assert.match(r, /Pot: 0\.25 USDC/);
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
  const g = { id: 7, questionCount: 5, playedCount: 5, kind: 'pot' };
  const s = { token: 'USDC' };
  const t = T.resultText(g, s, [{ username: 'ann', score: 3, totalMs: 4200 }], [], null);
  assert.match(t.split('\n')[0], /^<b>FINAL SCORE · Game #7<\/b>$/);
  const src = fs.readFileSync(new URL('../tgcloud/lib/engine.js', import.meta.url), 'utf8');
  assert.match(src, /Ball 1 launches in \$\{lead\}s\./);
});
