// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Before a sponsor pays: is an admin online to pay winners right after? Yes / No / 5 minute timeout.
// And at round end: the payout as one copyable Cwallet line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../tgcloud/lib/engine.js';
import { ADMIN_OFFLINE, ADMIN_ONLINE, adminPayoutText, payoutTipLines } from '../tgcloud/lib/texts.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const jme = user(1, 'jmenichole');

async function confirmed(opts = {}) {
  const h = harness({ admins: [ADMIN], ...opts });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii' });
  await E.startSponsorDraft(h.deps, jme, 1, 25_000_000);
  const g = (await h.store.findGames({ status: ['draft'] })).pop();
  await E.sponsorButton(h.deps, jme, g.id, 'o', 'science');
  const toast = await E.sponsorButton(h.deps, jme, g.id, 'go', '1');
  return { h, g, toast };
}
const sponsorScreen = (h) => h.api.calls.filter((c) => c.method === 'editMessageText' && c.params.chat_id === 1).pop().params.text;

test('Confirm asks the admins by DM with Yes / No; nothing is charged and no tip line is shown yet', async () => {
  const { h, g, toast } = await confirmed();
  assert.equal(toast, 'Checking for an admin.');
  const ask = h.api.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === ADMIN).pop().params;
  assert.equal(ask.text, '@jmenichole wants a 25.00 USDC Science game. Online to pay winners right after?');
  assert.deepEqual(ask.reply_markup.inline_keyboard[0].map((b) => [b.text, b.callback_data]), [['Yes', `ao:${g.id}:y`], ['No', `ao:${g.id}:n`]]);
  assert.equal((await h.store.getGame(g.id)).status, 'awaiting_admin');
  assert.doesNotMatch(sponsorScreen(h), /\/tip/);
  assert.deepEqual(h.queue.map((j) => [j.name, j.input.gameId, (j.runAt - h.clock.now()) / 1000]), [['adminCheck', g.id, 300]]);
  assert.equal(h.api.sent(GROUP).length, 0, 'the group never sees it');
});

test('Yes: the sponsor hears an admin is online and gets the tip line; a second answer or the timeout changes nothing', async () => {
  const { h, g } = await confirmed();
  assert.match(await E.adminOnlineAnswer(h.deps, user(5, 'rando'), g.id, true), /Admins only/);
  assert.match(await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true), /tip line/);
  const t = sponsorScreen(h);
  assert.ok(t.startsWith(ADMIN_ONLINE));
  assert.match(t, /Admin's online\. Prizes get paid right after the round\./);
  assert.match(t, /<code>\/tip 25\.00 USDC @skaccii<\/code>/);
  assert.equal((await h.store.getGame(g.id)).status, 'awaiting_funds');
  assert.match(await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, false), /Already answered/);
  h.clock.advance(300_000);
  assert.equal(await E.adminCheckTimeout(h.deps, g.id), false);
  assert.equal((await h.store.getGame(g.id)).status, 'awaiting_funds');
});

test('No: the sponsor is told no admin is online, the game is off, nothing charged', async () => {
  const { h, g } = await confirmed();
  assert.match(await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, false), /no admin is online/);
  assert.equal(sponsorScreen(h), ADMIN_OFFLINE);
  assert.match(ADMIN_OFFLINE, /^No admin online right now\. Try again in a bit, or DM @jmenichole/);
  assert.equal((await h.store.getGame(g.id)).status, 'cancelled');
  assert.equal((await h.store.listPayouts({})).length, 0);
  assert.match(await E.adminOnlineAnswer(h.deps, user(ADMIN, 'boss'), g.id, true), /Already answered|timed out/);
});

test('timeout: no answer in 5 minutes (the task, or the sweep if the task was lost) is a no', async () => {
  const { h, g } = await confirmed();
  h.clock.advance(300_000);
  assert.equal(await E.adminCheckTimeout(h.deps, g.id), true);
  assert.equal(sponsorScreen(h), ADMIN_OFFLINE);
  assert.equal((await h.store.getGame(g.id)).status, 'cancelled');

  const second = await confirmed();
  second.h.queue.length = 0; // the platform lost the task
  second.h.clock.advance(60_000);
  await E.sweep(second.h.deps);
  assert.equal((await second.h.store.getGame(second.g.id)).status, 'awaiting_admin', 'still waiting inside the window');
  second.h.clock.advance(400_000);
  await E.sweep(second.h.deps);
  assert.equal((await second.h.store.getGame(second.g.id)).status, 'cancelled');
});

test('no admin reachable by DM at all: the sponsor hears it right away', async () => {
  const { h, g, toast } = await confirmed({ noDm: [ADMIN] });
  assert.equal(toast, 'No admin online.');
  assert.equal(sponsorScreen(h), ADMIN_OFFLINE);
  assert.equal((await h.store.getGame(g.id)).status, 'cancelled');
});

test('payout line: equal split is one multi-user /tip line; different amounts get one line each', () => {
  const s = { token: 'USDC' };
  const eq = [{ username: 'ann', amountMicro: 3_330_000 }, { username: 'bo', amountMicro: 3_330_000 }, { username: 'cy', amountMicro: 3_330_000 }];
  assert.deepEqual(payoutTipLines(eq, s), ['/tip 3.33 USDC @ann @bo @cy']);
  assert.deepEqual(payoutTipLines([{ username: 'ann', amountMicro: 5_000_000 }, { username: 'bo', amountMicro: 2_500_000 }], s), ['/tip 5.00 USDC @ann', '/tip 2.50 USDC @bo']);
  const t = adminPayoutText({ id: 9 }, eq.map((p, i) => ({ ...p, id: i + 1, kind: 'prize' })), s);
  assert.equal((t.match(/<code>/g) ?? []).length, 1);
  assert.match(t, /<code>\/tip 3\.33 USDC @ann @bo @cy<\/code>/);
  assert.match(t, /\/markpaid g9/);
});
