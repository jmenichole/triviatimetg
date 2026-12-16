// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// /settings: one admin command with buttons instead of a wall of setter commands.
// Pure flow (callback parsing, keyboards, admin gating, reply prompts) so it can be tested without Telegram.
// The bot supplies the real setter and cancel logic through SettingsDeps; values behave exactly as the
// typed commands (/setprice, /setcut, ...) do, because both paths call the same functions.

import { InlineKeyboard } from 'grammy';
import { esc } from './texts';

export type SettingKey = 'price' | 'min' | 'cut' | 'topic' | 'bigmin' | 'countdown' | 'bigsplit';
export type CancelKind = 'round' | 'big';

export const SETTING_KEYS: readonly SettingKey[] = ['price', 'min', 'cut', 'topic', 'bigmin', 'countdown', 'bigsplit'];
const CANCEL_KINDS: readonly CancelKind[] = ['round', 'big'];

export const SETTING_LABELS: Record<SettingKey, string> = {
  price: 'Cost to play',
  min: 'Pot needed to start',
  cut: 'Your cut',
  topic: 'Question topic',
  bigmin: 'Free game: sponsor pot to start',
  countdown: 'Free game: start delay',
  bigsplit: 'Free game: prize split',
};

export const TEST_ROUND_LABEL = 'Test round (free)';
export const DAD_LABEL = 'Start Degens Against Decency';

export const CANCEL_LABELS: Record<CancelKind, string> = {
  round: 'Cancel round',
  big: 'Cancel Big Game',
};

/** What to type when replying with a new value. */
export const SETTING_HINTS: Record<SettingKey, string> = {
  price: 'Reply with the cost to play per entry, for example 0.25',
  min: 'Reply with the pot needed to start, for example 1.00',
  cut: 'Tap a preset or reply with a percent from 0 to 50, for example 5',
  topic: 'Tap a topic, or reply with its name (general for all trivia)',
  bigmin: 'Reply with the sponsor pot a free game needs to start, for example 50',
  countdown: 'Tap a preset or reply with minutes from 1 to 120',
  bigsplit: 'Tap a preset or reply with 1-3 descending percents totalling 100, for example 60 30 10',
};

export type SettingsAction =
  | { type: 'menu' }
  | { type: 'open'; key: SettingKey }
  | { type: 'preset'; key: SettingKey; value: string }
  | { type: 'askCancel'; kind: CancelKind }
  | { type: 'confirmCancel'; kind: CancelKind }
  | { type: 'testRound' }
  | { type: 'dad' }
  | { type: 'dismiss' };

export const SETTINGS_PREFIX = 'st:';
const VALUE_RE = /^[A-Za-z0-9.\-_]{1,24}$/;

/** Callback data for an action. Always under Telegram's 64-byte limit. */
export function settingsCallbackData(a: SettingsAction): string {
  switch (a.type) {
    case 'menu':
      return 'st:m';
    case 'open':
      return `st:o:${a.key}`;
    case 'preset':
      return `st:p:${a.key}:${a.value}`;
    case 'askCancel':
      return `st:c:${a.kind}`;
    case 'confirmCancel':
      return `st:y:${a.kind}`;
    case 'dismiss':
      return 'st:x';
    case 'testRound':
      return 'st:t';
    case 'dad':
      return 'st:d';
  }
}

/** Parse callback data from a settings button. Anything unexpected returns null. */
export function parseSettingsCallback(data: string | undefined | null): SettingsAction | null {
  if (!data || !data.startsWith(SETTINGS_PREFIX) || data.length > 64) return null;
  const parts = data.split(':');
  const isKey = (k: string | undefined): k is SettingKey => !!k && (SETTING_KEYS as readonly string[]).includes(k);
  const isKind = (k: string | undefined): k is CancelKind => !!k && (CANCEL_KINDS as readonly string[]).includes(k);
  switch (parts[1]) {
    case 'm':
      return parts.length === 2 ? { type: 'menu' } : null;
    case 'x':
      return parts.length === 2 ? { type: 'dismiss' } : null;
    case 't':
      return parts.length === 2 ? { type: 'testRound' } : null;
    case 'd':
      return parts.length === 2 ? { type: 'dad' } : null;
    case 'o':
      return parts.length === 3 && isKey(parts[2]) ? { type: 'open', key: parts[2] } : null;
    case 'p':
      return parts.length === 4 && isKey(parts[2]) && VALUE_RE.test(parts[3]) ? { type: 'preset', key: parts[2], value: parts[3] } : null;
    case 'c':
      return parts.length === 3 && isKind(parts[2]) ? { type: 'askCancel', kind: parts[2] } : null;
    case 'y':
      return parts.length === 3 && isKind(parts[2]) ? { type: 'confirmCancel', kind: parts[2] } : null;
    default:
      return null;
  }
}

