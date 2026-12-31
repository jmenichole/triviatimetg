// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forwarderIsSender, isTrustedWalletMessage, parseAnyTip, parseTipDetails, parseVaultDeposit, parseVaultPayout, tipDedupeKey } from '../tgcloud/lib/tipParser.js';

// The exact text of a real Cwallet confirmation (from Jamie's screenshot, Dec 29 2026).
const REAL = 'jmenichole tip details:\n\nUSDC +10 Skaccii';

test('real Cwallet "tip details" message parses from text alone', () => {
  const t = parseTipDetails(REAL);
  assert.equal(t.format, 'details');
  assert.equal(t.token, 'USDC');
  assert.equal(t.amountMicro, 10_000_000);
  assert.equal(t.sender.name, 'jmenichole');
  assert.equal(t.sender.username, 'jmenichole');
  assert.equal(t.recipient.name, 'Skaccii');
  assert.equal(t.recipient.username, 'skaccii');
});

test('real format: a tip to the vault counts when the vault is set by username or by Cwallet name', () => {
  assert.equal(parseVaultDeposit(REAL, [], { vaultUsername: 'skaccii', token: 'USDC' })?.amountMicro, 10_000_000);
  assert.equal(parseVaultDeposit(REAL, [], { vaultUsername: 'othervault', vaultNames: ['Skaccii'], token: 'USDC' })?.amountMicro, 10_000_000);
  assert.equal(parseVaultDeposit(REAL, [], { vaultUsername: 'othervault', token: 'USDC' }), null);
  assert.equal(parseVaultDeposit(REAL, [], { vaultUsername: 'skaccii', token: 'USDT' }), null);
});

test('real format with entities: text_mention gives the user id, mention gives the username', () => {
  const text = 'Jamie V tip details:\n\nUSDC +2.5 Vault Account';
  const entities = [
    { type: 'text_mention', offset: 0, length: 7, user: { id: 42, first_name: 'Jamie', username: 'jmenichole' } },
    { type: 'text_mention', offset: text.indexOf('Vault Account'), length: 13, user: { id: 99, first_name: 'Vault' } },
  ];
  const t = parseTipDetails(text, entities);
  assert.equal(t.amountMicro, 2_500_000);
  assert.deepEqual([t.sender.id, t.sender.username], [42, 'jmenichole']);
  assert.equal(t.recipient.id, 99);
  assert.ok(parseVaultDeposit(text, entities, { vaultUsername: '', vaultId: 99, token: 'USDC' }));
  const withMention = '@jmenichole tip details:\n\nUSDC +1 @skaccii';
  const t2 = parseTipDetails(withMention, [{ type: 'mention', offset: 0, length: 11 }, { type: 'mention', offset: withMention.indexOf('@skaccii'), length: 8 }]);
  assert.deepEqual([t2.sender.username, t2.recipient.username], ['jmenichole', 'skaccii']);
});

test('real format: zero, junk and rains are rejected; several recipients are listed, not credited blindly', () => {
  const multi = parseTipDetails('a tip details:\n\nUSDC +1 bob\nUSDC +1 carol');
  assert.equal(multi.tips.length, 2);
  assert.equal(multi.recipient, undefined, 'no single recipient on a multi-line tip');
  assert.equal(parseVaultDeposit('a tip details:\n\nUSDC +1 bob\nUSDC +1 carol', [], { vaultUsername: 'vault', token: 'USDC' }), null);
  assert.equal(parseTipDetails('a tip details:\n\nUSDC +0 bob'), null);
  assert.equal(parseTipDetails('hello\n\nworld'), null);
  assert.equal(parseAnyTip('Rain! jme tip details:\n\nUSDC +1 bob'), null);
});

test('vault paying out, real format, is a payout and not a deposit', () => {
  const out = 'Skaccii tip details:\n\nUSDC +4.65 jmenichole';
  const o = { vaultUsername: 'skaccii', token: 'USDC' };
  assert.equal(parseVaultPayout(out, [], o)?.recipient.username, 'jmenichole');
  assert.equal(parseVaultDeposit(out, [], o), null);
  assert.equal(parseVaultPayout(REAL, [], o), null);
});

