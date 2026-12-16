// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degens Against Decency: the round logic, pure and in memory (no Telegram, no timers, no money).
// Rules:
// - 3 to 10 players join a lobby. Each holds HAND_SIZE answer cards, kept server side.
// - The judge rotates every round in join order. The judge plays nothing that round: their view shows
//   no hand and their submissions are refused. Their cards stay put, so they have a full hand next round.
// - Everyone else plays one card. The judge sees the answers shuffled with no names and picks one.
//   Its owner gets 1 point. First to the target (default 5, 1-15) wins.
// - Players who played draw back up to HAND_SIZE when the round ends. Empty piles reshuffle the discards.

import { DadCard, DadDeck, fillPrompt, Rng, cryptoRng, shuffle } from './dadDeck';

export const DAD_MIN_PLAYERS = 3;
export const DAD_MAX_PLAYERS = 10;
export const HAND_SIZE = 7;
export const DEFAULT_TARGET = 5;
export const MIN_TARGET = 1;
export const MAX_TARGET = 15;
/** Safety stop: a game never runs forever. Highest score at this point wins. */
export const MAX_ROUNDS = 60;

export type DadPhase = 'lobby' | 'submitting' | 'judging' | 'between' | 'over' | 'cancelled';

export interface DadPlayer {
  id: number;
  username: string;
}

export interface DadUser {
  id: number;
  username?: string;
}

export type DadResult = { ok: true; message: string } | { ok: false; code: string; message: string };

export type JoinResult = 'joined' | 'already' | 'full' | 'no_username' | 'closed';

export interface RoundOutcome {
  round: number;
  prompt: string;
  winner: DadPlayer | null;
  winningText: string | null;
  skipped: null | 'no_answers' | 'judge_timeout';
}

export interface DadView {
  gameId: number;
  phase: DadPhase;
  round: number;
  target: number;
  prompt: string | null;
  judge: string | null;
  isJudge: boolean;
  isPlayer: boolean;
  canJoin: boolean;
  players: number;
  hand: DadCard[];
  mySubmission: string | null;
  submitted: number;
  expected: number;
  /** Filled-in answers, shuffled, no names. Only while judging or after the pick. */
  entries: string[];
  msLeft: number | null;
  scores: { username: string; score: number }[];
  last: { winner: string | null; text: string | null; skipped: RoundOutcome['skipped'] } | null;
  winners: string[];
  note: string;
}

export function clampTarget(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : DEFAULT_TARGET;
  return Math.min(MAX_TARGET, Math.max(MIN_TARGET, v));
}

const ok = (message = 'ok'): DadResult => ({ ok: true, message });
const fail = (code: string, message: string): DadResult => ({ ok: false, code, message });

export const JUDGE_NOTE = "You're judging this round.";

export class DadGame {
  phase: DadPhase = 'lobby';
  readonly target: number;
  readonly players: DadPlayer[] = [];
  readonly scores = new Map<number, number>();
  private readonly hands = new Map<number, DadCard[]>();
  private draw: DadCard[];
  private discard: DadCard[] = [];
  private prompts: DadCard[];
  private usedPrompts: DadCard[] = [];
  round = 0;
  private judgeIdx = -1;
  prompt: DadCard | null = null;
  private readonly submissions = new Map<number, DadCard>();
  /** Shuffled answers for the judge: who played each stays server side. */
  private entries: { playerId: number; card: DadCard }[] = [];
  last: RoundOutcome | null = null;
  /** When the current phase times out (ms epoch), set by the runner for the Mini App countdown. */
  deadlineAt: number | null = null;

  constructor(
    readonly gameId: number,
    deck: DadDeck,
    opts: { target?: number; rng?: Rng; maxPlayers?: number } = {},
  ) {
    this.target = clampTarget(opts.target ?? DEFAULT_TARGET);
    this.rng = opts.rng ?? cryptoRng;
    this.maxPlayers = opts.maxPlayers ?? DAD_MAX_PLAYERS;
    this.draw = shuffle(deck.answers, this.rng);
    this.prompts = shuffle(deck.prompts, this.rng);
  }
  private readonly rng: Rng;
  private readonly maxPlayers: number;

