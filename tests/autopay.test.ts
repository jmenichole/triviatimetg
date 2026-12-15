// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { applyVaultPayout, matchVaultPayout } from '../src/autopay';
import { Settings } from '../src/config';
import { Store } from '../src/db';
import { payoutBlock } from '../src/texts';
import { applyTip } from '../src/tipLedger';

const pending = [
  { id: 1, roundId: 4, username: 'ann', amountMicro: 2_250_000 },
  { id: 2, roundId: 4, username: 'ben', amountMicro: 2_250_000 },
  { id: 3, roundId: 9, username: 'ann', amountMicro: 1_000_000 },
];

const settings: Settings = {
  entryPriceMicro: 250_000,
  minPotMicro: 1_000_000,
  cutBps: 0,
  autoStart: true,
  questionsPerRound: 10,
  questionMs: 15_000,
  payoutDecimals: 2,
  bigMinMicro: 50_000_000,
  bigCountdownMs: 600_000,
  bigSplitsBps: [10000],
  paidTopic: 'general',
};

describe('matchVaultPayout', () => {
  it('matches the oldest vault payment of the exact pending amount', () => {
    const match = matchVaultPayout(pending, 'TriviaVault', { sender: 'TriviaVault', recipient: 'Ann', amountMicro: 2_250_000 });
    expect(match?.id).toBe(1);
    expect(match?.roundId).toBe(4);
  });

  it('ignores tips that are not from the vault or not the exact amount', () => {
    expect(matchVaultPayout(pending, 'triviavault', { sender: 'ann', recipient: 'ben', amountMicro: 2_250_000 })).toBeNull();
    expect(matchVaultPayout(pending, 'triviavault', { sender: 'triviavault', recipient: 'ann', amountMicro: 50 })).toBeNull();
    expect(matchVaultPayout(pending, 'triviavault', { sender: 'triviavault', recipient: 'zoe', amountMicro: 2_250_000 })).toBeNull();
  });
});

describe('applyVaultPayout', () => {
  it('marks only the matched payout paid and ignores a second copy of the confirmation', () => {
    const store = Store.open(':memory:');
    store.addPayout(4, 'ann', 2_250_000, 1, 'prize');
    store.addPayout(4, 'ben', 2_250_000, 1, 'prize');
    const tip = { sender: 'vault', recipient: 'ann', amountMicro: 2_250_000 };
    const settled = applyVaultPayout(store, 'Vault', tip, 'confirm-1');
    expect(settled).toEqual({ id: 1, roundId: 4, username: 'ann', amountMicro: 2_250_000 });
    expect(store.pendingPayouts().map((p) => p.username)).toEqual(['ben']);
    expect(store.payouts(4).find((p) => p.username === 'ann')?.status).toBe('paid');
    expect(applyVaultPayout(store, 'vault', tip, 'confirm-1')).toBeNull();
    expect(store.pendingPayouts()).toHaveLength(1);
  });

  it('does not credit the winner a balance or move any other funds', () => {
    const store = Store.open(':memory:');
    store.addPayout(4, 'ann', 2_250_000, 1, 'prize');
    applyVaultPayout(store, 'vault', { sender: 'vault', recipient: 'ann', amountMicro: 2_250_000 }, 'confirm-2');
    expect(store.balance('ann')).toBe(0);
    expect(store.poolBalance()).toBe(0);
  });
});

describe('sponsor topics on tips', () => {
  it('stores a known topic from a tagged sponsor tip', () => {
    const store = Store.open(':memory:');
    const out = applyTip(
      store,
      settings,
      { sender: 'ann', recipient: 'vault', amountMicro: 50_000_000, token: 'USDC', tagged: true, topic: 'Science' },
      'tip-1',
      'forward',
      1_000,
      new Set(['science', 'geography']),
    );
    expect(out).toMatchObject({ status: 'sponsor', topic: 'science' });
    expect(store.openFunderTopics().map((t) => t.topic)).toEqual(['science']);
  });

  it('keeps the topic that was on the sponsor command when the confirmation omits it', () => {
    const store = Store.open(':memory:');
    store.addPendingTag('ann', 50_000_000, 1_000, 'geography');
    const out = applyTip(
      store,
      settings,
      { sender: 'ann', recipient: 'vault', amountMicro: 50_000_000, token: 'USDC', tagged: false },
      'tip-2',
      'forward',
      2_000,
      new Set(['geography']),
    );
    expect(out).toMatchObject({ status: 'sponsor', topic: 'geography' });
    expect(store.openFunderTopics().map((t) => t.topic)).toEqual(['geography']);
  });

  it('does not store an unknown topic or a topic from an entry tip', () => {
    const store = Store.open(':memory:');
    const unknown = applyTip(
      store,
      settings,
      { sender: 'ann', recipient: 'vault', amountMicro: 50_000_000, token: 'USDC', tagged: true, topic: 'cooking' },
      'tip-3',
      'admin',
      3_000,
      new Set(['science']),
    );
    applyTip(store, settings, { sender: 'ben', recipient: 'vault', amountMicro: 250_000, token: 'USDC', tagged: false, topic: 'science' }, 'tip-4', 'forward', 4_000, new Set(['science']));
    expect(unknown).toMatchObject({ status: 'sponsor', topic: null });
    expect(store.openFunderTopics()).toEqual([]);
    expect(store.balance('ben')).toBe(250_000);
  });

  it('claims topics onto a round and gives them back if that round is released', () => {
    const store = Store.open(':memory:');
    store.addFunderTopic('ann', 'science');
    store.addFunderTopic('bea', 'geography');
    expect(store.claimFunderTopics(7)).toEqual(['science', 'geography']);
    expect(store.openFunderTopics()).toEqual([]);
    store.releaseFunderTopics(7);
    expect(store.openFunderTopics().map((t) => t.topic)).toEqual(['science', 'geography']);
  });
});

describe('payout copy', () => {
  it('says the winner is paid in the group and does not ask anyone to copy or forward a tip', () => {
    const text = payoutBlock(3, [{ username: 'ann', amountMicro: 2_250_000, place: 1 }], 'USDC', 'prize');
    expect(text).toContain('Paid in the group');
    expect(text).toContain('@ann');
    expect(text).toContain('2.25 USDC');
    expect(text.toLowerCase()).not.toContain('forward');
    expect(text).not.toContain('/markpaid');
    expect(text).not.toContain('/tip');
  });
});
