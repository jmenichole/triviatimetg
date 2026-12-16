// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Turns a parsed tip confirmation into ledger changes. Entry tips go to the player's balance;
// #biggame tips go to the sponsor pool ONLY and never create entries or balance.
// Tips with the DA&D tag go to the separate Degens Against Decency prize pool, same rule.

import { Config, Settings } from './config';
import { Store } from './db';
import { entriesFor } from './pot';
import { normalizeTopic } from './topics';
import { ParsedTip } from './tipParser';

export const TAG_MATCH_WINDOW_MS = 15 * 60_000;

export type TipOutcome =
  | { status: 'duplicate' }
  | { status: 'entry'; sender: string; amountMicro: number; balanceMicro: number; entries: number }
  | { status: 'sponsor'; sender: string; amountMicro: number; poolMicro: number; poolReady: boolean; topic: string | null; ignoredTopic: string | null }
  | { status: 'dad_sponsor'; sender: string; amountMicro: number; poolMicro: number };

export function applyTip(
  store: Store,
  settings: Settings,
  tip: ParsedTip,
  dedupeKey: string,
  source: 'direct' | 'forward' | 'admin',
  now = Date.now(),
  validTopics?: ReadonlySet<string>,
): TipOutcome {
  return store.tx(() => {
    // Sponsor if the confirmation itself carries the tag, or the sender's own /tip command did.
    const taken = store.takePendingTag(tip.sender, tip.amountMicro, TAG_MATCH_WINDOW_MS, now);
    const sponsor = tip.tagged || !!tip.dadTagged || taken.found;
    const dad = !tip.tagged && (!!tip.dadTagged || (taken.found && taken.pool === 'dad'));
    const fresh = store.recordTip({ dedupeKey, sender: tip.sender, amountMicro: tip.amountMicro, kind: sponsor ? 'sponsor' : 'entry', source });
    if (!fresh) {
      // Put the tag back if we consumed one for a duplicate.
      if (taken.found && !tip.tagged) store.addPendingTag(tip.sender, tip.amountMicro, now, taken.topic, taken.pool);
      return { status: 'duplicate' } as const;
    }
    if (dad) {
      store.dadPoolAdd(tip.amountMicro, `sponsor:@${tip.sender}`);
      return { status: 'dad_sponsor', sender: tip.sender, amountMicro: tip.amountMicro, poolMicro: store.dadPoolBalance() } as const;
    }
    if (sponsor) {
      store.poolAdd(tip.amountMicro, `sponsor:@${tip.sender}`);
      const requested = normalizeTopic(tip.topic || taken.topic);
      let topic: string | null = null;
      let ignoredTopic: string | null = null;
      if (requested && requested !== 'general') {
        if (!validTopics || validTopics.has(requested)) topic = requested;
        else ignoredTopic = requested;
      }
      if (topic) store.addFunderTopic(tip.sender, topic);
      const poolMicro = store.poolBalance();
      return { status: 'sponsor', sender: tip.sender, amountMicro: tip.amountMicro, poolMicro, poolReady: poolMicro >= settings.bigMinMicro, topic, ignoredTopic } as const;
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

export type ConfigForTips = Pick<Config, 'vaultUsername' | 'token' | 'bigGameTag' | 'dadTag' | 'cctipUsername'>;
