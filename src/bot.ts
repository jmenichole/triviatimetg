// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Bot, Context, InlineKeyboard, InputFile } from 'grammy';
import type { BotCommand } from 'grammy/types';

export const SHORT_DESCRIPTION = 'Trivia for your group chat. Most right answers wins, fastest time breaks ties. Free Open Tab games too. 18+.';
export const LONG_DESCRIPTION =
  'Degen Arena: trivia for the chronically online. Most right answers wins, fastest time breaks ties. Paid rounds play for the pot. Open Tab: someone else picked up the tab. Free to play. No purchase necessary. Degens Against Decency is free too. 18+.';
const LOGO_PATH = join(__dirname, '..', 'assets', 'logo.jpg');
import { applyVaultPayout, matchVaultPayout } from './autopay';
import { BigGameLobby, poolShortfall, shouldTriggerBigGame } from './bigGame';
import { Config, Settings } from './config';
import { Store } from './db';
import { GameOptions, GameResult, TriviaGame } from './game';
import { groupPlayKeyboard, miniAppLink, MiniAppLinkConfig, privatePlayKeyboard } from './miniapp';
import type { ArenaSource } from './webServer';
import {
  ADMIN_TIP,
  AdminResolver,
  BotMemberInfo,
  DEFAULT_GROUP_ADMIN_RIGHTS,
  GroupBinding,
  isGroupChat,
  LOCKED_TEXT,
  PRIVATE_TEXT,
  SETUP_DONE_TEXT,
  setupStatus,
  setupStatusText,
} from './groupSetup';
import { confirmOutgoing, faucetAvailable, faucetPool, lockerOf, requestDraw, requestDrip, routeConfirmedTip } from './locker';
import { bpsToPercent, formatAmount, parseAmount, percentToBps } from './money';
import { allocatePrizes, computePot, entriesFor, paidRoundReady, parseSplits } from './pot';
import { pickRound, Question } from './questions';
import {
  CancelKind,
  handleSettingsReply,
  handleSettingsTap,
  menuKeyboard,
  menuText,
  PendingPrompts,
  SETTING_HINTS,
  SETTING_LABELS,
  SettingKey,
  SettingsDeps,
} from './settingsMenu';
import { at, bigAnnouncementText, esc, FREE_TO_PLAY, leaderboardText, money, OPEN_TAB, payoutBlock, potText, rulesText, splitsText, tipLine } from './texts';
import { funderTopicBank, listTopics, paidTopicBank, TopicPick } from './topics';
import { isTestTitle, TEST_ROUND_CANCELLED, TEST_ROUND_ENDED, TEST_ROUND_TITLE, TestRoundIds, testRoundIntro } from './testRound';
import { CHAT_MODE_PLAY_TOAST, ensurePinnedWelcome, PIN_RIGHTS_TIP, PLAY_CALLBACK, RULES_CALLBACK, welcomeKeyboard, WelcomeResult, welcomeText } from './welcome';
import { hasTag, isGroupWalletMessage, ParsedTip, parseTipCommand, parseTipConfirmation, parseVaultPayout, tipDedupeKey, topicAfterTag } from './tipParser';
import { DadDeck, loadDeck, Rng } from './dadDeck';
import { clampTarget, DadUser, DadView, DEFAULT_TARGET, MAX_TARGET, MIN_TARGET } from './dadGame';
import { DAD_JOIN, DAD_PICK, DAD_START, DadRunner } from './dadRunner';
import { DAD_NAME, DAD_NEEDS_MINIAPP, dadJoinToast, dadPrizeLine, dadRulesBlock } from './dadTexts';

const AUTO_START_DELAY_MS = 30_000;
const COUNTDOWN_TICK_MS = 30_000;
/** The welcome's Rules button posts the rules at most this often per chat (no spam when many tap it). */
const RULES_BUTTON_COOLDOWN_MS = 60_000;

interface BigLobbyState {
  roundId: number;
  messageId: number;
  endsAt: number;
  poolMicro: number;
  topic: TopicPick;
  lobby: BigGameLobby;
  tick: NodeJS.Timeout;
  end: NodeJS.Timeout;
}

/** Player menu (default scope). Mini App on: play, rules, balance. Off: rules, balance, pot. */
export function playerCommandList(miniApp: boolean): BotCommand[] {
  const rules = { command: 'rules', description: 'How Degen Arena works' };
  const balance = { command: 'balance', description: 'Your entries' };
  if (miniApp) return [{ command: 'play', description: 'Play, plus the pot and Open Tab pool' }, rules, balance];
  return [rules, balance, { command: 'pot', description: 'Current pot and entrants' }];
}

/** Added on top of the player menu for group admins (all_chat_administrators scope). */
export const ADMIN_MENU_EXTRA: BotCommand[] = [
  { command: 'startround', description: 'Admin: start a paid round' },
  { command: 'pending', description: 'Admin: unpaid payout lines' },
  { command: 'markpaid', description: 'Admin: mark a round paid' },
  { command: 'settings', description: 'Admin: prices, topic, Open Tab, cancel' },
];

