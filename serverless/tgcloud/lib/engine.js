// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// The game engine. Every function takes `deps` so it runs the same on the platform and in tests:
//   deps.store   data access (lib/store.js on the platform, an in-memory copy in tests)
//   deps.api     Telegram Bot API, called as api.method({ ...params })
//   deps.tasks   { enqueue(name, input, { delay }) }  (there are no timers: "later" is always a task)
//   deps.now()   milliseconds
//   deps.botUsername()  async, for Mini App links
// It never imports the platform SDK. No money moves here: payouts are lines an admin sends from the vault.

import { seatCheck } from './accounts.js';
import { BRAND_NAME } from './brand.js';
import { SPONSOR_OPTIONS, mergeSettings } from './config.js';
import { eliminationAwards, topNAwards, topScoreAwards } from './prizes.js';
import { GENERAL, pickFreshQuestionIds, questionById, topicLabel } from './questions.js';
import { answerGate, computeStandings, eliminationStep } from './scoring.js';
import { amountError, applyChoice, defaultSetup, effectiveQuestionCount, payOf, preview, sponsorTopics } from './sponsorSetup.js';
import * as T from './texts.js';
import { forwarderIsSender, isTrustedWalletMessage, parseVaultDeposit, parseVaultPayout, partyMatches, tipDedupeKey } from './tipParser.js';
import { formatAmount, parseAmount } from './money.js';

export const ACTIVE = ['lobby', 'running'];
const HTML = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
/** A running game that has not moved for this long is treated as crashed by the sweep. */
export const STALL_MS = 90_000;
/** Seconds between the start post and question 1 (Mini App mode gives people time to open the app). */
export const LEAD_SECONDS = { chat: 3, miniapp: 15 };
/** How long the Mini App keeps showing a finished game's results when nothing else is live. */
export const RESULTS_SHOW_MS = 10 * 60_000;

export async function settings(deps) {
  return mergeSettings(await deps.store.getSettings());
}

async function send(deps, chatId, text, extra = {}) {
  try {
    return await deps.api.sendMessage({ chat_id: chatId, text, ...HTML, ...extra });
  } catch (e) {
    console.warn('sendMessage failed', chatId, e?.description ?? e?.message);
    return null;
  }
}

async function edit(deps, chatId, messageId, text, extra = {}) {
  if (!messageId) return;
  try {
    await deps.api.editMessageText({ chat_id: chatId, message_id: messageId, text, ...HTML, ...extra });
  } catch (e) {
    // "message is not modified" and friends are fine
  }
}

export async function miniAppLink(deps, s, gameId) {
  const bot = await deps.botUsername();
  if (!bot) return null;
  const short = s.miniAppShortName ? `/${s.miniAppShortName}` : '';
  return `https://t.me/${bot}${short}?startapp=${gameId ? `g${gameId}` : 'home'}`;
}

/** https://t.me/<bot>?start=<payload>: opens a DM with the bot. Payload: A-Z a-z 0-9 _ - only. */
export async function botLink(deps, payload) {
  const bot = await deps.botUsername().catch(() => null);
  if (!bot) return null;
  return `https://t.me/${bot}${payload ? `?start=${payload}` : ''}`;
}

/** A link into the game group when Telegram gives us one (public @name, or an invite link). */
export async function groupLink(deps) {
  const group = await deps.store.getGroup();
  if (!group) return null;
  try {
    const c = await deps.api.getChat({ chat_id: group });
    if (c?.username) return `https://t.me/${c.username}`;
    if (c?.invite_link) return c.invite_link;
  } catch {
    /* fine, no button */
  }
  return null;
}

