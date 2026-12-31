// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Database tables. Deploying this file changes nothing; `npx tgcloud migrate` applies it.
// No foreign keys on this platform: game_id / user_id links are kept by lib/store.js.
// Money is integer micro-USDC. Times are unix milliseconds unless the name says seconds.

import { table, integer, text, boolean, json, index, uniqueIndex } from 'sdk/db';

export const users = table('users', {
  id: integer('id').primaryKey(), // Telegram user id
  username: text('username'), // lowercase, no @
  name: text('name'),
  balanceMicro: integer('balance_micro').notNull().default(0),
  updatedAt: integer('updated_at').notNull().default(0),
}, (t) => ({
  byUsername: index('idx_users_username').on(t.username),
}));

export const tips = table('tips', {
  dedupeKey: text('dedupe_key').primaryKey(),
  kind: text('kind').notNull(), // deposit | payout
  amountMicro: integer('amount_micro').notNull(),
  fromId: integer('from_id'),
  createdAt: integer('created_at').notNull(),
});

export const games = table('games', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull(), // sponsored | pot (free round for the prize pot) | test; 'paid' in old rows
  // draft | awaiting_admin | awaiting_funds | queued | lobby_pending | lobby | starting | running | finished | cancelled | failed | expired
  status: text('status').notNull(),
  chatId: integer('chat_id').notNull(),
  mode: text('mode'), // chat | miniapp, fixed when the game starts
  sponsorId: integer('sponsor_id'),
  sponsorUsername: text('sponsor_username'),
  sponsorName: text('sponsor_name'),
  amountMicro: integer('amount_micro').notNull().default(0),
  applyCut: boolean('apply_cut').notNull().default(true),
  cutMicro: integer('cut_micro').notNull().default(0),
  prizeMicro: integer('prize_micro').notNull().default(0),
  entryPriceMicro: integer('entry_price_micro'),
  winMode: text('win_mode').notNull().default('top'), // top | last
  tieRule: text('tie_rule').notNull().default('split'), // split | fastest
  maxPlayers: integer('max_players').notNull().default(0),
  questionCount: integer('question_count').notNull().default(10),
  topic: text('topic').notNull().default('general'),
  questionIds: json('question_ids'),
  currentQ: integer('current_q').notNull().default(-1),
  phase: text('phase').notNull().default(''), // lead | opening | question | reveal | done
  qOpenedMs: integer('q_opened_ms'),
  qMsgId: integer('q_msg_id'),
  playedCount: integer('played_count'),
  setupChatId: integer('setup_chat_id'),
  setupMsgId: integer('setup_msg_id'),
  lobbyMsgId: integer('lobby_msg_id'),
  lobbyEndsAt: integer('lobby_ends_at'), // unix seconds
  fundedVia: text('funded_via'),
  failReason: text('fail_reason'),
  result: json('result'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (t) => ({
  byStatus: index('idx_games_status').on(t.status),
  bySponsor: index('idx_games_sponsor').on(t.sponsorId),
}));

export const players = table('players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gameId: integer('game_id').notNull(),
  userId: integer('user_id').notNull(),
  username: text('username'),
  name: text('name'),
  joinedAt: integer('joined_at').notNull(),
  alive: boolean('alive').notNull().default(true),
  outAtQ: integer('out_at_q'),
}, (t) => ({
  oneSeat: uniqueIndex('uidx_players_game_user').on(t.gameId, t.userId),
}));

export const answers = table('answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gameId: integer('game_id').notNull(),
  userId: integer('user_id').notNull(),
  qIndex: integer('q_index').notNull(),
  option: integer('option').notNull(),
  correct: boolean('correct').notNull(),
  ms: integer('ms').notNull(),
}, (t) => ({
  firstTapCounts: uniqueIndex('uidx_answers_game_user_q').on(t.gameId, t.userId, t.qIndex),
}));

export const payouts = table('payouts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gameId: integer('game_id').notNull(),
  userId: integer('user_id'),
  username: text('username').notNull(),
  amountMicro: integer('amount_micro').notNull(),
  kind: text('kind').notNull(), // prize | refund
  status: text('status').notNull().default('pending'), // pending | paid
  createdAt: integer('created_at').notNull(),
  paidAt: integer('paid_at'),
}, (t) => ({
  byStatus: index('idx_payouts_status').on(t.status),
  byGame: index('idx_payouts_game').on(t.gameId),
}));
