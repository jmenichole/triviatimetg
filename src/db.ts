// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { Settings } from './config';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS players (
  username TEXT PRIMARY KEY,
  user_id INTEGER,
  balance_micro INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('entry','sponsor')),
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  topic TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS funder_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  topic TEXT NOT NULL,
  round_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS payout_confirms (
  dedupe_key TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pool_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount_micro INTEGER NOT NULL,
  reason TEXT NOT NULL,
  round_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dad_pool_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount_micro INTEGER NOT NULL,
  reason TEXT NOT NULL,
  round_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('paid','big','dad')),
  status TEXT NOT NULL,
  entry_price_micro INTEGER NOT NULL DEFAULT 0,
  cut_bps INTEGER NOT NULL DEFAULT 0,
  gross_micro INTEGER NOT NULL DEFAULT 0,
  pot_micro INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS round_players (
  round_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  user_id INTEGER,
  charged_micro INTEGER NOT NULL DEFAULT 0,
  score INTEGER,
  total_ms INTEGER,
  PRIMARY KEY (round_id, username)
);
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  place INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('prize','refund')),
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE TABLE IF NOT EXISTS locker_accounts (
  username TEXT PRIMARY KEY,
  balance_micro INTEGER NOT NULL DEFAULT 0,
  drip_locked INTEGER NOT NULL DEFAULT 0,
  refilled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS locker_outgoing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('draw','drip')),
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER
);
CREATE TABLE IF NOT EXISTS locker_events (
  dedupe_key TEXT PRIMARY KEY,
  sender TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('credit','donation')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS faucet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount_micro INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

/** paid = entry round, big = sponsored trivia freeroll, dad = Degens Against Decency with a sponsored prize. */
export type RoundKind = 'paid' | 'big' | 'dad';

/** Which sponsor pool a tagged tip feeds. */
export type SponsorPool = 'big' | 'dad';

/** Sponsor pools, plus personal-locker and faucet intents remembered from a player's own /tip. */
export type PendingPool = SponsorPool | 'locker' | 'faucet';

export interface LockerAccount {
  username: string;
  balance_micro: number;
  drip_locked: number;
  refilled: number;
}

export interface LockerOutgoing {
  id: number;
  username: string;
  amount_micro: number;
  kind: 'draw' | 'drip';
  status: string;
}

export interface RoundRow {
  id: number;
  kind: RoundKind;
  status: string;
  entry_price_micro: number;
  cut_bps: number;
  gross_micro: number;
  pot_micro: number;
  created_at: number;
  ended_at: number | null;
}

export interface PayoutRow {
  id: number;
  round_id: number;
  username: string;
  amount_micro: number;
  place: number | null;
  kind: 'prize' | 'refund';
  status: string;
}

/** Older databases only allow paid/big rounds. Rebuild the table once so dad rounds fit, keeping every row. */
function migrateRoundKinds(db: Database.Database): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='rounds'").get() as { sql: string } | undefined;
  if (!row || row.sql.includes("'dad'")) return;
  db.transaction(() => {
    db.exec(`CREATE TABLE rounds_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('paid','big','dad')),
      status TEXT NOT NULL,
      entry_price_micro INTEGER NOT NULL DEFAULT 0,
      cut_bps INTEGER NOT NULL DEFAULT 0,
      gross_micro INTEGER NOT NULL DEFAULT 0,
      pot_micro INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      ended_at INTEGER
    )`);
    db.exec('INSERT INTO rounds_v2 SELECT id,kind,status,entry_price_micro,cut_bps,gross_micro,pot_micro,created_at,ended_at FROM rounds');
    db.exec('DROP TABLE rounds');
    db.exec('ALTER TABLE rounds_v2 RENAME TO rounds');
  })();
}

export class Store {
  constructor(readonly db: Database.Database) {}

