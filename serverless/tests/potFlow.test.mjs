// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Every round is free. Old entry habits (/entry, /balance, the old button) land on the prize pot
// card; the pot card, the command menu, the vault account, admin round start and the Mini App pot card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../tgcloud/lib/engine.js';
import { handleCommand, registerCommands } from '../tgcloud/lib/commands.js';
import { mergeSettings } from '../tgcloud/lib/config.js';
import { potText, rulesText, rulesFullText, VAULT_SELF } from '../tgcloud/lib/texts.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const gmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text });
const dmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: from.id, type: 'private' }, from, text });
const last = (h) => h.api.calls.filter((c) => c.method === 'sendMessage').pop().params;
const btns = (p) => (p.reply_markup?.inline_keyboard ?? []).flat();
const LINE = '<code>/tip 10.00 USDC @skaccii #tiltgamesprizepot</code>';

async function setup(settings = {}) {
  const h = harness({ admins: [ADMIN] });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii', ...settings });
  return h;
}

const GROUP_CARD = [
  '<b>Prize pot: 4.00 USDC</b>',
  'Next round winner takes it.',
  'No entry needed. Every round is free. Want to grow the pot? Any amount:',
  '1. Tap the line below. It copies. Change the amount if you like.',
  LINE,
  '2. Paste it here and send. Cwallet replies "tipped".',
  '3. Forward that reply to me in DM. Done.',
].join('\n');

test('/pot in the group: the exact card, copy line alone on its line, Open DM deep link', async () => {
  const h = await setup();
  await h.store.addPot(4_000_000);
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/pot'));
  const p = last(h);
  assert.equal(p.chat_id, GROUP);
  assert.equal(p.text, GROUP_CARD);
  assert.deepEqual(btns(p).map((b) => [b.text, b.url]), [['Open DM', 'https://t.me/tilt_test_bot?start=pot']]);
});

test('/pot in DM (and /start pot) says "in the game group" and has no Open DM button', async () => {
  const h = await setup();
  await handleCommand(h.deps, dmsg(user(11, 'ann'), '/pot'));
  assert.match(last(h).text, /2\. Paste it in the game group and send\./);
  assert.match(last(h).text, /Empty\. Next round is for glory\./);
  assert.equal(btns(last(h)).length, 0);
  await handleCommand(h.deps, dmsg(user(11, 'ann'), '/start pot'));
  assert.equal(last(h).text, potText(mergeSettings({ vaultUsername: 'skaccii' }), 0));
});

test('old habits: /entry, /balance and /start entry say no entry is needed and show the pot card', async () => {
  const h = await setup();
  for (const cmd of ['/entry', '/balance']) {
    await handleCommand(h.deps, gmsg(user(11, 'ann'), cmd));
    assert.match(last(h).text, /No entry needed\. Every round is free\./, cmd);
    assert.ok(last(h).text.includes(LINE));
  }
  await handleCommand(h.deps, dmsg(user(11, 'ann'), '/start entry'));
  assert.match(last(h).text, /^<b>Prize pot: /);
});

test('the vault account is told plainly it cannot tip itself', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(3, 'Skaccii'), '/pot'));
  assert.equal(last(h).text, VAULT_SELF);
  assert.doesNotMatch(VAULT_SELF, /entr|minpot/i);
  const card = await E.potCard(h.deps, user(3, 'skaccii'), { id: GROUP, type: 'supergroup' });
  assert.equal(card.text, VAULT_SELF);
});

test('/play says it is free and never nudges for an entry; admins also get Start a free round', async () => {
  const h = await setup({ mode: 'miniapp' });
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/play'));
  assert.match(last(h).text, /Free to play\. No purchase necessary\./);
  assert.doesNotMatch(last(h).text, /entry/i);
  assert.deepEqual(btns(last(h)).map((b) => b.text), ['Play']);
  await handleCommand(h.deps, gmsg(user(ADMIN, 'boss'), '/play'));
  assert.deepEqual(btns(last(h)).map((b) => [b.text, b.callback_data ?? null]), [['Play', null], ['Start a free round', 'sr']]);
});

test('/startround opens a free lobby with no pot floor, and refuses a second one', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(ADMIN, 'boss'), '/startround'));
  assert.match(last(h).text, /^Round #\d+ lobby is open\. Pot: 0\.00 USDC\.$/);
  assert.match(h.api.sent(GROUP).find((t) => t.includes('Round #')), /Playing for glory/);
  await handleCommand(h.deps, gmsg(user(ADMIN, 'boss'), '/startround'));
  assert.equal(last(h).text, 'A game is already going.');
});

test('Tip the pot button and the admin buttons are wired in the callback handler', () => {
  const src = fs.readFileSync(path.join(root, 'tgcloud/handlers/callback_query.js'), 'utf8');
  assert.match(src, /data === 'pt' \|\| data === 'en'/);
  assert.match(src, /potCard\(deps, cq\.from, chat\)/);
  assert.match(src, /\^ss:\(\\d\+\)\$/);
  assert.match(src, /data === 'sr'/);
});

test('/rules and /rules full say "(tap it to copy)" right after the pot line', () => {
  const s = mergeSettings({ vaultUsername: 'skaccii' });
  assert.ok(rulesText(s).includes(`${LINE} (tap it to copy)`));
  assert.ok(rulesFullText(s).includes(`${LINE} (tap it to copy)`));
});

test('command menus: no /entry or /balance; play, pot, sponsor, rules, feedback for everyone, the game group and its admins', async () => {
  const h = await setup();
  await registerCommands(h.deps, GROUP);
  const sets = h.api.calls.filter((c) => c.method === 'setMyCommands');
  assert.deepEqual(sets.map((c) => c.params.scope?.type ?? 'default'), ['default', 'chat', 'chat_administrators']);
  for (const c of sets) {
    assert.deepEqual(c.params.commands.slice(0, 5).map((x) => x.command), ['play', 'pot', 'sponsor', 'rules', 'feedback']);
    assert.ok(!c.params.commands.some((x) => x.command === 'entry' || x.command === 'balance'));
  }
});

test('Mini App state: a pot card with the amount and copy line, a note for the vault', async () => {
  const h = await setup();
  await h.store.addPot(2_500_000);
  const v = await E.playerView(h.deps, { id: 11, username: 'ann' }, null);
  assert.deepEqual([v.pot.amount, v.pot.empty, v.pot.command], ['2.50 USDC', false, '/tip 10.00 USDC @skaccii #tiltgamesprizepot']);
  assert.equal(v.entryCard, undefined);
  const vault = await E.playerView(h.deps, { id: 3, username: 'skaccii' }, null);
  assert.equal(vault.pot.note, VAULT_SELF);
  assert.equal(vault.pot.command, null);
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.match(html, /id="entry-card-copy"/);
  assert.doesNotMatch(html, /No entry yet|Paid round/);
  assert.ok(html.indexOf('id="entry-card"') < html.indexOf('id="howto"'), 'pot card sits at the top');
});
