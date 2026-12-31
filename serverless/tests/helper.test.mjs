// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Confused player helper: intent classification (with typos and slang), messages that must stay
// quiet, addressing rules, cooldowns, the running-game guard and the /set helper toggle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, editDistance, GROUP_COOLDOWN_S, maybeHelp, normalize, USER_COOLDOWN_S } from '../tgcloud/lib/helper.js';
import { handleCommand } from '../tgcloud/lib/commands.js';
import { settingsButton } from '../tgcloud/lib/adminMenu.js';
import { mergeSettings } from '../tgcloud/lib/config.js';
import { helperText } from '../tgcloud/lib/texts.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const BOT = 'tilt_test_bot';
let mid = 1000;
const gmsg = (from, text, extra = {}) => ({ message_id: ++mid, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text, ...extra });
const sends = (h) => h.api.calls.filter((c) => c.method === 'sendMessage');

async function setup(settings = {}) {
  const h = harness({ admins: [ADMIN] });
  await h.store.setGroup(GROUP);
  await h.store.saveSettings({ vaultUsername: 'skaccii', ...settings });
  return h;
}

const POSITIVE = {
  join: ['how tf do i get in', 'how do i play this', 'hw do i joinn', 'how does this work?', 'yo how do i get in on the trivia'],
  pay_entry: ['how do i pay for entry', 'how much is the entry', 'how do i buy in', 'whats the tip command', 'how much to play?'],
  entry_missing: ['i tipped where my entry', 'sent 0.25 usdc still no entry??', 'my tip didnt go thru', 'i paid but it says 0 entries'],
  round_start: ['wen round', 'when does the next round start', 'when we playing', 'what time is the game', 'how long till the next game'],
  sponsor: ['how do i sponsor a game', 'can i host a round?', 'i wanna put up a prize', 'how to sponser'],
  payouts: ['i won when do i get paid', 'how do payouts work', 'where my winnings', 'when do winners get paid?'],
  free: ['is this free?', 'do i have to pay to play', 'does it cost anything'],
  timer: ['how many questions are there', 'how long do we get per question', 'how much time to answer?', 'how many qs'],
  cwallet: ['what is cwallet', 'where do i get usdc', 'wtf is cctip', 'how do i set up a wallet'],
};

for (const [intent, phrasings] of Object.entries(POSITIVE)) {
  test(`intent ${intent}: ${phrasings.length} phrasings, typos and slang included`, () => {
    for (const p of phrasings) {
      const r = classify(p, BOT);
      assert.ok(r, `no intent for "${p}"`);
      assert.equal(r.intent, intent, `"${p}" read as ${r.intent} (${r.score})`);
    }
  });
}

const NEGATIVE = [
  'gm degens', 'lol that last round was brutal', 'B', 'paris', '1969', 'nah its C', 'the answer was obviously mars',
  'i tipped my barber 20 bucks lol', 'this game is so free lol', 'anyone watching the game tonight lol', 'what time is it',
  'how do i get my gf to text back', 'gg', 'that question was rigged', 'i paid my rent today', 'where is everyone',
  'wen lambo', "i'm free tonight if anyone wants to hang", 'can you play music', 'is the pizza free?', 'next round im winning',
  'the pot was huge last time', 'how did you get that so fast', 'who won?', 'this bot is goated',
];

test(`${NEGATIVE.length} banter / trivia answer messages never fire`, () => {
  for (const p of NEGATIVE) {
    const r = classify(p, BOT);
    assert.equal(r, null, `"${p}" fired ${r?.intent} (${r?.score})`);
  }
});

test('normalize: slang, repeated letters, typos, @mentions', () => {
  const n = normalize('Wennn r0und @Tilt_Test_Bot @mike sponser?', BOT);
  assert.ok(n.mentionsBot && n.mentionsOther && n.question);
  assert.match(n.text, /^when r0und @bot @user sponsor$/);
  assert.equal(normalize('how tf do i get in', BOT).text, 'how do i get in');
  assert.equal(editDistance('joni', 'join'), 1);
  assert.equal(editDistance('sponser', 'sponsor'), 1);
  assert.equal(normalize('till time there anything', BOT).text, 'till time there anything', 'real words are not "fixed"');
});

