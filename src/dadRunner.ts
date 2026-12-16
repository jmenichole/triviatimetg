// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Runs one Degens Against Decency game in the group: lobby, rounds, timers, group messages, and the
// sponsored prize at the end. The card rules live in DadGame; this file only drives it.
//
// Money: players never pay. Nothing touches player balances, the trivia pot, or the Big Game pool.
// The only money is the separate DA&D sponsor pool. When a game ends with a winner and that pool is
// above zero, the whole pool becomes pending prize payout(s) (exact tie splits; rounding dust stays in
// the pool) on a 'dad' round row, paid by the vault by hand like any other prize (/pending, /markpaid).
// Empty pool: bragging rights only, and no rows are written at all.

import { InlineKeyboard } from 'grammy';
import { DadDeck, Rng } from './dadDeck';
import { DAD_MIN_PLAYERS, DadGame, DadPlayer, DadResult, DadUser, DadView, JoinResult } from './dadGame';
import {
  DAD_CANCELLED,
  DAD_GHOSTED,
  DAD_JUDGE_TIMEOUT,
  DAD_NO_ANSWERS,
  dadFinalText,
  dadJudgingText,
  dadLobbyText,
  dadNotEnoughText,
  dadRoundText,
  dadWinText,
} from './dadTexts';
import { Store } from './db';
import { floorToDecimals } from './money';
import { Award } from './pot';
import { payoutBlock } from './texts';

export interface DadIO {
  say(text: string, keyboard?: InlineKeyboard): Promise<{ message_id: number }>;
  edit(messageId: number, text: string, keyboard?: InlineKeyboard): Promise<unknown>;
  /** A url button row that opens the Mini App (null when Mini App mode is off). */
  openButton(): { label: string; url: string } | null;
}

export interface DadRunnerOptions {
  io: DadIO;
  store: Store;
  deck: DadDeck;
  token: string;
  vaultUsername: string;
  dadTag: string;
  payoutDecimals: number;
  lobbyMs: number;
  submitMs: number;
  judgeMs: number;
  betweenMs?: number;
  rng?: Rng;
  /** Called once when the game is over or cancelled (the bot resumes trivia auto start). */
  onEnd: () => void;
}

export const DAD_JOIN = 'dj';
export const DAD_START = 'ds';
export const DAD_PICK = 'dp';

export type DadEndReason = 'won' | 'ghosted' | 'cancelled' | 'not_enough' | 'error';

/** Split the whole DA&D pool between the winners. Each share is floored so the /tip line is sendable. */
export function splitDadPool(poolMicro: number, winners: readonly DadPlayer[], decimals: number): { awards: Award[]; remainderMicro: number } {
  if (poolMicro <= 0 || !winners.length) return { awards: [], remainderMicro: Math.max(0, poolMicro) };
  const each = floorToDecimals(Math.floor(poolMicro / winners.length), decimals);
  if (each <= 0) return { awards: [], remainderMicro: poolMicro };
  const awards = winners.map((w) => ({ username: w.username.toLowerCase(), amountMicro: each, place: 1 }));
  return { awards, remainderMicro: poolMicro - each * winners.length };
}

export class DadRunner {
  readonly game: DadGame;
  private lobbyMsg: number | null = null;
  private roundMsg: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lobbyTick: NodeJS.Timeout | null = null;
  private lobbyEndsAt = 0;
  private deadRounds = 0;
  private ended = false;
  /** Round row id when a sponsored prize was paid out (null: bragging rights only). */
  prizeRoundId: number | null = null;

  constructor(
    gameId: number,
    private readonly o: DadRunnerOptions,
    target: number,
  ) {
    this.game = new DadGame(gameId, o.deck, { target, rng: o.rng });
  }

  get gameId(): number {
    return this.game.gameId;
  }

  isActive(): boolean {
    return !this.ended && this.game.isActive();
  }

  view(u: DadUser): DadView {
    return this.game.view(u);
  }

  private open(kb: InlineKeyboard): InlineKeyboard {
    const b = this.o.io.openButton();
    if (b) kb.row().url(b.label, b.url);
    return kb;
  }

  private lobbyKeyboard(): InlineKeyboard {
    return this.open(new InlineKeyboard().text('Join', `${DAD_JOIN}:${this.gameId}`).text('Start now', `${DAD_START}:${this.gameId}`));
  }

