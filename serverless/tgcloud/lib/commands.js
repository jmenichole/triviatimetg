// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Text commands. Pure routing over the engine, so tests can drive it with a fake deps.

import { mainKeyboard, mainText } from './adminMenu.js';
import { DEFAULTS } from './config.js';
import { BRAND_NAME } from './brand.js';
import * as E from './engine.js';
import { formatAmount, parseAmount } from './money.js';
import { listTopics } from './questions.js';
import * as T from './texts.js';

/** "/cmd@bot arg1 arg2" -> { cmd, args, rest } or null. Commands addressed to another bot are ignored. */
export function parseCommand(text, botUsername) {
  const m = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  if (m[2] && botUsername && m[2].toLowerCase() !== String(botUsername).toLowerCase()) return null;
  const rest = (m[3] ?? '').trim();
  return { cmd: m[1].toLowerCase(), args: rest ? rest.split(/\s+/) : [], rest };
}

/** Player menu. Every round is free. */
export function playerCommands(s) {
  return [
    { command: 'play', description: 'Open the game (free)' },
    { command: 'pot', description: 'Prize pot and how to grow it' },
    { command: 'sponsor', description: `Sponsor a game (from ${formatAmount(s.sponsorMinMicro)} ${s.token})` },
    { command: 'rules', description: 'How it works' },
    { command: 'feedback', description: 'Send a bug or an idea' },
  ];
}
export const PLAYER_COMMANDS = playerCommands(DEFAULTS);
export function adminCommands(s) {
  return [
    ...playerCommands(s),
    { command: 'settings', description: 'Settings (buttons)' },
    { command: 'adminhelp', description: 'Admin cheat sheet' },
    { command: 'welcome', description: 'Post and pin the how-to-play post' },
    { command: 'testround', description: 'Free test game' },
    { command: 'startround', description: 'Start a free round for the pot' },
    { command: 'pending', description: 'Unpaid payout lines' },
    { command: 'markpaid', description: 'Mark a payout paid' },
  ];
}
export const ADMIN_COMMANDS = adminCommands(DEFAULTS);

const ADMIN_ONLY = new Set(['startround', 'testround', 'cancelgame', 'fund', 'credit', 'pending', 'markpaid', 'settings', 'set', 'chatid', 'welcome', 'adminhelp']);

/** Command menus: players everywhere and in the game group, the admin list for the group's admins. */
export async function registerCommands(deps, chatId) {
  const s = await E.settings(deps);
  await deps.api.setMyCommands({ commands: playerCommands(s) }).catch(() => undefined);
  if (chatId) {
    await deps.api.setMyCommands({ commands: playerCommands(s), scope: { type: 'chat', chat_id: chatId } }).catch(() => undefined);
    await deps.api.setMyCommands({ commands: adminCommands(s), scope: { type: 'chat_administrators', chat_id: chatId } }).catch(() => undefined);
  }
}

/** Group /sponsor: run the setup in DM. If I can't DM them yet, hand them a button that opens it. */
async function sponsorFromGroup(deps, msg, amount) {
  const from = msg.from;
  const sent = await E.startSponsorDraft(deps, from, from.id, amount ?? null);
  const dm = await E.botLink(deps, '');
  if (sent) {
    await reply(deps, msg, 'Sponsor setup is in your DM. Finish it there.', dm ? { reply_markup: { inline_keyboard: [[{ text: 'Open DM', url: dm }]] } } : {});
    return;
  }
  const link = await E.botLink(deps, amount ? `sponsor_${amount}` : 'sponsor');
  await reply(deps, msg, "I can't DM you until you start me. Tap below, hit Start, and we go.", link ? { reply_markup: { inline_keyboard: [[{ text: 'Sponsor in DM', url: link }]] } } : {});
}

function isGroup(chat) {
  return chat?.type === 'group' || chat?.type === 'supergroup';
}