test('medium confidence gets a "Not it? /rules" line; high confidence does not', async () => {
  const r = classify('how do i withdraw?', BOT);
  assert.ok(r);
  const h = await setup();
  assert.equal(await maybeHelp(h.deps, gmsg(user(11, 'ann'), 'how do i join')), 'join');
  assert.doesNotMatch(sends(h).pop().params.text, /Not it\?/);
  const medium = ['cwallet?', 'so how do i withdraw'].map((t) => [t, classify(t, BOT)]).find(([, x]) => x?.confidence === 'medium');
  assert.ok(medium, 'expected at least one medium-confidence phrasing');
  assert.equal(await maybeHelp(h.deps, gmsg(user(12, 'bea'), medium[0])) , null, 'group cooldown still on');
  h.clock.advance(GROUP_COOLDOWN_S * 1000);
  assert.ok(await maybeHelp(h.deps, gmsg(user(12, 'bea'), medium[0])));
  assert.match(sends(h).pop().params.text, /\nNot it\? \/rules$/);
});

test('reply is threaded to the message and pay_entry says no entry is needed and carries the pot tip line', async () => {
  const h = await setup({ potTipMicro: 5_000_000 });
  const m = gmsg(user(11, 'ann'), 'how do i pay for entry?');
  assert.equal(await maybeHelp(h.deps, m), 'pay_entry');
  const p = sends(h).pop().params;
  assert.equal(p.chat_id, GROUP);
  assert.equal(p.reply_parameters.message_id, m.message_id);
  assert.match(p.text, /No entry needed\. Every round is free\./);
  assert.match(p.text, /<code>\/tip 5\.00 USDC @skaccii #tiltgamesprizepot<\/code>/);
  assert.doesNotMatch(p.text, /buy[- ]?in/i);
  assert.equal(p.reply_markup.inline_keyboard[0][0].url, 'https://t.me/tilt_test_bot?start=pot');
});

test('round_start says an admin starts free rounds and shows the live prize pot, no floor', async () => {
  const h = await setup();
  await h.store.addPot(7_500_000);
  assert.equal(await maybeHelp(h.deps, gmsg(user(11, 'ann'), 'wen round')), 'round_start');
  const t = sends(h).pop().params.text;
  assert.match(t, /Free rounds start when an admin kicks one off\./);
  assert.match(t, /Prize pot right now: 7\.50 USDC\. Winner takes it\./);
  assert.doesNotMatch(t, /hits|entr/);
});

test('every intent has a short reply with no emoji and no "buy-in"', () => {
  const s = mergeSettings({ vaultUsername: 'skaccii' });
  for (const intent of Object.keys(POSITIVE)) {
    const t = helperText(intent, s, { potMicro: 0, entries: 0 });
    assert.ok(t.length < 420, `${intent} reply is ${t.length} chars`);
    assert.doesNotMatch(t, /buy[- ]?in/i);
    assert.doesNotMatch(t, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  }
  assert.match(helperText('cwallet', s), /@cctip_bot/);
  assert.match(helperText('cwallet', s), /Not financial advice/);
  assert.match(helperText('timer', s), /10s per question/);
  assert.match(helperText('sponsor', s), /10\.00 USDC/);
});

test('cooldowns: one answer per user per intent per 10 min, one helper answer per group per 60s', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  assert.equal(await maybeHelp(h.deps, gmsg(ann, 'how do i join')), 'join');
  assert.equal(await maybeHelp(h.deps, gmsg(user(12, 'bea'), 'wen round')), null, 'group cooldown');
  h.clock.advance(GROUP_COOLDOWN_S * 1000);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, 'how do i join??')), null, 'same user, same intent');
  assert.equal(await maybeHelp(h.deps, gmsg(ann, 'wen round')), 'round_start', 'same user, other intent');
  h.clock.advance(GROUP_COOLDOWN_S * 1000);
  assert.equal(await maybeHelp(h.deps, gmsg(user(12, 'bea'), 'how do i join')), 'join', 'other user, same intent');
  h.clock.advance(USER_COOLDOWN_S * 1000);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, 'how do i join')), 'join', 'cooldown over');
  assert.equal(sends(h).length, 4);
});