export class TriviaBot implements ArenaSource {
  readonly bot: Bot;
  private game: TriviaGame | null = null;
  private big: BigLobbyState | null = null;
  private autoTimer: NodeJS.Timeout | null = null;
  readonly group: GroupBinding;
  readonly admins: AdminResolver;
  private botId: number | null = null;
  /** Chats already told about the group lock or the admin tip in this process (no spam). */
  private lockNoticeSent = new Set<number>();
  private adminTipSent = new Set<number>();
  /** Admins asked by /settings to reply with a new value. */
  private readonly prompts = new PendingPrompts();
  /** Groups already told (this process) that the welcome could not be pinned. */
  private pinTipSent = new Set<number>();
  /** One welcome check at a time, so adoption and startup cannot both post. */
  private welcomeInFlight: Promise<WelcomeResult | null> | null = null;
  private rulesPostedAt = new Map<number, number>();
  /** In-memory IDs for free test rounds (never stored). */
  private readonly testIds = new TestRoundIds();
  /** The Degens Against Decency game, from lobby to final pick. */
  private dad: DadRunner | null = null;
  private dadSeq = 0;
  private dadDeckCache: DadDeck | null;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly bank: Question[],
    private readonly opts: { dadDeck?: DadDeck; rng?: Rng; dadBetweenMs?: number } = {},
  ) {
    this.dadDeckCache = opts.dadDeck ?? null;
    this.bot = new Bot(config.botToken);
    this.group = new GroupBinding(store, config.groupChatId);
    this.admins = new AdminResolver(config.adminIds, async (chatId) =>
      (await this.bot.api.getChatAdministrators(chatId)).filter((m) => !m.user.is_bot).map((m) => m.user.id),
    );
    this.register();
  }

  /** The live game, for the Mini App API. */
  current(): TriviaGame | null {
    return this.game;
  }

  /** A Big Game countdown, shown in the Mini App while nothing is running. */
  upcoming(): { title: string; startsInMs: number; free: boolean } | null {
    if (!this.big) return null;
    return { title: `Open Tab #${this.big.roundId}`, startsInMs: Math.max(0, this.big.endsAt - Date.now()), free: true };
  }

  /** Mini App mode is on when PUBLIC_URL is set; otherwise rounds are answered in the chat. */
  private get miniApp(): boolean {
    return !!this.config.publicUrl;
  }

  private linkConfig(): MiniAppLinkConfig | null {
    const u = this.bot.botInfo?.username;
    if (!this.miniApp || !u) return null;
    return { botUsername: u, shortName: this.config.miniAppShortName };
  }

  /** Game options for a new round: Mini App mode with server timing, or the original chat buttons. */
  private gameOptions(extra: Partial<GameOptions> = {}): GameOptions {
    if (!this.linkConfig()) return { mode: 'chat', ...extra };
    return { mode: 'miniapp', leadMs: this.config.miniAppLeadMs, ...extra };
  }

  /** Keeps the group's Play message current while a Mini App round runs. */
  private progressUpdater(header: string, kb: InlineKeyboard | undefined) {
    let msgId: number | null = null;
    return {
      setMessage: (id: number) => {
        msgId = id;
      },
      onQuestion: (i: number, n: number) => {
        if (msgId === null) return;
        this.bot.api
          .editMessageText(this.chatId, msgId, `${header}
Live: question ${i + 1}/${n}. Tap <b>Play now</b> and lock it in.`, {
            parse_mode: 'HTML',
            reply_markup: kb,
            link_preview_options: { is_disabled: true },
          })
          .catch(() => undefined);
      },
      finish: () => {
        if (msgId === null) return;
        this.bot.api.editMessageText(this.chatId, msgId, `${header}
Done. Results below.`, { parse_mode: 'HTML' }).catch(() => undefined);
      },
    };
  }

  private get s(): Settings {
    return this.store.settings(this.config.defaults);
  }

  /** The game group, from GROUP_CHAT_ID or adopted automatically. */
  private get groupId(): number | null {
    return this.group.current();
  }

  private get chatId(): number {
    const id = this.groupId;
    if (id === null) throw new Error('No game group yet: add the bot to a group');
    return id;
  }

  private isAdmin(ctx: Context): Promise<boolean> {
    return this.admins.isAdmin(ctx.from?.id, this.groupId);
  }

  /**
   * Only the owner's group can be adopted: OWNER_USERNAME (default VAULT_USERNAME) or one of
   * ADMIN_IDS must be an admin there. Stops strangers from claiming the bot after a DB reset.
   */
  private async ownerIsAdminOf(chatId: number): Promise<boolean> {
    try {
      const members = await this.bot.api.getChatAdministrators(chatId);
      return members.some(
        (m) => this.config.adminIds.has(m.user.id) || (!!m.user.username && m.user.username.toLowerCase() === this.config.ownerUsername),
      );
    } catch {
      return false;
    }
  }

  private inGroup(ctx: Context): boolean {
    const id = this.groupId;
    return id !== null && ctx.chat?.id === id;
  }

  /** The bot's own membership in the game group (null when unknown). */
  private async botMember(): Promise<BotMemberInfo | null> {
    const id = this.groupId;
    if (id === null) return null;
    try {
      const me = this.botId ?? (await this.bot.api.getMe()).id;
      this.botId = me;
      return (await this.bot.api.getChatMember(id, me)) as BotMemberInfo;
    } catch {
      return null;
    }
  }

  private async setupText(): Promise<string> {
    return setupStatusText(setupStatus(this.groupId, this.group.fromEnv(), await this.botMember()));
  }

  /** One-time (per process) tip when the bot is in the game group without admin rights. */
  private async maybeAdminTip(member?: BotMemberInfo | null): Promise<void> {
    const id = this.groupId;
    if (id === null || this.adminTipSent.has(id) || this.store.getSetting(`adminTipShown:${id}`)) return;
    const m = member === undefined ? await this.botMember() : member;
    if (!m) return;
    const st = setupStatus(id, this.group.fromEnv(), m);
    if (st.botIsAdmin) return;
    this.adminTipSent.add(id);
    this.store.setSetting(`adminTipShown:${id}`, '1');
    await this.say(`Heads up: ${ADMIN_TIP}`).catch(() => undefined);
  }

  /**
   * Group binding for every update from a group or supergroup. Returns false when the update
   * comes from a group other than the game group, so the caller stops handling it.
   */
  private async bindGroup(ctx: Context): Promise<boolean> {
    if (!isGroupChat(ctx.chat)) return true;
    const removed = ctx.myChatMember && ['left', 'kicked'].includes(ctx.myChatMember.new_chat_member.status);
    if (removed) {
      // The bot left or was removed: forget a DB-adopted group so the next one can be adopted.
      if (!this.busy() && this.group.release(ctx.chat.id)) {
        this.admins.invalidate(ctx.chat.id);
        this.adminTipSent.delete(ctx.chat.id);
        this.store.deleteSetting(`adminTipShown:${ctx.chat.id}`);
        console.log('Removed from the game group; waiting to be added to a group.');
      }
      return false;
    }
    let res = await this.group.consider(ctx.chat, (id) => this.ownerIsAdminOf(id));
    if (res === 'locked') {
      // A stale binding (an old group, or one the owner no longer runs) must not block the owner's group.
      const cur = this.group.current();
      if (cur !== null && !this.busy() && !(await this.ownerIsAdminOf(cur)) && (await this.ownerIsAdminOf(ctx.chat.id))) {
        if (this.group.release(cur)) {
          console.log(`Released stale game group ${cur}.`);
          this.admins.invalidate(cur);
          res = await this.group.consider(ctx.chat, (id) => this.ownerIsAdminOf(id));
        }
      }
    }
    if (res === 'adopted') {
      console.log(`Adopted game group ${ctx.chat.id}.`);
      this.admins.invalidate(ctx.chat.id);
      await this.say(SETUP_DONE_TEXT).catch(() => undefined);
      await this.ensureWelcome({ ctx }).catch((e) => console.warn('Welcome failed:', (e as Error).message));
      await this.maybeAdminTip();
      setTimeout(() => {
        this.maybeTriggerBig();
        this.scheduleAutoStart();
      }, 3_000);
      return true;
    }
    if (res === 'same') return true;
    // 'locked' or 'not_owner': the bot is private to the owner's group. Say so once, then leave.
    if (!this.lockNoticeSent.has(ctx.chat.id)) {
      this.lockNoticeSent.add(ctx.chat.id);
      await ctx.reply(PRIVATE_TEXT).catch(() => undefined);
    }
    await this.bot.api.leaveChat(ctx.chat.id).catch(() => undefined);
    return false;
  }

  /** The bot's own user id (from bot.init(), cached, or getMe). */
  private async ownId(): Promise<number> {
    if (this.bot.isInited()) return this.bot.botInfo.id;
    if (this.botId === null) this.botId = (await this.bot.api.getMe()).id;
    return this.botId;
  }

  /** Mini App link for the welcome's Play button, or null in chat mode. */
  private welcomePlayLink(): string | null {
    if (!this.miniApp || !this.bot.isInited()) return null;
    const link = this.linkConfig();
    return link ? miniAppLink(link, null) : null;
  }

  /**
   * Posts and pins the short "how to play" welcome in the game group, unless the pinned message already
   * is the bot's welcome (or `force`, from /pin). A refused pin keeps the message and tips the admin once.
   */
  async ensureWelcome(opts: { force?: boolean; ctx?: Context } = {}): Promise<WelcomeResult | null> {
    if (this.welcomeInFlight) await this.welcomeInFlight.catch(() => null);
    const run = async (): Promise<WelcomeResult | null> => {
      const chatId = this.groupId;
      if (chatId === null) return null;
      const res = await ensurePinnedWelcome(this.bot.api as never, chatId, await this.ownId(), {
        text: welcomeText(this.s.questionsPerRound),
        keyboard: welcomeKeyboard(this.welcomePlayLink()),
        force: opts.force,
      });
      if (res === 'pin_failed' && (opts.force || (!this.pinTipSent.has(chatId) && !this.store.getSetting(`pinTipShown:${chatId}`)))) {
        this.pinTipSent.add(chatId);
        this.store.setSetting(`pinTipShown:${chatId}`, '1');
        const msgId = opts.ctx?.message?.message_id;
        await this.bot.api
          .sendMessage(chatId, `Heads up: ${PIN_RIGHTS_TIP}`, msgId ? { reply_parameters: { message_id: msgId, allow_sending_without_reply: true } } : {})
          .catch(() => undefined);
      }
      return res;
    };
    const p = run();
    this.welcomeInFlight = p;
    try {
      return await p;
    } finally {
      if (this.welcomeInFlight === p) this.welcomeInFlight = null;
    }
  }

  private say(text: string, extra: Record<string, unknown> = {}) {
    return this.bot.api.sendMessage(this.chatId, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  }

  /** Startup recovery: anything left mid-game by a crash/restart is unwound without losing money. */
  recover(): string[] {
    const notes: string[] = [];
    for (const r of this.store.roundsWithStatus(['running', 'lobby'])) {
      this.store.tx(() => {
        if (r.kind === 'paid') {
          for (const p of this.store.roundPlayers(r.id)) this.store.addBalance(p.username, p.charged_micro);
          notes.push(`Paid round #${r.id} was interrupted; entries returned to players' balances.`);
        } else if (r.kind === 'dad') {
          // DA&D prize rows are written and completed in one transaction, so this should never happen.
          const reserved = -this.store.dadPoolNetForRound(r.id);
          if (reserved > 0) this.store.dadPoolAdd(reserved, 'restore:interrupted', r.id);
          notes.push(`${DAD_NAME} prize #${r.id} was interrupted; the DA&D pool was restored.`);
        } else {
          const reserved = -this.store.poolNetForRound(r.id);
          if (reserved > 0) this.store.poolAdd(reserved, 'restore:interrupted', r.id);
          notes.push(`Open Tab #${r.id} was interrupted; the prize pool was restored.`);
        }
        this.store.setRoundStatus(r.id, 'interrupted', true);
      });
    }
    return notes;
  }

  private register(): void {
    const b = this.bot;

    // Adopt / lock the game group before any handler runs.
    b.use(async (ctx, next) => {
      if (await this.bindGroup(ctx)) await next();
    });

    // The bot's own membership changed (added, promoted, demoted) in the game group.
    b.on('my_chat_member', async (ctx) => {
      if (!this.inGroup(ctx)) return;
      this.admins.invalidate(ctx.chat.id);
      const m = ctx.myChatMember.new_chat_member as BotMemberInfo;
      const st = setupStatus(ctx.chat.id, this.group.fromEnv(), m);
      if (st.botIsAdmin) {
        if (this.adminTipSent.has(ctx.chat.id) || this.store.getSetting(`adminTipShown:${ctx.chat.id}`)) await this.say(`Thanks, I'm an admin now.${st.canPin ? '' : ' Turn on "Pin messages" so I can pin Open Tabs.'}`).catch(() => undefined);
      } else {
        await this.maybeAdminTip(m);
      }
    });

    b.command(['start', 'help'], async (ctx) =>
      ctx.reply(
        [
          '<b>Degen Arena: Trivia</b>',
          'Trivia for this group. Settles who is actually smart.',
          '/rules: how it works, plus the entry line.',
          this.playerCommands().map((c) => `/${c.command}`).join(' · '),
          'Admins: /settings',
          `Trivia for the pot, ${DAD_NAME} for free.`,
          '',
          await this.setupText(),
        ].join('\n'),
        { parse_mode: 'HTML' },
      ),
    );
    b.command('chatid', (ctx) => ctx.reply(`Chat ID: <code>${ctx.chat.id}</code>`, { parse_mode: 'HTML' }));
    b.command('rules', (ctx) =>
      ctx.reply(`${this.fullRules()}\n\n${this.statusLine()}`, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
    );

    b.command('pot', (ctx) => {
      const s = this.s;
      const entrants = this.store.entrants(s.entryPriceMicro).map((e) => e.username);
      return ctx.reply(potText(computePot(entrants.length, s.entryPriceMicro, s.cutBps), s, entrants, this.config.token, s.autoStart), {
        parse_mode: 'HTML',
        reply_markup: this.entryKeyboard(),
      });
    });

    b.command('balance', (ctx) => {
      const u = ctx.from?.username;
      if (!u) return ctx.reply('Set a Telegram username to play.');
      const s = this.s;
      const bal = this.store.balance(u);
      const { entries, leftoverMicro } = entriesFor(bal, s.entryPriceMicro);
      return ctx.reply(`${at(u)}: ${entries} entr${entries === 1 ? 'y' : 'ies'} (credit ${money(bal, this.config.token)}${leftoverMicro ? `, ${money(leftoverMicro, this.config.token)} toward the next` : ''})`, {
        parse_mode: 'HTML',
      });
    });

    b.command('locker', (ctx) => {
      if (!this.isPrivate(ctx)) return ctx.reply(this.lockerPrivateText());
      const u = ctx.from?.username;
      if (!u) return ctx.reply('Set a Telegram username to use the locker.');
      return ctx.reply(this.lockerText(u), { parse_mode: 'HTML' });
    });

    b.command('faucet', (ctx) => {
      if (!this.isPrivate(ctx)) return ctx.reply(this.lockerPrivateText());
      return ctx.reply(this.faucetText(), { parse_mode: 'HTML' });
    });

    b.command('draw', (ctx) => {
      if (!this.isPrivate(ctx)) return ctx.reply(this.lockerPrivateText());
      const u = ctx.from?.username;
      if (!u) return ctx.reply('Set a Telegram username to draw.');
      const raw = ((ctx.match as string | undefined) ?? '').trim().split(/\s+/)[0] ?? '';
      const amt = parseAmount(raw);
      if (amt === null) return ctx.reply('Usage: /draw 1.00');
      return ctx.reply(this.drawText(requestDraw(this.store, u, amt, this.config.token)), { parse_mode: 'HTML' });
    });

    b.command('drip', (ctx) => {
      if (!this.isPrivate(ctx)) return ctx.reply(this.lockerPrivateText());
      const u = ctx.from?.username;
      if (!u) return ctx.reply('Set a Telegram username to take a drip.');
      return ctx.reply(this.dripText(requestDrip(this.store, u, this.config.token, this.config.faucetDripMicro)), { parse_mode: 'HTML' });
    });

    b.command('topics', (ctx) => ctx.reply(this.topicsText(), { parse_mode: 'HTML' }));

    b.command('play', (ctx) => {
      const link = this.linkConfig();
      const status = this.statusLine();
      if (!link || !this.config.publicUrl) return ctx.reply(`Rounds are answered right here in the chat when they start.\n\n${status}`, { parse_mode: 'HTML' });
      const live = this.game?.isRunning() ? ` ${esc(this.game.title)} is live now.` : '';
      if (ctx.chat?.type === 'private') {
        return ctx.reply(`Open Degen Arena to play.${live}\n\n${status}`, { parse_mode: 'HTML', reply_markup: privatePlayKeyboard(this.config.publicUrl) });
      }
      return ctx.reply(`Open Degen Arena to play.${live}\n\n${status}`, { parse_mode: 'HTML', reply_markup: groupPlayKeyboard(link, this.game?.roundId ?? null) });
    });

    b.command('bigpool', (ctx) => {
      const s = this.s;
      const pool = this.store.poolBalance();
      const short = poolShortfall(pool, s.bigMinMicro);
      return ctx.reply(
        [
          `<b>Open Tab pool:</b> ${money(pool, this.config.token)} / ${money(s.bigMinMicro, this.config.token)}`,
          short > 0 ? `Needs ${money(short, this.config.token)} more. Sponsor with <code>/tip AMOUNT ${this.config.token} @${esc(this.config.vaultUsername)} ${esc(this.config.bigGameTag)}</code>` : 'Ready.',
          `Prizes: ${splitsText(s.bigSplitsBps)}. ${FREE_TO_PLAY}`,
        ].join('\n'),
        { parse_mode: 'HTML' },
      );
    });

    // ---- admin ----
    const admin = (name: string, fn: (ctx: Context, args: string) => unknown) =>
      b.command(name, async (ctx) => {
        if (!(await this.isAdmin(ctx))) return ctx.reply('Admins only.');
        return fn(ctx, (ctx.match as string | undefined)?.trim() ?? '');
      });

    admin('startround', async (ctx) => {
      if (!this.inGroup(ctx)) return ctx.reply('Run this in the game group.');
      const err = this.startPaidRound();
      if (err) return ctx.reply(err);
    });

    admin('cancelround', (ctx) => ctx.reply(this.cancelGame('round')));

    // Hidden admin command: a free test round right now. No entry, no pot, no payouts.
    admin('testround', async (ctx) => {
      if (!this.inGroup(ctx)) return ctx.reply('Run this in the game group.');
      const err = this.startTestRound();
      if (err) return ctx.reply(err);
    });

    admin('cancelbig', (ctx) => ctx.reply(this.cancelGame('big')));

    // Hidden admin command: open a Degens Against Decency lobby. Free to play. Optional target score: /dad 7
    admin('dad', async (ctx, args) => {
      if (!this.inGroup(ctx)) return ctx.reply('Run this in the game group.');
      const err = this.startDad(args);
      if (err) return ctx.reply(err);
    });

    // Hidden admin command: post and pin the how-to-play welcome again.
    admin('pin', async (ctx) => {
      if (!this.inGroup(ctx)) return ctx.reply('Run this in the game group.');
      const res = await this.ensureWelcome({ force: true, ctx });
      if (res === 'send_failed') return ctx.reply('I could not post the welcome. Check that I can send messages here.');
    });

    admin('settings', (ctx) => ctx.reply(menuText(), { parse_mode: 'HTML', reply_markup: menuKeyboard() }));

    admin('markpaid', (ctx, args) => {
      const id = Number(args.replace('#', ''));
      if (!Number.isInteger(id) || id <= 0) return ctx.reply('Usage: /markpaid <roundId>');
      if (!this.store.round(id)) return ctx.reply(`Round #${id} not found.`);
      const n = this.store.markPaid(id);
      return ctx.reply(n ? `Round #${id}: ${n} payout${n === 1 ? '' : 's'} marked paid.` : `Round #${id} has no pending payouts.`);
    });

    admin('pending', (ctx) => {
      const rows = this.store.pendingPayouts();
      if (!rows.length) return ctx.reply('No pending payouts.');
      return ctx.reply(
        rows.map((r) => `#${r.round_id} ${r.kind}: <code>/tip ${formatAmount(r.amount_micro)} ${this.config.token} @${esc(r.username)}</code>`).join('\n'),
        { parse_mode: 'HTML' },
      );
    });

    admin('setprice', (ctx, args) => ctx.reply(this.applySetting('price', args)));
    admin('setmin', (ctx, args) => ctx.reply(this.applySetting('min', args)));
    admin('setcut', (ctx, args) => ctx.reply(this.applySetting('cut', args)));
    admin('setbigmin', (ctx, args) => ctx.reply(this.applySetting('bigmin', args)));
    admin('setcountdown', (ctx, args) => ctx.reply(this.applySetting('countdown', args)));
    admin('settopic', (ctx, args) => ctx.reply(this.applySetting('topic', args)));
    admin('setbigsplit', (ctx, args) => ctx.reply(this.applySetting('bigsplit', args)));

    // Manual fallback when a confirmation cannot be forwarded: /credit @user 0.50 [#opentab]
    admin('credit', async (ctx, args) => {
      const m = /^@?([A-Za-z0-9_]{3,32})\s+([0-9.,]+)(.*)$/.exec(args);
      const amt = m ? parseAmount(m[2]) : null;
      if (!m || amt === null || amt <= 0) return ctx.reply(`Usage: /credit @user 0.25   (add ${esc(this.config.bigGameTag)} for an Open Tab sponsor tip, ${esc(this.config.dadTag)} for a ${DAD_NAME} sponsor tip)`);
      const tagged = hasTag(m[3], this.config.bigGameTags);
      const dadTagged = !tagged && hasTag(m[3], this.config.dadTag);
      const faucetTagged = !tagged && !dadTagged && hasTag(m[3], this.config.faucetTag);
      const lockerTagged = !tagged && !dadTagged && !faucetTagged && hasTag(m[3], this.config.lockerTag);
      const key = `admin:${ctx.message?.message_id}:${ctx.chat?.id}`;
      await this.handleTip(
        { sender: m[1].toLowerCase(), recipient: this.config.vaultUsername, amountMicro: amt, token: this.config.token, tagged, topic: topicAfterTag(args, this.config.bigGameTags), dadTagged, lockerTagged, faucetTagged },
        key,
        'admin',
      );
    });

    // ---- buttons ----
    b.callbackQuery(/^a:(\d+):(\d+):(\d+)$/, (ctx) => {
      const [, rid, q, opt] = ctx.match as RegExpMatchArray;
      if (!this.game || this.game.roundId !== Number(rid)) return ctx.answerCallbackQuery({ text: 'This game is over.' });
      return ctx.answerCallbackQuery({ text: this.game.answer(ctx.from.username, Number(q), Number(opt)) });
    });

    // Welcome buttons. Rules posts the rules in the chat, at most once a minute per chat.
    b.callbackQuery(RULES_CALLBACK, async (ctx) => {
      const chatId = ctx.chat?.id;
      const last = chatId === undefined ? undefined : this.rulesPostedAt.get(chatId);
      if (chatId === undefined || (last !== undefined && Date.now() - last < RULES_BUTTON_COOLDOWN_MS)) {
        return ctx.answerCallbackQuery({ text: 'Rules are right up there. Scroll up, or type /rules.' });
      }
      this.rulesPostedAt.set(chatId, Date.now());
      await ctx.answerCallbackQuery().catch(() => undefined);
      await ctx.reply(this.fullRules(), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch(() => undefined);
    });
    b.callbackQuery(PLAY_CALLBACK, (ctx) => ctx.answerCallbackQuery({ text: CHAT_MODE_PLAY_TOAST, show_alert: true }));

    // Degens Against Decency: Join, Start now (admins), and the judge's pick buttons.
    b.callbackQuery(new RegExp(`^${DAD_JOIN}:(\\d+)$`), (ctx) => {
      const gid = Number((ctx.match as RegExpMatchArray)[1]);
      if (!this.dad || this.dad.gameId !== gid || !this.dad.isActive()) return ctx.answerCallbackQuery({ text: 'Joining is closed.' });
      return ctx.answerCallbackQuery({ text: dadJoinToast(this.dad.join({ id: ctx.from.id, username: ctx.from.username })) });
    });
    b.callbackQuery(new RegExp(`^${DAD_START}:(\\d+)$`), async (ctx) => {
      const gid = Number((ctx.match as RegExpMatchArray)[1]);
      if (!(await this.admins.isAdmin(ctx.from.id, this.groupId))) return ctx.answerCallbackQuery({ text: 'Admins only.' });
      if (!this.dad || this.dad.gameId !== gid || !this.dad.isActive()) return ctx.answerCallbackQuery({ text: 'That lobby is closed.' });
      const err = await this.dad.startGame(false);
      return ctx.answerCallbackQuery({ text: err ?? 'Dealing. Open your hand.' });
    });
    b.callbackQuery(new RegExp(`^${DAD_PICK}:(\\d+):(\\d+):(\\d+)$`), (ctx) => {
      const [, gid, round, idx] = (ctx.match as RegExpMatchArray).map(Number);
      if (!this.dad || this.dad.gameId !== gid) return ctx.answerCallbackQuery({ text: 'This game is over.' });
      return ctx.answerCallbackQuery({ text: this.dad.pick({ id: ctx.from.id, username: ctx.from.username }, round, idx).message });
    });

    b.callbackQuery(/^st:/, async (ctx) => {
      const r = await handleSettingsTap(this.settingsDeps(), ctx.from.id, ctx.callbackQuery.data);
      await ctx.answerCallbackQuery(r.toast ? { text: r.toast } : {}).catch(() => undefined);
      if (r.close) {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
        return;
      }
      if (r.text) await ctx.editMessageText(r.text, { parse_mode: 'HTML', reply_markup: r.keyboard }).catch(() => undefined);
      if (r.prompt && ctx.chat) {
        const key: SettingKey = r.prompt;
        const who = ctx.from.username ? `@${esc(ctx.from.username)} ` : '';
        const p = await ctx
          .reply(`${who}${esc(SETTING_LABELS[key])}: ${esc(SETTING_HINTS[key])}.`, {
            parse_mode: 'HTML',
            reply_markup: { force_reply: true, selective: true, input_field_placeholder: SETTING_LABELS[key] },
          })
          .catch(() => null);
        if (p) this.prompts.set(ctx.chat.id, ctx.from.id, key, p.message_id, Date.now());
      }
    });

    // A typed reply to a /settings prompt runs the same setter as the command.
    b.on('message:text', async (ctx, next) => {
      const reply = await handleSettingsReply(
        this.settingsDeps(),
        this.prompts,
        ctx.chat.id,
        ctx.from?.id,
        ctx.message.reply_to_message?.message_id,
        ctx.message.text,
        Date.now(),
      );
      if (reply === null) return next();
      await ctx.reply(reply).catch(() => undefined);
    });

    b.callbackQuery(/^j:(\d+)$/, async (ctx) => {
      const rid = Number((ctx.match as RegExpMatchArray)[1]);
      if (!this.big || this.big.roundId !== rid) return ctx.answerCallbackQuery({ text: 'Joining is closed.' });
      const r = this.big.lobby.join(ctx.from.id, ctx.from.username);
      const text = { joined: "You're in. Free to play. Don't choke.", already: "You're already in. Relax.", closed: 'Joining is closed.', no_username: 'Set a Telegram username to play.' }[r];
      if (r === 'joined') this.store.touchPlayer(ctx.from.username!, ctx.from.id);
      return ctx.answerCallbackQuery({ text });
    });

    // ---- tip ingestion ----
    b.on('message', async (ctx) => {
      const msg = ctx.message;
      const text = msg.text ?? msg.caption ?? '';
      if (!text) return;
      const parseOpts = {
        vaultUsername: this.config.vaultUsername,
        token: this.config.token,
        tag: this.config.bigGameTags,
        dadTag: this.config.dadTag,
        lockerTag: this.config.lockerTag,
        faucetTag: this.config.faucetTag,
      };

      const privateChat = this.isPrivate(ctx);

      // 1) A player's own "/tip ... @vault" command. In private, a plain tip is a locker deposit.
      if ((this.inGroup(ctx) || privateChat) && ctx.from && !ctx.from.is_bot && ctx.from.username) {
        const cmd = parseTipCommand(text, parseOpts);
        if (cmd?.tagged) this.store.addPendingTag(ctx.from.username, cmd.amountMicro, Date.now(), cmd.topic);
        else if (cmd?.dadTagged) this.store.addPendingTag(ctx.from.username, cmd.amountMicro, Date.now(), null, 'dad');
        else if (cmd?.faucetTagged) this.store.addPendingTag(ctx.from.username, cmd.amountMicro, Date.now(), null, 'faucet');
        else if (cmd && (cmd.lockerTagged || privateChat)) this.store.addPendingTag(ctx.from.username, cmd.amountMicro, Date.now(), null, 'locker');
      }

      // 2) Wallet confirmation. The group records entries and payouts. A private chat records a locker deposit.
      const origin = msg.forward_origin;
      if ((this.inGroup(ctx) || privateChat) && !origin && isGroupWalletMessage(ctx.from?.username, msg.via_bot?.username, this.config.cctipUsername)) {
        const key = tipDedupeKey(msg.date, text);
        if (await this.settlePayout(text, key, ctx)) return;
        const parsed = parseTipConfirmation(text, parseOpts);
        if (parsed) await this.handleTip(this.privateDeposit(parsed, privateChat), key, 'direct', ctx);
        return;
      }

      // 3) A forwarded wallet confirmation still counts, for a receipt that was not posted in the game group.
      if (origin?.type === 'user' && origin.sender_user.is_bot && origin.sender_user.username?.toLowerCase() === this.config.cctipUsername) {
        const key = tipDedupeKey(origin.date, text);
        if (await this.settlePayout(text, key, ctx)) return;
        const parsed = parseTipConfirmation(text, parseOpts);
        if (!parsed) return ctx.reply("I couldn't read that as a tip to the vault. An admin can credit it manually.");
        await this.handleTip(this.privateDeposit(parsed, privateChat), key, 'forward', ctx);
      }
    });

    b.catch((err) => console.error('bot error', err.error));
  }

  /** The short player menu: Mini App on -> play, rules, balance; off -> rules, balance, pot. */
  playerCommands(): BotCommand[] {
    return playerCommandList(this.miniApp);
  }

  /** One line with the current pot and the Big Game pool, for /play and /rules. */
  private statusLine(): string {
    const s = this.s;
    const t = this.config.token;
    const entrants = this.store.entrants(s.entryPriceMicro).length;
    const pot = computePot(entrants, s.entryPriceMicro, s.cutBps);
    const pool = this.store.poolBalance();
    return [
      `Pot: ${money(pot.potMicro, t)} (${entrants} entrant${entrants === 1 ? '' : 's'}, starts at ${money(s.minPotMicro, t)})`,
      `Open Tab pool: ${money(pool, t)} / ${money(s.bigMinMicro, t)}`,
    ].join('\n');
  }

  /** Current value of a setting for the /settings screen. */
  private settingValue(key: SettingKey): string {
    const s = this.s;
    const t = this.config.token;
    switch (key) {
      case 'price':
        return `${formatAmount(s.entryPriceMicro)} ${t} per entry`;
      case 'min':
        return `${formatAmount(s.minPotMicro)} ${t}`;
      case 'cut':
        return `${bpsToPercent(s.cutBps)}%`;
      case 'topic':
        return (paidTopicBank(this.bank, s.paidTopic) ?? { label: 'General trivia' }).label;
      case 'bigmin':
        return `${formatAmount(s.bigMinMicro)} ${t}`;
      case 'countdown': {
        const m = Math.round(s.bigCountdownMs / 60_000);
        return `${m} minute${m === 1 ? '' : 's'}`;
      }
      case 'bigsplit':
        return splitsText(s.bigSplitsBps);
    }
  }

  private settingsDeps(): SettingsDeps {
    return {
      isAdmin: (userId) => this.admins.isAdmin(userId, this.groupId),
      current: (key) => this.settingValue(key),
      apply: (key, args) => this.applySetting(key, args),
      cancel: (kind) => this.cancelGame(kind),
      startTest: () => this.startTestRound(),
      startDad: () => this.startDad(''),
      topics: () => listTopics(this.bank).map((x) => ({ key: x.key, label: x.label })),
    };
  }

  /** Shared by /cancelround, /cancelbig and the /settings cancel buttons. */
  cancelGame(kind: CancelKind): string {
    if (kind === 'round') {
      if (this.dad?.isActive()) {
        this.dad.cancel();
        return `Cancelling ${DAD_NAME}. Nobody paid to play, so nothing to refund.`;
      }
      if (!this.game || !this.game.isRunning() || this.game.title.startsWith(OPEN_TAB)) return 'No paid round is running. (Use /cancelbig for an Open Tab.)';
      this.game.cancel();
      if (isTestTitle(this.game.title)) return 'Cancelling the test round. Nothing was charged.';
      return 'Cancelling the round. Refund lines will follow.';
    }
    if (this.big) {
      this.endBigLobby(true).catch((e) => console.error(e));
      return 'Open Tab countdown cancelled. The pool stays for the next one.';
    }
    if (this.game?.isRunning() && this.game.title.startsWith(OPEN_TAB)) {
      this.game.cancel();
      return 'Cancelling the Open Tab. The pool stays for the next one.';
    }
    return 'No Open Tab in progress.';
  }

  /** Shared by the typed setter commands and /settings. Returns the reply text. */
  applySetting(key: SettingKey, args: string): string {
    // No value typed (e.g. tapped from the command menu): show the current value, change nothing.
    if (!args.trim()) return `Current: ${this.settingValue(key)}. Send the command with a new value to change it, or use /settings.`;
    switch (key) {
      case 'price': {
        const v = parseAmount(args);
        if (v === null || v <= 0) return 'Usage: /setprice 0.25';
        this.store.setSetting('entryPriceMicro', String(v));
        return `Cost to play set to ${formatAmount(v)} ${this.config.token} per entry.`;
      }
      case 'min': {
        const v = parseAmount(args);
        if (v === null || v <= 0) return 'Usage: /setmin 1.00';
        this.store.setSetting('minPotMicro', String(v));
        this.scheduleAutoStart();
        return `Pot needed to start set to ${formatAmount(v)} ${this.config.token}.`;
      }
      case 'cut': {
        const v = percentToBps(args);
        if (v === null || v > 5000) return 'Usage: /setcut 5   (percent, 0-50)';
        this.store.setSetting('cutBps', String(v));
        return `Your cut set to ${args.replace(/%$/, '')}%.`;
      }
      case 'bigmin': {
        const v = parseAmount(args);
        if (v === null || v <= 0) return 'Usage: /setbigmin 50';
        this.store.setSetting('bigMinMicro', String(v));
        this.maybeTriggerBig();
        return `Open Tab: sponsor pot to start set to ${formatAmount(v)} ${this.config.token}.`;
      }
      case 'countdown': {
        const m = Number(args);
        if (!Number.isInteger(m) || m < 1 || m > 120) return 'Usage: /setcountdown 10   (minutes, 1-120)';
        this.store.setSetting('bigCountdownMs', String(m * 60_000));
        return `Open Tab: start delay set to ${m} minute${m === 1 ? '' : 's'}.`;
      }
      case 'topic': {
        const pick = paidTopicBank(this.bank, args);
        if (!pick) return `Unknown topic. Use general, or one of: ${this.topicNames()}.`;
        this.store.setSetting('paidTopic', pick.key);
        return pick.key === 'general' ? 'Paid rounds use general trivia.' : `Paid rounds use ${pick.label} (${pick.questions.length} in the bank).`;
      }
      case 'bigsplit': {
        const v = parseSplits(args);
        if (!v) return 'Usage: /setbigsplit 60 30 10   (1-3 descending percents totalling 100)';
        this.store.setSetting('bigSplitsBps', JSON.stringify(v));
        return `Open Tab: prize split set to ${splitsText(v)}.`;
      }
    }
  }

  private entryKeyboard(): InlineKeyboard {
    return new InlineKeyboard().copyText('Copy entry', tipLine(this.config.vaultUsername, this.s.entryPriceMicro, this.config.token));
  }

  private validTopics(): Set<string> {
    return new Set(listTopics(this.bank).map((t) => t.key));
  }

  private topicNames(): string {
    const names = listTopics(this.bank).map((t) => t.label);
    return names.length ? names.join(', ') : 'none in the bank';
  }

  private topicsText(): string {
    const paid = paidTopicBank(this.bank, this.s.paidTopic) ?? { label: 'General trivia', questions: this.bank };
    const next = funderTopicBank(this.bank, this.store.openFunderTopics().map((t) => t.topic));
    const lines = listTopics(this.bank).map((t) => `• ${esc(t.label)} (${t.count})`);
    return [
      '<b>Topics</b>',
      `Paid rounds: <b>${esc(paid.label)}</b> (general trivia, or one alternate topic).`,
      `Next Open Tab: <b>${esc(next.label)}</b>. Funders choose by adding a topic to the sponsor tip.`,
      `Example: <code>/tip 50 ${esc(this.config.token)} @${esc(this.config.vaultUsername)} ${esc(this.config.bigGameTag)} Science</code>`,
      lines.length ? lines.join('\n') : 'No alternate topics in the bank yet.',
    ].join('\n');
  }

  private isPrivate(ctx: Context): boolean {
    return ctx.chat?.type === 'private';
  }

  /** No amounts. The trivia group never shows a locker balance or a draw. */
  private lockerPrivateText(): string {
    return 'Your locker is a private chat with me. Open this bot and use /locker there.';
  }

  /** A plain tip in private is that player's locker deposit. Sponsor and faucet tags still win. */
  private privateDeposit(tip: ParsedTip, privateChat: boolean): ParsedTip {
    if (!privateChat || tip.tagged || tip.dadTagged || tip.faucetTagged || tip.lockerTagged) return tip;
    return { ...tip, lockerTagged: true };
  }

  private lockerText(username: string): string {
    const view = lockerOf(this.store, username);
    const token = this.config.token;
    const lines = [
      `${at(username)} locker: ${money(view.availableMicro, token)} available.`,
      view.reservedMicro > 0
        ? `${money(view.reservedMicro, token)} is reserved for a draw the vault has not confirmed. On the books: ${money(view.balanceMicro, token)}.`
        : `On the books: ${money(view.balanceMicro, token)}.`,
      'Your coins only. This is not a loan. No interest. Nobody else can draw them.',
      `Tip the vault with <code>${esc(this.config.lockerTag)}</code> to add coins. /draw sends part of them back.`,
      `Faucet: ${money(faucetPool(this.store), token)}, donated only. A rinsed locker can /drip ${formatAmount(this.config.faucetDripMicro)} ${token}.`,
    ];
    return lines.join('\n');
  }

  private faucetText(): string {
    const token = this.config.token;
    return [
      `Faucet: ${money(faucetAvailable(this.store), token)} available (${money(faucetPool(this.store), token)} donated).`,
      `Donate with <code>/tip AMOUNT ${esc(token)} @${esc(this.config.vaultUsername)} ${esc(this.config.faucetTag)}</code>.`,
      'That tag is opt-in. A tip without it does not enter the faucet, and locker balances are never moved in.',
      `One drip is ${formatAmount(this.config.faucetDripMicro)} ${token}, for a locker already rinsed to zero.`,
    ].join('\n');
  }

  private drawText(result: ReturnType<typeof requestDraw>): string {
    const token = this.config.token;
    if (result.status === 'ok') {
      return [
        `${at(result.username)} draw ${money(result.amountMicro, token)}.`,
        'The vault account sends this through @cctip_bot:',
        `<code>${result.tipLine}</code>`,
        'Your balance drops when that tip is confirmed. This is not a loan.',
      ].join('\n');
    }
    if (result.status === 'over') return `That draw is more than your available locker balance (${money(result.availableMicro, token)}).`;
    if (result.status === 'pending') return 'You already have a draw waiting on the vault. It has to be confirmed before another.';
    return 'Usage: /draw 1.00';
  }

  private dripText(result: ReturnType<typeof requestDrip>): string {
    const token = this.config.token;
    if (result.status === 'ok') {
      return [
        `${at(result.username)} drip ${money(result.amountMicro, token)} from the faucet.`,
        'The vault account sends this through @cctip_bot:',
        `<code>${result.tipLine}</code>`,
        'The faucet drops when that tip is confirmed. Your locker balance is not touched.',
      ].join('\n');
    }
    if (result.status === 'balance') return `You still have locker coins (${money(result.availableMicro, token)} available). A drip is only when that balance is zero.`;
    if (result.status === 'empty') return 'The faucet is empty. Only donated coins can be dripped.';
    if (result.status === 'short') return `The faucet has ${money(result.poolAvailableMicro, token)}, less than one ${money(result.dripMicro, token)} drip.`;
    if (result.status === 'locked') return 'You already took a drip. Add coins to your locker and draw them back to zero before another.';
    if (result.status === 'pending') return 'You already have a drip waiting on the vault. It has to be confirmed before another.';
    return `Tip the vault with ${this.config.lockerTag} first. A drip is for a locker you have already rinsed to zero.`;
  }

  /** True when the message is a vault payout confirmation (matched or not). */
  private async settlePayout(text: string, dedupeKey: string, ctx?: Context): Promise<boolean> {
    const payout = parseVaultPayout(text, { vaultUsername: this.config.vaultUsername, token: this.config.token, tag: this.config.bigGameTags });
    if (!payout) return false;
    const triviaPending = this.store.pendingPayouts().map((p) => ({
      id: p.id,
      roundId: p.round_id,
      username: p.username,
      amountMicro: p.amount_micro,
    }));
    const noteTo = async (note: string) => {
      if (ctx && !this.inGroup(ctx)) await ctx.reply(note, { parse_mode: 'HTML' });
      if (this.groupId !== null) await this.say(note);
      else if (ctx && this.inGroup(ctx)) await ctx.reply(note, { parse_mode: 'HTML' });
    };
    // Prize and refund lines keep the confirmation. A locker draw is only considered when this tip is not one of those.
    if (matchVaultPayout(triviaPending, this.config.vaultUsername, payout)) {
      const settled = applyVaultPayout(this.store, this.config.vaultUsername, payout, dedupeKey);
      if (!settled) {
        if (ctx) await ctx.reply('That vault tip was already counted, or it does not match a pending payout.');
        return true;
      }
      const kind = this.store.payouts(settled.roundId).find((p) => p.id === settled.id)?.kind;
      const verb = kind === 'refund' ? 'Refunded in the group' : 'Paid in the group';
      await noteTo(`${verb}: ${at(settled.username)} ${money(settled.amountMicro, this.config.token)} (round #${settled.roundId}).`);
      return true;
    }
    const locker = confirmOutgoing(this.store, this.config.vaultUsername, payout, dedupeKey);
    if (locker.status === 'draw' || locker.status === 'drip') {
      if (ctx && !this.inGroup(ctx)) {
        const note =
          locker.status === 'draw'
            ? `Locker draw confirmed: ${at(locker.username)} ${money(locker.amountMicro, this.config.token)}. Balance ${money(locker.balanceMicro, this.config.token)}.`
            : `Faucet drip confirmed: ${at(locker.username)} ${money(locker.amountMicro, this.config.token)}. Faucet ${money(locker.poolMicro, this.config.token)}.`;
        await ctx.reply(note, { parse_mode: 'HTML' });
      }
      return true;
    }
    if (locker.status === 'duplicate') {
      if (ctx) await ctx.reply('That vault tip was already counted, or it does not match a pending payout.');
      return true;
    }
    const settled = applyVaultPayout(this.store, this.config.vaultUsername, payout, dedupeKey);
    if (!settled) {
      if (ctx) await ctx.reply('That vault tip was already counted, or it does not match a pending payout.');
      return true;
    }
    const kind = this.store.payouts(settled.roundId).find((p) => p.id === settled.id)?.kind;
    const verb = kind === 'refund' ? 'Refunded in the group' : 'Paid in the group';
    await noteTo(`${verb}: ${at(settled.username)} ${money(settled.amountMicro, this.config.token)} (round #${settled.roundId}).`);
    return true;
  }

  async handleTip(parsed: ParsedTip, key: string, source: 'direct' | 'forward' | 'admin', ctx?: Context): Promise<void> {
    const routed = routeConfirmedTip(this.store, this.s, parsed, key, source, Date.now(), this.validTopics());
    // Outside the group (e.g. a DM forward) answer the sender directly; group gets the public notice.
    const reply = (t: string) => (ctx && !this.inGroup(ctx) ? ctx.reply(t, { parse_mode: 'HTML' }) : Promise.resolve());
    if (routed.dest === 'locker' || routed.dest === 'faucet') {
      if (routed.outcome.status === 'duplicate') {
        if (ctx) await ctx.reply('That tip was already counted.');
        return;
      }
      if (!ctx || this.inGroup(ctx)) return;
      const t =
        routed.dest === 'locker'
          ? `Locker: ${at(routed.outcome.sender)} +${money(routed.outcome.amountMicro, this.config.token)}. Yours only. Balance ${money(routed.outcome.balanceMicro, this.config.token)}.`
          : `${at(routed.outcome.sender)} donated ${money(routed.outcome.amountMicro, this.config.token)} to the faucet. Locker balances were not touched. Faucet: ${money(routed.outcome.poolMicro, this.config.token)}.`;
      await ctx.reply(t, { parse_mode: 'HTML' });
      return;
    }
    const out = routed.outcome;
    if (out.status === 'duplicate') {
      if (ctx) await ctx.reply('That tip was already counted.');
      return;
    }
    if (out.status === 'entry') {
      const t = `Entry received: ${at(out.sender)} +${money(out.amountMicro, this.config.token)} = ${out.entries} entr${out.entries === 1 ? 'y' : 'ies'}. You're in.`;
      await reply(t);
      if (this.groupId !== null) await this.say(t);
      this.scheduleAutoStart();
    } else if (out.status === 'dad_sponsor') {
      const t = `${at(out.sender)} sponsored ${money(out.amountMicro, this.config.token)} to the ${DAD_NAME} prize (donation only, no entries). ${dadPrizeLine(out.poolMicro, this.config.token)}`;
      await reply(t);
      if (this.groupId !== null) await this.say(t);
    } else {
      const s = this.s;
      const topicNote = out.topic
        ? ` Topic: ${esc(funderTopicBank(this.bank, [out.topic]).label)}.`
        : out.ignoredTopic
          ? ` "${esc(out.ignoredTopic)}" is not a topic, so it was not added.`
          : '';
      const t = `${at(out.sender)} sponsored ${money(out.amountMicro, this.config.token)} to the Open Tab pool (donation only, no entries). Pool: ${money(out.poolMicro, this.config.token)} / ${money(s.bigMinMicro, this.config.token)}.${topicNote}`;
      await reply(t);
      if (this.groupId !== null) await this.say(t);
      this.maybeTriggerBig();
    }
  }

  // ---------------- Degens Against Decency ----------------

  /** Trivia rules plus the Degens Against Decency block (with the current sponsored prize). */
  private fullRules(): string {
    return rulesText(this.s, this.config, [
      dadRulesBlock({
        target: this.dadTarget(),
        poolMicro: this.store.dadPoolBalance(),
        token: this.config.token,
        vaultUsername: this.config.vaultUsername,
        dadTag: this.config.dadTag,
      }),
    ]);
  }

  private dadTarget(): number {
    const v = Number(this.store.getSetting('dadTarget'));
    return Number.isInteger(v) && v > 0 ? clampTarget(v) : DEFAULT_TARGET;
  }

  private dadDeck(): DadDeck {
    if (!this.dadDeckCache) this.dadDeckCache = loadDeck(this.config.dadDeckPath);
    return this.dadDeckCache;
  }

  /**
   * Opens a Degens Against Decency lobby in the game group. Free to play: nothing is charged, ever.
   * Needs Mini App mode, because hands must stay private and the group chat cannot show them.
   * `args` may set the target score (1-15), remembered for next time. Returns an error, or null.
   */
  startDad(args: string): string | null {
    if (!this.miniApp || !this.linkConfig()) return DAD_NEEDS_MINIAPP;
    if (this.groupId === null) return 'No game group yet: add me to your group first.';
    const a = args.trim();
    if (a) {
      const n = Number(a);
      if (!Number.isInteger(n) || n < MIN_TARGET || n > MAX_TARGET) return `Usage: /dad 5   (points to win, ${MIN_TARGET}-${MAX_TARGET})`;
      this.store.setSetting('dadTarget', String(n));
    }
    if (this.busy()) return 'A game is already in progress.';
    if (this.autoTimer) return 'A paid round is about to start. Run this after it.';
    let deck: DadDeck;
    try {
      deck = this.dadDeck();
    } catch (e) {
      console.error('dad deck failed', (e as Error).message);
      return 'The card deck did not load. Check data/dad-deck.json.';
    }
    const link = this.linkConfig()!;
    const runner: DadRunner = new DadRunner(
      Math.floor(Date.now() / 1000) * 100 + (++this.dadSeq % 100),
      {
        io: {
          say: (text, kb) => this.say(text, kb ? { reply_markup: kb } : {}),
          edit: (id, text, kb) =>
            this.bot.api.editMessageText(this.chatId, id, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) }),
          openButton: () => ({ label: 'Open your hand', url: miniAppLink(link, null) }),
        },
        store: this.store,
        deck,
        token: this.config.token,
        vaultUsername: this.config.vaultUsername,
        dadTag: this.config.dadTag,
        payoutDecimals: this.s.payoutDecimals,
        lobbyMs: this.config.dadLobbyMs,
        submitMs: this.config.dadSubmitMs,
        judgeMs: this.config.dadJudgeMs,
        betweenMs: this.opts.dadBetweenMs,
        rng: this.opts.rng,
        onEnd: () => {
          if (this.dad === runner) this.dad = null;
          this.afterGame();
        },
      },
      this.dadTarget(),
    );
    this.dad = runner;
    runner.openLobby().catch((e) => {
      console.error('dad lobby failed', e);
      runner.cancel();
    });
    return null;
  }

  /** The live Degens Against Decency game, for tests and the Mini App. */
  currentDad(): DadRunner | null {
    return this.dad;
  }

  dadView(u: DadUser): DadView | null {
    return this.dad?.isActive() ? this.dad.view(u) : null;
  }

  dadJoin(u: DadUser): { ok: boolean; message: string } {
    if (!this.dad?.isActive()) return { ok: false, message: 'No game to join.' };
    const r = this.dad.join(u);
    return { ok: r === 'joined' || r === 'already', message: dadJoinToast(r) };
  }

  dadPlay(u: DadUser, gameId: number, round: number, cardId: string): { ok: boolean; code?: string; message: string } {
    if (!this.dad || this.dad.gameId !== gameId) return { ok: false, code: 'closed', message: 'This game is over.' };
    return this.dad.play(u, round, cardId);
  }

  dadPick(u: DadUser, gameId: number, round: number, index: number): { ok: boolean; code?: string; message: string } {
    if (!this.dad || this.dad.gameId !== gameId) return { ok: false, code: 'closed', message: 'This game is over.' };
    return this.dad.pick(u, round, index);
  }

  // ---------------- paid rounds ----------------

  private busy(): boolean {
    return !!this.big || !!this.game?.isRunning() || !!this.dad?.isActive();
  }

  private scheduleAutoStart(): void {
    const s = this.s;
    if (!s.autoStart || this.autoTimer || this.busy() || this.groupId === null) return;
    const n = this.store.entrants(s.entryPriceMicro).length;
    if (!paidRoundReady(n, s.entryPriceMicro, s.cutBps, s.minPotMicro)) return;
    this.say(`Pot's ready. Round starts in ${AUTO_START_DELAY_MS / 1000}s. Last call for entries.`, { reply_markup: this.entryKeyboard() }).catch(() => undefined);
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      const err = this.startPaidRound();
      if (err) this.say(esc(err)).catch(() => undefined);
    }, AUTO_START_DELAY_MS);
  }

  /** Returns an error string, or null when the round started. */
  startPaidRound(): string | null {
    if (this.busy()) return 'A game is already in progress.';
    const s = this.s;
    const entrants = this.store.entrants(s.entryPriceMicro);
    if (!paidRoundReady(entrants.length, s.entryPriceMicro, s.cutBps, s.minPotMicro)) {
      const p = computePot(entrants.length, s.entryPriceMicro, s.cutBps);
      return `Pot is ${formatAmount(p.potMicro)} ${this.config.token}; it needs ${formatAmount(s.minPotMicro)} to start.`;
    }
    const topic = paidTopicBank(this.bank, s.paidTopic) ?? { key: 'general', label: 'General trivia', questions: this.bank };
    const questions = pickRound(topic.questions, s.questionsPerRound);
    const pot = computePot(entrants.length, s.entryPriceMicro, s.cutBps);
    const roundId = this.store.tx(() => {
      const id = this.store.createRound({ kind: 'paid', status: 'running', entryPriceMicro: s.entryPriceMicro, cutBps: s.cutBps, grossMicro: pot.grossMicro, potMicro: pot.potMicro });
      for (const e of entrants) {
        this.store.addBalance(e.username, -s.entryPriceMicro);
        this.store.addRoundPlayer(id, e.username, e.user_id, s.entryPriceMicro);
      }
      return id;
    });
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    const link = this.linkConfig();
    const kb = link ? groupPlayKeyboard(link, roundId) : undefined;
    const header = `<b>Round #${roundId}. Phones down, brains on.</b>\nPot: ${money(pot.potMicro, this.config.token)} · Topic: ${esc(topic.label)} · ${entrants.length} player${entrants.length === 1 ? '' : 's'}: ${entrants.map((e) => at(e.username)).join(', ')}\n${questions.length} questions, ${Math.round(s.questionMs / 1000)}s each. Entrants only.`;
    const progress = this.progressUpdater(header, kb);
    const game = new TriviaGame(
      this.bot.api,
      this.chatId,
      roundId,
      `Round #${roundId}`,
      entrants.map((e) => e.username),
      questions,
      s.questionMs,
      this.gameOptions({ playerIds: new Map(entrants.map((e) => [e.username.toLowerCase(), e.user_id])), onQuestion: progress.onQuestion }),
    );
    this.game = game;
    const intro = kb ? `${header}\nTap <b>Play now</b> to open the game. First question in ${Math.round(this.config.miniAppLeadMs / 1000)}s.` : header;
    this.say(intro, kb ? { reply_markup: kb } : {})
      .then((m) => {
        progress.setMessage(m.message_id);
        return game.run();
      })
      .then((res) => {
        progress.finish();
        return this.finishPaid(roundId, pot.potMicro, res);
      })
      .catch(async (e) => {
        console.error('round failed', e);
        game.cancel();
        await this.finishPaid(roundId, pot.potMicro, { cancelled: true, standings: [], questionCount: 0 });
      });
    return null;
  }

  /**
   * Free test round: starts now with zero entrants and ignores the minimum pot. Anyone in the group may
   * answer (chat buttons or the Mini App). Nothing is stored: no round row, no charges, no payouts.
   * Returns an error string, or null when the round started.
   */
  startTestRound(): string | null {
    if (this.busy()) return 'A game is already in progress.';
    if (this.groupId === null) return 'No game group yet: add me to your group first.';
    const s = this.s;
    const topic = paidTopicBank(this.bank, s.paidTopic) ?? { key: 'general', label: 'General trivia', questions: this.bank };
    const questions = pickRound(topic.questions, s.questionsPerRound);
    if (!questions.length) return 'No questions in the bank for that topic.';
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    const roundId = this.testIds.next();
    const link = this.linkConfig();
    const kb = link ? groupPlayKeyboard(link, roundId) : undefined;
    const header = testRoundIntro({
      questions: questions.length,
      seconds: Math.round(s.questionMs / 1000),
      miniApp: !!kb,
      leadSeconds: Math.round(this.config.miniAppLeadMs / 1000),
    });
    const progress = this.progressUpdater(`<b>${TEST_ROUND_TITLE}</b>`, kb);
    // No entrants: openJoin lets anyone with a username join on their first answer, in both modes.
    const game = new TriviaGame(this.bot.api, this.chatId, roundId, TEST_ROUND_TITLE, [], questions, s.questionMs, this.gameOptions({ openJoin: true, onQuestion: progress.onQuestion }));
    this.game = game;
    this.say(header, kb ? { reply_markup: kb } : {})
      .then((m) => {
        progress.setMessage(m.message_id);
        return game.run();
      })
      .then((res) => {
        progress.finish();
        return this.finishTest(res);
      })
      .catch(async (e) => {
        console.error('test round failed', e);
        game.cancel();
        await this.finishTest({ cancelled: true, standings: [], questionCount: 0 });
      });
    return null;
  }

  private async finishTest(res: GameResult): Promise<void> {
    try {
      if (res.cancelled) {
        await this.say(TEST_ROUND_CANCELLED);
        return;
      }
      await this.say(leaderboardText(`${TEST_ROUND_TITLE} results`, res.standings, res.questionCount));
      await this.say(TEST_ROUND_ENDED);
    } finally {
      this.game = null;
      this.afterGame();
    }
  }

  private async finishPaid(roundId: number, potMicro: number, res: GameResult): Promise<void> {
    const players = this.store.roundPlayers(roundId);
    const refund = async (why: string, status: string) => {
      const awards = players.map((p) => ({ username: p.username, amountMicro: p.charged_micro, place: 0 }));
      this.store.tx(() => {
        for (const a of awards) this.store.addPayout(roundId, a.username, a.amountMicro, null, 'refund');
        this.store.setRoundStatus(roundId, status, true);
      });
      await this.say(`${why}\n\n${payoutBlock(roundId, awards, this.config.token, 'refund')}`);
    };
    try {
      if (res.cancelled) {
        await refund(`<b>Round #${roundId} cancelled.</b>`, 'cancelled');
        return;
      }
      for (const st of res.standings) this.store.setResult(roundId, st.username, st.score, st.totalMs);
      const alloc = allocatePrizes(res.standings, potMicro, [10000], this.s.payoutDecimals);
      await this.say(leaderboardText(`Round #${roundId} results`, res.standings, res.questionCount));
      if (!alloc.awards.length) {
        await refund('Nobody got a single one right. All that screen time and not one point on the board. No winner, so entries are refunded.', 'nowinner');
        return;
      }
      this.store.tx(() => {
        for (const a of alloc.awards) this.store.addPayout(roundId, a.username, a.amountMicro, a.place, 'prize');
        this.store.setRoundStatus(roundId, 'completed', true);
      });
      const winners = alloc.awards.map((a) => at(a.username)).join(', ');
      const tie = alloc.awards.length > 1 ? ` (exact tie, pot split ${alloc.awards.length} ways)` : '';
      const brag = alloc.awards.length > 1 ? 'Great minds, same milliseconds.' : 'Smartest person in the room, apparently.';
      await this.say(
        `Winner${alloc.awards.length > 1 ? 's' : ''}: ${winners}${tie}. ${brag}\n\n${payoutBlock(roundId, alloc.awards, this.config.token, 'prize')}` +
          (alloc.remainderMicro > 0 ? `\n<i>Unallocated rounding: ${money(alloc.remainderMicro, this.config.token)} stays in the vault.</i>` : ''),
      );
    } finally {
      this.game = null;
      this.afterGame();
    }
  }

  private afterGame(): void {
    // A Big Game that became ready during a paid round goes first; then paid auto start.
    setTimeout(() => {
      this.maybeTriggerBig();
      this.scheduleAutoStart();
    }, 5_000);
  }

  // ---------------- Big Game ----------------

  maybeTriggerBig(): void {
    if (this.groupId === null) return;
    const s = this.s;
    const pool = this.store.poolBalance();
    const ready = shouldTriggerBigGame({
      poolMicro: pool,
      minMicro: s.bigMinMicro,
      phase: this.big ? 'countdown' : this.game?.isRunning() && this.game.title.startsWith(OPEN_TAB) ? 'running' : 'idle',
      otherGameRunning: !!this.game?.isRunning() || !!this.dad?.isActive(),
    });
    if (!ready) return;
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    this.openBigLobby(pool).catch((e) => console.error('big lobby failed', e));
  }

  private async openBigLobby(poolMicro: number): Promise<void> {
    const s = this.s;
    const { roundId, topic } = this.store.tx(() => {
      const id = this.store.createRound({ kind: 'big', status: 'lobby', potMicro: poolMicro, grossMicro: poolMicro });
      this.store.poolAdd(-poolMicro, 'reserve', id); // reserve the pool for this game
      const names = this.store.claimFunderTopics(id);
      return { roundId: id, topic: funderTopicBank(this.bank, names) };
    });
    const endsAt = Date.now() + s.bigCountdownMs;
    const lobby = new BigGameLobby();
    const kb = new InlineKeyboard().text('Join free', `j:${roundId}`);
    const lobbyLink = this.linkConfig();
    if (lobbyLink) kb.row().url('Open Degen Arena', miniAppLink(lobbyLink, roundId));
    const render = () =>
      bigAnnouncementText({
        roundId,
        poolMicro,
        token: this.config.token,
        msLeft: endsAt - Date.now(),
        joined: lobby.count(),
        splitsBps: s.bigSplitsBps,
        questions: Math.min(s.questionsPerRound, topic.questions.length),
        topic: topic.label,
      });
    const msg = await this.say(render(), { reply_markup: kb });
    await this.bot.api.pinChatMessage(this.chatId, msg.message_id, { disable_notification: false }).catch(() => undefined);
    const tick = setInterval(() => {
      this.bot.api.editMessageText(this.chatId, msg.message_id, render(), { parse_mode: 'HTML', reply_markup: kb }).catch(() => undefined);
    }, COUNTDOWN_TICK_MS);
    const end = setTimeout(() => this.endBigLobby(false).catch((e) => console.error(e)), s.bigCountdownMs);
    this.big = { roundId, messageId: msg.message_id, endsAt, poolMicro, topic, lobby, tick, end };
  }

  private async endBigLobby(cancelled: boolean): Promise<void> {
    const st = this.big;
    if (!st) return;
    this.big = null;
    clearInterval(st.tick);
    clearTimeout(st.end);
    st.lobby.close();
    await this.bot.api.unpinChatMessage(this.chatId, st.messageId).catch(() => undefined);
    await this.bot.api.editMessageReplyMarkup(this.chatId, st.messageId, { reply_markup: undefined }).catch(() => undefined);

    const releasePool = (status: string) =>
      this.store.tx(() => {
        this.store.poolAdd(st.poolMicro, 'release', st.roundId);
        this.store.releaseFunderTopics(st.roundId);
        this.store.setRoundStatus(st.roundId, status, true);
      });

    if (cancelled || st.lobby.count() === 0) {
      releasePool('cancelled');
      if (!cancelled) await this.say('Nobody showed up to the Open Tab. Free money, zero takers. The pool carries over.');
      this.afterGame();
      return;
    }
    const s = this.s;
    this.store.tx(() => {
      for (const [u, id] of st.lobby.entries()) this.store.addRoundPlayer(st.roundId, u, id, 0);
      this.store.setRoundStatus(st.roundId, 'running');
    });
    const players = st.lobby.usernames();
    const questions = pickRound(st.topic.questions, s.questionsPerRound);
    const link = this.linkConfig();
    const kb = link ? groupPlayKeyboard(link, st.roundId) : undefined;
    const header = `<b>Open Tab #${st.roundId} is live.</b> ${players.length} player${players.length === 1 ? '' : 's'}. Prize pool ${money(st.poolMicro, this.config.token)}. Topic: ${esc(st.topic.label)}. ${FREE_TO_PLAY}`;
    const progress = this.progressUpdater(header, kb);
    const game = new TriviaGame(
      this.bot.api,
      this.chatId,
      st.roundId,
      `Open Tab #${st.roundId}`,
      players,
      questions,
      s.questionMs,
      // Free game: in the Mini App anyone in the group with a username can still hop in while it runs.
      this.gameOptions({ openJoin: !!link, playerIds: new Map(st.lobby.entries()), onQuestion: progress.onQuestion }),
    );
    this.game = game;
    const liveMsg = await this.say(
      kb ? `${header}\nTap <b>Play now</b> to open the game. Anyone can still join free. First question in ${Math.round(this.config.miniAppLeadMs / 1000)}s.` : header,
      kb ? { reply_markup: kb } : {},
    );
    progress.setMessage(liveMsg.message_id);
    let res: GameResult;
    try {
      res = await game.run();
    } catch (e) {
      console.error('big game failed', e);
      res = { cancelled: true, standings: [], questionCount: 0 };
    }
    progress.finish();
    // Players who joined free from the Mini App mid-game get a round row so their result is recorded.
    this.store.tx(() => {
      for (const [u, id] of game.lateJoiners()) this.store.addRoundPlayer(st.roundId, u, id, 0);
    });
    try {
      if (res.cancelled) {
        releasePool('cancelled');
        await this.say(`Open Tab #${st.roundId} was cancelled. The pool carries over.`);
        return;
      }
      for (const r of res.standings) this.store.setResult(st.roundId, r.username, r.score, r.totalMs);
      const alloc = allocatePrizes(res.standings, st.poolMicro, s.bigSplitsBps, s.payoutDecimals);
      this.store.tx(() => {
        for (const a of alloc.awards) this.store.addPayout(st.roundId, a.username, a.amountMicro, a.place, 'prize');
        if (alloc.remainderMicro > 0) this.store.poolAdd(alloc.remainderMicro, 'unallocated', st.roundId);
        this.store.setRoundStatus(st.roundId, alloc.awards.length ? 'completed' : 'nowinner', true);
      });
      await this.say(leaderboardText(`Open Tab #${st.roundId} results`, res.standings, res.questionCount));
      if (!alloc.awards.length) {
        await this.say('Nobody got one right. The whole pool carries over to the next Open Tab.');
        return;
      }
      const places = alloc.awards.map((a) => `#${a.place} ${at(a.username)}: ${money(a.amountMicro, this.config.token)}`).join('\n');
      await this.say(
        `<b>Open Tab winners</b>\n${places}\n\n${payoutBlock(st.roundId, alloc.awards, this.config.token, 'prize')}` +
          (alloc.remainderMicro > 0 ? `\n<i>${money(alloc.remainderMicro, this.config.token)} unallocated (rounding/unused places) returns to the pool.</i>` : ''),
      );
    } finally {
      this.game = null;
      this.afterGame();
    }
  }

  /** Sets the logo as the bot's profile photo, but only when it has none (avoids piling up photos on every restart). */
  private async ensureProfilePhoto(): Promise<void> {
    try {
      const me = this.botId ?? (await this.bot.api.getMe()).id;
      this.botId = me;
      const photos = await this.bot.api.getUserProfilePhotos(me, { limit: 1 });
      if (photos.total_count > 0 || !existsSync(LOGO_PATH)) return;
      await this.bot.api.setMyProfilePhoto({ type: 'static', photo: new InputFile(LOGO_PATH) } as never);
      console.log('Profile photo set from assets/logo.jpg.');
    } catch (e) {
      console.warn('Could not set profile photo:', (e as Error).message);
    }
  }

  async start(): Promise<void> {
    // Short menus on purpose: hidden commands (/pot, /bigpool, /setprice, ...) still work when typed.
    const everyone = this.playerCommands();
    const adminOnly = ADMIN_MENU_EXTRA;
    await this.bot.api.setMyCommands(everyone);
    // BotFather-equivalent settings. Failures (e.g. rate limits) are harmless.
    await this.bot.api.setMyCommands([...everyone, ...adminOnly], { scope: { type: 'all_chat_administrators' } }).catch(() => undefined);
    await this.bot.api.setMyDefaultAdministratorRights({ rights: DEFAULT_GROUP_ADMIN_RIGHTS }).catch(() => undefined);
    // Keep the bot's public profile in sync with the brand.
    await this.bot.api.setMyName('Degen Arena').catch(() => undefined);
    await this.bot.api.setMyShortDescription(SHORT_DESCRIPTION).catch((e) => console.warn('Could not set the short description:', (e as Error).message));
    await this.bot.api.setMyDescription(LONG_DESCRIPTION).catch((e) => console.warn('Could not set the description:', (e as Error).message));
    await this.ensureProfilePhoto();
    await this.bot.init(); // fetches the bot username used in t.me Mini App links
    if (this.config.publicUrl) {
      // Menu button in private chats opens the Mini App directly (web_app is allowed there).
      await this.bot.api
        .setChatMenuButton({ menu_button: { type: 'web_app', text: 'Play', web_app: { url: this.config.publicUrl } } })
        .catch((e) => console.warn('Could not set the menu button:', (e as Error).message));
      console.log(`Mini App mode: rounds are played at ${this.config.publicUrl} (${this.config.miniAppShortName ? `t.me/<bot>/${this.config.miniAppShortName}` : 'Main Mini App link'}).`);
    } else {
      console.log('PUBLIC_URL not set: rounds are answered in the chat.');
    }
    const notes = this.recover();
    if (notes.length && this.groupId !== null) await this.say(notes.map(esc).join('\n')).catch(() => undefined);
    if (this.groupId === null) console.log('No game group yet: waiting to be added to a group.');
    else {
      await this.ensureWelcome().catch((e) => console.warn('Welcome failed:', (e as Error).message));
      void this.maybeAdminTip();
    }
    void this.bot.start({
      allowed_updates: ['message', 'callback_query', 'my_chat_member'],
      onStart: (me) => {
        this.botId = me.id;
        console.log(`Degen Arena running as @${me.username}`);
      },
    });
    setTimeout(() => {
      this.maybeTriggerBig();
      this.scheduleAutoStart();
    }, 3_000);
  }
}

