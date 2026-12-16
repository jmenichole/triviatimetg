// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Runs one live trivia game. Two front ends share one engine:
// - chat:    questions are posted in the group with inline buttons (the original flow, used when PUBLIC_URL is unset)
// - miniapp: questions are served to the Telegram Mini App through the JSON API; the group only gets the
//            start message, a live progress line and the results.
// The server owns all timing in both modes: it records when each question opens, accepts an answer only
// inside the timer, and measures response time itself.

import { InlineKeyboard } from 'grammy';
import { Question } from './questions';
import { AnswerRecord, canAnswer, computeStandings, Standing } from './scoring';
import { esc } from './texts';

/** The slice of the Telegram API the game needs (grammY's bot.api satisfies it). */
export interface GameApi {
  sendMessage(chatId: number, text: string, other?: Record<string, unknown>): Promise<{ message_id: number }>;
  editMessageText(chatId: number, messageId: number, text: string, other?: Record<string, unknown>): Promise<unknown>;
}

export interface GameResult {
  cancelled: boolean;
  standings: Standing[];
  questionCount: number;
}

export type GameMode = 'chat' | 'miniapp';
export type GamePhase = 'lobby' | 'question' | 'reveal' | 'done';

export interface GameOptions {
  /** Pause between questions (shows the answer). */
  gapMs?: number;
  mode?: GameMode;
  /** Mini App only: wait before question 1 so players can open the app. */
  leadMs?: number;
  /** Free Big Game in the Mini App: anyone with a username may join while it runs. */
  openJoin?: boolean;
  /** Known Telegram user IDs of credited players; a mismatching ID is refused. */
  playerIds?: ReadonlyMap<string, number | null>;
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Called when a question opens (Mini App mode uses it to update the group's progress line). */
  onQuestion?: (index: number, total: number) => void;
}

export interface AnswerUser {
  username?: string;
  id?: number;
}

export type SubmitCode = 'ok' | 'not_player' | 'no_username' | 'stale' | 'closed' | 'already' | 'invalid' | 'wrong_round';

export interface SubmitResult {
  ok: boolean;
  code: SubmitCode;
  message: string;
}

/** What one player may see right now. Never contains the open question's correct answer. */
export interface PlayerView {
  roundId: number;
  title: string;
  phase: GamePhase;
  total: number;
  qIndex: number;
  timerMs: number;
  /** Milliseconds left on the open question (phase=question). */
  msLeft: number | null;
  /** Milliseconds until the next question opens (phase=lobby or reveal). */
  nextInMs: number | null;
  question: { q: string; options: string[] } | null;
  /** Present only once the question has closed. */
  reveal: { answer: number; correctCount: number } | null;
  eligible: boolean;
  canJoin: boolean;
  myAnswer: number | null;
  /** Correct answers on questions that have already closed. */
  myScore: number;
  answered: number;
}

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

export class TriviaGame {
  private currentQ = -1;
  private open = false;
  private phase: GamePhase = 'lobby';
  private answeredNow = new Set<string>();
  private readonly answers: AnswerRecord[] = [];
  private readonly picks = new Map<string, number>(); // `${user}:${q}` -> option
  private sentAt = 0;
  private nextAt = 0;
  private cancelled = false;
  private wake: (() => void) | null = null;
  private running = false;
  private readonly playerSet: Set<string>;
  private readonly joinedIds = new Map<string, number>();
  readonly mode: GameMode;
  private readonly gapMs: number;
  private readonly leadMs: number;
  private readonly openJoin: boolean;
  private readonly now: () => number;

  constructor(
    private readonly api: GameApi,
    readonly chatId: number,
    readonly roundId: number,
    readonly title: string,
    players: Iterable<string>,
    private readonly questions: Question[],
    private readonly timerMs: number,
    gapOrOpts: number | GameOptions = 2500,
  ) {
    const o: GameOptions = typeof gapOrOpts === 'number' ? { gapMs: gapOrOpts } : gapOrOpts;
    this.playerSet = new Set([...players].map((p) => p.toLowerCase()));
    this.mode = o.mode ?? 'chat';
    this.gapMs = o.gapMs ?? 2500;
    this.leadMs = this.mode === 'miniapp' ? Math.max(0, o.leadMs ?? 0) : 0;
    this.openJoin = !!o.openJoin;
    this.now = o.now ?? Date.now;
    this.onQuestion = o.onQuestion;
    this.playerIds = o.playerIds;
  }

