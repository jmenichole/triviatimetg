// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// /settings as buttons. Every change goes through applySetting, so /set and the menu share the same
// checks. Callback data: st:menu, st:open:KEY, st:set:KEY:VALUE, st:do:ACTION, st:cx:GAMEID, st:close.

import { applySetting, settingsText } from './commands.js';
import { DEFAULTS } from './config.js';
import * as E from './engine.js';
import { bpsToPercent, formatAmount } from './money.js';

/** The settings a button can change: label, current value as text, the choices, and the /set call. */
export const MENU = {
  cut: {
    label: 'House cut',
    now: (s) => `${bpsToPercent(s.cutBps)}%`,
    choices: () => ['0', '5', '7', '10'].map((v) => ({ v, text: `${v}%` })),
    is: (s, v) => bpsToPercent(s.cutBps) === v,
    key: 'cut',
  },
  smin: {
    label: 'Sponsor min',
    now: (s) => `${formatAmount(s.sponsorMinMicro)} ${s.token}`,
    choices: (s) => ['5', '10', '25', '50'].map((v) => ({ v, text: `${v} ${s.token}` })),
    is: (s, v) => s.sponsorMinMicro === Number(v) * 1_000_000,
    key: 'sponsormin',
  },
  minp: {
    label: 'Min players',
    now: (s) => String(s.minPlayers),
    choices: () => ['2', '3', '5', '10'].map((v) => ({ v, text: v })),
    is: (s, v) => s.minPlayers === Number(v),
    key: 'minplayers',
  },
  secs: {
    label: 'Per question',
    now: (s) => `${Math.round(s.questionMs / 1000)}s`,
    choices: () => ['8', '10', '15', '20'].map((v) => ({ v, text: `${v}s` })),
    is: (s, v) => s.questionMs === Number(v) * 1000,
    key: 'seconds',
  },
  mode: {
    label: 'Mode',
    now: (s) => (s.mode === 'miniapp' ? 'Mini App' : 'chat'),
    choices: () => [{ v: 'chat', text: 'Chat' }, { v: 'miniapp', text: 'Mini App' }],
    is: (s, v) => s.mode === v,
    key: 'mode',
  },
  newc: {
    label: 'New-account check',
    now: (s) => (s.newAccountIdCutoff ? 'on' : 'off'),
    choices: () => [{ v: 'on', text: 'On' }, { v: 'off', text: 'Off' }],
    is: (s, v) => (v === 'on' ? !!s.newAccountIdCutoff : !s.newAccountIdCutoff),
    key: 'newcutoff',
    value: (v, s) => (v === 'off' ? '0' : String(s.newAccountIdCutoff || DEFAULTS.newAccountIdCutoff)),
  },
  help: {
    label: 'Helper',
    now: (s) => (s.helperOn === false ? 'off' : 'on'),
    choices: () => [{ v: 'on', text: 'On' }, { v: 'off', text: 'Off' }],
    is: (s, v) => (v === 'on' ? s.helperOn !== false : s.helperOn === false),
    key: 'helper',
  },
};

const btn = (text, data) => ({ text, callback_data: data });

export function mainKeyboard(s) {
  const b = (id) => btn(`${MENU[id].label}: ${MENU[id].now(s)}`, `st:open:${id}`);
  return {
    inline_keyboard: [
      [b('cut'), b('smin')],
      [b('minp'), b('secs')],
      [b('mode'), b('newc')],
      [b('help')],
      [btn('Post welcome', 'st:do:welcome'), btn('Test round', 'st:do:test')],
      [btn('Cancel game', 'st:do:cancel'), btn('Close', 'st:close')],
    ],
  };
}

export function mainText(s, group) {
  return `${settingsText(s, group)}\nOr just tap below.`;
}

function subKeyboard(id, s) {
  const m = MENU[id];
  return {
    inline_keyboard: [
      m.choices(s).map((c) => btn(m.is(s, c.v) ? `[${c.text}]` : c.text, `st:set:${id}:${c.v}`)),
      [btn('Back', 'st:menu')],
    ],
  };
}

async function editTo(deps, cq, text, reply_markup) {
  const chat = cq.message?.chat?.id;
  const message_id = cq.message?.message_id;
  if (!chat || !message_id) return;
  try {
    await deps.api.editMessageText({ chat_id: chat, message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup });
  } catch {
    /* not modified, or the message is too old to edit */
  }
}

async function showMain(deps, cq) {
  const s = await E.settings(deps);
  await editTo(deps, cq, mainText(s, await deps.store.getGroup()), mainKeyboard(s));
}

/** A settings button. Returns { text, alert } for the callback toast. */
export async function settingsButton(deps, cq) {
  const data = cq.data ?? '';
  if (!(await E.isAdmin(deps, cq.from.id))) return { text: 'Admins only. Nice try though.', alert: false };
  const s = await E.settings(deps);
  let m;
  if (data === 'st:menu') {
    await showMain(deps, cq);
    return { text: '' };
  }
  if (data === 'st:close') {
    await editTo(deps, cq, 'Settings closed. /settings to reopen.', { inline_keyboard: [] });
    return { text: 'Closed.' };
  }
  if ((m = /^st:open:([a-z]+)$/.exec(data)) && MENU[m[1]]) {
    const item = MENU[m[1]];
    await editTo(deps, cq, `<b>${item.label}</b>\nNow: ${item.now(s)}. Pick one.`, subKeyboard(m[1], s));
    return { text: '' };
  }
  if ((m = /^st:set:([a-z]+):([a-z0-9]+)$/.exec(data)) && MENU[m[1]]) {
    const item = MENU[m[1]];
    const value = item.value ? item.value(m[2], s) : m[2];
    const line = await applySetting(deps, item.key, value, value);
    await showMain(deps, cq);
    return { text: line.replace(/<[^>]+>/g, '').slice(0, 190) };
  }
  if (data === 'st:do:welcome') {
    const r = await E.postWelcome(deps);
    return { text: r.text, alert: !r.pinned };
  }
  if (data === 'st:do:test') {
    const r = await E.testRound(deps);
    return { text: r.text };
  }
  if (data === 'st:do:cancel') {
    const live = (await deps.store.findGames({ status: ['lobby', 'running', 'starting'] })).sort((a, b) => b.id - a.id)[0];
    if (!live) return { text: 'Nothing running. Nothing to cancel.' };
    await editTo(deps, cq, `<b>Cancel game #${live.id}?</b>\nPlayers get told. Sponsor or entries get refunded.`, {
      inline_keyboard: [[btn(`Yes, cancel #${live.id}`, `st:cx:${live.id}`), btn('Back', 'st:menu')]],
    });
    return { text: '' };
  }
  if ((m = /^st:cx:(\d+)$/.exec(data))) {
    const ok = await E.cancelGame(deps, Number(m[1]), 'admin');
    await showMain(deps, cq);
    return { text: ok ? `Game #${m[1]} cancelled. Refunds are queued.` : 'That game already ended.' };
  }
  return { text: 'Old button. /settings for a fresh one.' };
}