export interface TopicChoice {
  key: string;
  label: string;
}

export interface Preset {
  label: string;
  value: string;
}

/**
 * Preset buttons for a setting. Topics use their position ('g' = general, 't0', 't1', ...) so long
 * topic names never overflow callback data; presetValue() turns that back into what the setter takes.
 */
export function presetsFor(key: SettingKey, topics: readonly TopicChoice[]): Preset[] {
  switch (key) {
    case 'cut':
      return [0, 5, 10, 15].map((p) => ({ label: `${p}%`, value: String(p) }));
    case 'countdown':
      return [5, 10, 15, 30].map((m) => ({ label: `${m} min`, value: String(m) }));
    case 'bigsplit':
      return [
        { label: '100', value: '100' },
        { label: '70 / 30', value: '70-30' },
        { label: '60 / 30 / 10', value: '60-30-10' },
        { label: '50 / 30 / 20', value: '50-30-20' },
      ];
    case 'topic':
      return [{ label: 'General', value: 'g' }, ...topics.map((t, i) => ({ label: t.label, value: `t${i}` }))];
    default:
      return [];
  }
}

/** Turn a preset button's value into the argument the existing setter expects (null = not a valid preset). */
export function presetValue(key: SettingKey, value: string, topics: readonly TopicChoice[]): string | null {
  if (!presetsFor(key, topics).some((p) => p.value === value)) return null;
  if (key === 'topic') {
    if (value === 'g') return 'general';
    return topics[Number(value.slice(1))]?.key ?? null;
  }
  if (key === 'bigsplit') return value.split('-').join(' ');
  return value;
}

export function menuText(): string {
  return '<b>Settings</b>\nTap one to see it or change it.';
}

export function menuKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Short labels two per row; the longer free-game labels get a row each so Telegram does not cut them off.
  const rows: SettingKey[][] = [['price', 'min'], ['cut', 'topic'], ['bigmin'], ['countdown'], ['bigsplit']];
  for (const row of rows) {
    for (const k of row) kb.text(SETTING_LABELS[k], settingsCallbackData({ type: 'open', key: k }));
    kb.row();
  }
  kb.text(CANCEL_LABELS.round, settingsCallbackData({ type: 'askCancel', kind: 'round' }));
  kb.text(CANCEL_LABELS.big, settingsCallbackData({ type: 'askCancel', kind: 'big' }));
  kb.row().text(TEST_ROUND_LABEL, settingsCallbackData({ type: 'testRound' }));
  kb.row().text(DAD_LABEL, settingsCallbackData({ type: 'dad' }));
  kb.row().text('Close', settingsCallbackData({ type: 'dismiss' }));
  return kb;
}

