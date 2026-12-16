// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// The pinned "how to play" welcome: posted and pinned when the bot adopts the group, skipped when the
// bot's welcome is already pinned, and kept (with a one-time admin tip) when pinning is refused.
import { describe, expect, it, vi } from 'vitest';
import { TriviaBot } from '../src/bot';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { DEFAULT_GROUP_ADMIN_RIGHTS } from '../src/groupSetup';
import { loadQuestions } from '../src/questions';
import { ensurePinnedWelcome, isOurWelcome, PIN_RIGHTS_TIP, welcomeKeyboard, welcomeText, WELCOME_MARKER } from '../src/welcome';

const BOT_ID = 1;
const ADMIN = 7;
const PLAYER = 8;
const GROUP = -100123;
const quiet = { warn: () => undefined };

interface FakeOpts {
  pinned?: { from?: { id: number }; text?: string };
  pinFails?: boolean;
  publicUrl?: string;
}

function setup(o: FakeOpts = {}) {
  const env: Record<string, string> = { BOT_TOKEN: '1:test', ADMIN_IDS: String(ADMIN), VAULT_USERNAME: 'vault' };
  if (o.publicUrl) env.PUBLIC_URL = o.publicUrl;
  const config = loadConfig(env);
  const store = Store.open(':memory:');
  const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'));
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  tb.bot.botInfo = { id: BOT_ID, is_bot: true, first_name: 'Degen Arena', username: 'arena_bot' } as never;
  tb.bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    const p = payload as Record<string, unknown>;
    switch (method) {
      case 'sendMessage':
        return { ok: true, result: { message_id: calls.length, date: 0, chat: { id: p.chat_id, type: 'supergroup' }, text: p.text } } as never;
      case 'getChatAdministrators':
        return { ok: true, result: [{ status: 'creator', user: { id: ADMIN, is_bot: false, first_name: 'A', username: 'owner' } }] } as never;
      case 'getChatMember':
        return { ok: true, result: { status: 'administrator', can_pin_messages: !o.pinFails, user: { id: BOT_ID, is_bot: true, first_name: 'B' } } } as never;
      case 'getChat':
        return { ok: true, result: { id: GROUP, type: 'supergroup', title: 'G', ...(o.pinned ? { pinned_message: { message_id: 5, date: 0, chat: { id: GROUP, type: 'supergroup' }, ...o.pinned } } : {}) } } as never;
      case 'pinChatMessage':
        if (o.pinFails) return { ok: false, error_code: 400, description: 'Bad Request: not enough rights to manage pinned messages in the chat' } as never;
        return { ok: true, result: true } as never;
      default:
        return { ok: true, result: true } as never;
    }
  });
  let updateId = 0;
  const groupMsg = async (userId: number, text: string) => {
    const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      message: {
        message_id: 2000 + updateId,
        date: 0,
        chat: { id: GROUP, type: 'supergroup', title: 'G' },
        from: { id: userId, is_bot: false, first_name: 'U', username: userId === ADMIN ? 'owner' : `user${userId}` },
        text,
        entities,
      },
    } as never);
  };
  const tap = async (userId: number, data: string) => {
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      callback_query: {
        id: String(updateId),
        from: { id: userId, is_bot: false, first_name: 'U', username: `user${userId}` },
        chat_instance: 'x',
        data,
        message: { message_id: 60, date: 0, chat: { id: GROUP, type: 'supergroup', title: 'G' }, text: 'welcome' },
      },
    } as never);
  };
  const welcomes = () => calls.filter((c) => c.method === 'sendMessage' && String(c.payload.text).startsWith(WELCOME_MARKER));
  const pins = () => calls.filter((c) => c.method === 'pinChatMessage');
  const tips = () => calls.filter((c) => c.method === 'sendMessage' && String(c.payload.text).includes(PIN_RIGHTS_TIP));
  return { tb, store, calls, groupMsg, tap, welcomes, pins, tips };
}