function displayName(u) {
  return [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || 'someone';
}

export async function rememberUser(deps, u) {
  if (!u || u.is_bot) return;
  await deps.store.upsertUser({ id: u.id, username: u.username ? u.username.toLowerCase() : null, name: displayName(u) });
}

// ---------------------------------------------------------------- admin

export async function isAdmin(deps, userId) {
  const s = await settings(deps);
  if (s.adminIds.map(Number).includes(Number(userId))) return true;
  const group = await deps.store.getGroup();
  if (!group) return false;
  try {
    const m = await deps.api.getChatMember({ chat_id: group, user_id: userId });
    return m.status === 'creator' || m.status === 'administrator';
  } catch {
    return false;
  }
}

/** Admin ids to DM payout lines to: saved ids plus the group's human admins. */
async function adminRecipients(deps) {
  const s = await settings(deps);
  const ids = new Set(s.adminIds.map(Number));
  const group = await deps.store.getGroup();
  if (group) {
    try {
      const admins = await deps.api.getChatAdministrators({ chat_id: group });
      for (const a of admins) if (!a.user.is_bot) ids.add(Number(a.user.id));
    } catch {
      /* best effort */
    }
  }
  return [...ids];
}

/** DM every bot admin. Returns how many got it. */
async function notifyAdmins(deps, text, { groupFallback = true, extra = {} } = {}) {
  const ids = await adminRecipients(deps);
  let delivered = 0;
  for (const id of ids) if (await send(deps, id, text, extra)) delivered++;
  if (!delivered && groupFallback) {
    const group = await deps.store.getGroup();
    if (group) await send(deps, group, `<b>Admins</b> (DM me /start so I can send these privately)\n${text}`);
  }
  return delivered;
}

// ---------------------------------------------------------------- welcome post

/** Play (Mini App), Rules and Sponsor. Rules and Sponsor open the DM so the group stays quiet. */
/** A "Full rules" button under the short /rules. It opens the long version in DM, so the group stays tidy. */
export async function rulesKeyboard(deps) {
  const link = await botLink(deps, 'rules_full');
  return link ? { reply_markup: { inline_keyboard: [[{ text: 'Full rules', url: link }]] } } : {};
}

export async function welcomeKeyboard(deps, s) {
  const row = [];
  const play = await miniAppLink(deps, s, null);
  if (play) row.push({ text: 'Play', url: play });
  const rules = await botLink(deps, 'rules');
  if (rules) row.push({ text: 'Rules', url: rules });
  const sponsor = await botLink(deps, 'sponsor');
  if (sponsor) row.push({ text: 'Sponsor', url: sponsor });
  const rows = [row];
  const fb = await botLink(deps, 'feedback');
  if (fb) rows.push([{ text: 'Feedback', url: fb }]);
  return { inline_keyboard: rows };
}

/**
 * Post the how-to-play message in the game group and pin it. The previous welcome is unpinned and
 * deleted so there is only ever one. Returns { ok, pinned, text }.
 */
export async function postWelcome(deps) {
  const s = await settings(deps);
  const group = await deps.store.getGroup();
  if (!group) return { ok: false, pinned: false, text: 'No game group yet. Add me to the group, or run /setup there.' };
  const msg = await send(deps, group, T.welcomePostText(s), { reply_markup: await welcomeKeyboard(deps, s) });
  if (!msg) return { ok: false, pinned: false, text: "Couldn't post in the group. Am I still in there?" };
  const prev = await deps.store.getWelcome();
  if (prev?.messageId && Number(prev.chatId) === Number(group)) {
    await deps.api.unpinChatMessage({ chat_id: group, message_id: prev.messageId }).catch(() => undefined);
    await deps.api.deleteMessage({ chat_id: group, message_id: prev.messageId }).catch(() => undefined);
  }
  await deps.store.setWelcome({ chatId: group, messageId: msg.message_id });
  let pinned = true;
  try {
    await deps.api.pinChatMessage({ chat_id: group, message_id: msg.message_id, disable_notification: true });
  } catch {
    pinned = false;
  }
  return {
    ok: true,
    pinned,
    text: pinned ? 'Welcome posted and pinned.' : "Welcome posted, but I couldn't pin it. Make me an admin with pin rights, then /welcome again.",
  };
}

// ---------------------------------------------------------------- sponsor setup (DM interview)
// One question per edit of the setup message: topic, length, payout, prize. Then a summary with
// Confirm / Change. Callback data: sp:ID:FIELD:VALUE (o topic, q length, w payout, a amount,
// ch change, go confirm, x cancel). The current value is shown in [brackets]; it starts as the default.

const K = (text, data) => ({ text, callback_data: data });
const mark = (cond, label) => (cond ? `[${label}]` : label);

function pickTopic(deps) {
  const list = sponsorTopics().filter((t) => t.key !== 'general');
  if (!list.length) return 'general';
  const r = deps.rand ?? ((n) => Math.floor(Math.random() * n));
  return list[r(list.length) % list.length].key;
}

/** The buttons for one interview step, or for the summary. */
export function stepKeyboard(g, step, s) {
  const id = g.id;
  const rows = [];
  if (step === 'topic') {
    const topics = sponsorTopics();
    for (let i = 0; i < topics.length; i += 3) rows.push(topics.slice(i, i + 3).map((t) => K(mark(g.topic === t.key, t.key === 'general' ? 'General' : t.label), `sp:${id}:o:${t.key}`)));
    rows.push([K('Surprise me', `sp:${id}:o:any`)]);
  } else if (step === 'length') {
    rows.push(SPONSOR_OPTIONS.lengths.map((x) => K(mark(g.questionCount === x.v, `${x.label} ${x.v}`), `sp:${id}:q:${x.v}`)));
  } else if (step === 'pay') {
    for (const x of SPONSOR_OPTIONS.pays) rows.push([K(mark(payOf(g) === x.v, x.label), `sp:${id}:w:${x.v}`)]);
  } else if (step === 'amount') {
    const picks = [...new Set([s.sponsorMinMicro, ...SPONSOR_OPTIONS.amounts.map((n) => n * 1_000_000)].filter((m) => m >= s.sponsorMinMicro))].sort((a, b) => a - b).slice(0, 3);
    const cur = g.amountMicro >= s.sponsorMinMicro ? g.amountMicro : picks[0];
    rows.push(picks.map((m) => K(mark(cur === m, `${formatAmount(m)} ${s.token}`), `sp:${id}:a:${m}`)));
  } else if (step === 'summary') {
    rows.push([K('Confirm', `sp:${id}:go:1`), K('Change', `sp:${id}:ch:1`)]);
  }
  rows.push([K('Cancel', `sp:${id}:x:1`)]);
  return { inline_keyboard: rows };
}

function stepText(g, step, s) {
  if (step === 'summary') return T.sponsorSummaryText(g, preview(g), s, topicLabel(g.topic));
  return T.sponsorStepText(step, s);
}

async function showStep(deps, g, step, s) {
  await edit(deps, g.setupChatId, g.setupMsgId, stepText(g, step, s), { reply_markup: stepKeyboard(g, step, s) });
}

/**
 * /sponsor (amount optional) -> a draft game and the first interview question in this chat (the DM).
 * Returns the sent message, or null when it could not reach them.
 */
export async function startSponsorDraft(deps, from, chatId, amountMicro = null) {
  const s = await settings(deps);
  const group = await deps.store.getGroup();
  if (!group) return send(deps, chatId, 'No game group yet. An admin adds me to the group first.');
  if (!from.username) return send(deps, chatId, T.seatRefusal('no_username'));
  if (amountMicro !== null && amountMicro !== undefined) {
    const err = amountError(amountMicro, s.sponsorMinMicro);
    if (err === 'bad_amount') return send(deps, chatId, `How much? <code>/sponsor ${formatAmount(s.sponsorMinMicro)}</code> (min ${T.money(s.sponsorMinMicro, s.token)}).`);
    if (err) return send(deps, chatId, `Minimum is ${T.money(s.sponsorMinMicro, s.token)}. Dream bigger.`);
  }
  if (!s.vaultUsername) return send(deps, chatId, 'The vault is not set up yet. An admin runs /set vault USERNAME.');
  const setup = defaultSetup(amountMicro ?? 0);
  const g = await deps.store.createGame({
    kind: 'sponsored', status: 'draft', chatId: group,
    sponsorId: from.id, sponsorUsername: from.username.toLowerCase(), sponsorName: displayName(from),
    ...setup, applyCut: false, cutMicro: 0, prizeMicro: setup.amountMicro, setupChatId: chatId,
  });
  const msg = await send(deps, chatId, stepText(g, 'topic', s), { reply_markup: stepKeyboard(g, 'topic', s) });
  if (msg) await deps.store.updateGame(g.id, { setupMsgId: msg.message_id });
  else await deps.store.updateGame(g.id, { status: 'cancelled' }, { status: 'draft' }); // could not reach them: no orphan draft
  return msg;
}

/** A setup button. Returns the toast text. */
export async function sponsorButton(deps, from, gameId, field, value) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.kind !== 'sponsored') return 'That game is gone.';
  if (Number(g.sponsorId) !== Number(from.id)) return "Not your game. Start your own: /sponsor";
  if (field === 'x') {
    if (!['draft', 'awaiting_admin', 'awaiting_funds'].includes(g.status)) return 'Too late. It is funded. An admin can /cancelgame it.';
    if (!(await deps.store.updateGame(g.id, { status: 'cancelled' }, { status: g.status }))) return 'Too late. It is funded.';
    await edit(deps, g.setupChatId, g.setupMsgId, 'Sponsor setup cancelled. No money moved. Already tipped? Tell an admin, they will refund you.');
    return 'Cancelled.';
  }
  if (g.status !== 'draft') return 'Already locked in.';
  if (field === 'ch') {
    await showStep(deps, g, 'topic', s);
    return 'From the top.';
  }
  if (field === 'go') {
    if (g.amountMicro < s.sponsorMinMicro) {
      await showStep(deps, g, 'amount', s);
      return 'Pick a prize first.';
    }
    // Before any money moves: is an admin online to pay winners right after? (5 minutes to answer)
    const questionCount = effectiveQuestionCount(g);
    const ok = await deps.store.updateGame(g.id, { status: 'awaiting_admin', questionCount, cutMicro: 0, prizeMicro: g.amountMicro, applyCut: false }, { status: 'draft' });
    if (!ok) return 'Already locked in.';
    const fresh = await deps.store.getGame(g.id);
    await edit(deps, g.setupChatId, g.setupMsgId, T.ADMIN_CHECKING, { reply_markup: { inline_keyboard: [[K('Cancel', `sp:${g.id}:x:1`)]] } });
    const asked = await notifyAdmins(deps, T.adminOnlineAsk(fresh, s, topicLabel(fresh.topic)), {
      groupFallback: false,
      extra: { reply_markup: { inline_keyboard: [[K('Yes', `ao:${g.id}:y`), K('No', `ao:${g.id}:n`)]] } },
    });
    if (!asked) {
      await adminCheckNo(deps, g.id);
      return 'No admin online.';
    }
    await deps.tasks.enqueue('adminCheck', { gameId: g.id }, { delay: ADMIN_CHECK_S });
    return 'Checking for an admin.';
  }
  const next = applyChoice(g, field, value, { minMicro: s.sponsorMinMicro, pickTopic: () => pickTopic(deps) });
  if (!next) return 'Not an option.';
  const patch = { winMode: next.winMode, tieRule: next.tieRule, questionCount: next.questionCount, topic: next.topic, amountMicro: next.amountMicro, prizeMicro: next.amountMicro };
  if (!(await deps.store.updateGame(g.id, patch, { status: 'draft' }))) return 'Already locked in.';
  const fresh = { ...g, ...patch };
  const step = { o: 'length', q: 'pay', w: fresh.amountMicro >= s.sponsorMinMicro ? 'summary' : 'amount', a: 'summary' }[field] ?? 'summary';
  await showStep(deps, fresh, step, s);
  return field === 'o' && value === 'any' ? `Surprise: ${topicLabel(fresh.topic)}.` : 'Got it.';
}

