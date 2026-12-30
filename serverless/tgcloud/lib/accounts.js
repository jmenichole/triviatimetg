// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// One seat per Telegram account, and no seat for accounts that look brand new.

/**
 * Telegram does not expose account age. User ids are assigned roughly in increasing order, so an id
 * above the cutoff is treated as too new. Cutoff 0 (or falsy) disables the check.
 */
export function isTooNewAccount(userId, cutoff) {
  if (!cutoff || cutoff <= 0) return false;
  return Number(userId) > Number(cutoff);
}

/**
 * Seat check for a lobby. Pure: the caller passes what it knows.
 * Returns 'ok' | 'bot' | 'no_username' | 'too_new' | 'already' | 'full' | 'closed'.
 */
export function seatCheck({ user, cutoff, alreadyIn, playerCount, maxPlayers, open }) {
  if (!open) return 'closed';
  if (!user || user.is_bot) return 'bot';
  if (!user.username) return 'no_username';
  if (alreadyIn) return 'already';
  if (isTooNewAccount(user.id, cutoff)) return 'too_new';
  if (maxPlayers && playerCount >= maxPlayers) return 'full';
  return 'ok';
}
