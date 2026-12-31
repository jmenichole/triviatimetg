// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// "How do I pay 0.25 to play?": every dead end (/play, /balance at 0, pot too small) points at
// Get an entry, the 3-step card, the command menu, the vault account, and the Mini App entry card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../tgcloud/lib/engine.js';
import { handleCommand, registerCommands } from '../tgcloud/lib/commands.js';
import { mergeSettings } from '../tgcloud/lib/config.js';
import { entryText, rulesText, rulesFullText, VAULT_SELF } from '../tgcloud/lib/texts.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const gmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text });
const dmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: from.id, type: 'private' }, from, text });
const last = (h) => h.api.calls.filter((c) => c.method === 'sendMessage').pop().params;
const btns = (p) => (p.reply_markup?.inline_keyboard ?? []).flat();

async function setup(settings = {}) {
  const h = harness({ admins: [ADMIN] });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii', ...settings });
  return h;
}

const GROUP_CARD = [
  '<b>Paid round entry: 0.25 USDC</b>',
  '1. Tap the line below. It copies.',
  '<code>/tip 0.25 USDC @skaccii</code>',
  '2. Paste it here and send. Cwallet replies "tipped".',
  '3. Forward that reply to me in DM. Done.',
].join('\n');

test('/entry in the group: the exact 3-step card, copy line alone on its line, Open DM deep link', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/entry'));
  const p = last(h);
  assert.equal(p.chat_id, GROUP);
  assert.equal(p.text, GROUP_CARD);
  assert.deepEqual(btns(p).map((b) => [b.text, b.url]), [['Open DM', 'https://t.me/tilt_test_bot?start=entry']]);
});

test('/entry in DM (and /start entry) says "in the game group" and has no Open DM button', async () => {
  const h = await setup();
  await handleCommand(h.deps, dmsg(user(11, 'ann'), '/entry'));
  assert.match(last(h).text, /2\. Paste it in the game group and send\./);
  assert.equal(btns(last(h)).length, 0);
  await handleCommand(h.deps, dmsg(user(11, 'ann'), '/start entry'));
  assert.equal(last(h).text, entryText(mergeSettings({ vaultUsername: 'skaccii' })));
});

test('the vault account is told plainly it cannot tip itself', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(3, 'Skaccii'), '/entry'));
  assert.equal(last(h).text, "You're the vault. Use a second account to test entries, or /set minpot 1 and a test round.");
  assert.equal(VAULT_SELF, last(h).text);
  const card = await E.entryCard(h.deps, user(3, 'skaccii'), { id: GROUP, type: 'supergroup' });
  assert.equal(card.text, VAULT_SELF);
});

test('/balance at 0 entries: one short line and a Get an entry button; with an entry: no nudge', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/balance'));
  assert.equal(last(h).text, 'Balance: 0.00 USDC (0 entries).\nNo entry yet. Tap Get an entry.');
  assert.deepEqual(btns(last(h)).map((b) => [b.text, b.callback_data]), [['Get an entry', 'en']]);
  await h.store.addBalance(11, 250_000);
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/balance'));
  assert.equal(last(h).text, 'Balance: 0.25 USDC (1 entry).');
  assert.equal(btns(last(h)).length, 0);
});

test('/play in Mini App mode: Play button plus Get an entry when the player has none', async () => {
  const h = await setup({ mode: 'miniapp' });
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/play'));
  const p = last(h);
  assert.match(p.text, /No entry yet\. Tap Get an entry\./);
  assert.deepEqual(btns(p).map((b) => b.text), ['Play', 'Get an entry']);
  await h.store.addBalance(11, 250_000);
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/play'));
  assert.deepEqual(btns(last(h)).map((b) => b.text), ['Play']);
});

test('/startround and /pot under the floor: says what is missing and offers Get an entry', async () => {
  const h = await setup();
  await handleCommand(h.deps, gmsg(user(ADMIN, 'boss'), '/startround'));
  assert.equal(last(h).text, 'Pot is 0.00 USDC. Needs 5.00 USDC.\nNeeds more entries. Tap Get an entry.');
  assert.equal(btns(last(h))[0].callback_data, 'en');
  await handleCommand(h.deps, gmsg(user(11, 'ann'), '/pot'));
  assert.match(last(h).text, /Tap Get an entry\./);
  assert.equal(btns(last(h))[0].callback_data, 'en');
});

test('Get an entry button: the callback handler posts the card where the button was', () => {
  const src = fs.readFileSync(path.join(root, 'tgcloud/handlers/callback_query.js'), 'utf8');
  assert.match(src, /data === 'en'/);
  assert.match(src, /entryCard\(deps, cq\.from, chat\)/);
});

test('/rules and /rules full say "(tap it to copy)" right after the line', () => {
  const s = mergeSettings({ vaultUsername: 'skaccii' });
  assert.match(rulesText(s), /<code>\/tip 0\.25 USDC @skaccii<\/code> \(tap it to copy\)/);
  assert.match(rulesFullText(s), /<code>\/tip 0\.25 USDC @skaccii<\/code> \(tap it to copy\)/);
});

test('command menus: /entry first, with the live price, for everyone, the game group and its admins', async () => {
  const h = await setup({ entryPriceMicro: 500_000 });
  await registerCommands(h.deps, GROUP);
  const sets = h.api.calls.filter((c) => c.method === 'setMyCommands');
  assert.deepEqual(sets.map((c) => c.params.scope?.type ?? 'default'), ['default', 'chat', 'chat_administrators']);
  for (const c of sets) assert.deepEqual(c.params.commands[0], { command: 'entry', description: 'Get an entry (0.50 USDC)' });
});

test('Mini App state: entryCard for a player with no entry, none with one, a note for the vault', async () => {
  const h = await setup();
  const none = await E.playerView(h.deps, { id: 11, username: 'ann' }, null);
  assert.equal(none.entryCard.command, '/tip 0.25 USDC @skaccii');
  assert.equal(none.me.entries, 0);
  await h.store.addBalance(11, 250_000);
  assert.equal((await E.playerView(h.deps, { id: 11, username: 'ann' }, null)).entryCard, null);
  const vault = await E.playerView(h.deps, { id: 3, username: 'skaccii' }, null);
  assert.equal(vault.entryCard.note, VAULT_SELF);
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.match(html, /id="entry-card-copy"/);
  assert.ok(html.indexOf('id="entry-card"') < html.indexOf('id="howto"'), 'entry card sits at the top');
});
