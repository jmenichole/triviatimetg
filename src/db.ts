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
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('paid','big')),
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
`;

export interface RoundRow {
  id: number;
  kind: 'paid' | 'big';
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

export class Store {
  constructor(readonly db: Database.Database) {}

  static open(file: string): Store {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec(SCHEMA);
    const tagCols = db.prepare('PRAGMA table_info(pending_tags)').all() as { name: string }[];
    if (!tagCols.some((c) => c.name === 'topic')) db.exec('ALTER TABLE pending_tags ADD COLUMN topic TEXT');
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
  addPendingTag(sender: string, amountMicro: number, now = Date.now(), topic: string | null = null): void {
    this.db.prepare('INSERT INTO pending_tags(sender,amount_micro,topic,created_at) VALUES(?,?,?,?)').run(sender.toLowerCase(), amountMicro, topic, now);
  }
  /** Consume the oldest matching #biggame intent from this sender within the window. */
  takePendingTag(sender: string, amountMicro: number, windowMs: number, now = Date.now()): { found: boolean; topic: string | null } {
    this.db.prepare('DELETE FROM pending_tags WHERE created_at < ?').run(now - windowMs);
    const r = this.db
      .prepare('SELECT id, topic FROM pending_tags WHERE sender=? AND amount_micro=? ORDER BY created_at LIMIT 1')
      .get(sender.toLowerCase(), amountMicro) as { id: number; topic: string | null } | undefined;
    if (!r) return { found: false, topic: null };
    this.db.prepare('DELETE FROM pending_tags WHERE id=?').run(r.id);
    return { found: true, topic: r.topic };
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
  createRound(r: { kind: 'paid' | 'big'; status: string; entryPriceMicro?: number; cutBps?: number; grossMicro?: number; potMicro?: number }): number {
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
}