  private lobbyText(): string {
    return dadLobbyText({
      players: this.game.players.map((p) => p.username),
      target: this.game.target,
      secondsLeft: Math.ceil((this.lobbyEndsAt - Date.now()) / 1000),
      poolMicro: this.o.store.dadPoolBalance(),
      token: this.o.token,
      vaultUsername: this.o.vaultUsername,
      dadTag: this.o.dadTag,
    });
  }

  private refreshLobby(): void {
    if (this.lobbyMsg === null || this.game.phase !== 'lobby') return;
    this.o.io.edit(this.lobbyMsg, this.lobbyText(), this.lobbyKeyboard()).catch(() => undefined);
  }

  /** Posts the lobby and starts its countdown. */
  async openLobby(): Promise<void> {
    this.lobbyEndsAt = Date.now() + this.o.lobbyMs;
    const m = await this.o.io.say(this.lobbyText(), this.lobbyKeyboard());
    this.lobbyMsg = m.message_id;
    this.timer = setTimeout(() => void this.startGame(true), this.o.lobbyMs);
    this.lobbyTick = setInterval(() => this.refreshLobby(), 15_000);
  }

  join(u: DadUser): JoinResult {
    const r = this.game.join(u);
    if (r === 'joined') this.refreshLobby();
    return r;
  }

