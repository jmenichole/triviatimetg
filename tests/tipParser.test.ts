// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Sample strings are ASSUMED formats. Replace/extend with real @cctip_bot output before launch.
import { describe, expect, it } from 'vitest';
import { parseTipCommand, parseTipConfirmation, tipDedupeKey } from '../src/tipParser';

const opts = { vaultUsername: 'TriviaVault', token: 'USDC', tag: '#biggame' };

describe('parseTipConfirmation', () => {
  it.each([
    ['@alice tipped @TriviaVault 0.25 USDC', 'alice', 250_000],
    ['🎉 @Bob_99 has tipped @triviavault 1.5 USDC 🎉', 'bob_99', 1_500_000],
    ['@carol sent 0.75 USDC to @TriviaVault', 'carol', 750_000],
    ['@TriviaVault received 2 USDC from @dave', 'dave', 2_000_000],
    ['@erin → @TriviaVault: 0.50 USDC', 'erin', 500_000],
    ['*@frank* tipped *@TriviaVault* *1,000.25 USDC*', 'frank', 1_000_250_000],
    ['_@hal_the_great_ tipped @TriviaVault 0.25 USDC_', 'hal_the_great', 250_000],
    ['@gina tipped @TriviaVault 0.25 $USDC', 'gina', 250_000],
  ])('parses %s', (text, sender, amount) => {
    const r = parseTipConfirmation(text, opts);
    expect(r).not.toBeNull();
    expect(r!.sender).toBe(sender);
    expect(r!.recipient).toBe('triviavault');
    expect(r!.amountMicro).toBe(amount);
    expect(r!.token).toBe('USDC');
    expect(r!.tagged).toBe(false);
  });

  it('detects the #biggame tag', () => {
    expect(parseTipConfirmation('@alice tipped @TriviaVault 50 USDC #biggame', opts)!.tagged).toBe(true);
    expect(parseTipConfirmation('@alice tipped @TriviaVault 50 USDC #BigGame', opts)!.tagged).toBe(true);
    expect(parseTipConfirmation('@alice tipped @TriviaVault 50 USDC #biggamer', opts)!.tagged).toBe(false);
  });

  it.each([
    ['tip to someone else', '@alice tipped @someoneelse 1 USDC'],
    ['wrong token', '@alice tipped @TriviaVault 1 USDT'],
    ['vault paying out', '@TriviaVault tipped @TriviaVault 1 USDC'],
    ['zero amount', '@alice tipped @TriviaVault 0 USDC'],
    ['rain / multi-recipient', '@alice tipped @TriviaVault, @bob 1 USDC each'],
    ['garbage', 'hello world'],
    ['empty', ''],
    ['more than 6 decimals', '@alice tipped @TriviaVault 0.1234567 USDC'],
  ])('rejects %s', (_label, text) => {
    expect(parseTipConfirmation(text, opts)).toBeNull();
  });
});

describe('parseTipCommand', () => {
  it('reads amount-first and recipient-first forms with the tag', () => {
    expect(parseTipCommand('/tip 50 USDC @TriviaVault #biggame', opts)).toEqual({ recipient: 'triviavault', amountMicro: 50_000_000, token: 'USDC', tagged: true });
    expect(parseTipCommand('/tip@cctip_bot @TriviaVault 0.25 USDC', opts)).toEqual({ recipient: 'triviavault', amountMicro: 250_000, token: 'USDC', tagged: false });
  });
  it('ignores tips to other users or tokens', () => {
    expect(parseTipCommand('/tip 5 USDC @bob #biggame', opts)).toBeNull();
    expect(parseTipCommand('/tip 5 TRX @TriviaVault', opts)).toBeNull();
    expect(parseTipCommand('/pot', opts)).toBeNull();
  });
});

describe('tipDedupeKey', () => {
  it('is stable for the same message and differs otherwise', () => {
    const a = tipDedupeKey(1700000000, '@alice tipped @TriviaVault 0.25 USDC');
    expect(tipDedupeKey(1700000000, '*@alice* tipped @TriviaVault 0.25 USDC')).toBe(a);
    expect(tipDedupeKey(1700000001, '@alice tipped @TriviaVault 0.25 USDC')).not.toBe(a);
    expect(tipDedupeKey(1700000000, '@alice tipped @TriviaVault 0.50 USDC')).not.toBe(a);
  });
});