export function settingKeyboard(key: SettingKey, topics: readonly TopicChoice[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  presetsFor(key, topics).forEach((p, i) => {
    kb.text(p.label, settingsCallbackData({ type: 'preset', key, value: p.value }));
    if (i % 3 === 2) kb.row();
  });
  kb.row().text('Back', settingsCallbackData({ type: 'menu' }));
  return kb;
}

export function confirmKeyboard(kind: CancelKind): InlineKeyboard {
  return new InlineKeyboard()
    .text('Yes, cancel it', settingsCallbackData({ type: 'confirmCancel', kind }))
    .text('No', settingsCallbackData({ type: 'menu' }));
}

/** Who asked to change which setting, waiting for a reply to the bot's prompt. */
export class PendingPrompts {
  private readonly map = new Map<string, { key: SettingKey; promptId: number; at: number }>();
  constructor(private readonly ttlMs = 5 * 60_000) {}

  set(chatId: number, userId: number, key: SettingKey, promptId: number, now: number): void {
    this.map.set(`${chatId}:${userId}`, { key, promptId, at: now });
  }

  /**
   * The setting this message answers, or null. It must come from the same admin in the same chat,
   * replying to the bot's prompt, within the time limit. A matched prompt is used up.
   */
  take(chatId: number, userId: number, replyToId: number | undefined, now: number): SettingKey | null {
    const k = `${chatId}:${userId}`;
    const p = this.map.get(k);
    if (!p) return null;
    if (now - p.at > this.ttlMs) {
      this.map.delete(k);
      return null;
    }
    if (replyToId !== p.promptId) return null;
    this.map.delete(k);
    return p.key;
  }
}

/** What the bot needs to run /settings. Implemented by TriviaBot with its existing logic. */
export interface SettingsDeps {
  isAdmin(userId: number | undefined): Promise<boolean>;
  /** Current value of a setting, human readable. */
  current(key: SettingKey): string;
  /** The same logic the typed setter command runs; returns its reply. */
  apply(key: SettingKey, args: string): string;
  /** The same logic /cancelround or /cancelbig runs; returns its reply. */
  cancel(kind: CancelKind): string;
  /** The same logic /testround runs: null when the free test round started, else why not. */
  startTest(): string | null;
  /** The same logic /dad runs: null when the Degens Against Decency lobby opened, else why not. */
  startDad?(): string | null;
  topics(): TopicChoice[];
}

export interface SettingsReply {
  /** Short popup on the tapped button. */
  toast?: string;
  /** New text for the settings message (HTML), with keyboard. */
  text?: string;
  keyboard?: InlineKeyboard;
  /** Ask the admin to reply with a new value for this setting. */
  prompt?: SettingKey;
  /** Remove the settings message's buttons. */
  close?: boolean;
}

export const ADMINS_ONLY = 'Admins only.';

function settingText(key: SettingKey, current: string): string {
  return `<b>${SETTING_LABELS[key]}</b>\nNow: <b>${esc(current)}</b>\n${SETTING_HINTS[key]}.`;
}

/** A tap on a settings button. Non-admins get a refusal and nothing runs. */
export async function handleSettingsTap(deps: SettingsDeps, userId: number | undefined, data: string): Promise<SettingsReply> {
  const action = parseSettingsCallback(data);
  if (!action) return { toast: 'That button has expired. Send /settings again.' };
  if (!(await deps.isAdmin(userId))) return { toast: ADMINS_ONLY };
  switch (action.type) {
    case 'menu':
      return { text: menuText(), keyboard: menuKeyboard() };
    case 'dismiss':
      return { toast: 'Closed.', close: true };
    case 'open':
      return { text: settingText(action.key, deps.current(action.key)), keyboard: settingKeyboard(action.key, deps.topics()), prompt: action.key };
    case 'preset': {
      const arg = presetValue(action.key, action.value, deps.topics());
      if (arg === null) return { toast: 'That option is no longer available.' };
      const result = deps.apply(action.key, arg);
      return { toast: result.slice(0, 190), text: `Done. ${esc(result)}\n\n${menuText()}`, keyboard: menuKeyboard() };
    }
    case 'askCancel':
      return { text: `<b>${CANCEL_LABELS[action.kind]}?</b>\nAre you sure?`, keyboard: confirmKeyboard(action.kind) };
    case 'testRound': {
      const err = deps.startTest();
      if (err) return { toast: err.slice(0, 190) };
      return { toast: 'Test round started in the group.', close: true };
    }
    case 'dad': {
      const err = deps.startDad ? deps.startDad() : 'Not available.';
      if (err) return { toast: err.slice(0, 190) };
      return { toast: 'Degens Against Decency lobby is up in the group.', close: true };
    }
    case 'confirmCancel': {
      const result = deps.cancel(action.kind);
      return { toast: result.slice(0, 190), text: `${esc(result)}\n\n${menuText()}`, keyboard: menuKeyboard() };
    }
  }
}

/** A typed reply to a settings prompt. Returns the setter's reply, or null when the message is not one. */
export async function handleSettingsReply(
  deps: SettingsDeps,
  pending: PendingPrompts,
  chatId: number,
  userId: number | undefined,
  replyToId: number | undefined,
  text: string,
  now: number,
): Promise<string | null> {
  if (userId === undefined) return null;
  const key = pending.take(chatId, userId, replyToId, now);
  if (!key) return null;
  if (!(await deps.isAdmin(userId))) return ADMINS_ONLY;
  return deps.apply(key, text.trim());
}
