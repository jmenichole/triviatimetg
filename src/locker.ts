// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Personal locker. Players tip their own coins to the vault and draw them back in smaller amounts.
// This is not a loan: no interest, no lending another player's funds, and an extra tip is just more of their balance.
// The faucet is a separate donated pool. A normal locker tip never feeds it, and locker balances are never swept into it.
// The bot never sends the money. A draw or drip posts the vault /tip line and waits for the wallet confirmation.

import { Settings } from './config';
import { Store } from './db';
import { tipLine } from './texts';
import { applyTip, TAG_MATCH_WINDOW_MS, TipOutcome } from './tipLedger';
import { ParsedTip } from './tipParser';

/** One rinsed-player claim. The pool must cover it; locker coins are never used to top it up. */
export const FAUCET_DRIP_MICRO = 100_000;

export interface LockerView {
  balanceMicro: number;
  reservedMicro: number;
  availableMicro: number;
  hasAccount: boolean;
  dripLocked: boolean;
}

export type LockerCredit =
  | { status: 'duplicate' }
  | { status: 'credit'; sender: string; amountMicro: number; balanceMicro: number; availableMicro: number };

export type FaucetDonation =
  | { status: 'duplicate' }
  | { status: 'donation'; sender: string; amountMicro: number; poolMicro: number };

export type RouteResult =
  | { dest: 'trivia'; outcome: TipOutcome }
  | { dest: 'locker'; outcome: LockerCredit }
  | { dest: 'faucet'; outcome: FaucetDonation };

export type DrawResult =
  | { status: 'ok'; username: string; amountMicro: number; tipLine: string; availableMicro: number; reservedMicro: number }
  | { status: 'over'; availableMicro: number }
  | { status: 'pending'; reservedMicro: number }
  | { status: 'amount' };

export type DripResult =
  | { status: 'ok'; username: string; amountMicro: number; tipLine: string; poolAvailableMicro: number }
  | { status: 'balance'; availableMicro: number }
  | { status: 'empty' }
  | { status: 'short'; poolAvailableMicro: number; dripMicro: number }
  | { status: 'locked' }
  | { status: 'pending' }
  | { status: 'no_locker' };

export type ConfirmResult =
  | { status: 'draw'; username: string; amountMicro: number; balanceMicro: number }
  | { status: 'drip'; username: string; amountMicro: number; poolMicro: number }
  | { status: 'none' }
  | { status: 'duplicate' };

function user(name: string): string {
  return name.replace(/^@/, '').toLowerCase();
}

export function lockerOf(store: Store, username: string): LockerView {
  const name = user(username);
  const account = store.lockerAccount(name);
  const balanceMicro = account?.balance_micro ?? 0;
  const reservedMicro = store.reservedDraw(name);
  return {
    balanceMicro,
    reservedMicro,
    availableMicro: balanceMicro - reservedMicro,
    hasAccount: !!account,
    dripLocked: (account?.drip_locked ?? 0) === 1,
  };
}

export function faucetPool(store: Store): number {
  return store.faucetBalance();
}

/** Donated coins minus drips the vault has not confirmed yet. */
export function faucetAvailable(store: Store): number {
  return store.faucetBalance() - store.reservedDrips();
}

function credit(store: Store, sender: string, amountMicro: number, dedupeKey: string): LockerCredit {
  return store.tx(() => {
    if (!store.recordLockerEvent({ dedupeKey, sender, amountMicro, kind: 'credit' })) return { status: 'duplicate' };
    const balanceMicro = store.creditLocker(sender, amountMicro);
    return { status: 'credit', sender, amountMicro, balanceMicro, availableMicro: lockerOf(store, sender).availableMicro };
  });
}

function donate(store: Store, sender: string, amountMicro: number, dedupeKey: string): FaucetDonation {
  return store.tx(() => {
    if (!store.recordLockerEvent({ dedupeKey, sender, amountMicro, kind: 'donation' })) return { status: 'duplicate' };
    store.faucetAdd(amountMicro, `donation:@${sender}`);
    return { status: 'donation', sender, amountMicro, poolMicro: store.faucetBalance() };
  });
}

/**
 * Route one confirmed tip to the vault.
 * Explicit #locker / #faucet on the confirmation win.
 * An untagged confirmation still follows a pending Open Tab or DA&D tag, then a remembered locker or faucet command.
 * Anything else stays on the trivia ledger.
 */
