// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Tap-to-copy /tip lines and the short rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSettings } from '../tgcloud/lib/config.js';
import { copyBlock, entryCopy, entryText, fundText, rulesFullText, rulesText, tipCommand, welcomePostText } from '../tgcloud/lib/texts.js';

const s = mergeSettings({ vaultUsername: 'jmenichole', token: 'USDC', entryPriceMicro: 250_000 });

test('the /tip command uses the configured amount, token and vault', () => {
  assert.equal(tipCommand(1_000_000, s), '/tip 1.00 USDC @jmenichole');
  assert.equal(tipCommand(250_000, mergeSettings({ vaultUsername: '@TiltVault', token: 'USDT' })), '/tip 0.25 USDT @TiltVault');
  assert.equal(copyBlock(1_000_000, s), '<code>/tip 1.00 USDC @jmenichole</code>');
  assert.equal(tipCommand(1_000_000, mergeSettings({})), null, 'no vault, no command');
  assert.match(copyBlock(1_000_000, mergeSettings({})), /No vault set yet/);
  assert.doesNotMatch(copyBlock(1_000_000, mergeSettings({})), /@VAULT/);
});

test('a $1 entry shows the exact command in a code span and says to paste it in the group', () => {
  const t = entryText({ ...s, entryPriceMicro: 1_000_000 });
  assert.match(t, /<code>\/tip 1\.00 USDC @jmenichole<\/code>/);
  assert.match(t, /Paste it in the game group and send/);
  assert.match(t, /entry/i);
  assert.equal(entryCopy({ ...s, entryPriceMicro: 1_000_000 }).command, '/tip 1.00 USDC @jmenichole');
});

test('a sponsor gets the exact funding command for their game', () => {
  const t = fundText({ id: 7, amountMicro: 25_000_000, prizeMicro: 23_250_000 }, s);
  assert.match(t, /<code>\/tip 25\.00 USDC @jmenichole<\/code>/);
  assert.match(t, /paste it in the game group/);
});

test('/rules is short, keeps the legal lines, has one copy line, and points at the full version', () => {
  const t = rulesText(s);
  assert.ok(t.split('\n').length <= 16, `rules is ${t.split('\n').length} lines`);
  assert.match(t, /Free to play\. No purchase necessary\./);
  assert.match(t, /18\+ only/);
  assert.equal((t.match(/<code>/g) ?? []).length, 1);
  assert.match(t, /<code>\/tip 0\.25 USDC @jmenichole<\/code>/);
  assert.match(t, /\/rules full/);
  assert.doesNotMatch(t, /blockquote/);
  const full = rulesFullText(s);
  assert.match(full, /Free to play\. No purchase necessary\./);
  assert.match(full, /18\+ only/);
  assert.ok(full.length > t.length);
});

test('the pinned welcome is short and carries the entry copy line and both legal lines', () => {
  const t = welcomePostText(s);
  assert.ok(t.split('\n').length <= 10);
  assert.match(t, /<code>\/tip 0\.25 USDC @jmenichole<\/code>/);
  assert.match(t, /Free to play\. No purchase necessary\./);
  assert.match(t, /18\+ only/);
});