  isActive(): boolean {
    return this.phase !== 'over' && this.phase !== 'cancelled';
  }

  player(id: number | undefined): DadPlayer | undefined {
    return id === undefined ? undefined : this.players.find((p) => p.id === id);
  }

  join(u: DadUser): JoinResult {
    if (this.phase !== 'lobby') return 'closed';
    if (!u.username) return 'no_username';
    if (this.player(u.id)) return 'already';
    if (this.players.length >= this.maxPlayers) return 'full';
    this.players.push({ id: u.id, username: u.username });
    this.scores.set(u.id, 0);
    this.hands.set(u.id, []);
    return 'joined';
  }

  canStart(): boolean {
    return this.phase === 'lobby' && this.players.length >= DAD_MIN_PLAYERS;
  }

  judge(): DadPlayer | null {
    return this.judgeIdx >= 0 ? (this.players[this.judgeIdx] ?? null) : null;
  }

  private drawCard(): DadCard | null {
    if (!this.draw.length) {
      this.draw = shuffle(this.discard, this.rng);
      this.discard = [];
    }
    return this.draw.pop() ?? null;
  }

  private topUp(): void {
    for (const p of this.players) {
      const h = this.hands.get(p.id)!;
      while (h.length < HAND_SIZE) {
        const c = this.drawCard();
        if (!c) break;
        h.push(c);
      }
    }
  }

  private drawPrompt(): DadCard {
    if (!this.prompts.length) {
      this.prompts = shuffle(this.usedPrompts, this.rng);
      this.usedPrompts = [];
    }
    const p = this.prompts.pop()!;
    this.usedPrompts.push(p);
    return p;
  }

  /** Lobby or between rounds -> next round. Rotates the judge, tops up hands, draws a prompt. */
  startRound(): DadResult {
    if (this.phase === 'lobby' && !this.canStart()) return fail('not_enough', `Need ${DAD_MIN_PLAYERS} players.`);
    if (this.phase !== 'lobby' && this.phase !== 'between') return fail('bad_phase', 'Round already running.');
    this.round += 1;
    this.judgeIdx = (this.judgeIdx + 1) % this.players.length;
    this.topUp();
    this.prompt = this.drawPrompt();
    this.submissions.clear();
    this.entries = [];
    this.phase = 'submitting';
    return ok();
  }

  hand(userId: number): DadCard[] {
    return [...(this.hands.get(userId) ?? [])];
  }

  expected(): number {
    return Math.max(0, this.players.length - 1);
  }

  submittedCount(): number {
    return this.submissions.size;
  }

  allIn(): boolean {
    return this.phase === 'submitting' && this.submissions.size >= this.expected();
  }

  submit(u: DadUser, round: number, cardId: string): DadResult {
    const p = this.player(u.id);
    if (!p) return fail('not_player', "You're not in this game.");
    if (this.phase !== 'submitting' || round !== this.round) return fail('closed', 'Too late. Cards are in.');
    if (this.judge()?.id === p.id) return fail('judge', JUDGE_NOTE + ' Sit back and judge.');
    if (this.submissions.has(p.id)) return fail('already', 'Already played. No take-backs.');
    const h = this.hands.get(p.id)!;
    const i = h.findIndex((c) => c.id === cardId);
    if (i < 0) return fail('no_card', "That card isn't in your hand.");
    const [card] = h.splice(i, 1);
    this.submissions.set(p.id, card);
    return ok('Locked in.');
  }

  /** Ends submissions. Returns how many answers the judge has to pick from (0 = round skipped). */
  closeSubmissions(): number {
    if (this.phase !== 'submitting') return this.entries.length;
    this.entries = shuffle(
      [...this.submissions.entries()].map(([playerId, card]) => ({ playerId, card })),
      this.rng,
    );
    if (!this.entries.length) {
      this.last = { round: this.round, prompt: this.prompt!.text, winner: null, winningText: null, skipped: 'no_answers' };
      this.endRound();
      return 0;
    }
    this.phase = 'judging';
    return this.entries.length;
  }

  /** The anonymous answer texts in the judge's order. */
  entryTexts(): string[] {
    return this.entries.map((e) => fillPrompt(this.prompt!.text, e.card.text));
  }

