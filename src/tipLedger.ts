// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Turns a parsed tip confirmation into ledger changes. Entry tips go to the player's balance;
// #biggame tips go to the sponsor pool ONLY and never create entries or balance.

import { Config, Settings } from './config';
import { Store } from './db';
import { entriesFor } from './pot';
import { ParsedTip } from './tipParser';

export const TAG_MATCH_WINDOW_MS = 15 * 60_000;

export type TipOutcome =
  | { status: 'duplicate' }
  | { status: 'entry'; sender: string; amountMicro: number; balanceMicro: number; entries: number }
  | { status: 'sponsor'; sender: string; amountMicro: number; poolMicro: number; poolReady: boolean };

export function applyTip(
  store: Store,
  settings: Settings,
  tip: ParsedTip,
  dedupeKey: string,
  source: 'direct' | 'forward' | 'admin',
  now = Date.now(),
): TipOutcome {
  return store.tx(() => {
    // Sponsor if the confirmation itself carries the tag, or the sender's own /tip command did.
    const sponsor = tip.tagged || store.consumePendingTag(tip.sender, tip.amountMicro, TAG_MATCH_WINDOW_MS, now);
    const fresh = store.recordTip({ dedupeKey, sender: tip.sender, amountMicro: tip.amountMicro, kind: sponsor ? 'sponsor' : 'entry', source });
    if (!fresh) {
      // Put the tag back if we consumed one for a duplicate.
      if (sponsor && !tip.tagged) store.addPendingTag(tip.sender, tip.amountMicro, now);
      return { status: 'duplicate' } as const;
    }
    if (sponsor) {
      store.poolAdd(tip.amountMicro, `sponsor:@${tip.sender}`);
      const poolMicro = store.poolBalance();
      return { status: 'sponsor', sender: tip.sender, amountMicro: tip.amountMicro, poolMicro, poolReady: poolMicro >= settings.bigMinMicro } as const;
    }
    const balanceMicro = store.addBalance(tip.sender, tip.amountMicro);
    return {
      status: 'entry',
      sender: tip.sender,
      amountMicro: tip.amountMicro,
      balanceMicro,
      entries: entriesFor(balanceMicro, settings.entryPriceMicro).entries,
    } as const;
  });
}

export type ConfigForTips = Pick<Config, 'vaultUsername' | 'token' | 'bigGameTag' | 'cctipUsername'>;