test('legacy guessed shapes still work as fallbacks', () => {
  const o = { vaultUsername: 'TriviaVault', token: 'USDC' };
  assert.equal(parseVaultDeposit('@alice tipped @TriviaVault 0.25 USDC', [], o)?.sender.username, 'alice');
  assert.equal(parseVaultDeposit('@carol sent 0.75 USDC to @TriviaVault', [], o)?.amountMicro, 750_000);
  assert.equal(parseVaultDeposit('@TriviaVault received 2 USDC from @dave', [], o)?.sender.username, 'dave');
  assert.equal(parseVaultDeposit('@alice tipped @TriviaVault, @bob 1 USDC each', [], o), null);
  assert.equal(parseVaultPayout('@TriviaVault tipped @alice 2.25 USDC', [], o)?.recipient.username, 'alice');
});

test('only the wallet bot is trusted: its own post, via it, or a forward whose origin is it', () => {
  const bot = { id: 7, is_bot: true, username: 'cctip_bot', first_name: 'Cwallet' };
  assert.equal(isTrustedWalletMessage({ text: REAL, date: 5, forward_origin: { type: 'user', sender_user: bot, date: 3 } }, 'cctip_bot').trusted, true);
  assert.equal(isTrustedWalletMessage({ text: REAL, date: 5, forward_origin: { type: 'user', sender_user: bot, date: 3 } }, 'cctip_bot').originDate, 3);
  assert.equal(isTrustedWalletMessage({ text: REAL, via_bot: bot, date: 5 }, 'cctip_bot').trusted, true);
  assert.equal(isTrustedWalletMessage({ text: REAL, from: { id: 1, username: 'jme' }, date: 5 }, 'cctip_bot').trusted, false);
  assert.equal(isTrustedWalletMessage({ text: REAL, forward_origin: { type: 'hidden_user', sender_user_name: 'Cwallet', date: 3 } }, 'cctip_bot').trusted, false);
  assert.equal(isTrustedWalletMessage({ text: REAL, forward_origin: { type: 'user', sender_user: { id: 9, is_bot: false, username: 'cctip_bot' }, date: 3 } }, 'cctip_bot').trusted, false);
});

test('the forwarder must be the sender', () => {
  const t = parseTipDetails(REAL);
  assert.equal(forwarderIsSender({ id: 1, username: 'jmenichole', first_name: 'Jamie' }, t), true);
  assert.equal(forwarderIsSender({ id: 2, username: 'someoneelse', first_name: 'Bob' }, t), false);
  assert.equal(forwarderIsSender({ id: 3, first_name: 'jmenichole' }, t), true); // display name match
});

test('dedupe key: stable across formatting, differs by time or amount', () => {
  const a = tipDedupeKey(1700000000, REAL);
  assert.equal(tipDedupeKey(1700000000, '*jmenichole* tip details:\n\nUSDC +10 Skaccii'), a);
  assert.notEqual(tipDedupeKey(1700000001, REAL), a);
  assert.notEqual(tipDedupeKey(1700000000, REAL.replace('+10', '+11')), a);
});

// The real group confirmation for `/tip 1 USDT @MiaEricson` (from Jamie, Dec 31 2026).
const TIPPED = '@Serina99 tipped:\nUSDT +1 @MiaEricson';

test('real "tipped:" confirmation parses: sender, then TOKEN +AMOUNT @recipient', () => {
  const t = parseTipDetails(TIPPED);
  assert.equal(t.format, 'details');
  assert.equal(t.sender.username, 'serina99');
  assert.equal(t.token, 'USDT');
  assert.equal(t.amountMicro, 1_000_000);
  assert.equal(t.recipient.username, 'miaericson');
  assert.equal(parseVaultDeposit(TIPPED, [], { vaultUsername: 'MiaEricson', token: 'USDT' })?.amountMicro, 1_000_000);
  assert.equal(parseVaultDeposit(TIPPED, [], { vaultUsername: '@miaericson', token: 'USDC' }), null, 'wrong token');
  // blank line between head and body, and mention entities, both fine
  const spaced = '@Serina99 tipped:\n\nUSDT +1 @MiaEricson';
  const ents = [{ type: 'mention', offset: 0, length: 9 }, { type: 'mention', offset: spaced.indexOf('@MiaEricson'), length: 11 }];
  assert.equal(parseTipDetails(spaced, ents).recipient.username, 'miaericson');
});