  pick(u: DadUser, round: number, index: number): DadResult & { winner?: DadPlayer } {
    if (this.phase !== 'judging' || round !== this.round) return fail('closed', 'That pick is over.');
    if (this.judge()?.id !== u.id) return fail('not_judge', 'Only the judge picks.');
    const e = this.entries[index];
    if (!e) return fail('invalid', 'Pick one of the answers.');
    const winner = this.player(e.playerId)!;
    this.scores.set(winner.id, (this.scores.get(winner.id) ?? 0) + 1);
    this.last = { round: this.round, prompt: this.prompt!.text, winner, winningText: fillPrompt(this.prompt!.text, e.card.text), skipped: null };
    this.endRound();
    return { ok: true, message: 'Picked.', winner };
  }

  /** Judge ran out of time: nobody scores. */
  judgeTimedOut(): void {
    if (this.phase !== 'judging') return;
    this.last = { round: this.round, prompt: this.prompt!.text, winner: null, winningText: null, skipped: 'judge_timeout' };
    this.endRound();
  }

  private endRound(): void {
    for (const c of this.submissions.values()) this.discard.push(c);
    this.submissions.clear();
    this.topUp();
    this.phase = this.hasWinner() || this.round >= MAX_ROUNDS ? 'over' : 'between';
  }

  hasWinner(): boolean {
    return [...this.scores.values()].some((s) => s >= this.target);
  }

  /** Top scorers with at least one point (more than one only on an exact tie). */
  winners(): DadPlayer[] {
    const top = Math.max(0, ...this.scores.values());
    if (top <= 0) return [];
    return this.players.filter((p) => this.scores.get(p.id) === top);
  }

  /** Ends the game early (everyone ghosted). Leader still wins. */
  finish(): void {
    if (this.isActive()) this.phase = 'over';
  }

  cancel(): void {
    if (this.isActive()) this.phase = 'cancelled';
  }

  standings(): { username: string; score: number }[] {
    return this.players
      .map((p, i) => ({ username: p.username, score: this.scores.get(p.id) ?? 0, i }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map(({ username, score }) => ({ username, score }));
  }

  /** Everything one player may see. The judge gets no hand; nobody sees who played what. */
  view(u: DadUser, now = Date.now()): DadView {
    const me = this.player(u.id);
    const judge = this.judge();
    const isJudge = !!me && !!judge && judge.id === me.id && (this.phase === 'submitting' || this.phase === 'judging');
    const showEntries = this.phase === 'judging';
    let note = '';
    if (this.phase === 'lobby') note = me ? "You're in. Hand drops when it starts." : 'Tap Join to play.';
    else if (!me) note = 'Watching. Join the next game.';
    else if (isJudge) note = JUDGE_NOTE;
    else if (this.phase === 'submitting') note = this.submissions.has(me.id) ? 'Locked in. Waiting on the rest.' : 'Play your funniest card.';
    else if (this.phase === 'judging') note = `Judge @${judge?.username ?? ''} is picking.`;
    return {
      gameId: this.gameId,
      phase: this.phase,
      round: this.round,
      target: this.target,
      prompt: this.prompt && this.phase !== 'lobby' ? this.prompt.text : null,
      judge: judge && this.phase !== 'lobby' ? judge.username : null,
      isJudge,
      isPlayer: !!me,
      canJoin: this.phase === 'lobby' && !me && !!u.username && this.players.length < this.maxPlayers,
      players: this.players.length,
      hand: me && !isJudge && this.phase !== 'lobby' ? this.hand(me.id) : [],
      mySubmission: me && this.submissions.has(me.id) ? this.submissions.get(me.id)!.text : null,
      submitted: this.submissions.size,
      expected: this.expected(),
      entries: showEntries ? this.entryTexts() : [],
      msLeft: this.deadlineAt === null ? null : Math.max(0, this.deadlineAt - now),
      scores: this.standings(),
      last: this.last ? { winner: this.last.winner?.username ?? null, text: this.last.winningText, skipped: this.last.skipped } : null,
      winners: this.phase === 'over' ? this.winners().map((p) => p.username) : [],
      note,
    };
  }
}