/**
 * DM only: a plain number typed while this person has a sponsor draft is the prize amount.
 * Sends the summary as a fresh message and returns true; returns false when it is not that.
 */
export async function sponsorTypedAmount(deps, msg) {
  if (msg?.chat?.type !== 'private') return false;
  const text = String(msg.text ?? '').trim();
  if (!/^\$?\d[\d,]*(?:\.\d+)?(?:\s*(?:usdc|\$))?$/i.test(text)) return false;
  const g = (await deps.store.findGames({ status: ['draft'] }))
    .filter((x) => x.kind === 'sponsored' && Number(x.sponsorId) === Number(msg.from?.id))
    .sort((a, b) => b.id - a.id)[0];
  if (!g) return false;
  const s = await settings(deps);
  const micro = parseAmount(text.replace(/\s*(usdc|\$)$/i, ''));
  if (amountError(micro, s.sponsorMinMicro)) {
    await send(deps, msg.chat.id, `Minimum is ${T.money(s.sponsorMinMicro, s.token)}. Dream bigger.`);
    return true;
  }
  if (!(await deps.store.updateGame(g.id, { amountMicro: micro, prizeMicro: micro }, { status: 'draft' }))) return false;
  const fresh = { ...g, amountMicro: micro, prizeMicro: micro };
  const sent = await send(deps, msg.chat.id, stepText(fresh, 'summary', s), { reply_markup: stepKeyboard(fresh, 'summary', s) });
  if (sent) await deps.store.updateGame(g.id, { setupMsgId: sent.message_id, setupChatId: msg.chat.id });
  return true;
}

/** How long admins get to answer the online check. */
export const ADMIN_CHECK_S = 300;

/** An admin's Yes/No on the online check. Returns the toast. */
export async function adminOnlineAnswer(deps, from, gameId, yes) {
  if (!(await isAdmin(deps, from.id))) return 'Admins only.';
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'awaiting_admin') return 'Already answered, or it timed out.';
  if (!yes) return (await adminCheckNo(deps, g.id)) ? 'Told them no admin is online.' : 'Already answered.';
  const s = await settings(deps);
  if (!(await deps.store.updateGame(g.id, { status: 'awaiting_funds' }, { status: 'awaiting_admin' }))) return 'Already answered.';
  const fresh = await deps.store.getGame(g.id);
  await edit(deps, g.setupChatId, g.setupMsgId, `${T.ADMIN_ONLINE}\n\n${T.fundText(fresh, s)}`, { reply_markup: await fundKeyboard(deps, fresh) });
  return 'Thanks. They have the tip line.';
}

/** No admin: cancel the draft (nothing was charged) and tell the sponsor. True when this call did it. */
async function adminCheckNo(deps, gameId) {
  const g = await deps.store.getGame(gameId);
  if (!g || !(await deps.store.updateGame(g.id, { status: 'cancelled' }, { status: 'awaiting_admin' }))) return false;
  await edit(deps, g.setupChatId, g.setupMsgId, T.ADMIN_OFFLINE);
  return true;
}

/** Task: nobody answered the online check in time. */
export async function adminCheckTimeout(deps, gameId) {
  return adminCheckNo(deps, gameId);
}

async function fundKeyboard(deps, g) {
  const rows = [];
  const link = await groupLink(deps);
  if (link) rows.push([{ text: 'Open the group', url: link }]);
  rows.push([{ text: 'Cancel this game', callback_data: `sp:${g.id}:x:1` }]);
  return { inline_keyboard: rows };
}

/** The sponsor's Start button: starts their open lobby early once it has enough players. Returns a toast. */
export async function sponsorStart(deps, from, gameId) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.kind !== 'sponsored') return 'That game is gone.';
  if (Number(g.sponsorId) !== Number(from.id)) return 'Only the sponsor can start it.';
  if (g.status !== 'lobby') return g.status === 'running' ? 'Already running.' : 'Lobby is not open.';
  const n = (await deps.store.listPlayers(g.id)).length;
  if (n < s.minPlayers) return `Need ${s.minPlayers} players. Have ${n}.`;
  return (await startGame(deps, g.id)) ? 'Starting.' : 'Already starting.';
}

