// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Runs one live trivia game in a chat: posts questions with inline buttons, times them, collects answers.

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

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

export class TriviaGame {
  private currentQ = -1;
  private open = false;
  private answeredNow = new Set<string>();
  private readonly answers: AnswerRecord[] = [];
  private sentAt = 0;
  private cancelled = false;
  private wake: (() => void) | null = null;
  private running = false;
  readonly players: ReadonlySet<string>;

  constructor(
    private readonly api: GameApi,
    readonly chatId: number,
    readonly roundId: number,
    readonly title: string,
    players: Iterable<string>,
    private readonly questions: Question[],
    private readonly timerMs: number,
    private readonly gapMs = 2500,
  ) {
    this.players = new Set([...players].map((p) => p.toLowerCase()));
  }

  isRunning(): boolean {
    return this.running;
  }

  cancel(): void {
    this.cancelled = true;
    this.open = false;
    this.wake?.();
  }

  /** Called from the callback-query handler. Returns a short toast for the player. */
  answer(username: string | undefined, qIndex: number, option: number): string {
    const gate = canAnswer(
      { active: this.running, currentQ: this.currentQ, open: this.open, players: this.players, answered: this.answeredNow },
      username,
      qIndex,
    );
    switch (gate) {
      case 'not_player':
        return username ? 'You are not in this game.' : 'Set a Telegram username to play.';
      case 'stale':
      case 'closed':
        return 'Time is up for that question.';
      case 'already':
        return 'You already answered this one.';
    }
    const q = this.questions[qIndex];
    if (!q || option < 0 || option >= q.options.length) return 'Invalid option.';
    const user = username!.toLowerCase();
    const ms = Date.now() - this.sentAt;
    this.answeredNow.add(user);
    this.answers.push({ username: user, qIndex, correct: option === q.answer, ms });
    return `Locked in: ${LETTERS[option]} ✅`;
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
    try {
      for (let i = 0; i < this.questions.length && !this.cancelled; i++) {
        const q = this.questions[i];
        const kb = new InlineKeyboard();
        q.options.forEach((_, k) => {
          kb.text(LETTERS[k], `a:${this.roundId}:${i}:${k}`);
          if (k % 2 === 1) kb.row();
        });
        this.answeredNow = new Set();
        this.currentQ = i;
        const msg = await this.api.sendMessage(this.chatId, this.questionText(i, q, `⏱ ${Math.round(this.timerMs / 1000)}s`), {
          parse_mode: 'HTML',
          reply_markup: kb,
        });
        this.sentAt = Date.now();
        this.open = true;
        await this.sleep(this.timerMs);
        this.open = false;
        if (this.cancelled) break;
        const correctCount = this.answers.filter((a) => a.qIndex === i && a.correct).length;
        await this.api
          .editMessageText(
            this.chatId,
            msg.message_id,
            this.questionText(i, q, `✅ Answer: <b>${LETTERS[q.answer]}. ${esc(q.options[q.answer])}</b> · ${correctCount} got it`),
            { parse_mode: 'HTML' },
          )
          .catch(() => undefined);
        if (i < this.questions.length - 1) await this.sleep(this.gapMs);
      }
    } finally {
      this.running = false;
      this.open = false;
    }
    return {
      cancelled: this.cancelled,
      questionCount: this.questions.length,
      standings: computeStandings([...this.players], this.answers, this.questions.length, this.timerMs),
    };
  }
}