export function routeConfirmedTip(
  store: Store,
  settings: Settings,
  tip: ParsedTip,
  dedupeKey: string,
  source: 'direct' | 'forward' | 'admin',
  now = Date.now(),
  validTopics?: ReadonlySet<string>,
): RouteResult {
  const sender = user(tip.sender);
  const normalized = { ...tip, sender };
  const trivia = (): RouteResult => ({ dest: 'trivia', outcome: applyTip(store, settings, normalized, dedupeKey, source, now, validTopics) });
  if (tip.tagged || tip.dadTagged) return trivia();
  if (tip.faucetTagged) return { dest: 'faucet', outcome: donate(store, sender, tip.amountMicro, dedupeKey) };
  if (tip.lockerTagged) return { dest: 'locker', outcome: credit(store, sender, tip.amountMicro, dedupeKey) };
  if (store.hasPendingSponsor(sender, tip.amountMicro, TAG_MATCH_WINDOW_MS, now)) return trivia();
  const intent = store.takeLockerIntent(sender, tip.amountMicro, TAG_MATCH_WINDOW_MS, now);
  if (intent.found && intent.pool === 'faucet') return { dest: 'faucet', outcome: donate(store, sender, tip.amountMicro, dedupeKey) };
  if (intent.found) return { dest: 'locker', outcome: credit(store, sender, tip.amountMicro, dedupeKey) };
  return trivia();
}

/** Ask the vault to send part of this player's own balance. A second draw waits until the first is confirmed. */
export function requestDraw(store: Store, username: string, amountMicro: number, token: string): DrawResult {
  const name = user(username);
  if (!name || !Number.isInteger(amountMicro) || amountMicro <= 0) return { status: 'amount' };
  return store.tx(() => {
    const pending = store.pendingOutgoing(name);
    if (pending) return { status: 'pending', reservedMicro: pending.kind === 'draw' ? pending.amount_micro : lockerOf(store, name).reservedMicro };
    const view = lockerOf(store, name);
    if (amountMicro > view.availableMicro) return { status: 'over', availableMicro: view.availableMicro };
    store.insertOutgoing(name, amountMicro, 'draw');
    const after = lockerOf(store, name);
    return {
      status: 'ok',
      username: name,
      amountMicro,
      tipLine: tipLine(name, amountMicro, token),
      availableMicro: after.availableMicro,
      reservedMicro: after.reservedMicro,
    };
  });
}

/**
 * One drip for a player who already has a locker and whose balance is zero.
 * The drip cannot exceed the donated pool. Claiming again waits until they refill and rinse back to zero.
 */
export function requestDrip(store: Store, username: string, token: string, dripMicro = FAUCET_DRIP_MICRO): DripResult {
  const name = user(username);
  if (!name || !Number.isInteger(dripMicro) || dripMicro <= 0) return { status: 'short', poolAvailableMicro: faucetAvailable(store), dripMicro };
  return store.tx(() => {
    const view = lockerOf(store, name);
    if (!view.hasAccount) return { status: 'no_locker' };
    if (store.pendingOutgoing(name)) return { status: 'pending' };
    if (view.balanceMicro > 0 || view.availableMicro > 0) return { status: 'balance', availableMicro: view.availableMicro };
    if (view.dripLocked) return { status: 'locked' };
    const available = faucetAvailable(store);
    if (available <= 0) return { status: 'empty' };
    if (available < dripMicro) return { status: 'short', poolAvailableMicro: available, dripMicro };
    store.insertOutgoing(name, dripMicro, 'drip');
    return { status: 'ok', username: name, amountMicro: dripMicro, tipLine: tipLine(name, dripMicro, token), poolAvailableMicro: faucetAvailable(store) };
  });
}

/**
 * The vault's confirmed tip matches one pending draw or drip for that player and that exact amount.
 * A draw drops that player's locker balance. A drip drops the faucet pool and does not touch locker balances.
 */
export function confirmOutgoing(store: Store, vaultUsername: string, tip: { sender: string; recipient: string; amountMicro: number }, dedupeKey: string): ConfirmResult {
  if (user(tip.sender) !== user(vaultUsername)) return { status: 'none' };
  const recipient = user(tip.recipient);
  return store.tx(() => {
    const pending = store.pendingOutgoingAmount(recipient, tip.amountMicro);
    if (!pending) return store.payoutConfirmSeen(dedupeKey) ? { status: 'duplicate' } : { status: 'none' };
    if (pending.kind === 'draw') {
      const account = store.lockerAccount(pending.username);
      if (!account || account.balance_micro < pending.amount_micro) return { status: 'none' };
    } else if (store.faucetBalance() < pending.amount_micro) {
      return { status: 'none' };
    }
    if (!store.recordPayoutConfirm(dedupeKey)) return { status: 'duplicate' };
    if (!store.markOutgoingConfirmed(pending.id)) throw new Error('locker outgoing was no longer pending');
    if (pending.kind === 'draw') {
      const balanceMicro = store.debitLocker(pending.username, pending.amount_micro);
      if (balanceMicro === null) throw new Error('locker balance could not cover a reserved draw');
      return { status: 'draw', username: pending.username, amountMicro: pending.amount_micro, balanceMicro };
    }
    store.faucetAdd(-pending.amount_micro, `drip:@${pending.username}`);
    store.markDripTaken(pending.username);
    return { status: 'drip', username: pending.username, amountMicro: pending.amount_micro, poolMicro: store.faucetBalance() };
  });
}
