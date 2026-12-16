// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// How the group reaches the Mini App.
//
// Telegram only allows `web_app` inline buttons in private chats, so a group message cannot carry one.
// In the group we use a plain `url` button with a t.me Mini App link, which Telegram opens as the
// Mini App over the chat and signs with initData:
//   - https://t.me/<bot>/<short_name>?startapp=<param>  when MINIAPP_SHORT_NAME is set (BotFather /newapp, a "Direct Link Mini App")
//   - https://t.me/<bot>?startapp=<param>               otherwise (BotFather "Main Mini App" setting)
// In a private chat with the bot, /play replies with a real `web_app` button pointing at PUBLIC_URL,
// and the bot's menu button is set to the same URL.

import { InlineKeyboard } from 'grammy';

export interface MiniAppLinkConfig {
  botUsername: string;
  shortName: string | null;
}

/** startapp parameter: only A-Z a-z 0-9 _ - are allowed, up to 512 chars. */
export function startParam(roundId: number | null): string {
  return roundId === null ? 'play' : `r${roundId}`;
}

export function miniAppLink(c: MiniAppLinkConfig, roundId: number | null = null): string {
  const bot = c.botUsername.replace(/^@/, '');
  const base = c.shortName ? `https://t.me/${bot}/${c.shortName}` : `https://t.me/${bot}`;
  return `${base}?startapp=${startParam(roundId)}`;
}

/** Group-safe keyboard: a url button that opens the Mini App. */
export function groupPlayKeyboard(c: MiniAppLinkConfig, roundId: number | null, label = '▶️ Play now'): InlineKeyboard {
  return new InlineKeyboard().url(label, miniAppLink(c, roundId));
}

/** Private-chat keyboard: a web_app button (only valid in private chats). */
export function privatePlayKeyboard(publicUrl: string, label = '▶️ Play Degen Arena'): InlineKeyboard {
  return new InlineKeyboard().webApp(label, publicUrl);
}