/** Mark a sponsored game funded (from a Cwallet confirmation, or an admin's /fund). */
export async function fundGame(deps, gameId, via) {
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'awaiting_funds') return false;
  const active = await deps.store.findGames({ status: ACTIVE });
  const next = active.length ? 'queued' : 'lobby_pending';
  if (!(await deps.store.updateGame(g.id, { status: next, fundedVia: via }, { status: 'awaiting_funds' }))) return false;
  if (next === 'queued') {
    await send(deps, g.chatId, `Game #${g.id} is funded and queued. It opens after the current one. ${T.sponsorCredit(g)}`);
    return true;
  }
  await openLobby(deps, g.id);
  return true;
}

// ---------------------------------------------------------------- lobby

async function lobbyKeyboard(deps, s, g) {
  const row = [{ text: 'Join free', callback_data: `j:${g.id}` }];
  if (s.mode === 'miniapp') {
    const link = await miniAppLink(deps, s, g.id);
    if (link) row.push({ text: 'Open game', url: link });
  }
  return { inline_keyboard: [row] };
}

export async function openLobby(deps, gameId) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || !['lobby_pending', 'queued'].includes(g.status)) return false;
  const lobbySeconds = g.kind === 'test' ? 30 : s.lobbySeconds;
  const endsAt = Math.floor(deps.now() / 1000) + lobbySeconds;
  if (!(await deps.store.updateGame(g.id, { status: 'lobby', lobbyEndsAt: endsAt }, { status: g.status }))) return false;
  const fresh = await deps.store.getGame(g.id);
  const text = g.kind === 'test'
    ? `<b>Test game #${g.id}</b>\nFree, no prize, no payouts. Just checking the pipes. Tap Join. Starts in ${lobbySeconds}s.`
    : lobbyPost(fresh, s, 0, lobbySeconds);
  const msg = await send(deps, g.chatId, text, { reply_markup: await lobbyKeyboard(deps, s, fresh) });
  if (msg) {
    await deps.store.updateGame(g.id, { lobbyMsgId: msg.message_id });
    try {
      await deps.api.pinChatMessage({ chat_id: g.chatId, message_id: msg.message_id, disable_notification: true });
    } catch {
      /* pin is a nice-to-have */
    }
  }
  await deps.tasks.enqueue('lobbyClose', { gameId: g.id }, { delay: lobbySeconds });
  if (g.kind === 'sponsored' && g.sponsorId) {
    await send(deps, g.sponsorId, T.sponsorStartText(fresh, s), { reply_markup: { inline_keyboard: [[{ text: 'Start', callback_data: `ss:${g.id}` }]] } });
  }
  return true;
}

function lobbyPost(g, s, joined, secondsLeft) {
  return g.kind === 'pot' ? T.potLobbyText(g, s, joined, secondsLeft, topicLabel(g.topic)) : T.lobbyText(g, s, joined, secondsLeft, topicLabel(g.topic));
}

/** Join a lobby. Returns { code, text }. */
export async function joinGame(deps, gameId, user) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g) return { code: 'closed', text: T.seatRefusal('closed') };
  await rememberUser(deps, user);
  const players = await deps.store.listPlayers(g.id);
  const code = seatCheck({
    user,
    cutoff: g.kind === 'test' ? 0 : s.newAccountIdCutoff,
    alreadyIn: players.some((p) => Number(p.userId) === Number(user.id)),
    playerCount: players.length,
    maxPlayers: g.maxPlayers,
    open: g.status === 'lobby',
  });
  if (code !== 'ok') return { code, text: T.seatRefusal(code) };
  const added = await deps.store.addPlayer(g.id, { userId: user.id, username: user.username.toLowerCase(), name: displayName(user), joinedAt: deps.now() });
  if (!added) return { code: 'already', text: T.seatRefusal('already') };
  const count = players.length + 1;
  if (g.kind !== 'test') {
    const secondsLeft = Math.max(0, (g.lobbyEndsAt ?? 0) - Math.floor(deps.now() / 1000));
    await edit(deps, g.chatId, g.lobbyMsgId, lobbyPost(g, s, count, secondsLeft), { reply_markup: await lobbyKeyboard(deps, s, g) });
  }
  if (g.maxPlayers && count >= g.maxPlayers) await closeLobby(deps, g.id);
  return { code: 'ok', text: "You're in. Don't choke." };
}

/** Lobby timer ran out (task) or the lobby filled. */
export async function closeLobby(deps, gameId) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'lobby') return false;
  const players = await deps.store.listPlayers(g.id);
  const min = g.kind === 'test' ? 1 : s.minPlayers;
  if (players.length < min) {
    await cancelGame(deps, g.id, 'not_enough');
    return false;
  }
  return startGame(deps, g.id);
}

// ---------------------------------------------------------------- the run

export async function startGame(deps, gameId) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g) return false;
  const from = 'lobby';
  const topicKey = String(g.topic ?? GENERAL).trim().toLowerCase() || GENERAL;
  let seen = [];
  try {
    seen = await deps.store.getSeenQuestions(g.chatId, topicKey);
  } catch {
    seen = [];
  }
  const picked = pickFreshQuestionIds(topicKey, g.questionCount, seen, deps.rand);
  const ids = picked.ids;
  if (!ids.length) {
    await failGame(deps, g.id, 'no questions');
    return false;
  }
  // A free round plays for whatever the pot holds right now; tips that land later roll to the next one.
  const potPatch = g.kind === 'pot' ? { prizeMicro: Math.max(0, await deps.store.getPot({ consistent: true })) } : {};
  const ok = await deps.store.updateGame(g.id, { status: 'running', questionIds: ids, questionCount: ids.length, currentQ: -1, phase: 'lead', mode: s.mode, ...potPatch }, { status: from });
  if (!ok) return false;
  try {
    await deps.store.setSeenQuestions(g.chatId, topicKey, picked.seen);
  } catch {
    // A missed save only means a possible repeat later; the round still runs.
  }
  const players = await deps.store.listPlayers(g.id);
  const fresh = await deps.store.getGame(g.id);
  const lead = LEAD_SECONDS[s.mode] ?? 3;
  const extra = {};
  if (s.mode === 'miniapp') {
    const link = await miniAppLink(deps, s, g.id);
    if (link) extra.reply_markup = { inline_keyboard: [[{ text: 'Play now', url: link }]] };
  }
  const head = g.kind === 'pot'
    ? `<b>Round #${g.id} is live.</b> ${players.length} players. ${fresh.prizeMicro > 0 ? `Prize pot: ${T.money(fresh.prizeMicro, s.token)}.` : 'No pot. Glory only.'} ${T.winModeLine(fresh)}`
    : `<b>Game #${g.id} is live.</b> ${players.length} players. ${T.winModeLine(fresh)}`;
  await send(deps, g.chatId, `${head}\nBall 1 launches in ${lead}s.${s.mode === 'miniapp' ? ' Tap Play now.' : ''}`, extra);
  await deps.tasks.enqueue('openQuestion', { gameId: g.id, q: 0 }, { delay: lead });
  return true;
}

