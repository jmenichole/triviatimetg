// Copyright (c) 2026 Jamie Vargas. All rights reserved.

/**
 * The pinned "how to play" message in the game group: one short welcome with a Play and a Rules button.
 * Posted when the bot adopts the group and on startup, but only when the group's pinned message is not
 * already the bot's own welcome, so restarts (and the DB reset that comes with them) do not pile up copies.
 * I/O is injected so it can be unit tested without Telegram.
 */

import { InlineKeyboard } from 'grammy';

/** First line of the welcome. Also the marker used to recognise an existing pinned welcome. */
export const WELCOME_MARKER = 'Degen Arena. Trivia for this group.';

export const RULES_CALLBACK = 'w:rules';
export const PLAY_CALLBACK = 'w:play';

export const PIN_RIGHTS_TIP = 'I posted how to play but could not pin it. Give me the "Pin messages" admin right, then send /pin.';
export const CHAT_MODE_PLAY_TOAST = 'Rounds happen right here in the chat. Grab an entry with /rules, or join a free Big Game when one drops.';

/** Three short lines, plain text (no parse mode) so the pinned copy matches the marker exactly. */
export function welcomeText(questions: number): string {
  return [WELCOME_MARKER, `1. Tap Play  2. Answer ${questions} quick questions  3. Most correct takes the pot`, 'Trivia for the pot, Degens Against Decency for free. /rules'].join('\n');
}

/**
 * Play opens the Mini App (t.me link; group messages cannot carry web_app buttons). In chat mode there is
 * no Mini App, so Play is a callback that explains rounds run in the chat.
 */
export function welcomeKeyboard(playLink: string | null): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (playLink) kb.url('Play', playLink);
  else kb.text('Play', PLAY_CALLBACK);
  return kb.text('Rules', RULES_CALLBACK);
}

interface PinnedLike {
  from?: { id: number };
  text?: string;
}

export interface WelcomeApi {
  getChat(chatId: number): Promise<{ pinned_message?: PinnedLike }>;
  sendMessage(chatId: number, text: string, extra: Record<string, unknown>): Promise<{ message_id: number }>;
  pinChatMessage(chatId: number, messageId: number, extra: { disable_notification: boolean }): Promise<unknown>;
}

export type WelcomeResult =
  | 'already_pinned' // the group's pinned message already is our welcome
  | 'pinned' // posted and pinned
  | 'pin_failed' // posted, but pinning was refused (usually no "Pin messages" right)
  | 'check_failed' // getChat failed: nothing posted, to avoid a duplicate
  | 'send_failed'; // could not post

export function isOurWelcome(pinned: PinnedLike | undefined, botId: number): boolean {
  return !!pinned && pinned.from?.id === botId && (pinned.text ?? '').split('\n')[0].trim() === WELCOME_MARKER;
}

export interface EnsureWelcomeOptions {
  text: string;
  keyboard: InlineKeyboard;
  /** Post and pin even when a welcome is already pinned (the /pin admin command). */
  force?: boolean;
  log?: Pick<Console, 'warn'>;
}

export async function ensurePinnedWelcome(api: WelcomeApi, chatId: number, botId: number, o: EnsureWelcomeOptions): Promise<WelcomeResult> {
  const log = o.log ?? console;
  if (!o.force) {
    try {
      const chat = await api.getChat(chatId);
      if (isOurWelcome(chat.pinned_message, botId)) return 'already_pinned';
    } catch (e) {
      log.warn('Welcome: could not read the pinned message, not posting:', (e as Error).message);
      return 'check_failed';
    }
  }
  let messageId: number;
  try {
    messageId = (await api.sendMessage(chatId, o.text, { reply_markup: o.keyboard, link_preview_options: { is_disabled: true } })).message_id;
  } catch (e) {
    log.warn('Welcome: could not post:', (e as Error).message);
    return 'send_failed';
  }
  try {
    await api.pinChatMessage(chatId, messageId, { disable_notification: true });
    return 'pinned';
  } catch (e) {
    log.warn('Welcome: posted but could not pin (give the bot "Pin messages"):', (e as Error).message);
    return 'pin_failed';
  }
}
