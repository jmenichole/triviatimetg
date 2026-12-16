// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Drives TriviaBot through grammY with a fake Telegram API: hidden commands still work when typed,
// and /settings plus its buttons are admin-only and reuse the same setters.
import { describe, expect, it } from 'vitest';
import { TriviaBot } from '../src/bot';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { loadQuestions } from '../src/questions';

const ADMIN = 7;
const PLAYER = 8;

function setup() {
  const config = loadConfig({ BOT_TOKEN: '1:test', ADMIN_IDS: String(ADMIN), VAULT_USERNAME: 'vault' });
  const store = Store.open(':memory:');
  const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'));
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  tb.bot.botInfo = { id: 1, is_bot: true, first_name: 'Degen Arena', username: 'arena_bot' } as never;
  tb.bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    const result = method === 'sendMessage' ? { message_id: calls.length, date: 0, chat: { id: 1, type: 'private' } } : true;
    return { ok: true, result } as never;
  });
  let updateId = 0;
  const from = (id: number) => ({ id, is_bot: false, first_name: 'U', username: `user${id}` });
  const say = async (userId: number, text: string, replyTo?: number) => {
    const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      message: {
        message_id: 1000 + updateId,
        date: 0,
        chat: { id: userId, type: 'private', first_name: 'U' },
        from: from(userId),
        text,
        entities,
        ...(replyTo ? { reply_to_message: { message_id: replyTo, date: 0, chat: { id: userId, type: 'private', first_name: 'U' } } } : {}),
      },
    } as never);
  };
  const tap = async (userId: number, data: string) => {
    await tb.bot.handleUpdate({
      update_id: ++updateId,
      callback_query: {
        id: String(updateId),
        from: from(userId),
        chat_instance: 'x',
        data,
        message: { message_id: 50, date: 0, chat: { id: userId, type: 'private', first_name: 'U' }, text: 'menu' },
      },
    } as never);
  };
  const lastText = () => {
    const c = [...calls].reverse().find((x) => x.method === 'sendMessage' || x.method === 'editMessageText');
    return String(c?.payload.text ?? '');
  };
  const toasts = () => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.payload.text ?? ''));
  return { tb, store, config, calls, say, tap, lastText, toasts };
}

describe('hidden commands still work when typed', () => {
  it('player commands /pot /bigpool /topics /chatid /balance /rules /help', async () => {
    const t = setup();
    await t.say(PLAYER, '/pot');
    expect(t.lastText()).toContain('Pot:');
    await t.say(PLAYER, '/bigpool');
    expect(t.lastText()).toContain('Big Game pool');
    await t.say(PLAYER, '/topics');
    expect(t.lastText()).toContain('Topics');
    await t.say(PLAYER, '/chatid');
    expect(t.lastText()).toContain('Chat ID');
    await t.say(PLAYER, '/rules');
    expect(t.lastText()).toContain('<b>How it plays</b>');
    expect(t.lastText()).toContain('<blockquote expandable>');
    expect(t.lastText()).toContain('Big Game pool:'); // footer
    await t.say(PLAYER, '/play');
    expect(t.lastText()).toContain('Pot:');
    await t.say(PLAYER, '/help');
    expect(t.lastText()).toContain('Admins: /settings');
    expect(t.lastText()).not.toContain('/setprice');
  });

  it('admin setters and cancels still work typed, and refuse non-admins', async () => {
    const t = setup();
    await t.say(PLAYER, '/setcut 5');
    expect(t.lastText()).toBe('Admins only.');
    expect(t.store.settings(t.config.defaults).cutBps).toBe(0);
    await t.say(ADMIN, '/setcut 5');
    expect(t.lastText()).toBe('Your cut set to 5%.');
    expect(t.store.settings(t.config.defaults).cutBps).toBe(500);
    await t.say(ADMIN, '/setprice 0.5');
    expect(t.store.settings(t.config.defaults).entryPriceMicro).toBe(500_000);
    await t.say(ADMIN, '/setcountdown 15');
    expect(t.store.settings(t.config.defaults).bigCountdownMs).toBe(900_000);
    await t.say(ADMIN, '/setbigsplit 60 30 10');
    expect(t.store.settings(t.config.defaults).bigSplitsBps).toEqual([6000, 3000, 1000]);
    await t.say(ADMIN, '/settopic general');
    expect(t.lastText()).toContain('general trivia');
    await t.say(ADMIN, '/cancelround');
    expect(t.lastText()).toContain('No paid round is running');
    await t.say(ADMIN, '/cancelbig');
    expect(t.lastText()).toBe('No Big Game in progress.');
    await t.say(ADMIN, '/credit');
    expect(t.lastText()).toContain('Usage: /credit');
  });
});

describe('/settings', () => {
  it('is admin-only', async () => {
    const t = setup();
    await t.say(PLAYER, '/settings');
    expect(t.lastText()).toBe('Admins only.');
    await t.say(ADMIN, '/settings');
    expect(t.lastText()).toContain('Settings');
  });

  it('non-admin button taps change nothing', async () => {
    const t = setup();
    await t.tap(PLAYER, 'st:p:cut:10');
    expect(t.toasts()).toContain('Admins only.');
    expect(t.store.settings(t.config.defaults).cutBps).toBe(0);
  });

  it('preset buttons use the same setter', async () => {
    const t = setup();
    await t.tap(ADMIN, 'st:p:cut:10');
    expect(t.store.settings(t.config.defaults).cutBps).toBe(1000);
    await t.tap(ADMIN, 'st:p:bigsplit:70-30');
    expect(t.store.settings(t.config.defaults).bigSplitsBps).toEqual([7000, 3000]);
  });

  it('open -> prompt -> reply sets the value', async () => {
    const t = setup();
    await t.tap(ADMIN, 'st:o:price');
    const prompt = [...t.calls].reverse().find((c) => c.method === 'sendMessage')!;
    expect(prompt.payload.reply_markup).toMatchObject({ force_reply: true });
    const promptId = t.calls.indexOf(prompt) + 1; // fake message_id = call count at send
    await t.say(ADMIN, '0.40', promptId);
    expect(t.lastText()).toContain('Cost to play set to 0.4');
    expect(t.store.settings(t.config.defaults).entryPriceMicro).toBe(400_000);
  });

  it('cancel asks first', async () => {
    const t = setup();
    await t.tap(ADMIN, 'st:c:round');
    expect(t.lastText()).toContain('Are you sure?');
    await t.tap(ADMIN, 'st:y:round');
    expect(t.toasts().join('|')).toContain('No paid round is running');
  });
});

describe('command menus', () => {
  it('registers the short menus', async () => {
    const t = setup();
    const menus: { scope?: unknown; commands: string[] }[] = [];
    await t.tb.start().catch(() => undefined);
    for (const c of t.calls.filter((x) => x.method === 'setMyCommands')) {
      menus.push({ scope: c.payload.scope, commands: (c.payload.commands as { command: string }[]).map((x) => x.command) });
    }
    await t.tb.bot.stop().catch(() => undefined);
    expect(menus[0].commands).toEqual(['rules', 'balance', 'pot']); // no PUBLIC_URL: chat mode
    expect(menus[1].commands).toEqual(['rules', 'balance', 'pot', 'startround', 'pending', 'markpaid', 'settings']);
    expect(menus[1].scope).toEqual({ type: 'all_chat_administrators' });
  });
});
