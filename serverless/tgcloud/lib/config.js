// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Defaults. Admins change most of these at runtime with /set; saved values live in kv ("settings").
// No tokens or secrets here: Serverless gives the code the Bot API without a token.

import { MICRO } from './money.js';

export const DEFAULTS = Object.freeze({
  /** Cwallet/Telegram account that receives tips. Set with /set vault <username>. */
  vaultUsername: '',
  /** Extra names the vault shows up as in Cwallet's confirmations (display names). /set vaultname <name>. */
  vaultNames: [],
  /** The wallet bot whose confirmations count. */
  walletBot: 'cctip_bot',
  token: 'USDC',
  /** Only a group where this Telegram user is an admin can be adopted as the game group. */
  ownerUsername: 'jmenichole',
  /** Extra bot admins by numeric Telegram id, on top of the game group's admins. */
  adminIds: [],

  // Paid rounds (entry tips)
  entryPriceMicro: 250_000,
  minPotMicro: 5 * MICRO,
  paidQuestions: 10,
  paidTopic: 'general',
  /** House cut on paid rounds, basis points. 7% (replaces the old 10%). */
  cutBps: 700,

  // Sponsored games
  sponsorMinMicro: 10 * MICRO,
  /** Floor per winner. A split that would go under it goes to the fastest tied players instead. */
  winnerFloorMicro: 250_000,
  minPlayers: 3,
  lobbySeconds: 180,

  // Shared
  questionMs: 10_000,
  revealSeconds: 3,
  payoutDecimals: 2,
  /**
   * Too-new account heuristic: Telegram user ids are handed out roughly in order, so a very high id
   * means a very new account. Ids ABOVE this are refused a seat. 0 turns the check off.
   * Tune with /set newcutoff <id>. Default is a guess, see README.
   */
  newAccountIdCutoff: 8_000_000_000,
  /** "chat": questions posted in the group with buttons. "miniapp": played in the Mini App. */
  mode: 'chat',
  /** Short name from BotFather /newapp. Empty: use the Main Mini App link. */
  miniAppShortName: '',
  /** Confused player helper: answers lost players in the group (lib/helper.js). /set helper on|off. */
  helperOn: true,
});

export const SPONSOR_OPTIONS = Object.freeze({
  questions: [5, 8, 10, 12, 15, 20],
  maxPlayers: [10, 25, 50, 100, 250],
  winModes: ['top', 'last'],
  tieRules: ['split', 'fastest'],
});

export const QUESTION_MIN = 5;
export const QUESTION_MAX = 20;

/** Merge saved settings over defaults, dropping unknown keys. */
export function mergeSettings(saved) {
  const out = { ...DEFAULTS };
  if (saved && typeof saved === 'object') {
    for (const k of Object.keys(DEFAULTS)) if (saved[k] !== undefined && saved[k] !== null) out[k] = saved[k];
  }
  return out;
}