describe('welcome copy', () => {
  it('is three short lines, says entry not buy-in', () => {
    const t = welcomeText(10);
    expect(t).toBe('Degen Arena. Trivia for this group.\n1. Tap Play  2. Answer 10 quick questions  3. Most correct takes the pot\nTrivia for the pot, Degens Against Decency for free. /rules');
    expect(t.split('\n')).toHaveLength(3);
    expect(t.toLowerCase()).not.toContain('buy-in');
  });

  it('Play is a Mini App link when there is one, a callback in chat mode', () => {
    const mini = welcomeKeyboard('https://t.me/arena_bot?startapp=play').inline_keyboard[0];
    expect(mini[0]).toMatchObject({ text: 'Play', url: 'https://t.me/arena_bot?startapp=play' });
    expect(mini[1]).toMatchObject({ text: 'Rules', callback_data: 'w:rules' });
    const chat = welcomeKeyboard(null).inline_keyboard[0];
    expect(chat[0]).toMatchObject({ text: 'Play', callback_data: 'w:play' });
  });

  it('recognises only the bot-authored welcome', () => {
    expect(isOurWelcome({ from: { id: BOT_ID }, text: welcomeText(10) }, BOT_ID)).toBe(true);
    expect(isOurWelcome({ from: { id: 99 }, text: welcomeText(10) }, BOT_ID)).toBe(false);
    expect(isOurWelcome({ from: { id: BOT_ID }, text: '🚨 Big Game #3' }, BOT_ID)).toBe(false);
    expect(isOurWelcome(undefined, BOT_ID)).toBe(false);
  });

  it('pre-filled admin rights include pinning', () => {
    expect(DEFAULT_GROUP_ADMIN_RIGHTS.can_pin_messages).toBe(true);
  });
});

describe('ensurePinnedWelcome', () => {
  const api = (pinned?: { from?: { id: number }; text?: string }, opts: { pinFails?: boolean; getChatFails?: boolean } = {}) => ({
    getChat: vi.fn(async () => {
      if (opts.getChatFails) throw new Error('network');
      return { pinned_message: pinned };
    }),
    sendMessage: vi.fn(async () => ({ message_id: 77 })),
    pinChatMessage: vi.fn(async () => {
      if (opts.pinFails) throw new Error('not enough rights');
      return true;
    }),
  });
  const o = { text: welcomeText(10), keyboard: welcomeKeyboard(null), log: quiet };

  it('posts and pins silently when nothing is pinned', async () => {
    const a = api();
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, o)).toBe('pinned');
    expect(a.sendMessage).toHaveBeenCalledOnce();
    expect(a.pinChatMessage).toHaveBeenCalledWith(GROUP, 77, { disable_notification: true });
  });

  it('skips when the bot welcome is already pinned', async () => {
    const a = api({ from: { id: BOT_ID }, text: welcomeText(10) });
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, o)).toBe('already_pinned');
    expect(a.sendMessage).not.toHaveBeenCalled();
  });

  it('posts when something else is pinned', async () => {
    const a = api({ from: { id: 42 }, text: 'house rules' });
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, o)).toBe('pinned');
  });

  it('keeps the message when pinning fails', async () => {
    const a = api(undefined, { pinFails: true });
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, o)).toBe('pin_failed');
    expect(a.sendMessage).toHaveBeenCalledOnce();
  });

  it('does not post when the pinned message cannot be checked, unless forced', async () => {
    const a = api(undefined, { getChatFails: true });
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, o)).toBe('check_failed');
    expect(a.sendMessage).not.toHaveBeenCalled();
    expect(await ensurePinnedWelcome(a, GROUP, BOT_ID, { ...o, force: true })).toBe('pinned');
  });
});

