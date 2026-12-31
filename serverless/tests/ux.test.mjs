// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Player- and admin-facing flows: pinned welcome, guided sponsor flow, entry steps, helpful
// failures, the /settings button menu and /adminhelp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../tgcloud/lib/engine.js';
import { handleCommand } from '../tgcloud/lib/commands.js';
import { settingsButton } from '../tgcloud/lib/adminMenu.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const CWALLET = { id: 7, is_bot: true, username: 'cctip_bot', first_name: 'Cwallet' };
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function setup(opts = {}) {
  const h = harness({ admins: [ADMIN], ...opts });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii' });
  return h;
}
const groupMsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text });
const dmMsg = (from, text, extra = {}) => ({ message_id: 1, date: 1, chat: { id: from.id, type: 'private' }, from, text, ...extra });
const calls = (h, method) => h.api.calls.filter((c) => c.method === method);
const cq = (from, data, chatId = GROUP, messageId = 555) => ({ id: 'q', from, data, message: { message_id: messageId, chat: { id: chatId } } });
const buttons = (markup) => markup.inline_keyboard.flat();

test('welcome: posts in the group with Play, Rules, Sponsor, Feedback and pins it; a re-post unpins and deletes the old one', async () => {
  const h = await setup();
  await handleCommand(h.deps, groupMsg(user(ADMIN, 'boss'), '/welcome'));
  const post = calls(h, 'sendMessage').pop().params;
  assert.equal(post.chat_id, GROUP);
  assert.match(post.text, /How to play/);
  assert.match(post.text, /10s per question/);
  assert.match(post.text, /Free to play\. No purchase necessary\./);
  const b = buttons(post.reply_markup);
  assert.deepEqual(b.map((x) => x.text), ['Play', 'Rules', 'Sponsor', 'Feedback']);
  assert.equal(b[3].url, 'https://t.me/tilt_test_bot?start=feedback');
  assert.equal(b[0].url, 'https://t.me/tilt_test_bot?startapp=home');
  assert.equal(b[1].url, 'https://t.me/tilt_test_bot?start=rules');
  assert.equal(b[2].url, 'https://t.me/tilt_test_bot?start=sponsor');
  const firstId = calls(h, 'pinChatMessage').pop().params.message_id;
  assert.equal(calls(h, 'sendMessage').length, 1, 'no extra chatter in the group when it worked');

  await handleCommand(h.deps, groupMsg(user(ADMIN, 'boss'), '/welcome'));
  assert.equal(calls(h, 'unpinChatMessage').pop().params.message_id, firstId);
  assert.equal(calls(h, 'deleteMessage').pop().params.message_id, firstId);
  assert.notEqual(calls(h, 'pinChatMessage').pop().params.message_id, firstId);
  assert.equal((await h.store.getWelcome()).messageId, calls(h, 'pinChatMessage').pop().params.message_id);

  await handleCommand(h.deps, groupMsg(user(5, 'rando'), '/welcome'));
  assert.equal(h.api.sent(GROUP).pop(), 'Admins only.');
});

test('/start payloads from the welcome buttons: rules, sponsor, pot', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  await handleCommand(h.deps, dmMsg(ann, '/start rules'));
  assert.match(h.api.sent(11).pop(), /Most right wins/);
  await handleCommand(h.deps, dmMsg(ann, '/start sponsor'));
  const ask = calls(h, 'sendMessage').pop().params;
  assert.match(ask.text, /1 of 4: Topic\?/);
  assert.ok(buttons(ask.reply_markup).every((x) => /^sp:\d+:(o|x):/.test(x.callback_data)));
  await handleCommand(h.deps, dmMsg(ann, '/start pot'));
  assert.match(h.api.sent(11).pop(), /<code>\/tip 10\.00 USDC @skaccii #tiltgamesprizepot<\/code>/);
  await handleCommand(h.deps, dmMsg(ann, '/start'));
  const welcome = calls(h, 'sendMessage').pop().params;
  assert.equal(buttons(welcome.reply_markup).length, 4);
  assert.match(welcome.text, /Every round is free/);
  assert.match(welcome.text, /\/feedback/);
});