function answerKeyboard(g, q, index) {
  const rows = [];
  for (let k = 0; k < q.options.length; k += 2) {
    rows.push(q.options.slice(k, k + 2).map((_, j) => ({ text: T.LETTERS[k + j], callback_data: `a:${g.id}:${index}:${k + j}` })));
  }
  return { inline_keyboard: rows };
}

/** Task: open question q. Idempotent: only the run that wins the state change does anything. */
export async function openQuestion(deps, gameId, q) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'running') return false;
  const expectPhase = q === 0 ? 'lead' : 'reveal';
  if (!(await deps.store.updateGame(g.id, { phase: 'opening', currentQ: q }, { status: 'running', phase: expectPhase, currentQ: q - 1 }))) return false;
  const question = questionById(g.questionIds[q]);
  if (!question) {
    await failGame(deps, g.id, `missing question ${g.questionIds[q]}`);
    return false;
  }
  let msgId = null;
  if ((g.mode ?? s.mode) === 'chat') {
    const msg = await send(deps, g.chatId, T.questionText(g, question, q, `${Math.round(s.questionMs / 1000)}s on the clock`), { reply_markup: answerKeyboard(g, question, q) });
    msgId = msg?.message_id ?? null;
  }
  // The clock starts once the question is actually out.
  await deps.store.updateGame(g.id, { phase: 'question', qOpenedMs: deps.now(), qMsgId: msgId }, { phase: 'opening', currentQ: q });
  await deps.tasks.enqueue('closeQuestion', { gameId: g.id, q }, { delay: Math.ceil(s.questionMs / 1000) + 1 });
  return true;
}

/** One answer from a chat button or the Mini App. Returns the gate code. */
export async function submitAnswer(deps, gameId, user, qIndex, option) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'running') return 'closed';
  const player = await deps.store.getPlayer(g.id, user.id);
  const question = questionById(g.questionIds?.[qIndex]);
  const now = deps.now();
  const already = player ? await deps.store.hasAnswer(g.id, user.id, qIndex) : false;
  const code = answerGate({
    isPlayer: !!player,
    isAlive: !!player && player.alive !== false,
    phase: g.phase,
    currentQ: g.currentQ,
    qIndex,
    openedAtMs: g.qOpenedMs ?? 0,
    nowMs: now,
    timerMs: s.questionMs,
    alreadyAnswered: already,
    option,
    optionCount: question?.options.length ?? 0,
  });
  if (code !== 'ok') return code;
  const inserted = await deps.store.addAnswer({ gameId: g.id, userId: user.id, qIndex, option, correct: option === question.answer, ms: now - g.qOpenedMs });
  return inserted ? 'ok' : 'already';
}

/** Task: close question q, reveal, eliminate, and either queue the next one or finish. */
export async function closeQuestion(deps, gameId, q) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'running') return false;
  if (!(await deps.store.updateGame(g.id, { phase: 'reveal' }, { status: 'running', phase: 'question', currentQ: q }))) return false;
  const question = questionById(g.questionIds[q]);
  const answers = (await deps.store.listAnswers(g.id)).filter((a) => a.qIndex === q);
  const correctIds = answers.filter((a) => a.correct).map((a) => a.userId);
  const isLast = q >= g.questionCount - 1;

  let done = isLast;
  let finalists = null;
  let extra = '';
  if (g.winMode === 'last') {
    const players = await deps.store.listPlayers(g.id);
    const alive = players.filter((p) => p.alive !== false).map((p) => p.userId);
    const step = eliminationStep(alive, correctIds, isLast);
    const out = alive.filter((id) => !step.alive.map(String).includes(String(id)));
    if (out.length) await deps.store.eliminate(g.id, out, q);
    done = step.done;
    if (done) finalists = step.finalists;
    extra = step.reason === 'all_missed' ? 'Everyone left missed it.' : `${step.alive.length} still standing.`;
  }
  if ((g.mode ?? s.mode) === 'chat') {
    await edit(deps, g.chatId, g.qMsgId, T.questionText(g, question, q, T.revealFooter(question, correctIds.length, extra)));
  }
  if (done) return finishGame(deps, g.id, { playedCount: q + 1, finalists });
  await deps.tasks.enqueue('openQuestion', { gameId: g.id, q: q + 1 }, { delay: s.revealSeconds });
  return true;
}

export async function finishGame(deps, gameId, { playedCount, finalists }) {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g || g.status !== 'running') return false;
  if (!(await deps.store.updateGame(g.id, { status: 'finished', phase: 'done', playedCount }, { status: 'running' }))) return false;
  await deps.store.setLastFinished({ gameId: g.id, at: deps.now() });
  const players = await deps.store.listPlayers(g.id);
  const answers = await deps.store.listAnswers(g.id);
  const standings = computeStandings(players, answers, playedCount, s.questionMs);
  const fin = { ...g, playedCount };

  if (g.kind === 'test') {
    await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: [] } }, {});
    await send(deps, g.chatId, `${T.resultText(fin, s, standings, [], 'Test game. No prize. Pipes work.')}`);
    return startNextQueued(deps);
  }

  if (g.kind === 'pot' && !(g.prizeMicro > 0)) {
    await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: [] } }, {});
    const top = standings[0]?.score > 0 ? `No pot this time. Glory to ${T.at(standings[0].username)}.` : 'Nobody got one right. Brutal. No pot lost, at least.';
    await send(deps, g.chatId, T.resultText(fin, s, standings, [], top));
    return startNextQueued(deps);
  }

  const alloc = g.winMode === 'last' && finalists
    ? eliminationAwards(standings, finalists, g.tieRule, g.prizeMicro, s.winnerFloorMicro, s.payoutDecimals)
    : g.winMode === 'top3'
      ? topNAwards(standings, 3, g.prizeMicro, s.winnerFloorMicro, s.payoutDecimals)
      : topScoreAwards(standings, g.prizeMicro, s.winnerFloorMicro, s.payoutDecimals);

  if (!alloc.awards.length) {
    await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: [] } }, {});
    const why = g.kind === 'sponsored' ? `Nobody got one right. Brutal. ${T.at(g.sponsorUsername)} gets a full refund.` : 'Nobody got one right. Brutal. The pot rolls over.';
    await send(deps, g.chatId, T.resultText(fin, s, standings, [], why));
    await refund(deps, { ...g, status: 'finished' }, 'no_winner');
    return startNextQueued(deps);
  }

  const note = alloc.trimmed ? `Split would drop under ${T.money(s.winnerFloorMicro, s.token)} each, so the fastest tied players take it.` : null;
  const payouts = await deps.store.addPayouts(alloc.awards.map((a) => ({ gameId: g.id, userId: a.userId, username: a.username, amountMicro: a.amountMicro, kind: 'prize' })));
  if (g.kind === 'pot') await deps.store.addPot(-alloc.allocatedMicro); // the remainder stays in the pot
  await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: alloc.awards, remainderMicro: alloc.remainderMicro } }, {});
  await send(deps, g.chatId, T.resultText(fin, s, standings, alloc.awards, note));
  await notifyAdmins(deps, T.adminPayoutText(g, payouts, s));
  return startNextQueued(deps);
}