async function reply(deps, msg, text, extra = {}) {
  try {
    return await deps.api.sendMessage({ chat_id: msg.chat.id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  } catch (e) {
    console.warn('reply failed', e?.description ?? e?.message);
    return null;
  }
}

/** /set key value. Returns a reply line. */
export async function applySetting(deps, key, value, rest) {
  const s = await E.settings(deps);
  const save = (patch) => deps.store.saveSettings(patch);
  const amt = parseAmount(value ?? '');
  const int = Number(value);
  switch ((key ?? '').toLowerCase()) {
    case 'vault':
      if (!value) return 'Usage: /set vault USERNAME';
      await save({ vaultUsername: value.replace(/^@/, '').toLowerCase() });
      return `Vault: @${T.esc(value.replace(/^@/, '').toLowerCase())}`;
    case 'vaultname': {
      if (!rest) return 'Usage: /set vaultname NAME AS CWALLET SHOWS IT';
      const names = [...new Set([...s.vaultNames, rest.trim()])];
      await save({ vaultNames: names });
      return `Vault names: ${names.map(T.esc).join(', ')}`;
    }
    case 'vaultnames':
      await save({ vaultNames: [] });
      return 'Vault names cleared.';
    case 'tip':
      if (!amt) return 'Usage: /set tip 10 (the amount in the pot tip copy line)';
      await save({ potTipMicro: amt });
      return `Pot tip line: ${T.money(amt, s.token)}`;
    case 'sponsormin':
      if (!amt) return 'Usage: /set sponsormin 10';
      await save({ sponsorMinMicro: amt });
      return `Sponsor minimum: ${T.money(amt, s.token)}`;
    case 'floor':
      if (!amt) return 'Usage: /set floor 0.25';
      await save({ winnerFloorMicro: amt });
      return `Floor per winner: ${T.money(amt, s.token)}`;
    case 'lobby':
      if (!Number.isInteger(int) || int < 30 || int > 3600) return 'Lobby is seconds, 30-3600.';
      await save({ lobbySeconds: int });
      return `Lobby: ${int}s`;
    case 'minplayers':
      if (!Number.isInteger(int) || int < 2 || int > 50) return 'Min players is 2-50.';
      await save({ minPlayers: int });
      return `Min players: ${int}`;
    case 'newcutoff':
      if (!Number.isInteger(int) || int < 0) return 'Usage: /set newcutoff 8000000000 (0 turns it off)';
      await save({ newAccountIdCutoff: int });
      return int ? `Accounts with id above ${int} are too new to play.` : 'New-account check is off.';
    case 'seconds':
    case 'secs':
      if (!Number.isInteger(int) || int < 5 || int > 60) return 'Seconds per question: 5-60.';
      await save({ questionMs: int * 1000 });
      return `Per question: ${int}s`;
    case 'mode':
      if (value !== 'chat' && value !== 'miniapp') return 'Mode is chat or miniapp.';
      await save({ mode: value });
      return `Mode: ${value}`;
    case 'miniapp':
      await save({ miniAppShortName: value && value !== 'none' ? value.replace(/^\//, '') : '' });
      return value && value !== 'none' ? `Mini App short name: ${T.esc(value)}` : 'Using the Main Mini App link.';
    case 'paidtopic': {
      const t = listTopics().find((x) => x.key === String(value).toLowerCase());
      if (!t) return `Topics: ${listTopics().map((x) => x.key).join(', ')}`;
      await save({ paidTopic: t.key });
      return `Round topic: ${T.esc(t.label)}`;
    }
    case 'paidq':
      if (!Number.isInteger(int) || int < 5 || int > 20) return 'Round questions: 5-20.';
      await save({ paidQuestions: int });
      return `Free round questions: ${int}`;
    case 'admin':
      if (!Number.isInteger(int) || int <= 0) return 'Usage: /set admin TELEGRAM_ID';
      await save({ adminIds: [...new Set([...s.adminIds.map(Number), int])] });
      return `Admin added: ${int}`;
    case 'unadmin':
      await save({ adminIds: s.adminIds.map(Number).filter((x) => x !== int) });
      return `Admin removed: ${int}`;
    case 'helper': {
      const v = String(value ?? '').toLowerCase();
      if (v !== 'on' && v !== 'off') return 'Usage: /set helper on|off';
      await save({ helperOn: v === 'on' });
      return v === 'on' ? 'Helper: on. I answer lost players in the group.' : 'Helper: off.';
    }
    case 'walletbot':
      if (!value) return 'Usage: /set walletbot cctip_bot';
      await save({ walletBot: value.replace(/^@/, '').toLowerCase() });
      return `Wallet bot: @${T.esc(value.replace(/^@/, ''))}`;
    default:
      return 'Keys: vault, vaultname, vaultnames, tip, sponsormin, floor, lobby, minplayers, seconds, newcutoff, mode, miniapp, paidtopic, paidq, admin, unadmin, walletbot, helper';
  }
}

export function settingsText(s, group, potMicro = 0) {
  return [
    '<b>Settings</b>',
    `Game group: ${group ?? 'not set'}`,
    `Vault: ${s.vaultUsername ? '@' + T.esc(s.vaultUsername) : 'not set'}${s.vaultNames.length ? ` (also: ${s.vaultNames.map(T.esc).join(', ')})` : ''}`,
    `Wallet bot: @${T.esc(s.walletBot)}`,
    `Prize pot: ${T.money(potMicro, s.token)} · tip line ${T.money(s.potTipMicro, s.token)} · free rounds ${s.paidQuestions}q · ${T.esc(s.paidTopic)}`,
    `Sponsor min: ${T.money(s.sponsorMinMicro, s.token)} · floor per winner ${T.money(s.winnerFloorMicro, s.token)} · min players ${s.minPlayers}`,
    `Lobby: ${s.lobbySeconds}s · ${Math.round(s.questionMs / 1000)}s per question`,
    `New-account cutoff: ${s.newAccountIdCutoff || 'off'}`,
    `Mode: ${s.mode}${s.miniAppShortName ? ` (${T.esc(s.miniAppShortName)})` : ''}`,
    `Helper: ${s.helperOn === false ? 'off' : 'on'}`,
    '',
    'Change with /set KEY VALUE, for example <code>/set seconds 15</code>.',
  ].join('\n');
}

/** The message handler's command branch. Returns true when the message was a command we handled. */
export async function handleCommand(deps, msg) {
  const bot = await deps.botUsername().catch(() => null);
  const c = parseCommand(msg.text, bot);
  if (!c) return false;
  const from = msg.from;
  const group = await deps.store.getGroup();
  const inGroup = isGroup(msg.chat);
  if (inGroup && group && Number(msg.chat.id) !== Number(group) && c.cmd !== 'setup' && c.cmd !== 'chatid') return true;
  await E.rememberUser(deps, from);
  if (ADMIN_ONLY.has(c.cmd) && !(await E.isAdmin(deps, from.id))) {
    await reply(deps, msg, 'Admins only.');
    return true;
  }
  const s = await E.settings(deps);

  switch (c.cmd) {
    case 'start': {
      const p = c.args[0] ?? '';
      let m;
      if (/^g\d+$/.test(p)) {
        const r = await E.joinGame(deps, Number(p.slice(1)), from);
        await reply(deps, msg, r.text);
        return true;
      }
      if (p === 'rules') {
        await reply(deps, msg, T.rulesText(s), await E.rulesKeyboard(deps));
        return true;
      }
      if (p === 'rules_full') {
        await reply(deps, msg, T.rulesFullText(s));
        return true;
      }
      if (p === 'entry' || p === 'pot') {
        const card = await E.potCard(deps, from, msg.chat);
        await reply(deps, msg, card.text, card.extra);
        return true;
      }
      if (p === 'feedback') {
        await E.askFeedback(deps, from, msg.chat.id);
        return true;
      }
      if ((m = /^sponsor(?:_(\d+))?$/.exec(p))) {
        await E.startSponsorDraft(deps, from, msg.chat.id, m[1] ? Number(m[1]) : null);
        return true;
      }
      await reply(deps, msg, T.welcomeText(s), { reply_markup: await E.welcomeKeyboard(deps, s) });
      return true;
    }
    case 'entry':
    case 'balance':
    case 'pot': {
      // No entries any more: old habits land on the prize pot card.
      const card = await E.potCard(deps, from, msg.chat);
      await reply(deps, msg, card.text, card.extra);
      return true;
    }
    case 'feedback': {
      if (c.rest) await reply(deps, msg, await E.submitFeedback(deps, from, c.rest));
      else if (inGroup) {
        const link = await E.botLink(deps, 'feedback');
        await reply(deps, msg, T.FEEDBACK_GROUP, link ? { reply_markup: { inline_keyboard: [[{ text: 'Feedback', url: link }]] } } : {});
      } else await E.askFeedback(deps, from, msg.chat.id);
      return true;
    }
    case 'help':
    case 'rules':
      if (/^(full|all|more)$/i.test(c.args[0] ?? '')) await reply(deps, msg, T.rulesFullText(s));
      else await reply(deps, msg, T.rulesText(s), await E.rulesKeyboard(deps));
      return true;
    case 'play': {
      const rows = [];
      let text;
      if (s.mode !== 'miniapp') {
        text = 'Games run right here in the chat. Tap Join on the lobby post, then tap your answers.';
      } else {
        const link = await E.miniAppLink(deps, s, null);
        text = `Open ${BRAND_NAME}:`;
        if (link) rows.push([{ text: 'Play', url: link }]);
      }
      text += `\n${T.FREE_TO_PLAY}`;
      // Admins start free rounds from here too (same as /startround).
      if (await E.isAdmin(deps, from.id)) rows.push([{ text: 'Start a free round', callback_data: 'sr' }]);
      await reply(deps, msg, text, rows.length ? { reply_markup: { inline_keyboard: rows } } : {});
      return true;
    }
    case 'sponsor': {
      const amount = c.args[0] ? parseAmount(c.args[0]) : null;
      if (c.args[0] && (amount === null || amount < s.sponsorMinMicro)) {
        await reply(deps, msg, amount === null ? `That's not a number. Try <code>/sponsor ${formatAmount(s.sponsorMinMicro)}</code>.` : `Minimum is ${T.money(s.sponsorMinMicro, s.token)}. Dream bigger.`);
        return true;
      }
      if (inGroup) await sponsorFromGroup(deps, msg, amount);
      else await E.startSponsorDraft(deps, from, msg.chat.id, amount ?? null);
      return true;
    }
    case 'setup': {
      if (!inGroup) {
        await reply(deps, msg, 'Run /setup in the group you want to use.');
        return true;
      }
      const owner = String(from.username ?? '').toLowerCase() === String(s.ownerUsername).toLowerCase() || s.adminIds.map(Number).includes(Number(from.id));
      if (!owner) {
        await reply(deps, msg, 'Only the owner can set the game group.');
        return true;
      }
      await deps.store.setGroup(msg.chat.id);
      await registerCommands(deps, msg.chat.id);
      const w = await E.postWelcome(deps);
      if (!w.ok || !w.pinned) await reply(deps, msg, `${BRAND_NAME} is set up here. ${w.text}`);
      return true;
    }
    case 'chatid':
      await reply(deps, msg, `Chat id: <code>${msg.chat.id}</code>`);
      return true;
    case 'startround': {
      const r = await E.startPotRound(deps);
      await reply(deps, msg, r.text);
      return true;
    }
    case 'testround': {
      const r = await E.testRound(deps);
      await reply(deps, msg, r.text);
      return true;
    }
    case 'cancelgame': {
      const id = Number(String(c.args[0] ?? '').replace(/^[#g]/, ''));
      const ok = id && (await E.cancelGame(deps, id, 'admin'));
      await reply(deps, msg, ok ? `Game #${id} cancelled. Refunds are queued.` : 'Usage: /cancelgame ID (a game that is still on).');
      return true;
    }
    case 'fund': {
      const id = Number(String(c.args[0] ?? '').replace(/^[#g]/, ''));
      const ok = id && (await E.fundGame(deps, id, 'admin'));
      await reply(deps, msg, ok ? `Game #${id} marked funded.` : 'Usage: /fund ID (a game waiting for its sponsor tip). Check the vault first.');
      return true;
    }
    case 'credit': {
      // Backup for a pot tip I could not read: /credit 10 (an @user before it is accepted and ignored).
      const micro = parseAmount(c.args[c.args.length - 1] ?? '');
      if (!micro) {
        await reply(deps, msg, 'Usage: /credit 10 (adds to the prize pot; check the vault first)');
        return true;
      }
      const pot = await deps.store.addPot(micro);
      await reply(deps, msg, `Added ${T.money(micro, s.token)} to the prize pot. Pot: ${T.money(pot, s.token)}.`);
      return true;
    }
    case 'pending': {
      const list = await deps.store.listPayouts({ status: 'pending' });
      if (!list.length) {
        await reply(deps, msg, 'Nothing pending. Clean books.');
        return true;
      }
      await reply(deps, msg, ['<b>Pending</b>', ...list.map((p) => `#${p.id} game ${p.gameId} ${p.kind}: <code>${T.esc(T.tipLine(p.username, p.amountMicro, s.token))}</code>`), 'Mark with /markpaid ID, or /markpaid gGAME for a whole game.'].join('\n'));
      return true;
    }
    case 'markpaid': {
      const arg = String(c.args[0] ?? '');
      let ids = [];
      if (/^g\d+$/i.test(arg)) ids = (await deps.store.listPayouts({ gameId: Number(arg.slice(1)), status: 'pending' })).map((p) => p.id);
      else if (/^#?\d+$/.test(arg)) ids = [Number(arg.replace('#', ''))];
      if (!ids.length) {
        await reply(deps, msg, 'Usage: /markpaid ID or /markpaid gGAME');
        return true;
      }
      const done = [];
      for (const id of ids) if (await E.markPaid(deps, id)) done.push(id);
      await reply(deps, msg, done.length ? `Marked paid: ${done.map((x) => '#' + x).join(', ')}` : 'Nothing pending with that id.');
      return true;
    }
    case 'settings':
      await reply(deps, msg, mainText(s, group, await deps.store.getPot()), { reply_markup: mainKeyboard(s) });
      return true;
    case 'adminhelp':
      await reply(deps, msg, T.adminHelpText());
      return true;
    case 'welcome': {
      const w = await E.postWelcome(deps);
      // In the group the pinned post speaks for itself; only say something when it went wrong.
      if (!inGroup || !w.ok || !w.pinned) await reply(deps, msg, w.text);
      return true;
    }
    case 'set': {
      const [key, value] = c.args;
      const rest = c.rest.slice((key ?? '').length).trim();
      await reply(deps, msg, await applySetting(deps, key, value, rest));
      return true;
    }
    default:
      return false;
  }
}

export { formatAmount };