  static open(file: string): Store {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec(SCHEMA);
    const tagCols = db.prepare('PRAGMA table_info(pending_tags)').all() as { name: string }[];
    if (!tagCols.some((c) => c.name === 'topic')) db.exec('ALTER TABLE pending_tags ADD COLUMN topic TEXT');
    if (!tagCols.some((c) => c.name === 'pool')) db.exec("ALTER TABLE pending_tags ADD COLUMN pool TEXT NOT NULL DEFAULT 'big'");
    migrateRoundKinds(db);
    return new Store(db);
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // settings
  getSetting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  settings(defaults: Settings): Settings {
    const n = (k: string, d: number) => {
      const v = this.getSetting(k);
      return v === undefined ? d : Number(v);
    };
    const splits = this.getSetting('bigSplitsBps');
    return {
      ...defaults,
      entryPriceMicro: n('entryPriceMicro', defaults.entryPriceMicro),
      minPotMicro: n('minPotMicro', defaults.minPotMicro),
      cutBps: n('cutBps', defaults.cutBps),
      bigMinMicro: n('bigMinMicro', defaults.bigMinMicro),
      bigCountdownMs: n('bigCountdownMs', defaults.bigCountdownMs),
      bigSplitsBps: splits ? (JSON.parse(splits) as number[]) : defaults.bigSplitsBps,
      paidTopic: this.getSetting('paidTopic') ?? defaults.paidTopic,
    };
  }

  // players
  touchPlayer(username: string, userId?: number): void {
    this.db
      .prepare(
        `INSERT INTO players(username,user_id,balance_micro,updated_at) VALUES(?,?,0,?)
         ON CONFLICT(username) DO UPDATE SET user_id=COALESCE(excluded.user_id, players.user_id), updated_at=excluded.updated_at`,
      )
      .run(username.toLowerCase(), userId ?? null, Date.now());
  }
  addBalance(username: string, micro: number): number {
    this.touchPlayer(username);
    this.db.prepare('UPDATE players SET balance_micro = balance_micro + ?, updated_at=? WHERE username=?').run(micro, Date.now(), username.toLowerCase());
    return this.balance(username);
  }
  balance(username: string): number {
    const r = this.db.prepare('SELECT balance_micro FROM players WHERE username=?').get(username.toLowerCase()) as { balance_micro: number } | undefined;
    return r?.balance_micro ?? 0;
  }
  entrants(priceMicro: number): Array<{ username: string; user_id: number | null; balance_micro: number }> {
    return this.db
      .prepare('SELECT username,user_id,balance_micro FROM players WHERE balance_micro >= ? AND ? > 0 ORDER BY username')
      .all(priceMicro, priceMicro) as Array<{ username: string; user_id: number | null; balance_micro: number }>;
  }
  playersWithBalance(): Array<{ username: string; balance_micro: number }> {
    return this.db.prepare('SELECT username,balance_micro FROM players WHERE balance_micro > 0 ORDER BY username').all() as Array<{
      username: string;
      balance_micro: number;
    }>;
  }

  // tips
  recordTip(t: { dedupeKey: string; sender: string; amountMicro: number; kind: 'entry' | 'sponsor'; source: string }): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO tips(dedupe_key,sender,amount_micro,kind,source,created_at) VALUES(?,?,?,?,?,?)')
      .run(t.dedupeKey, t.sender, t.amountMicro, t.kind, t.source, Date.now());
    return r.changes === 1;
  }
  addPendingTag(sender: string, amountMicro: number, now = Date.now(), topic: string | null = null, pool: PendingPool = 'big'): void {
    this.db
      .prepare('INSERT INTO pending_tags(sender,amount_micro,topic,pool,created_at) VALUES(?,?,?,?,?)')
      .run(sender.toLowerCase(), amountMicro, topic, pool, now);
  }
  /** Consume the oldest matching sponsor intent (#biggame or the DA&D tag) from this sender within the window. */
  takePendingTag(sender: string, amountMicro: number, windowMs: number, now = Date.now()): { found: boolean; topic: string | null; pool: SponsorPool } {
    this.db.prepare('DELETE FROM pending_tags WHERE created_at < ?').run(now - windowMs);
    const r = this.db
      .prepare(`SELECT id, topic, pool FROM pending_tags WHERE sender=? AND amount_micro=? AND pool IN ('big','dad') ORDER BY created_at LIMIT 1`)
      .get(sender.toLowerCase(), amountMicro) as { id: number; topic: string | null; pool: string } | undefined;
    if (!r) return { found: false, topic: null, pool: 'big' };
    this.db.prepare('DELETE FROM pending_tags WHERE id=?').run(r.id);
    return { found: true, topic: r.topic, pool: r.pool === 'dad' ? 'dad' : 'big' };
  }
  /** True when an untagged confirmation should still follow the Open Tab or DA&D path. Does not consume the tag. */
  hasPendingSponsor(sender: string, amountMicro: number, windowMs: number, now = Date.now()): boolean {
    const r = this.db
      .prepare(`SELECT id FROM pending_tags WHERE sender=? AND amount_micro=? AND pool IN ('big','dad') AND created_at >= ? LIMIT 1`)
      .get(sender.toLowerCase(), amountMicro, now - windowMs) as { id: number } | undefined;
    return !!r;
  }
  /** Consume a remembered #locker or #faucet intent. Sponsor tags are left for the trivia ledger. */
  takeLockerIntent(sender: string, amountMicro: number, windowMs: number, now = Date.now()): { found: boolean; pool: 'locker' | 'faucet' } {
    this.db.prepare('DELETE FROM pending_tags WHERE created_at < ?').run(now - windowMs);
    const r = this.db
      .prepare(`SELECT id, pool FROM pending_tags WHERE sender=? AND amount_micro=? AND pool IN ('locker','faucet') ORDER BY created_at LIMIT 1`)
      .get(sender.toLowerCase(), amountMicro) as { id: number; pool: string } | undefined;
    if (!r) return { found: false, pool: 'locker' };
    this.db.prepare('DELETE FROM pending_tags WHERE id=?').run(r.id);
    return { found: true, pool: r.pool === 'faucet' ? 'faucet' : 'locker' };
  }