test('guided sponsor: /sponsor in the group moves to DM; interview, then exact /tip line, then forward, then a clear confirmation', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await handleCommand(h.deps, groupMsg(jme, '/sponsor 10'));
  const setupMsg = calls(h, 'sendMessage').find((c) => c.params.chat_id === 1).params;
  assert.match(setupMsg.text, /1 of 4: Topic\?/);
  const groupReply = calls(h, 'sendMessage').filter((c) => c.params.chat_id === GROUP).pop().params;
  assert.match(groupReply.text, /in your DM/);
  assert.equal(buttons(groupReply.reply_markup)[0].url, 'https://t.me/tilt_test_bot');

  const g = (await h.store.findGames({ status: ['draft'] }))[0];
  assert.equal(g.setupChatId, 1);
  await E.sponsorButton(h.deps, jme, g.id, 'o', 'general');
  await E.sponsorButton(h.deps, jme, g.id, 'q', '10');
  await E.sponsorButton(h.deps, jme, g.id, 'w', 'top');
  assert.match(calls(h, 'editMessageText').pop().params.text, /Prize: 10\.00 USDC\. All of it\. No house cut\./, 'amount given up front skips the prize question');
  await E.sponsorButton(h.deps, jme, g.id, 'go', '1');
  await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true);
  const fund = calls(h, 'editMessageText').pop().params;
  assert.match(fund.text, /Step 2 of 3: pay/);
  assert.match(fund.text, /<code>\/tip 10\.00 USDC @skaccii<\/code>/);
  assert.match(fund.text, /Step 3 of 3/);
  assert.match(fund.text, /Forward that message to me, right here/);
  assert.match(fund.text, new RegExp(`/fund ${g.id}`));
  assert.ok(buttons(fund.reply_markup).some((b) => b.callback_data === `sp:${g.id}:x:1`));

  const fwd = { message_id: 2, date: 1700000005, chat: { id: 1, type: 'private' }, from: jme, text: 'jmenichole tip details:\n\nUSDC +10 Skaccii', forward_origin: { type: 'user', sender_user: CWALLET, date: 1700000000 } };
  const r = await E.handleWalletMessage(h.deps, fwd);
  assert.match(r, /Done\. Game #\d+ is funded\./);
  assert.match(r, /Prize: 10\.00 USDC/);
  assert.match(r, /lobby is live in the group/);
});

test('guided sponsor: if I cannot DM them, the group gets a Start button that carries the amount, and no draft is left behind', async () => {
  const h = await setup({ noDm: [1] });
  await handleCommand(h.deps, groupMsg(user(1, 'jmenichole'), '/sponsor 25'));
  const r = calls(h, 'sendMessage').filter((c) => c.params.chat_id === GROUP).pop().params;
  assert.match(r.text, /can't DM you/);
  assert.equal(buttons(r.reply_markup)[0].url, 'https://t.me/tilt_test_bot?start=sponsor_25000000');
  assert.equal((await h.store.findGames({ status: ['draft'] })).length, 0);
  await handleCommand(h.deps, groupMsg(user(1, 'jmenichole'), '/sponsor 3'));
  assert.match(h.api.sent(GROUP).pop(), /Minimum is 10\.00 USDC/);
});

test('sponsor can cancel while waiting for funds; a funded game cannot be cancelled from the button', async () => {
  const h = await setup();
  const jme = user(1, 'jmenichole');
  await E.startSponsorDraft(h.deps, jme, 1, 10_000_000);
  const g = (await h.store.findGames({ status: ['draft'] }))[0];
  await E.sponsorButton(h.deps, jme, g.id, 'go', '1');
  await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true);
  assert.equal(await E.sponsorButton(h.deps, jme, g.id, 'x', '1'), 'Cancelled.');
  assert.equal((await h.store.getGame(g.id)).status, 'cancelled');
});