/** Give money back. Sponsored: a refund line to the sponsor. A free round's pot was never taken, so nothing. */
async function refund(deps, g, reason) {
  const s = await settings(deps);
  if (g.kind === 'sponsored') {
    const [p] = await deps.store.addPayouts([{ gameId: g.id, userId: g.sponsorId, username: g.sponsorUsername, amountMicro: g.amountMicro, kind: 'refund' }]);
    await notifyAdmins(deps, `${T.adminPayoutText(g, [p], s)}\nReason: ${T.esc(reason)}`);
  }
}

export async function cancelGame(deps, gameId, reason = 'admin') {
  const s = await settings(deps);
  const g = await deps.store.getGame(gameId);
  if (!g) return false;
  const live = ['lobby', 'running', 'queued', 'lobby_pending', 'starting'];
  if (live.includes(g.status)) {
    if (!(await deps.store.updateGame(g.id, { status: 'cancelled', phase: 'done' }, { status: g.status }))) return false;
    await send(deps, g.chatId, T.cancelledText(g, reason, s));
    await refund(deps, g, reason);
    await startNextQueued(deps);
    return true;
  }
  if (['draft', 'awaiting_funds'].includes(g.status)) {
    return deps.store.updateGame(g.id, { status: 'cancelled' }, { status: g.status });
  }
  return false;
}

/** Crash path: full refund plus an invite to run it again once fixed. */
export async function failGame(deps, gameId, why) {
  const g = await deps.store.getGame(gameId);
  if (!g || !['lobby', 'running', 'starting'].includes(g.status)) return false;
  if (!(await deps.store.updateGame(g.id, { status: 'failed', phase: 'done', failReason: String(why).slice(0, 200) }, { status: g.status }))) return false;
  console.error('game failed', g.id, why);
  await send(deps, g.chatId, T.crashText(g));
  await refund(deps, g, `crash: ${why}`);
  await startNextQueued(deps);
  return true;
}

export async function startNextQueued(deps) {
  const active = await deps.store.findGames({ status: ACTIVE });
  if (active.length) return false;
  const queued = (await deps.store.findGames({ status: ['queued'] })).sort((a, b) => a.id - b.id);
  if (!queued.length) return false;
  return openLobby(deps, queued[0].id);
}

/** Cron safety net (every minute): recover missed lobby timers, fail stalled games, expire stale drafts. */
export async function sweep(deps) {
  const now = deps.now();
  const games = await deps.store.findGames({ status: ['lobby', 'running', 'draft', 'awaiting_admin', 'awaiting_funds', 'lobby_pending'] });
  for (const g of games) {
    try {
      if (g.status === 'lobby' && g.lobbyEndsAt && now / 1000 > g.lobbyEndsAt + 60) await closeLobby(deps, g.id);
      else if (g.status === 'running' && now - (g.updatedAt ?? 0) > STALL_MS) await failGame(deps, g.id, 'stalled');
      else if (g.status === 'lobby_pending' && now - (g.updatedAt ?? 0) > STALL_MS) await openLobby(deps, g.id);
      else if (g.status === 'awaiting_admin' && now - (g.updatedAt ?? 0) > (ADMIN_CHECK_S + 60) * 1000) await adminCheckTimeout(deps, g.id);
      else if ((g.status === 'draft' || g.status === 'awaiting_funds') && now - (g.createdAt ?? 0) > 24 * 3600_000) {
        await deps.store.updateGame(g.id, { status: 'expired' }, { status: g.status });
      }
    } catch (e) {
      console.error('sweep', g.id, e);
    }
  }
  await startNextQueued(deps);
}

// ---------------------------------------------------------------- free rounds and the prize pot

/** Inline row with the "Tip the pot" button (callback pt). */
export function tipPotRow() {
  return [{ text: T.TIP_POT, callback_data: 'pt' }];
}

/**
 * The prize pot card for /pot, /start pot and the Tip the pot button. In the group it says "paste it
 * here" and carries an Open DM button for step 3. The vault account gets told it can't tip itself.
 * Returns { text, extra }.
 */
export async function potCard(deps, from, chat) {
  const s = await settings(deps);
  if (T.isVault(from, s)) return { text: T.VAULT_SELF, extra: {} };
  const inGroup = chat?.type === 'group' || chat?.type === 'supergroup';
  const extra = {};
  if (inGroup) {
    const dm = await botLink(deps, 'pot');
    if (dm) extra.reply_markup = { inline_keyboard: [[{ text: 'Open DM', url: dm }]] };
  }
  return { text: T.potText(s, await deps.store.getPot(), { inGroup }), extra };
}

/** /startround: open a free lobby for the prize pot. An empty pot still runs, for glory. */
export async function startPotRound(deps) {
  const s = await settings(deps);
  const group = await deps.store.getGroup();
  if (!group) return { ok: false, text: 'No game group yet.' };
  if ((await deps.store.findGames({ status: [...ACTIVE, 'starting', 'lobby_pending'] })).length) return { ok: false, text: 'A game is already going.' };
  const pot = Math.max(0, await deps.store.getPot());
  const g = await deps.store.createGame({
    kind: 'pot', status: 'lobby_pending', chatId: group, winMode: 'top', tieRule: 'split', maxPlayers: 0,
    questionCount: s.paidQuestions, topic: s.paidTopic, amountMicro: 0, cutMicro: 0, prizeMicro: pot, applyCut: false,
  });
  await openLobby(deps, g.id);
  return { ok: true, text: `Round #${g.id} lobby is open. Pot: ${T.money(pot, s.token)}.` };
}

