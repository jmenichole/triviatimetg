// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Data access on the platform (sdk db + kv). tests/memStore.mjs implements the same methods in memory.
// Every write that two runs could race on is a single conditional statement.

import { db, kv } from 'sdk';
import { and, eq, inArray, sql } from 'sdk/db';
import { answers, games, payouts, players, tips, users } from '../schema.js';

function rowsOf(r) {
  if (Array.isArray(r)) return r;
  return r?.rows ?? [];
}
function affected(r) {
  if (Array.isArray(r)) return r.length;
  return r?.rowsAffected ?? (r?.rows?.length ?? 0);
}

export const store = {
  // ---- settings and the game group (kv: tiny, keyed, must persist)
  async getSettings() {
    return (await kv.get('settings')) ?? {};
  },
  async saveSettings(patch) {
    const cur = (await kv.get('settings', { consistent: true })) ?? {};
    const next = { ...cur, ...patch };
    await kv.set('settings', next);
    return next;
  },
  async getGroup() {
    return await kv.get('group');
  },
  async setGroup(chatId) {
    await kv.set('group', chatId);
  },
  /** The pinned welcome post: { chatId, messageId }, or null. */
  async getWelcome() {
    return await kv.get('welcome');
  },
  async setWelcome(ref) {
    await kv.set('welcome', ref);
  },
  /** The last finished game, so the Mini App can show its results for a few minutes: { gameId, at }. */
  async getLastFinished() {
    return await kv.get('last_finished');
  },
  async setLastFinished(ref) {
    await kv.set('last_finished', ref);
  },

  // ---- questions a group already got, per topic (kv), so rounds do not repeat until a topic runs out
  async getSeenQuestions(chatId, topic) {
    return (await kv.get(`seen:${chatId}:${topic}`, { consistent: true })) ?? [];
  },
  async setSeenQuestions(chatId, topic, ids) {
    await kv.set(`seen:${chatId}:${topic}`, ids);
  },

  // ---- helper cooldowns (kv with ttl: survives restarts, expires on its own)
  async cooldownActive(key) {
    return (await kv.get(key)) !== null;
  },
  /** Atomic: true only for the caller that started the cooldown. */
  async claimCooldown(key, seconds) {
    return await kv.add(key, 1, { ttl: seconds });
  },

  // ---- prize pot (kv counter, micro-USDC): tips to the vault add to it, a round's payout takes from it
  async getPot({ consistent = false } = {}) {
    return Number((await kv.get('pot_micro', consistent ? { consistent: true } : undefined)) ?? 0);
  },
  async addPot(deltaMicro) {
    return Number(await kv.incr('pot_micro', Math.round(deltaMicro)));
  },

  // ---- feedback (kv: a record per message, a per-user hourly counter, a "type it now" flag)
  async saveFeedback(entry) {
    await kv.set(`feedback:${entry.at}:${entry.userId}`, entry);
  },
  /** Count one feedback attempt for this user in the current hour window. Returns the count so far. */
  async countFeedback(userId, windowSeconds) {
    return Number(await kv.incr(`fb:n:${userId}`, 1, { ttl: windowSeconds }));
  },
  async setFeedbackWait(userId, seconds) {
    await kv.set(`fb:wait:${userId}`, 1, { ttl: seconds });
  },
  /** Atomic: true once if this user was asked to type their feedback. */
  async takeFeedbackWait(userId) {
    return await kv.delete(`fb:wait:${userId}`);
  },

  // ---- users (the balance_micro column is left over from paid entries; nothing reads it now)
  async upsertUser({ id, username, name }) {
    const now = Date.now();
    await db.insert(users).values({ id, username, name, balanceMicro: 0, updatedAt: now })
      .onConflictDoUpdate({ target: users.id, set: { username, name, updatedAt: now } }).run();
  },
  async getUser(id) {
    return await db.select().from(users).where(eq(users.id, id)).get();
  },
  async getUserByUsername(username) {
    return await db.select().from(users).where(eq(users.username, String(username).replace(/^@/, '').toLowerCase())).get();
  },

  // ---- tip dedupe
  async recordTip(dedupeKey, { kind, amountMicro, from }) {
    const r = await db.run(sql`INSERT OR IGNORE INTO tips (dedupe_key, kind, amount_micro, from_id, created_at)
      VALUES (${dedupeKey}, ${kind}, ${amountMicro}, ${from ?? null}, ${Date.now()})`);
    return affected(r) > 0;
  },

  // ---- games
  async createGame(fields) {
    const now = Date.now();
    const r = await db.insert(games).values({ currentQ: -1, phase: '', ...fields, createdAt: now, updatedAt: now }).returning().run();
    return rowsOf(r)[0];
  },
  async getGame(id) {
    return await db.select().from(games).where(eq(games.id, Number(id))).get();
  },
  /** Update a game only if every `expect` field still holds. Returns true when it changed. */
  async updateGame(id, patch, expect = {}) {
    const conds = [eq(games.id, Number(id))];
    for (const [k, v] of Object.entries(expect)) conds.push(eq(games[k], v));
    const r = await db.update(games).set({ ...patch, updatedAt: Date.now() }).where(and(...conds)).returning().run();
    return affected(r) > 0;
  },
  async findGames({ status }) {
    return await db.select().from(games).where(inArray(games.status, status)).all();
  },

  // ---- players
  async addPlayer(gameId, { userId, username, name, joinedAt }) {
    const r = await db.run(sql`INSERT OR IGNORE INTO players (game_id, user_id, username, name, joined_at, alive)
      VALUES (${gameId}, ${userId}, ${username}, ${name}, ${joinedAt}, 1)`);
    return affected(r) > 0;
  },
  async listPlayers(gameId) {
    return await db.select().from(players).where(eq(players.gameId, Number(gameId))).all();
  },
  async getPlayer(gameId, userId) {
    return await db.select().from(players).where(and(eq(players.gameId, Number(gameId)), eq(players.userId, Number(userId)))).get();
  },
  async eliminate(gameId, userIds, atQ) {
    if (!userIds.length) return;
    await db.update(players).set({ alive: false, outAtQ: atQ })
      .where(and(eq(players.gameId, Number(gameId)), inArray(players.userId, userIds.map(Number)))).run();
  },

  // ---- answers (the unique index makes the first tap the only tap)
  async addAnswer({ gameId, userId, qIndex, option, correct, ms }) {
    const r = await db.run(sql`INSERT OR IGNORE INTO answers (game_id, user_id, q_index, option, correct, ms)
      VALUES (${gameId}, ${userId}, ${qIndex}, ${option}, ${correct ? 1 : 0}, ${Math.round(ms)})`);
    return affected(r) > 0;
  },
  async hasAnswer(gameId, userId, qIndex) {
    const row = await db.select().from(answers)
      .where(and(eq(answers.gameId, Number(gameId)), eq(answers.userId, Number(userId)), eq(answers.qIndex, qIndex))).get();
    return !!row;
  },
  async listAnswers(gameId) {
    return await db.select().from(answers).where(eq(answers.gameId, Number(gameId))).all();
  },

  // ---- payouts
  async addPayouts(list) {
    if (!list.length) return [];
    const now = Date.now();
    const r = await db.insert(payouts).values(list.map((p) => ({ ...p, status: 'pending', createdAt: now }))).returning().run();
    return rowsOf(r);
  },
  async listPayouts({ gameId, status } = {}) {
    const conds = [];
    if (gameId !== undefined) conds.push(eq(payouts.gameId, Number(gameId)));
    if (status) conds.push(eq(payouts.status, status));
    const q = db.select().from(payouts);
    return await (conds.length ? q.where(and(...conds)) : q).all();
  },
  /** pending -> paid. Returns the payout, or null when it was not pending. */
  async markPayoutPaid(id) {
    const r = await db.update(payouts).set({ status: 'paid', paidAt: Date.now() })
      .where(and(eq(payouts.id, Number(id)), eq(payouts.status, 'pending'))).returning().run();
    return rowsOf(r)[0] ?? null;
  },
};