  // sponsor pool
  poolBalance(): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(amount_micro),0) AS s FROM pool_ledger').get() as { s: number };
    return r.s;
  }
  poolAdd(amountMicro: number, reason: string, roundId: number | null = null): void {
    this.db.prepare('INSERT INTO pool_ledger(amount_micro,reason,round_id,created_at) VALUES(?,?,?,?)').run(amountMicro, reason, roundId, Date.now());
  }
  poolNetForRound(roundId: number): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(amount_micro),0) AS s FROM pool_ledger WHERE round_id=?').get(roundId) as { s: number };
    return r.s;
  }

  // Degens Against Decency sponsor pool: separate from the Big Game pool, funded only by tagged sponsor tips
  dadPoolBalance(): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(amount_micro),0) AS s FROM dad_pool_ledger').get() as { s: number };
    return r.s;
  }
  dadPoolAdd(amountMicro: number, reason: string, roundId: number | null = null): void {
    this.db.prepare('INSERT INTO dad_pool_ledger(amount_micro,reason,round_id,created_at) VALUES(?,?,?,?)').run(amountMicro, reason, roundId, Date.now());
  }
  dadPoolNetForRound(roundId: number): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(amount_micro),0) AS s FROM dad_pool_ledger WHERE round_id=?').get(roundId) as { s: number };
    return r.s;
  }

  // topics named by Big Game funders and not yet used by a round
  addFunderTopic(sender: string, topic: string): void {
    this.db.prepare('INSERT INTO funder_topics(sender,topic,created_at) VALUES(?,?,?)').run(sender.toLowerCase(), topic.toLowerCase(), Date.now());
  }
  openFunderTopics(): Array<{ id: number; sender: string; topic: string }> {
    return this.db.prepare('SELECT id, sender, topic FROM funder_topics WHERE round_id IS NULL ORDER BY id').all() as Array<{
      id: number;
      sender: string;
      topic: string;
    }>;
  }
  claimFunderTopics(roundId: number): string[] {
    const topics = this.openFunderTopics().map((t) => t.topic);
    if (topics.length) this.db.prepare('UPDATE funder_topics SET round_id=? WHERE round_id IS NULL').run(roundId);
    return topics;
  }
  releaseFunderTopics(roundId: number): void {
    this.db.prepare('UPDATE funder_topics SET round_id=NULL WHERE round_id=?').run(roundId);
  }

  // rounds
  createRound(r: { kind: RoundKind; status: string; entryPriceMicro?: number; cutBps?: number; grossMicro?: number; potMicro?: number }): number {
    const res = this.db
      .prepare('INSERT INTO rounds(kind,status,entry_price_micro,cut_bps,gross_micro,pot_micro,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(r.kind, r.status, r.entryPriceMicro ?? 0, r.cutBps ?? 0, r.grossMicro ?? 0, r.potMicro ?? 0, Date.now());
    return Number(res.lastInsertRowid);
  }
  setRoundStatus(id: number, status: string, ended = false): void {
    this.db.prepare('UPDATE rounds SET status=?, ended_at=CASE WHEN ? THEN ? ELSE ended_at END WHERE id=?').run(status, ended ? 1 : 0, Date.now(), id);
  }
  setRoundPot(id: number, grossMicro: number, potMicro: number): void {
    this.db.prepare('UPDATE rounds SET gross_micro=?, pot_micro=? WHERE id=?').run(grossMicro, potMicro, id);
  }
  round(id: number): RoundRow | undefined {
    return this.db.prepare('SELECT * FROM rounds WHERE id=?').get(id) as RoundRow | undefined;
  }
  roundsWithStatus(statuses: string[]): RoundRow[] {
    const q = statuses.map(() => '?').join(',');
    return this.db.prepare(`SELECT * FROM rounds WHERE status IN (${q})`).all(...statuses) as RoundRow[];
  }
  addRoundPlayer(roundId: number, username: string, userId: number | null, chargedMicro: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO round_players(round_id,username,user_id,charged_micro) VALUES(?,?,?,?)')
      .run(roundId, username.toLowerCase(), userId, chargedMicro);
  }
  roundPlayers(roundId: number): Array<{ username: string; user_id: number | null; charged_micro: number }> {
    return this.db.prepare('SELECT username,user_id,charged_micro FROM round_players WHERE round_id=? ORDER BY username').all(roundId) as Array<{
      username: string;
      user_id: number | null;
      charged_micro: number;
    }>;
  }
  setResult(roundId: number, username: string, score: number, totalMs: number): void {
    this.db.prepare('UPDATE round_players SET score=?, total_ms=? WHERE round_id=? AND username=?').run(score, totalMs, roundId, username);
  }

  // payouts
  addPayout(roundId: number, username: string, amountMicro: number, place: number | null, kind: 'prize' | 'refund'): void {
    this.db
      .prepare('INSERT INTO payouts(round_id,username,amount_micro,place,kind,created_at) VALUES(?,?,?,?,?,?)')
      .run(roundId, username, amountMicro, place, kind, Date.now());
  }
  payouts(roundId: number): PayoutRow[] {
    return this.db.prepare('SELECT * FROM payouts WHERE round_id=? ORDER BY id').all(roundId) as PayoutRow[];
  }
  markPaid(roundId: number): number {
    return this.db.prepare("UPDATE payouts SET status='paid', paid_at=? WHERE round_id=? AND status='pending'").run(Date.now(), roundId).changes;
  }
  markPayoutPaid(id: number): boolean {
    return this.db.prepare("UPDATE payouts SET status='paid', paid_at=? WHERE id=? AND status='pending'").run(Date.now(), id).changes === 1;
  }
  pendingPayouts(): PayoutRow[] {
    return this.db.prepare("SELECT * FROM payouts WHERE status='pending' ORDER BY round_id, id").all() as PayoutRow[];
  }
  /** True the first time this vault-payout confirmation is seen. */
  recordPayoutConfirm(dedupeKey: string): boolean {
    const r = this.db.prepare('INSERT OR IGNORE INTO payout_confirms(dedupe_key,created_at) VALUES(?,?)').run(dedupeKey, Date.now());
    return r.changes === 1;
  }
  payoutConfirmSeen(dedupeKey: string): boolean {
    const r = this.db.prepare('SELECT 1 AS n FROM payout_confirms WHERE dedupe_key=?').get(dedupeKey) as { n: number } | undefined;
    return !!r;
  }

  // personal locker and faucet. Trivia balances and sponsor pools are never written here.
  recordLockerEvent(t: { dedupeKey: string; sender: string; amountMicro: number; kind: 'credit' | 'donation' }): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO locker_events(dedupe_key,sender,amount_micro,kind,created_at) VALUES(?,?,?,?,?)')
      .run(t.dedupeKey, t.sender.toLowerCase(), t.amountMicro, t.kind, Date.now());
    return r.changes === 1;
  }
  lockerAccount(username: string): LockerAccount | undefined {
    return this.db.prepare('SELECT username, balance_micro, drip_locked, refilled FROM locker_accounts WHERE username=?').get(username.toLowerCase()) as
      | LockerAccount
      | undefined;
  }
  /** Add this player's own coins. A drip lock notes the refill when the balance was zero. */
  creditLocker(username: string, micro: number): number {
    const name = username.toLowerCase();
    this.db
      .prepare(
        `INSERT INTO locker_accounts(username, balance_micro, drip_locked, refilled, updated_at) VALUES(?,?,0,0,?)
         ON CONFLICT(username) DO UPDATE SET
           refilled = CASE WHEN locker_accounts.drip_locked = 1 AND locker_accounts.balance_micro = 0 THEN 1 ELSE locker_accounts.refilled END,
           balance_micro = locker_accounts.balance_micro + excluded.balance_micro,
           updated_at = excluded.updated_at`,
      )
      .run(name, micro, Date.now());
    return this.lockerAccount(name)!.balance_micro;
  }
  /**
   * Subtract a confirmed draw. When the balance lands on zero after a refill, the faucet drip may be claimed again.
   * Returns the new balance, or null when the account cannot cover the amount.
   */
  debitLocker(username: string, micro: number): number | null {
    const name = username.toLowerCase();
    const res = this.db
      .prepare(
        `UPDATE locker_accounts SET
           drip_locked = CASE WHEN balance_micro = ? AND refilled = 1 THEN 0 ELSE drip_locked END,
           refilled = CASE WHEN balance_micro = ? AND refilled = 1 THEN 0 ELSE refilled END,
           balance_micro = balance_micro - ?,
           updated_at = ?
         WHERE username = ? AND balance_micro >= ?`,
      )
      .run(micro, micro, micro, Date.now(), name, micro);
    if (res.changes !== 1) return null;
    return this.lockerAccount(name)!.balance_micro;
  }
  /** A confirmed drip was paid. The locker balance is not changed. */
  markDripTaken(username: string): void {
    this.db.prepare('UPDATE locker_accounts SET drip_locked=1, refilled=0, updated_at=? WHERE username=?').run(Date.now(), username.toLowerCase());
  }
  pendingOutgoing(username: string): LockerOutgoing | undefined {
    return this.db
      .prepare(`SELECT id, username, amount_micro, kind, status FROM locker_outgoing WHERE username=? AND status='pending' ORDER BY id LIMIT 1`)
      .get(username.toLowerCase()) as LockerOutgoing | undefined;
  }
  pendingOutgoingAmount(username: string, amountMicro: number): LockerOutgoing | undefined {
    return this.db
      .prepare(
        `SELECT id, username, amount_micro, kind, status FROM locker_outgoing WHERE username=? AND status='pending' AND amount_micro=? ORDER BY id LIMIT 1`,
      )
      .get(username.toLowerCase(), amountMicro) as LockerOutgoing | undefined;
  }
  insertOutgoing(username: string, amountMicro: number, kind: 'draw' | 'drip'): void {
    this.db
      .prepare('INSERT INTO locker_outgoing(username, amount_micro, kind, created_at) VALUES(?,?,?,?)')
      .run(username.toLowerCase(), amountMicro, kind, Date.now());
  }
  markOutgoingConfirmed(id: number): boolean {
    return this.db.prepare(`UPDATE locker_outgoing SET status='confirmed', confirmed_at=? WHERE id=? AND status='pending'`).run(Date.now(), id).changes === 1;
  }
  reservedDraw(username: string): number {
    const r = this.db
      .prepare(`SELECT COALESCE(SUM(amount_micro),0) AS s FROM locker_outgoing WHERE username=? AND status='pending' AND kind='draw'`)
      .get(username.toLowerCase()) as { s: number };
    return r.s;
  }
  reservedDrips(): number {
    const r = this.db.prepare(`SELECT COALESCE(SUM(amount_micro),0) AS s FROM locker_outgoing WHERE status='pending' AND kind='drip'`).get() as { s: number };
    return r.s;
  }
  faucetAdd(amountMicro: number, reason: string): void {
    this.db.prepare('INSERT INTO faucet_ledger(amount_micro, reason, created_at) VALUES(?,?,?)').run(amountMicro, reason, Date.now());
  }
  faucetBalance(): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(amount_micro),0) AS s FROM faucet_ledger').get() as { s: number };
    return r.s;
  }
}