export async function testRound(deps) {
  const group = await deps.store.getGroup();
  if (!group) return { ok: false, text: 'No game group yet.' };
  const g = await deps.store.createGame({ kind: 'test', status: 'lobby_pending', chatId: group, winMode: 'top', tieRule: 'split', maxPlayers: 50, questionCount: 5, topic: 'general', amountMicro: 0, cutMicro: 0, prizeMicro: 0, applyCut: false });
  if ((await deps.store.findGames({ status: ACTIVE })).length) {
    await deps.store.updateGame(g.id, { status: 'queued' }, {});
    return { ok: true, text: `Test game #${g.id} queued behind the current one.` };
  }
  await openLobby(deps, g.id);
  return { ok: true, text: `Test game #${g.id} lobby is open.` };
}

// ---------------------------------------------------------------- payouts

export async function markPaid(deps, payoutId) {
  const s = await settings(deps);
  const p = await deps.store.markPayoutPaid(payoutId);
  if (!p) return null;
  const all = await deps.store.listPayouts({ gameId: p.gameId });
  const sameKind = all.filter((x) => x.kind === p.kind);
  if (sameKind.every((x) => x.status === 'paid')) {
    const g = await deps.store.getGame(p.gameId);
    if (g) {
      if (p.kind === 'prize') await send(deps, g.chatId, T.paidPostText(g, s, sameKind));
      else await send(deps, g.chatId, `Refund sent: ${T.at(p.username)} got ${T.money(p.amountMicro, s.token)} back for game #${g.id}.`);
    }
  }
  return p;
}

// ---------------------------------------------------------------- wallet confirmations

/**
 * A message that may be a Cwallet confirmation (forwarded to the bot, or sent via the wallet bot).
 * Returns a reply string for the user, or null when the message is not a wallet confirmation at all.
 */
export async function handleWalletMessage(deps, msg) {
  const s = await settings(deps);
  const trust = isTrustedWalletMessage(msg, s.walletBot);
  if (!trust.trusted) return null;
  const text = msg.text ?? msg.caption ?? '';
  const entities = msg.entities ?? msg.caption_entities ?? [];
  const opts = { vaultUsername: s.vaultUsername, vaultNames: s.vaultNames, token: s.token };
  const key = tipDedupeKey(trust.originDate ?? msg.date, text);

  // 1) The vault paying someone: mark the matching pending payout(s) paid. One /tip can pay several.
  const out = parseVaultPayout(text, entities, opts);
  if (out) {
    const total = out.tips.reduce((a, x) => a + x.amountMicro, 0);
    if (!(await deps.store.recordTip(key, { kind: 'payout', amountMicro: total, from: msg.from?.id ?? null }))) return 'Already counted that one.';
    const pending = await deps.store.listPayouts({ status: 'pending' });
    const marked = [];
    for (const x of out.tips) {
      const match = pending.find((p) => !marked.includes(p.id) && p.amountMicro === x.amountMicro && partyMatches(x.recipient, { username: p.username, id: p.userId }));
      if (!match) continue;
      await markPaid(deps, match.id);
      marked.push(match.id);
    }
    if (!marked.length) return 'Saw a vault payout but no pending line matches it. An admin can /markpaid.';
    const missed = out.tips.length - marked.length;
    return `Marked paid: ${marked.map((id) => `payout #${id}`).join(', ')}.${missed ? ` ${missed} line${missed === 1 ? '' : 's'} matched nothing. An admin can /markpaid.` : ''}`;
  }

  // 2) Someone paying the vault: a sponsor funding a game, or a prize pot tip.
  const tip = parseVaultDeposit(text, entities, opts);
  if (!tip) return T.unreadableTip(s);
  const from = msg.from;
  if (trust.forwarded && !forwarderIsSender(from, tip)) return "That's someone else's tip. Forward your own Cwallet confirmation. Cwallet shows your name under a different name? An admin can /credit or /fund you.";
  if (!(await deps.store.recordTip(key, { kind: 'deposit', amountMicro: tip.amountMicro, from: from?.id ?? null }))) return 'Already counted that one.';
  await rememberUser(deps, from);

  // A #<pot note> tip is always a pot tip. Untagged: it funds this person's open sponsor game if they
  // have one, otherwise it goes in the pot (Cwallet may not echo the note, so the note is never required).
  const potNoted = (tip.notes ?? []).includes(T.POT_NOTE);
  const waiting = potNoted ? null : (await deps.store.findGames({ status: ['awaiting_funds'] }))
    .filter((g) => Number(g.sponsorId) === Number(from.id))
    .sort((a, b) => b.id - a.id)[0];
  if (waiting) {
    if (tip.amountMicro < waiting.amountMicro) {
      await notifyAdmins(deps, `Short sponsor tip: ${T.at(from.username)} sent ${T.money(tip.amountMicro, s.token)} for game #${waiting.id} (${T.money(waiting.amountMicro, s.token)}). Not funded.`);
      return `That is ${T.money(tip.amountMicro, s.token)}. Game #${waiting.id} needs ${T.money(waiting.amountMicro, s.token)}. Not funded yet. The admins got pinged and will sort it.`;
    }
    await fundGame(deps, waiting.id, 'tip');
    const extraMicro = tip.amountMicro - waiting.amountMicro;
    if (extraMicro > 0) await deps.store.addPot(extraMicro);
    const fresh = await deps.store.getGame(waiting.id);
    const where = fresh?.status === 'queued' ? 'It is queued and opens after the current game.' : 'The lobby is live in the group. Go hype it.';
    return [
      `<b>Done. Game #${waiting.id} is funded.</b>`,
      `Prize: ${T.money(waiting.prizeMicro, s.token)}. ${where}`,
      extraMicro > 0 ? `Extra ${T.money(extraMicro, s.token)} went in the prize pot.` : null,
    ].filter(Boolean).join('\n');
  }
  const pot = await deps.store.addPot(tip.amountMicro);
  return [
    `<b>Got it. ${T.money(tip.amountMicro, s.token)} added to the prize pot.</b>`,
    `Pot: ${T.money(pot, s.token)}. Next round winner takes it. Legend behavior.`,
  ].join('\n');
}

/**
 * DM only: a message that tried to be a confirmation and is not one we can trust. Returns a hint, or
 * null when the message has nothing to do with tips (so the group never hears about it).
 */