  private readonly onQuestion?: (index: number, total: number) => void;
  private readonly playerIds?: ReadonlyMap<string, number | null>;

  get players(): ReadonlySet<string> {
    return this.playerSet;
  }

  /** Players who joined a free game from the Mini App while it ran (username -> Telegram ID). */
  lateJoiners(): ReadonlyMap<string, number> {
    return this.joinedIds;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Finished or cancelled. A game that is created but not yet running is not over (it is about to start). */
  isOver(): boolean {
    return this.cancelled || this.phase === 'done';
  }

  cancel(): void {
    this.cancelled = true;
    this.open = false;
    this.wake?.();
  }

  /** Eligibility only: may this Telegram user answer in this game (joining a free game if allowed)? */
  isEligible(user: AnswerUser): boolean {
    const name = user.username?.toLowerCase();
    if (!name) return false;
    if (this.playerSet.has(name)) {
      const known = this.playerIds?.get(name);
      return known === undefined || known === null || user.id === undefined || known === user.id;
    }
    return this.openJoin && this.running;
  }

  /** Adds a free-game player on first contact. Returns true when the user is (now) a player. */
  private ensurePlayer(user: AnswerUser): boolean {
    if (!this.isEligible(user)) return false;
    const name = user.username!.toLowerCase();
    if (!this.playerSet.has(name)) {
      this.playerSet.add(name);
      if (user.id !== undefined) this.joinedIds.set(name, user.id);
    }
    return true;
  }

  /** Explicit join from the Mini App (free games only). */
  join(user: AnswerUser): boolean {
    return this.ensurePlayer(user);
  }

  /** Core answer path shared by inline buttons and the Mini App API. */
  submit(user: AnswerUser, qIndex: number, option: number): SubmitResult {
    const fail = (code: SubmitCode, message: string): SubmitResult => ({ ok: false, code, message });
    const name = user.username?.toLowerCase();
    if (!name) return fail('no_username', 'Set a Telegram username to play.');
    if (this.running && !this.playerSet.has(name)) this.ensurePlayer(user);
    if (this.playerSet.has(name) && !this.isEligible(user)) return fail('not_player', 'You are not in this game.');
    const gate = canAnswer(
      { active: this.running, currentQ: this.currentQ, open: this.open, players: this.playerSet, answered: this.answeredNow },
      name,
      qIndex,
    );
    switch (gate) {
      case 'not_player':
        return fail('not_player', 'You are not in this game.');
      case 'stale':
        return fail('stale', 'Time is up for that question.');
      case 'closed':
        return fail('closed', 'Time is up for that question.');
      case 'already':
        return fail('already', 'You already answered this one.');
    }
    const q = this.questions[qIndex];
    if (!q || !Number.isInteger(option) || option < 0 || option >= q.options.length) return fail('invalid', 'Invalid option.');
    // Server-side timing: measured from when this process opened the question, never from the client.
    const ms = this.now() - this.sentAt;
    if (ms < 0 || ms > this.timerMs) return fail('closed', 'Time is up for that question.');
    this.answeredNow.add(name);
    this.picks.set(`${name}:${qIndex}`, option);
    this.answers.push({ username: name, qIndex, correct: option === q.answer, ms });
    return { ok: true, code: 'ok', message: `Locked in: ${LETTERS[option]}. No take-backs.` };
  }

  /** Inline-button path (chat mode). Returns a short toast for the player. */
  answer(username: string | undefined, qIndex: number, option: number): string {
    return this.submit({ username }, qIndex, option).message;
  }

  /** The state one player may see. The open question's answer is withheld until it closes. */
  view(user: AnswerUser): PlayerView {
    const name = user.username?.toLowerCase() ?? '';
    const now = this.now();
    const showQ = (this.phase === 'question' || this.phase === 'reveal') && this.currentQ >= 0;
    const q = showQ ? this.questions[this.currentQ] : undefined;
    const closedThrough = this.phase === 'question' ? this.currentQ - 1 : this.currentQ;
    let myScore = 0;
    let answered = 0;
    for (const a of this.answers) {
      if (a.username !== name) continue;
      answered++;
      if (a.correct && a.qIndex <= closedThrough) myScore++;
    }
    const isPlayer = !!name && this.playerSet.has(name) && this.isEligible(user);
    const pick = this.picks.get(`${name}:${this.currentQ}`);
    return {
      roundId: this.roundId,
      title: this.title,
      phase: this.phase,
      total: this.questions.length,
      qIndex: this.currentQ,
      timerMs: this.timerMs,
      msLeft: this.phase === 'question' ? Math.max(0, this.timerMs - (now - this.sentAt)) : null,
      nextInMs: this.phase === 'lobby' || this.phase === 'reveal' ? Math.max(0, this.nextAt - now) : null,
      question: q ? { q: q.q, options: q.options.slice() } : null,
      reveal:
        q && this.phase === 'reveal'
          ? { answer: q.answer, correctCount: this.answers.filter((a) => a.qIndex === this.currentQ && a.correct).length }
          : null,
      eligible: isPlayer,
      canJoin: !isPlayer && !!name && this.openJoin && this.running,
      myAnswer: pick === undefined ? null : pick,
      myScore,
      answered,
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(t);
        this.wake = null;
        resolve();
      };
    });
  }

