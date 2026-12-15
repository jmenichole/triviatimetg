// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Match a vault → player tip to a pending prize or refund. The bot never sends the tip itself.

import { Store } from './db';

export interface OpenPayout {
  id: number;
  roundId: number;
  username: string;
  amountMicro: number;
}

export interface VaultTip {
  sender: string;
  recipient: string;
  amountMicro: number;
}

function user(name: string): string {
  return name.replace(/^@/, '').toLowerCase();
}

/** Oldest pending payout the vault is paying, for this player and this exact amount. */
export function matchVaultPayout(pending: readonly OpenPayout[], vaultUsername: string, tip: VaultTip): OpenPayout | null {
  if (user(tip.sender) !== user(vaultUsername)) return null;
  const recipient = user(tip.recipient);
  return pending.find((p) => user(p.username) === recipient && p.amountMicro === tip.amountMicro) ?? null;
}

/**
 * Mark one pending payout paid when the vault's tip confirmation is seen.
 * A repeated confirmation does nothing. No balance or pool balance is changed.
 */
export function applyVaultPayout(store: Store, vaultUsername: string, tip: VaultTip, dedupeKey: string): OpenPayout | null {
  return store.tx(() => {
    if (!store.recordPayoutConfirm(dedupeKey)) return null;
    const pending = store.pendingPayouts().map((p) => ({
      id: p.id,
      roundId: p.round_id,
      username: p.username,
      amountMicro: p.amount_micro,
    }));
    const match = matchVaultPayout(pending, vaultUsername, tip);
    if (!match || !store.markPayoutPaid(match.id)) return null;
    return match;
  });
}