  /** Lobby -> first round. Returns an error for the admin, or null when it started. */
  async startGame(auto: boolean): Promise<string | null> {
    if (this.game.phase !== 'lobby' || this.ended) return 'Already running.';
    if (!this.game.canStart()) {
      if (!auto) return `Need ${DAD_MIN_PLAYERS} players. Have ${this.game.players.length}.`;
      this.clearTimers();
      if (this.lobbyMsg !== null) await this.o.io.edit(this.lobbyMsg, this.lobbyText()).catch(() => undefined);
      await this.o.io.say(dadNotEnoughText(this.game.players.length)).catch(() => undefined);
      this.end('not_enough');
      return null;
    }
    this.clearTimers();
    if (this.lobbyMsg !== null) this.o.io.edit(this.lobbyMsg, this.lobbyText()).catch(() => undefined);
    await this.nextRound();
    return null;
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.lobbyTick) clearInterval(this.lobbyTick);
    this.timer = null;
    this.lobbyTick = null;
  }

  private roundText(): string {
    return dadRoundText({
      round: this.game.round,
      judge: this.game.judge()!.username,
      prompt: this.game.prompt!.text,
      seconds: Math.round(this.o.submitMs / 1000),
      submitted: this.game.submittedCount(),
      expected: this.game.expected(),
    });
  }

  private roundKeyboard(): InlineKeyboard {
    return this.open(new InlineKeyboard());
  }

  private async nextRound(): Promise<void> {
    if (!this.isActive()) return;
    const r = this.game.startRound();
    if (!r.ok) {
      await this.finish('error');
      return;
    }
    this.game.deadlineAt = Date.now() + this.o.submitMs;
    const m = await this.o.io.say(this.roundText(), this.roundKeyboard()).catch(() => null);
    this.roundMsg = m?.message_id ?? null;
    const round = this.game.round;
    this.timer = setTimeout(() => {
      if (this.game.round === round && this.game.phase === 'submitting') void this.closeSubmissions();
    }, this.o.submitMs);
  }

  play(u: DadUser, round: number, cardId: string): DadResult {
    if (!this.isActive()) return { ok: false, code: 'closed', message: 'This game is over.' };
    const r = this.game.submit(u, round, cardId);
    if (!r.ok) return r;
    if (this.roundMsg !== null) this.o.io.edit(this.roundMsg, this.roundText(), this.roundKeyboard()).catch(() => undefined);
    if (this.game.allIn()) void this.closeSubmissions();
    return r;
  }

  private async closeSubmissions(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const n = this.game.closeSubmissions();
    if (n === 0) {
      this.deadRounds += 1;
      this.game.deadlineAt = null;
      await this.o.io.say(DAD_NO_ANSWERS).catch(() => undefined);
      if (this.deadRounds >= 2) {
        await this.o.io.say(DAD_GHOSTED).catch(() => undefined);
        this.game.finish();
      }
      await this.afterRound();
      return;
    }
    this.deadRounds = 0;
    this.game.deadlineAt = Date.now() + this.o.judgeMs;
    const round = this.game.round;
    const kb = new InlineKeyboard();
    this.game.entryTexts().forEach((_, i) => {
      kb.text(String(i + 1), `${DAD_PICK}:${this.gameId}:${round}:${i}`);
      if (i % 5 === 4) kb.row();
    });
    await this.o.io
      .say(dadJudgingText({ judge: this.game.judge()!.username, prompt: this.game.prompt!.text, entries: this.game.entryTexts(), seconds: Math.round(this.o.judgeMs / 1000) }), this.open(kb))
      .catch(() => undefined);
    this.timer = setTimeout(() => {
      if (this.game.round !== round || this.game.phase !== 'judging') return;
      this.game.judgeTimedOut();
      this.game.deadlineAt = null;
      void this.o.io
        .say(DAD_JUDGE_TIMEOUT)
        .catch(() => undefined)
        .then(() => this.afterRound());
    }, this.o.judgeMs);
  }

  pick(u: DadUser, round: number, index: number): DadResult {
    if (!this.isActive()) return { ok: false, code: 'closed', message: 'This game is over.' };
    const r = this.game.pick(u, round, index);
    if (!r.ok) return r;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.game.deadlineAt = null;
    const last = this.game.last!;
    void this.o.io
      .say(dadWinText({ text: last.winningText!, winner: last.winner!.username, scores: this.game.standings() }))
      .catch(() => undefined)
      .then(() => this.afterRound());
    return { ok: true, message: 'Picked.' };
  }

  private async afterRound(): Promise<void> {
    if (this.ended) return;
    if (this.game.phase === 'over') {
      await this.finish(this.game.hasWinner() ? 'won' : 'ghosted');
      return;
    }
    this.timer = setTimeout(() => void this.nextRound(), this.o.betweenMs ?? 4_000);
  }

  /** Game over: announce the winner and turn the DA&D pool into pending prize payouts. */
  private async finish(reason: DadEndReason): Promise<void> {
    if (this.ended) return;
    this.game.finish();
    const winners = this.game.winners();
    const points = winners.length ? (this.game.scores.get(winners[0].id) ?? 0) : 0;
    const awards = this.settlePrize(winners);
    await this.o.io.say(dadFinalText({ winners: winners.map((w) => w.username), points })).catch(() => undefined);
    if (awards.length && this.prizeRoundId !== null) {
      await this.o.io.say(payoutBlock(this.prizeRoundId, awards, this.o.token, 'prize')).catch(() => undefined);
    }
    this.end(reason);
  }

  /** The only place DA&D writes money rows, and only from the sponsor pool. */
  private settlePrize(winners: DadPlayer[]): Award[] {
    const s = this.o.store;
    return s.tx(() => {
      const pool = s.dadPoolBalance();
      const { awards, remainderMicro } = splitDadPool(pool, winners, this.o.payoutDecimals);
      if (!awards.length) return [];
      const id = s.createRound({ kind: 'dad', status: 'running', grossMicro: pool, potMicro: pool });
      s.dadPoolAdd(-pool, 'prize', id);
      for (const p of this.game.players) {
        s.addRoundPlayer(id, p.username, p.id, 0);
        s.setResult(id, p.username.toLowerCase(), this.game.scores.get(p.id) ?? 0, 0);
      }
      for (const a of awards) s.addPayout(id, a.username, a.amountMicro, a.place, 'prize');
      if (remainderMicro > 0) s.dadPoolAdd(remainderMicro, 'unallocated', id);
      s.setRoundStatus(id, 'completed', true);
      this.prizeRoundId = id;
      return awards;
    });
  }

  /** Admin cancel: stops everything. The sponsor pool stays for the next game. */
  cancel(): void {
    if (this.ended) return;
    this.game.cancel();
    if (this.lobbyMsg !== null && this.game.round === 0) this.o.io.edit(this.lobbyMsg, DAD_CANCELLED).catch(() => undefined);
    this.o.io.say(DAD_CANCELLED).catch(() => undefined);
    this.end('cancelled');
  }

  private end(_reason: DadEndReason): void {
    if (this.ended) return;
    this.ended = true;
    this.clearTimers();
    this.game.deadlineAt = null;
    if (this.game.isActive()) this.game.cancel();
    this.o.onEnd();
  }
}