test('helpful failures: wrong forward source, pasted copy, unreadable tip; a pot tip says what happens next', async () => {
  const h = await setup();
  const bo = user(12, 'bo');
  const notWallet = dmMsg(bo, 'bo tip details:\n\nUSDC +0.25 Skaccii', { forward_origin: { type: 'user', sender_user: user(66, 'faker'), date: 1 } });
  assert.equal(await E.handleWalletMessage(h.deps, notWallet), null);
  const hint = await E.walletHintFor(h.deps, notWallet);
  assert.match(hint, /isn't from @cctip_bot/);
  assert.match(hint, /\/credit/);
  assert.match(await E.walletHintFor(h.deps, dmMsg(bo, 'bo tip details: USDC +0.25 Skaccii')), /copy-pasted/);
  assert.equal(await E.walletHintFor(h.deps, dmMsg(bo, 'hey')), null);
  assert.equal(await E.walletHintFor(h.deps, { ...notWallet, chat: { id: GROUP, type: 'supergroup' } }), null, 'quiet in the group');

  const wrongVault = { ...notWallet, text: 'bo tip details:\n\nUSDC +0.25 someoneelse', forward_origin: { type: 'user', sender_user: CWALLET, date: 5 } };
  const bad = await E.handleWalletMessage(h.deps, wrongVault);
  assert.match(bad, /one USDC tip to @skaccii/);
  assert.match(bad, /\/credit/);

  const ok = await E.handleWalletMessage(h.deps, { ...wrongVault, text: 'bo tip details:\n\nUSDC +0.25 Skaccii', forward_origin: { type: 'user', sender_user: CWALLET, date: 6 } });
  assert.match(ok, /0\.25 USDC added to the prize pot/);
  assert.match(ok, /Next round winner takes it/);
});

test('/settings shows buttons; only admins can press them; a tap changes the setting and /set still works', async () => {
  const h = await setup();
  await handleCommand(h.deps, groupMsg(user(ADMIN, 'boss'), '/settings'));
  const menu = calls(h, 'sendMessage').pop().params;
  const labels = buttons(menu.reply_markup).map((b) => b.text);
  for (const want of ['Sponsor min: 10.00 USDC', 'Min players: 3', 'Per question: 10s', 'Mode: chat', 'New-account check: on', 'Post welcome', 'Test round', 'Cancel game']) {
    assert.ok(labels.includes(want), `missing ${want}`);
  }
  assert.ok(!labels.some((l) => /cut/i.test(l)), 'no house cut button');
  assert.match((await settingsButton(h.deps, cq(user(5, 'rando'), 'st:set:minp:5'))).text, /Admins only/);
  assert.equal((await E.settings(h.deps)).minPlayers, 3);

  const boss = user(ADMIN, 'boss');
  await settingsButton(h.deps, cq(boss, 'st:open:minp'));
  assert.deepEqual(buttons(calls(h, 'editMessageText').pop().params.reply_markup).map((b) => b.text), ['2', '[3]', '5', '10', 'Back']);
  assert.equal((await settingsButton(h.deps, cq(boss, 'st:set:cut:5'))).text, 'Old button. /settings for a fresh one.');
  await settingsButton(h.deps, cq(boss, 'st:set:secs:15'));
  assert.equal((await E.settings(h.deps)).questionMs, 15_000);
  await settingsButton(h.deps, cq(boss, 'st:set:mode:miniapp'));
  assert.equal((await E.settings(h.deps)).mode, 'miniapp');
  await settingsButton(h.deps, cq(boss, 'st:set:newc:off'));
  assert.equal((await E.settings(h.deps)).newAccountIdCutoff, 0);
  await settingsButton(h.deps, cq(boss, 'st:set:newc:on'));
  assert.equal((await E.settings(h.deps)).newAccountIdCutoff, 8_000_000_000);
  await settingsButton(h.deps, cq(boss, 'st:set:smin:25'));
  assert.equal((await E.settings(h.deps)).sponsorMinMicro, 25_000_000);
  await settingsButton(h.deps, cq(boss, 'st:set:minp:5'));
  assert.equal((await E.settings(h.deps)).minPlayers, 5);
  assert.match(calls(h, 'editMessageText').pop().params.text, /min players 5/);

  await handleCommand(h.deps, groupMsg(boss, '/set seconds 12'));
  assert.equal(h.api.sent(GROUP).pop(), 'Per question: 12s');
});

test('settings menu actions: post welcome, test round, cancel game with a confirm step', async () => {
  const h = await setup();
  const boss = user(ADMIN, 'boss');
  assert.equal((await settingsButton(h.deps, cq(boss, 'st:do:welcome'))).text, 'Welcome posted and pinned.');
  assert.match((await settingsButton(h.deps, cq(boss, 'st:do:cancel'))).text, /Nothing running/);
  assert.match((await settingsButton(h.deps, cq(boss, 'st:do:test'))).text, /Test game #\d+ lobby is open/);
  const live = (await h.store.findGames({ status: ['lobby'] }))[0];
  await settingsButton(h.deps, cq(boss, 'st:do:cancel'));
  assert.equal(buttons(calls(h, 'editMessageText').pop().params.reply_markup)[0].callback_data, `st:cx:${live.id}`);
  assert.equal((await h.store.getGame(live.id)).status, 'lobby', 'nothing happens until the confirm');
  assert.match((await settingsButton(h.deps, cq(boss, `st:cx:${live.id}`))).text, /cancelled/);
  assert.equal((await h.store.getGame(live.id)).status, 'cancelled');
});

test('/adminhelp is one short admin-only message that lists the admin commands', async () => {
  const h = await setup();
  await handleCommand(h.deps, groupMsg(user(5, 'rando'), '/adminhelp'));
  assert.equal(h.api.sent(GROUP).pop(), 'Admins only.');
  await handleCommand(h.deps, groupMsg(user(ADMIN, 'boss'), '/adminhelp'));
  const t = h.api.sent(GROUP).pop();
  assert.match(t, /\/startround: start a free round/);
  for (const c of ['/settings', '/set', '/welcome', '/testround', '/startround', '/cancelgame', '/fund', '/credit', '/pending', '/markpaid', '/setup']) assert.ok(t.includes(c), c);
  assert.ok(t.split('\n').length <= 15);
});

test('Mini App: first-visit "How it works" with three steps and a way to reopen it', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.match(html, /id="howto"/);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.match(html, /Join a game/);
  assert.match(html, /seconds per question/);
  assert.match(html, /Winner takes the prize pot, paid in USDC/);
  assert.match(html, /id="howto-feedback"[^>]*>Feedback</);
  assert.match(js, /openTelegramLink\(url\)/);
  assert.match(html, /id="howto-open"[^>]*>How it works</);
  assert.match(js, /localStorage/);
});

test('Mini App state carries the seconds per question for the explainer', async () => {
  const h = await setup();
  const v = await E.playerView(h.deps, user(11, 'ann'), null);
  assert.equal(v.secondsPerQuestion, 10);
  assert.equal(v.pot.command, '/tip 10.00 USDC @skaccii #tiltgamesprizepot');
  assert.equal(v.feedbackUrl, 'https://t.me/tilt_test_bot?start=feedback');
});

test('default timer is 10s; /set seconds still overrides it', async () => {
  const h = await setup();
  assert.equal((await E.settings(h.deps)).questionMs, 10_000);
  await handleCommand(h.deps, groupMsg(user(ADMIN, 'boss'), '/set seconds 12'));
  assert.equal((await E.settings(h.deps)).questionMs, 12_000);
});

test('/rules is the short one with a Full rules button; /rules full and the button give the long one', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  await handleCommand(h.deps, groupMsg(ann, '/rules'));
  const r = calls(h, 'sendMessage').pop().params;
  assert.match(r.text, /Fine print: \/rules full/);
  assert.equal(buttons(r.reply_markup)[0].url, 'https://t.me/tilt_test_bot?start=rules_full');
  await handleCommand(h.deps, groupMsg(ann, '/rules full'));
  assert.match(h.api.sent(GROUP).pop(), /One seat per Telegram account/);
  await handleCommand(h.deps, dmMsg(ann, '/start rules_full'));
  assert.match(h.api.sent(11).pop(), /One seat per Telegram account/);
});
