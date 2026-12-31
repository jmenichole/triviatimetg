// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Tap-to-copy /tip lines and the short rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSettings } from '../tgcloud/lib/config.js';
import { POT_NOTE, copyBlock, fundText, potCopy, potText, rulesFullText, rulesText, tipCommand, welcomePostText } from '../tgcloud/lib/texts.js';

const s = mergeSettings({ vaultUsername: 'jmenichole', token: 'USDC' });
const POT_LINE = '<code>/tip 10.00 USDC @jmenichole #tiltgamesprizepot</code>';

test('the /tip command uses the configured amount, token and vault', () => {
  assert.equal(tipCommand(1_000_000, s), '/tip 1.00 USDC @jmenichole');
  assert.equal(tipCommand(250_000, mergeSettings({ vaultUsername: '@TiltVault', token: 'USDT' })), '/tip 0.25 USDT @TiltVault');
  assert.equal(copyBlock(1_000_000, s), '<code>/tip 1.00 USDC @jmenichole</code>');
  assert.equal(tipCommand(1_000_000, mergeSettings({})), null, 'no vault, no command');
  assert.match(copyBlock(1_000_000, mergeSettings({})), /No vault set yet/);
  assert.doesNotMatch(copyBlock(1_000_000, mergeSettings({})), /@VAULT/);
});

test('the pot card shows the pot, says it is free, and carries the exact tip line with the #note', () => {
  assert.equal(POT_NOTE, 'tiltgamesprizepot');
  const t = potText(s, 12_500_000);
  assert.ok(t.includes(POT_LINE));
  assert.match(t, /Prize pot: 12\.50 USDC/);
  assert.match(t, /No entry needed\. Every round is free\./);
  assert.match(t, /Paste it in the game group and send/);
  assert.match(potText(s, 0), /Empty\. Next round is for glory\./);
  assert.equal(potCopy(s).command, '/tip 10.00 USDC @jmenichole #tiltgamesprizepot');
  assert.equal(potCopy(mergeSettings({})), null);
});

test('a sponsor gets the exact funding command for their game', () => {
  const t = fundText({ id: 7, amountMicro: 25_000_000, prizeMicro: 25_000_000 }, s);
  assert.match(t, /<code>\/tip 25\.00 USDC @jmenichole<\/code>/);
  assert.match(t, /Prize: 25\.00 USDC/);
  assert.doesNotMatch(t, /cut/i);
  assert.match(t, /paste it in the game group/);
});

test('/rules is short, keeps the legal lines, has one copy line, and points at the full version', () => {
  const t = rulesText(s);
  assert.ok(t.split('\n').length <= 16, `rules is ${t.split('\n').length} lines`);
  assert.match(t, /Free to play\. No purchase necessary\./);
  assert.match(t, /18\+ only/);
  assert.equal((t.match(/<code>/g) ?? []).length, 1);
  assert.ok(t.includes(POT_LINE));
  assert.match(t, /\/rules full/);
  assert.doesNotMatch(t, /entry:|house cut|buy-in/i);
  assert.doesNotMatch(t, /blockquote/);
  const full = rulesFullText(s);
  assert.match(full, /Free to play\. No purchase necessary\./);
  assert.match(full, /18\+ only/);
  assert.doesNotMatch(full, /\d+% /);
  assert.ok(full.length > t.length);
});

test('the pinned welcome is short and carries the pot copy line and both legal lines', () => {
  const t = welcomePostText(s);
  assert.ok(t.split('\n').length <= 10);
  assert.ok(t.includes(POT_LINE));
  assert.match(t, /Every round is free/);
  assert.match(t, /Free to play\. No purchase necessary\./);
  assert.match(t, /18\+ only/);
});
