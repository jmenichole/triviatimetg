// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import { parseAmount, percentToBps } from './money';
import { parseIdList } from './groupSetup';
import { parseSplits } from './pot';

export interface Settings {
  entryPriceMicro: number;
  minPotMicro: number;
  cutBps: number;
  autoStart: boolean;
  questionsPerRound: number;
  questionMs: number;
  payoutDecimals: number;
  bigMinMicro: number;
  bigCountdownMs: number;
  bigSplitsBps: number[];
  /** `general` for the whole bank, or one category key for buy-in rounds. */
  paidTopic: string;
}

export interface Config {
  botToken: string;
  /** Optional override. When null the bot adopts the first group it is added to. */
  groupChatId: number | null;
  /** Optional extra admins, on top of the game group's Telegram admins. */
  adminIds: Set<number>;
  vaultUsername: string;
  /** Telegram username that owns the bot; only a group where they are admin can be adopted. Defaults to jmenichole. */
  ownerUsername: string;
  cctipUsername: string;
  token: string;
  /** Sponsor tag shown to players for the Open Tab pool (BIG_GAME_TAG, default #opentab). */
  bigGameTag: string;
  /** Every tag that funds the Open Tab pool: the shown tag first, then #opentab and the old #biggame. */
  bigGameTags: string[];
  /** Sponsor tips with this tag fund the Degens Against Decency prize pool (default #dad). */
  dadTag: string;
  /** Tip tag that credits the sender's personal locker (default #locker). Untagged tips stay trivia entries. */
  lockerTag: string;
  /** Tip tag that donates to the shared faucet (default #faucet). A locker tip without it stays that player's. */
  faucetTag: string;
  /** One rinsed-locker drip. The faucet pool must cover it. */
  faucetDripMicro: number;
  /** Degens Against Decency deck file. */
  dadDeckPath: string;
  /** Degens Against Decency timers. */
  dadLobbyMs: number;
  dadSubmitMs: number;
  dadJudgeMs: number;
  dbPath: string;
  questionsPath: string;
  /** HTTPS base URL of this service (the Mini App). Null: rounds are answered in the chat as before. */
  publicUrl: string | null;
  /** HTTP port for the Mini App, API and health check. */
  port: number;
  /** Short name of the Mini App created with BotFather /newapp. Null: use the Main Mini App link. */
  miniAppShortName: string | null;
  /** Mini App rounds: wait before question 1 so players can open the app. */
  miniAppLeadMs: number;
  defaults: Settings;
}

/** Validates PUBLIC_URL: must be https (Telegram requires it). Returns the URL without a trailing slash. */
export function parsePublicUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`PUBLIC_URL must be an https URL, got "${v}"`);
  }
  if (u.protocol !== 'https:') throw new Error('PUBLIC_URL must start with https:// (Telegram Mini Apps require HTTPS)');
  return u.toString().replace(/\/+$/, '');
}

export const DEFAULT_ENTRY_PRICE = '0.25';
export const DEFAULT_MIN_POT = '1.00';
export const DEFAULT_BIG_MIN = '50';