describe('TriviaBot welcome', () => {
  it('posts and pins the welcome when it adopts the group', async () => {
    const t = setup();
    await t.groupMsg(ADMIN, '/help');
    expect(t.tb.group.current()).toBe(GROUP);
    expect(t.welcomes()).toHaveLength(1);
    const w = t.welcomes()[0];
    expect(w.payload.chat_id).toBe(GROUP);
    expect(w.payload.text).toBe(welcomeText(10));
    expect(t.pins()).toHaveLength(1);
    expect(t.pins()[0].payload).toMatchObject({ chat_id: GROUP, disable_notification: true });
    expect(t.tips()).toHaveLength(0);
    // Already the game group: a second message does not post again.
    await t.groupMsg(ADMIN, '/help');
    expect(t.welcomes()).toHaveLength(1);
  });

  it('uses the Mini App link for Play when PUBLIC_URL is set', async () => {
    const t = setup({ publicUrl: 'https://arena.example.com' });
    await t.groupMsg(ADMIN, '/help');
    const kb = t.welcomes()[0].payload.reply_markup as { inline_keyboard: { text: string; url?: string }[][] };
    expect(kb.inline_keyboard[0][0]).toMatchObject({ text: 'Play', url: 'https://t.me/arena_bot?startapp=play' });
  });

  it('skips when its welcome is already pinned (restart, DB reset, re-adopt)', async () => {
    const t = setup({ pinned: { from: { id: BOT_ID }, text: welcomeText(10) } });
    await t.groupMsg(ADMIN, '/help');
    expect(t.tb.group.current()).toBe(GROUP);
    expect(t.calls.some((c) => c.method === 'getChat')).toBe(true);
    expect(t.welcomes()).toHaveLength(0);
    expect(t.pins()).toHaveLength(0);
  });

  it('on startup with a bound group: checks, and skips when already pinned', async () => {
    const t = setup({ pinned: { from: { id: BOT_ID }, text: welcomeText(10) } });
    t.store.setSetting('groupChatId', String(GROUP));
    await t.tb.ensureWelcome();
    expect(t.welcomes()).toHaveLength(0);
    const u = setup();
    u.store.setSetting('groupChatId', String(GROUP));
    expect(await u.tb.ensureWelcome()).toBe('pinned');
    expect(u.welcomes()).toHaveLength(1);
  });

  it('keeps the welcome and tips the admin once when pinning fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = setup({ pinFails: true });
    await t.groupMsg(ADMIN, '/help');
    expect(t.welcomes()).toHaveLength(1);
    expect(t.pins()).toHaveLength(1);
    expect(t.tips()).toHaveLength(1);
    expect(t.tips()[0].payload.reply_parameters).toMatchObject({ message_id: expect.any(Number) });
    expect(warn).toHaveBeenCalled();
    // A later automatic attempt (e.g. startup) does not repeat the tip.
    await t.tb.ensureWelcome();
    expect(t.welcomes()).toHaveLength(2);
    expect(t.tips()).toHaveLength(1);
    warn.mockRestore();
  });

  it('/pin re-posts and re-pins for admins only', async () => {
    const t = setup({ pinned: { from: { id: BOT_ID }, text: welcomeText(10) } });
    await t.groupMsg(ADMIN, '/help');
    expect(t.welcomes()).toHaveLength(0);
    await t.groupMsg(PLAYER, '/pin');
    expect(t.welcomes()).toHaveLength(0);
    await t.groupMsg(ADMIN, '/pin');
    expect(t.welcomes()).toHaveLength(1);
    expect(t.pins()).toHaveLength(1);
  });

  it('Rules button posts the rules, then throttles; chat-mode Play explains', async () => {
    const t = setup();
    await t.groupMsg(ADMIN, '/help');
    const before = t.calls.filter((c) => c.method === 'sendMessage').length;
    await t.tap(PLAYER, 'w:rules');
    const sent = t.calls.filter((c) => c.method === 'sendMessage');
    expect(sent).toHaveLength(before + 1);
    expect(String(sent[sent.length - 1].payload.text)).toContain('<b>Paid rounds</b>');
    await t.tap(PLAYER, 'w:rules');
    expect(t.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(before + 1);
    await t.tap(PLAYER, 'w:play');
    const toast = [...t.calls].reverse().find((c) => c.method === 'answerCallbackQuery')!;
    expect(toast.payload).toMatchObject({ show_alert: true });
    expect(String(toast.payload.text)).toContain('right here in the chat');
  });
});