  private questionText(i: number, q: Question, footer: string): string {
    const opts = q.options.map((o, k) => `${LETTERS[k]}. ${esc(o)}`).join('\n');
    return `<b>${esc(this.title)} · Q${i + 1}/${this.questions.length}</b>\n${esc(q.q)}\n\n${opts}\n\n${footer}`;
  }

  async run(): Promise<GameResult> {
    this.running = true;
    this.phase = 'lobby';
    try {
      if (this.leadMs > 0) {
        this.nextAt = this.now() + this.leadMs;
        await this.sleep(this.leadMs);
      }
      for (let i = 0; i < this.questions.length && !this.cancelled; i++) {
        const q = this.questions[i];
        this.answeredNow = new Set();
        this.currentQ = i;
        let msgId: number | null = null;
        if (this.mode === 'chat') {
          const kb = new InlineKeyboard();
          q.options.forEach((_, k) => {
            kb.text(LETTERS[k], `a:${this.roundId}:${i}:${k}`);
            if (k % 2 === 1) kb.row();
          });
          const msg = await this.api.sendMessage(this.chatId, this.questionText(i, q, `${Math.round(this.timerMs / 1000)}s on the clock`), {
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          msgId = msg.message_id;
        }
        this.sentAt = this.now();
        this.open = true;
        this.phase = 'question';
        try {
          this.onQuestion?.(i, this.questions.length);
        } catch {
          /* progress updates are cosmetic */
        }
        await this.sleep(this.timerMs);
        this.open = false;
        if (this.cancelled) break;
        this.nextAt = this.now() + (i < this.questions.length - 1 ? this.gapMs : 0);
        this.phase = 'reveal';
        if (msgId !== null) {
          const correctCount = this.answers.filter((a) => a.qIndex === i && a.correct).length;
          await this.api
            .editMessageText(
              this.chatId,
              msgId,
              this.questionText(i, q, `Answer: <b>${LETTERS[q.answer]}. ${esc(q.options[q.answer])}</b> · ${correctCount} got it`),
              { parse_mode: 'HTML' },
            )
            .catch(() => undefined);
        }
        if (i < this.questions.length - 1) await this.sleep(this.gapMs);
      }
    } finally {
      this.running = false;
      this.open = false;
      this.phase = 'done';
    }
    return {
      cancelled: this.cancelled,
      questionCount: this.questions.length,
      standings: computeStandings([...this.playerSet], this.answers, this.questions.length, this.timerMs),
    };
  }
}