test('"tipped:" with several recipients: only the vault line counts, the rest is ignored', () => {
  const text = '@Serina99 tipped:\nUSDT +1 @MiaEricson\nUSDT +1 @TiltVault\nUSDT +1 @Ace817';
  const t = parseTipDetails(text);
  assert.deepEqual(t.tips.map((x) => x.recipient.username), ['miaericson', 'tiltvault', 'ace817']);
  const d = parseVaultDeposit(text, [], { vaultUsername: 'tiltvault', token: 'USDT' });
  assert.equal(d.amountMicro, 1_000_000);
  assert.equal(d.recipient.username, 'tiltvault');
  assert.equal(d.recipientCount, 3);
  assert.equal(d.sender.username, 'serina99');
  assert.ok(forwarderIsSender({ id: 1, username: 'Serina99' }, d));
});

test('"tipped:" to someone else is not a deposit; vault is never credited by its own tip', () => {
  const o = { vaultUsername: 'tiltvault', token: 'USDT' };
  assert.equal(parseVaultDeposit(TIPPED, [], o), null);
  assert.equal(parseVaultDeposit('@Serina99 tipped:\nUSDT +1 @MiaEricson\nUSDT +2 @Ace817', [], o), null);
  assert.equal(parseVaultDeposit('@TiltVault tipped:\nUSDT +1 @TiltVault', [], o), null);
  assert.equal(parseTipDetails('@Serina99 tipped:\nUSDT +0 @TiltVault'), null);
  assert.equal(parseTipDetails('@Serina99 tipped:\nhello there'), null);
});

test('"tipped:" from the vault to several winners is a payout with one line each', () => {
  const o = { vaultUsername: 'tiltvault', token: 'USDT' };
  const p = parseVaultPayout('@TiltVault tipped:\nUSDT +2.5 @ann\nUSDT +2.5 @bo', [], o);
  assert.deepEqual(p.tips.map((x) => [x.recipient.username, x.amountMicro]), [['ann', 2_500_000], ['bo', 2_500_000]]);
  assert.equal(parseVaultPayout(TIPPED, [], o), null);
});

test('#note: a pot tip confirmation parses with the note echoed (on the line or its own) and without it', () => {
  const opts = { vaultUsername: 'skaccii', token: 'USDC' };
  const onLine = parseVaultDeposit('@jmenichole tipped:\nUSDC +10 @skaccii #tiltgamesprizepot', [], opts);
  assert.equal(onLine.amountMicro, 10_000_000);
  assert.equal(onLine.recipient.username, 'skaccii');
  assert.deepEqual(onLine.notes, ['tiltgamesprizepot']);
  const ownLine = parseVaultDeposit('@jmenichole tipped:\nUSDC +10 @skaccii\n#TiltGamesPrizePot', [], opts);
  assert.equal(ownLine.amountMicro, 10_000_000);
  assert.deepEqual(ownLine.notes, ['tiltgamesprizepot']);
  const noteLine = parseVaultDeposit('jmenichole tip details:\n\nUSDC +10 Skaccii\nNote: tiltgamesprizepot', [], opts);
  assert.deepEqual(noteLine.notes, ['tiltgamesprizepot']);
  const plain = parseVaultDeposit('@jmenichole tipped:\nUSDC +10 @skaccii', [], opts);
  assert.equal(plain.amountMicro, 10_000_000);
  assert.deepEqual(plain.notes, []);
});

test('#note: entity offsets still line up when the note follows the recipient', () => {
  const text = '@jmenichole tipped:\nUSDC +2 @skaccii #tiltgamesprizepot';
  const entities = [{ type: 'mention', offset: 0, length: 11 }, { type: 'mention', offset: text.indexOf('@skaccii'), length: 8 }];
  const t = parseTipDetails(text, entities);
  assert.deepEqual([t.sender.username, t.recipient.username, t.amountMicro], ['jmenichole', 'skaccii', 2_000_000]);
});