function amount(env: NodeJS.ProcessEnv, key: string, fallback: string): number {
  const raw = env[key]?.trim() || fallback;
  const v = parseAmount(raw);
  if (v === null) throw new Error(`${key} must be a decimal amount, got "${raw}"`);
  return v;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  const v = raw ? Number(raw) : fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${key} must be an integer ${min}-${max}`);
  return v;
}

function miniAppName(raw: string | undefined): string | null {
  const v = raw?.trim().replace(/^\//, '');
  if (!v) return null;
  if (!/^[A-Za-z0-9_]{3,30}$/.test(v)) throw new Error('MINIAPP_SHORT_NAME must be the 3-30 character short name from BotFather /newapp');
  return v;
}

/** Open Tab sponsor tags: #opentab is shown; #biggame still counts so older tips keep working. */
export const OPEN_TAB_TAGS = ['#opentab', '#biggame'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env, opts: { requireToken?: boolean } = {}): Config {
  const requireToken = opts.requireToken ?? true;
  const botToken = env.BOT_TOKEN?.trim() ?? '';
  if (requireToken && !botToken) throw new Error('BOT_TOKEN is required (see .env.example)');

  const cut = percentToBps(env.HOUSE_CUT_PERCENT?.trim() || '0');
  if (cut === null || cut > 5000) throw new Error('HOUSE_CUT_PERCENT must be 0-50');
  const splits = parseSplits(env.BIG_GAME_SPLITS?.trim() || '100');
  if (!splits) throw new Error('BIG_GAME_SPLITS must be 1-3 descending percents totalling 100, e.g. 60,30,10');

  const group = env.GROUP_CHAT_ID?.trim();
  const groupId = group ? Number(group) : null;
  if (groupId !== null && (!Number.isInteger(groupId) || groupId === 0)) throw new Error('GROUP_CHAT_ID must be a numeric chat ID, or left empty');
  const shownTag = env.BIG_GAME_TAG?.trim() || OPEN_TAB_TAGS[0];
  return {
    botToken,
    groupChatId: groupId,
    adminIds: parseIdList(env.ADMIN_IDS),
    vaultUsername: (env.VAULT_USERNAME ?? '').trim().replace(/^@/, '').toLowerCase(),
    ownerUsername: (env.OWNER_USERNAME?.trim() || 'jmenichole').trim().replace(/^@/, '').toLowerCase(),
    cctipUsername: (env.CCTIP_BOT_USERNAME?.trim() || 'cctip_bot').replace(/^@/, '').toLowerCase(),
    token: (env.TOKEN_SYMBOL?.trim() || 'USDC').toUpperCase(),
    bigGameTag: shownTag,
    bigGameTags: [...new Set([shownTag, ...OPEN_TAB_TAGS].map((t) => t.toLowerCase()))],
    dadTag: env.DAD_TAG?.trim() || '#dad',
    lockerTag: env.LOCKER_TAG?.trim() || '#locker',
    faucetTag: env.FAUCET_TAG?.trim() || '#faucet',
    faucetDripMicro: amount(env, 'FAUCET_DRIP', '0.10'),
    dadDeckPath: env.DAD_DECK_PATH?.trim() || './data/dad-deck.json',
    dadLobbyMs: int(env, 'DAD_LOBBY_SECONDS', 60, 10, 600) * 1000,
    dadSubmitMs: int(env, 'DAD_SUBMIT_SECONDS', 60, 15, 300) * 1000,
    dadJudgeMs: int(env, 'DAD_JUDGE_SECONDS', 60, 15, 300) * 1000,
    dbPath: env.DB_PATH?.trim() || './data/trivia.db',
    questionsPath: env.QUESTIONS_PATH?.trim() || './data/questions.json',
    publicUrl: parsePublicUrl(env.PUBLIC_URL),
    port: int(env, 'PORT', 8080, 1, 65535),
    miniAppShortName: miniAppName(env.MINIAPP_SHORT_NAME),
    miniAppLeadMs: int(env, 'MINIAPP_LEAD_SECONDS', 20, 0, 120) * 1000,
    defaults: {
      entryPriceMicro: amount(env, 'ENTRY_PRICE', DEFAULT_ENTRY_PRICE),
      minPotMicro: amount(env, 'MIN_POT', DEFAULT_MIN_POT),
      cutBps: cut,
      autoStart: (env.AUTO_START?.trim() || 'true').toLowerCase() !== 'false',
      questionsPerRound: int(env, 'QUESTIONS_PER_ROUND', 10, 1, 50),
      questionMs: int(env, 'QUESTION_SECONDS', 15, 5, 120) * 1000,
      payoutDecimals: int(env, 'PAYOUT_DECIMALS', 2, 0, 6),
      bigMinMicro: amount(env, 'BIG_GAME_MIN', DEFAULT_BIG_MIN),
      bigCountdownMs: int(env, 'BIG_GAME_COUNTDOWN_MINUTES', 10, 1, 120) * 60_000,
      bigSplitsBps: splits,
      paidTopic: (env.PAID_TOPIC?.trim() || 'general').toLowerCase() || 'general',
    },
  };
}