test('never fires during a running game', async () => {
  const h = await setup();
  await h.store.createGame({ kind: 'test', status: 'running', chatId: GROUP, phase: 'question' });
  assert.equal(await maybeHelp(h.deps, gmsg(user(11, 'ann'), 'how do i join')), null);
  assert.equal(sends(h).length, 0);
});

test('quiet for bots, admins (unless they @ the bot), commands, other chats, forwards, and messages to other people', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  const q = 'how do i join';
  assert.equal(await maybeHelp(h.deps, gmsg({ id: 5, is_bot: true, username: 'otherbot' }, q)), null);
  assert.equal(await maybeHelp(h.deps, gmsg(user(ADMIN, 'boss'), q)), null);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, '/rules how do i join')), null);
  assert.equal(await maybeHelp(h.deps, { ...gmsg(ann, q), chat: { id: -2002, type: 'supergroup' } }), null);
  assert.equal(await maybeHelp(h.deps, { ...gmsg(ann, q), chat: { id: 11, type: 'private' } }), null);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, q, { forward_origin: { type: 'user' } })), null);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, '@mike how do i join your discord')), null);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, q, { reply_to_message: { message_id: 1, from: user(12, 'bea') } })), null);
  assert.equal(sends(h).length, 0);
  // Admin who asks the bot directly, and a player replying to the bot, do get an answer.
  assert.equal(await maybeHelp(h.deps, gmsg(user(ADMIN, 'boss'), `@${BOT} how do i join`)), 'join');
  h.clock.advance(GROUP_COOLDOWN_S * 1000);
  assert.equal(await maybeHelp(h.deps, gmsg(ann, 'wen round', { reply_to_message: { message_id: 1, from: { id: 1, is_bot: true, username: BOT } } })), 'round_start');
});

test('/set helper on|off and the /settings button toggle it; default is on', async () => {
  const h = await setup();
  const boss = user(ADMIN, 'boss');
  assert.equal(mergeSettings({}).helperOn, true);
  await handleCommand(h.deps, gmsg(boss, '/set helper off'));
  assert.equal(h.api.sent(GROUP).pop(), 'Helper: off.');
  assert.equal(await maybeHelp(h.deps, gmsg(user(11, 'ann'), 'how do i join')), null);
  await handleCommand(h.deps, gmsg(boss, '/set helper maybe'));
  assert.equal(h.api.sent(GROUP).pop(), 'Usage: /set helper on|off');
  await handleCommand(h.deps, gmsg(boss, '/settings'));
  const menu = sends(h).pop().params;
  assert.match(menu.text, /Helper: off/);
  const btn = menu.reply_markup.inline_keyboard.flat().find((b) => b.text === 'Helper: off');
  assert.equal(btn.callback_data, 'st:open:help');
  const r = await settingsButton(h.deps, { id: 'q', from: boss, data: 'st:set:help:on', message: { message_id: 5, chat: { id: GROUP } } });
  assert.match(r.text, /Helper: on/);
  assert.equal((await h.store.getSettings()).helperOn, true);
  assert.equal(await maybeHelp(h.deps, gmsg(user(11, 'ann'), 'how do i join')), 'join');
  const rando = await settingsButton(h.deps, { id: 'q', from: user(11, 'ann'), data: 'st:set:help:off', message: { message_id: 5, chat: { id: GROUP } } });
  assert.match(rando.text, /Admins only/);
});