export async function walletHintFor(deps, msg) {
  if (msg?.chat?.type !== 'private') return null;
  const text = msg.text ?? msg.caption ?? '';
  if (text.startsWith('/')) return null;
  const s = await settings(deps);
  if (msg.forward_origin) return T.walletHint('forward', s);
  if (/tip\s+details|\btipped\s*:/i.test(text)) return T.walletHint('copied', s);
  return null;
}

// ---------------------------------------------------------------- feedback

export const FEEDBACK_MAX_PER_HOUR = 3;
const FEEDBACK_WAIT_S = 600;

/** Forward one suggestion or bug report to the bot admins (DM only, never the group). Returns the ack. */
export async function submitFeedback(deps, from, text) {
  const body = String(text ?? '').trim();
  if (!body) return T.FEEDBACK_PROMPT;
  if ((await deps.store.countFeedback(from.id, 3600)) > FEEDBACK_MAX_PER_HOUR) return T.FEEDBACK_LIMIT;
  await rememberUser(deps, from);
  await deps.store.saveFeedback({ at: deps.now(), userId: from.id, username: from.username ?? null, text: body.slice(0, 3000) });
  await notifyAdmins(deps, T.feedbackAdminText(from, body), { groupFallback: false });
  return T.FEEDBACK_THANKS;
}

/** /feedback with no text in DM (or the Feedback button): ask them to type it, and take their next message. */
export async function askFeedback(deps, from, chatId) {
  await deps.store.setFeedbackWait(from.id, FEEDBACK_WAIT_S);
  return send(deps, chatId, T.FEEDBACK_PROMPT);
}

/** DM only: the message right after a feedback prompt is the feedback. Returns the ack, or null. */
export async function feedbackReply(deps, msg) {
  if (msg?.chat?.type !== 'private' || !msg.from) return null;
  const text = msg.text ?? msg.caption ?? '';
  if (!text || text.startsWith('/') || msg.forward_origin) return null;
  if (!(await deps.store.takeFeedbackWait(msg.from.id))) return null;
  return submitFeedback(deps, msg.from, text);
}

// ---------------------------------------------------------------- Mini App view

/** What one player may see. Never includes the open question's answer. */
export async function playerView(deps, user, gameIdHint) {
  const s = await settings(deps);
  let g = gameIdHint ? await deps.store.getGame(gameIdHint) : null;
  if (!g || !ACTIVE.includes(g.status)) {
    const active = await deps.store.findGames({ status: ACTIVE });
    g = active.sort((a, b) => b.id - a.id)[0] ?? g;
  }
  if (!g) {
    // Nothing live: show the last game's results for a few minutes so winners get their moment.
    const last = await deps.store.getLastFinished();
    if (last && deps.now() - Number(last.at) < RESULTS_SHOW_MS) g = await deps.store.getGame(last.gameId);
  }
  const vault = T.isVault(user, s);
  const potMicro = Math.max(0, await deps.store.getPot());
  const copy = T.potCopy(s);
  const base = {
    brand: BRAND_NAME, freeLine: T.FREE_TO_PLAY, secondsPerQuestion: T.secs(s),
    me: { id: user?.id ?? null, username: user?.username ?? null, isVault: vault },
    // Prize pot card: the pot and the tip line with a Copy button (the vault gets a plain note instead).
    pot: {
      amount: `${formatAmount(potMicro)} ${s.token}`,
      empty: potMicro <= 0,
      command: copy && !vault ? copy.command : null,
      note: vault ? T.VAULT_SELF : null,
      steps: 'Paste it in the game group and send. Then forward Cwallet\'s "tipped" reply to me in DM.',
    },
    feedbackUrl: await botLink(deps, 'feedback'),
  };
  if (!g) return { ...base, game: null };
  const player = user ? await deps.store.getPlayer(g.id, user.id) : null;
  const now = deps.now();
  const view = {
    id: g.id, kind: g.kind, status: g.status, phase: g.phase ?? null, winMode: g.winMode,
    prize: g.kind === 'test' ? null : `${formatAmount(g.prizeMicro)} ${s.token}`,
    sponsor: g.kind === 'sponsored' ? (g.sponsorUsername ? `@${g.sponsorUsername}` : g.sponsorName) : null,
    total: g.questionCount, qIndex: g.currentQ ?? -1, timerMs: s.questionMs,
    lobbyEndsInMs: g.status === 'lobby' ? Math.max(0, (g.lobbyEndsAt ?? 0) * 1000 - now) : null,
    playerCount: (await deps.store.listPlayers(g.id)).length, maxPlayers: g.maxPlayers,
    joined: !!player, alive: player ? player.alive !== false : false,
    canJoin: g.status === 'lobby' && !player,
    question: null, msLeft: null, reveal: null, myAnswer: null, myScore: 0,
  };
  if (g.status === 'running' && g.currentQ >= 0 && (g.phase === 'question' || g.phase === 'reveal')) {
    const q = questionById(g.questionIds[g.currentQ]);
    view.question = { q: q.q, options: q.options.slice() };
    if (g.phase === 'question') view.msLeft = Math.max(0, s.questionMs - (now - (g.qOpenedMs ?? now)));
    if (g.phase === 'reveal') view.reveal = { answer: q.answer };
  }
  if (player) {
    const mine = (await deps.store.listAnswers(g.id)).filter((a) => Number(a.userId) === Number(user.id));
    const closedThrough = g.phase === 'question' ? g.currentQ - 1 : g.currentQ;
    view.myScore = mine.filter((a) => a.correct && a.qIndex <= closedThrough).length;
    const cur = mine.find((a) => a.qIndex === g.currentQ);
    view.myAnswer = cur ? cur.option : null;
  }
  if (g.status === 'finished') view.result = resultView(g, s, user);
  return { ...base, game: view };
}

/** Finished game, as the Mini App shows it: winners with amounts and this player's line. No standings of others. */
function resultView(g, s, user) {
  const r = g.result ?? null;
  if (!r) return { ready: false, winners: [], mine: null };
  const winners = (r.awards ?? []).map((a) => ({
    username: a.username ? `@${a.username}` : 'Anon',
    amount: `${formatAmount(a.amountMicro)} ${s.token}`,
  }));
  const myAward = user ? (r.awards ?? []).find((a) => Number(a.userId) === Number(user.id)) : null;
  const rank = user ? (r.standings ?? []).findIndex((x) => Number(x.userId) === Number(user.id)) : -1;
  const row = rank >= 0 ? r.standings[rank] : null;
  return {
    ready: true,
    winners,
    mine: row ? { won: !!myAward, amount: myAward ? `${formatAmount(myAward.amountMicro)} ${s.token}` : null, rank: rank + 1, score: row.score } : null,
  };
}

export { formatAmount };
