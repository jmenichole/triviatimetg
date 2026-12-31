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
import { mergeSettings } from './config.js';
import { eliminationAwards, paidPot, topScoreAwards, cutFor } from './prizes.js';
import { pickQuestionIds, questionById, topicLabel } from './questions.js';
import { answerGate, computeStandings, eliminationStep } from './scoring.js';
import { applyChoice, defaultSetup, effectiveQuestionCount, preview, sponsorTopics } from './sponsorSetup.js';
import * as T from './texts.js';
import { forwarderIsSender, isTrustedWalletMessage, parseVaultDeposit, parseVaultPayout, partyMatches, tipDedupeKey } from './tipParser.js';
import { formatAmount } from './money.js';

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

async function notifyAdmins(deps, text) {
  const ids = await adminRecipients(deps);
  let delivered = 0;
  for (const id of ids) if (await send(deps, id, text)) delivered++;
  if (!delivered) {
    const group = await deps.store.getGroup();
    if (group) await send(deps, group, `<b>Admins</b> (DM me /start so I can send these privately)\n${text}`);
  }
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
  return { inline_keyboard: [row] };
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

// ---------------------------------------------------------------- sponsor setup

/** Step 1: amount buttons from the sponsor minimum up. */
export function sponsorAmountKeyboard(s) {
  const min = s.sponsorMinMicro;
  const picks = [...new Set([min, 10_000_000, 25_000_000, 50_000_000, 100_000_000].filter((x) => x >= min))].sort((a, b) => a - b).slice(0, 4);
  return { inline_keyboard: [picks.map((m) => ({ text: `${formatAmount(m)} ${s.token}`, callback_data: `sa:${m}` }))] };
}

/** /sponsor with no amount: ask for one with buttons. Returns the sent message or null. */
export async function askSponsorAmount(deps, chatId) {
  const s = await settings(deps);
  return send(deps, chatId, T.sponsorAmountText(s), { reply_markup: sponsorAmountKeyboard(s) });
}

async function fundKeyboard(deps, g) {
  const rows = [];
  const link = await groupLink(deps);
  if (link) rows.push([{ text: 'Open the group', url: link }]);
  rows.push([{ text: 'Cancel this game', callback_data: `sp:${g.id}:x:1` }]);
  return { inline_keyboard: rows };
}

export function setupKeyboard(g) {
  const k = (label, data) => ({ text: label, callback_data: data });
  const on = (cond, label) => (cond ? `[${label}]` : label);
  const id = g.id;
  const rows = [
    [k(on(g.winMode === 'top', 'Top score'), `sp:${id}:m:top`), k(on(g.winMode === 'last', 'Last one right'), `sp:${id}:m:last`)],
  ];
  if (g.winMode === 'last') rows.push([k(on(g.tieRule === 'split', 'Tie: split'), `sp:${id}:t:split`), k(on(g.tieRule === 'fastest', 'Tie: fastest'), `sp:${id}:t:fastest`)]);
  rows.push([10, 25, 50, 100, 250].map((n) => k(on(g.maxPlayers === n, `${n}p`), `sp:${id}:p:${n}`)));
  rows.push([5, 8, 10, 12, 15, 20].map((n) => k(on(g.questionCount === n, `${n}q`), `sp:${id}:q:${n}`)));
  const topics = sponsorTopics();
  for (let i = 0; i < topics.length; i += 3) rows.push(topics.slice(i, i + 3).map((t) => k(on(g.topic === t.key, t.key === 'general' ? 'General' : t.label), `sp:${id}:o:${t.key}`)));
  rows.push([k(on(g.applyCut, 'Cut on'), `sp:${id}:c:1`), k(on(!g.applyCut, 'Cut off'), `sp:${id}:c:0`)]);
  rows.push([k('Fund it', `sp:${id}:go:1`), k('Cancel', `sp:${id}:x:1`)]);
  return { inline_keyboard: rows };
}

/** /sponsor 25 → a draft game the sponsor configures with buttons. */
export async function startSponsorDraft(deps, from, chatId, amountMicro) {
  const s = await settings(deps);
  const group = await deps.store.getGroup();
  if (!group) return send(deps, chatId, 'No game group yet. An admin adds me to the group first.');
  if (!from.username) return send(deps, chatId, T.seatRefusal('no_username'));
  if (amountMicro === null || !Number.isFinite(amountMicro)) {
    return send(deps, chatId, `How much? <code>/sponsor ${formatAmount(s.sponsorMinMicro)}</code> (min ${T.money(s.sponsorMinMicro, s.token)}).`);
  }
  if (amountMicro < s.sponsorMinMicro) return send(deps, chatId, `Minimum is ${T.money(s.sponsorMinMicro, s.token)}. Dream bigger.`);
  if (!s.vaultUsername) return send(deps, chatId, 'The vault is not set up yet. An admin runs /set vault USERNAME.');
  const setup = defaultSetup(amountMicro);
  const pv = preview(setup, s.cutBps);
  const g = await deps.store.createGame({
    kind: 'sponsored', status: 'draft', chatId: group,
    sponsorId: from.id, sponsorUsername: from.username.toLowerCase(), sponsorName: displayName(from),
    ...setup, cutMicro: pv.cutMicro, prizeMicro: pv.prizeMicro, setupChatId: chatId,
  });
  const msg = await send(deps, chatId, T.sponsorSetupText(g, pv, s, topicLabel(g.topic)), { reply_markup: setupKeyboard(g) });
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
    if (g.status !== 'draft' && g.status !== 'awaiting_funds') return 'Too late. It is funded. An admin can /cancelgame it.';
    if (!(await deps.store.updateGame(g.id, { status: 'cancelled' }, { status: g.status }))) return 'Too late. It is funded.';
    await edit(deps, g.setupChatId, g.setupMsgId, 'Sponsor setup cancelled. No money moved. Already tipped? Tell an admin, they will refund you.');
    return 'Cancelled.';
  }
  if (g.status !== 'draft') return 'Already locked in.';
  if (field === 'go') {
    const questionCount = effectiveQuestionCount(g);
    const pv = preview(g, s.cutBps);
    const ok = await deps.store.updateGame(g.id, { status: 'awaiting_funds', questionCount, cutMicro: pv.cutMicro, prizeMicro: pv.prizeMicro }, { status: 'draft' });
    if (!ok) return 'Already locked in.';
    const fresh = await deps.store.getGame(g.id);
    await edit(deps, g.setupChatId, g.setupMsgId, T.fundText(fresh, s), { reply_markup: await fundKeyboard(deps, fresh) });
    return 'Locked. Now fund it.';
  }
  const next = applyChoice(g, field, value);
  if (!next) return 'Not an option.';
  const pv = preview(next, s.cutBps);
  const patch = { winMode: next.winMode, tieRule: next.tieRule, maxPlayers: next.maxPlayers, questionCount: next.questionCount, topic: next.topic, applyCut: next.applyCut, cutMicro: pv.cutMicro, prizeMicro: pv.prizeMicro };
  await deps.store.updateGame(g.id, patch, { status: 'draft' });
  const fresh = { ...g, ...patch };
  await edit(deps, g.setupChatId, g.setupMsgId, T.sponsorSetupText(fresh, pv, s, topicLabel(fresh.topic)), { reply_markup: setupKeyboard(fresh) });
  return 'Updated.';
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
    : T.lobbyText(fresh, s, 0, lobbySeconds, topicLabel(g.topic));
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
  return true;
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
    await edit(deps, g.chatId, g.lobbyMsgId, T.lobbyText(g, s, count, secondsLeft, topicLabel(g.topic)), { reply_markup: await lobbyKeyboard(deps, s, g) });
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
  const from = g.kind === 'paid' ? 'starting' : 'lobby';
  const ids = pickQuestionIds(g.topic, g.questionCount, deps.rand);
  if (!ids.length) {
    await failGame(deps, g.id, 'no questions');
    return false;
  }
  const ok = await deps.store.updateGame(g.id, { status: 'running', questionIds: ids, questionCount: ids.length, currentQ: -1, phase: 'lead', mode: s.mode }, { status: from });
  if (!ok) return false;
  const players = await deps.store.listPlayers(g.id);
  const fresh = await deps.store.getGame(g.id);
  const lead = LEAD_SECONDS[s.mode] ?? 3;
  const extra = {};
  if (s.mode === 'miniapp') {
    const link = await miniAppLink(deps, s, g.id);
    if (link) extra.reply_markup = { inline_keyboard: [[{ text: 'Play now', url: link }]] };
  }
  const head = g.kind === 'paid'
    ? T.paidStartText(fresh, s, players.length)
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

  const alloc = g.winMode === 'last' && finalists
    ? eliminationAwards(standings, finalists, g.tieRule, g.prizeMicro, s.winnerFloorMicro, s.payoutDecimals)
    : topScoreAwards(standings, g.prizeMicro, s.winnerFloorMicro, s.payoutDecimals);

  if (!alloc.awards.length) {
    await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: [] } }, {});
    const why = g.kind === 'sponsored' ? `Nobody got one right. Brutal. ${T.at(g.sponsorUsername)} gets a full refund.` : 'Nobody got one right. Brutal. Entries are back on your balance.';
    await send(deps, g.chatId, T.resultText(fin, s, standings, [], why));
    await refund(deps, { ...g, status: 'finished' }, 'no_winner');
    return startNextQueued(deps);
  }

  const note = alloc.trimmed ? `Split would drop under ${T.money(s.winnerFloorMicro, s.token)} each, so the fastest tied players take it.` : null;
  const payouts = await deps.store.addPayouts(alloc.awards.map((a) => ({ gameId: g.id, userId: a.userId, username: a.username, amountMicro: a.amountMicro, kind: 'prize' })));
  await deps.store.updateGame(g.id, { result: { standings: standings.slice(0, 20), awards: alloc.awards, remainderMicro: alloc.remainderMicro } }, {});
  await send(deps, g.chatId, T.resultText(fin, s, standings, alloc.awards, note));
  await notifyAdmins(deps, T.adminPayoutText(g, payouts, s));
  return startNextQueued(deps);
}

/** Give money back. Sponsored: a refund line to the sponsor. Paid: entries go back on balances. */
async function refund(deps, g, reason) {
  const s = await settings(deps);
  if (g.kind === 'sponsored') {
    const [p] = await deps.store.addPayouts([{ gameId: g.id, userId: g.sponsorId, username: g.sponsorUsername, amountMicro: g.amountMicro, kind: 'refund' }]);
    await notifyAdmins(deps, `${T.adminPayoutText(g, [p], s)}\nReason: ${T.esc(reason)}`);
  } else if (g.kind === 'paid') {
    const players = await deps.store.listPlayers(g.id);
    for (const p of players) await deps.store.addBalance(p.userId, g.entryPriceMicro ?? s.entryPriceMicro);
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
  const games = await deps.store.findGames({ status: ['lobby', 'running', 'draft', 'awaiting_funds', 'lobby_pending'] });
  for (const g of games) {
    try {
      if (g.status === 'lobby' && g.lobbyEndsAt && now / 1000 > g.lobbyEndsAt + 60) await closeLobby(deps, g.id);
      else if (g.status === 'running' && now - (g.updatedAt ?? 0) > STALL_MS) await failGame(deps, g.id, 'stalled');
      else if (g.status === 'lobby_pending' && now - (g.updatedAt ?? 0) > STALL_MS) await openLobby(deps, g.id);
      else if ((g.status === 'draft' || g.status === 'awaiting_funds') && now - (g.createdAt ?? 0) > 24 * 3600_000) {
        await deps.store.updateGame(g.id, { status: 'expired' }, { status: g.status });
      }
    } catch (e) {
      console.error('sweep', g.id, e);
    }
  }
  await startNextQueued(deps);
}

// ---------------------------------------------------------------- paid rounds

/** Inline row with the "Get an entry" button (callback en). */
export function getEntryRow() {
  return [{ text: T.GET_ENTRY, callback_data: 'en' }];
}

/**
 * The 3-step entry card for /entry, /start entry and the Get an entry button. In the group it says
 * "paste it here" and carries an Open DM button for step 3. The vault account gets told it can't tip itself.
 * Returns { text, extra }.
 */
export async function entryCard(deps, from, chat) {
  const s = await settings(deps);
  if (T.isVault(from, s)) return { text: T.VAULT_SELF, extra: {} };
  const inGroup = chat?.type === 'group' || chat?.type === 'supergroup';
  const extra = {};
  if (inGroup) {
    const dm = await botLink(deps, 'entry');
    if (dm) extra.reply_markup = { inline_keyboard: [[{ text: 'Open DM', url: dm }]] };
  }
  return { text: T.entryText(s, { inGroup }), extra };
}

/** Whole entries this user can spend right now. */
export async function entriesOf(deps, userId, s) {
  const u = userId ? await deps.store.getUser(userId) : null;
  return Math.floor((u?.balanceMicro ?? 0) / s.entryPriceMicro);
}

export async function paidRoundStatus(deps) {
  const s = await settings(deps);
  const users = await deps.store.usersWithBalance(s.entryPriceMicro);
  const eligible = users.filter((u) => u.username);
  const pot = paidPot(eligible.length, s.entryPriceMicro, s.cutBps);
  return { s, eligible, pot, ready: eligible.length > 0 && pot.prizeMicro >= s.minPotMicro };
}

/** /startround: charge one entry from everyone who has one, and run a top-score round. */
export async function startPaidRound(deps) {
  const group = await deps.store.getGroup();
  if (!group) return { ok: false, text: 'No game group yet.' };
  if ((await deps.store.findGames({ status: [...ACTIVE, 'starting'] })).length) return { ok: false, text: 'A game is already going.' };
  const { s, eligible, pot, ready } = await paidRoundStatus(deps);
  if (!ready) return { ok: false, code: 'pot', text: `Pot is ${T.money(pot.prizeMicro, s.token)}. Needs ${T.money(s.minPotMicro, s.token)}.` };
  const g = await deps.store.createGame({
    kind: 'paid', status: 'starting', chatId: group, winMode: 'top', tieRule: 'split', maxPlayers: 0,
    questionCount: s.paidQuestions, topic: s.paidTopic, amountMicro: pot.grossMicro, cutMicro: pot.cutMicro, prizeMicro: pot.prizeMicro,
    applyCut: true, entryPriceMicro: s.entryPriceMicro,
  });
  const now = deps.now();
  for (const u of eligible) {
    if (await deps.store.chargeBalance(u.id, s.entryPriceMicro)) {
      await deps.store.addPlayer(g.id, { userId: u.id, username: u.username, name: u.name, joinedAt: now });
    }
  }
  const charged = await deps.store.listPlayers(g.id);
  const real = paidPot(charged.length, s.entryPriceMicro, s.cutBps);
  await deps.store.updateGame(g.id, { amountMicro: real.grossMicro, cutMicro: real.cutMicro, prizeMicro: real.prizeMicro }, {});
  await startGame(deps, g.id);
  return { ok: true, text: `Paid round #${g.id} is on.` };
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

  // 2) Someone paying the vault: a sponsor funding a game, or an entry.
  const tip = parseVaultDeposit(text, entities, opts);
  if (!tip) return T.unreadableTip(s);
  const from = msg.from;
  if (trust.forwarded && !forwarderIsSender(from, tip)) return "That's someone else's tip. Forward your own Cwallet confirmation. Cwallet shows your name under a different name? An admin can /credit or /fund you.";
  if (!(await deps.store.recordTip(key, { kind: 'deposit', amountMicro: tip.amountMicro, from: from?.id ?? null }))) return 'Already counted that one.';
  await rememberUser(deps, from);

  const waiting = (await deps.store.findGames({ status: ['awaiting_funds'] }))
    .filter((g) => Number(g.sponsorId) === Number(from.id))
    .sort((a, b) => b.id - a.id)[0];
  if (waiting) {
    if (tip.amountMicro < waiting.amountMicro) {
      await notifyAdmins(deps, `Short sponsor tip: ${T.at(from.username)} sent ${T.money(tip.amountMicro, s.token)} for game #${waiting.id} (${T.money(waiting.amountMicro, s.token)}). Not funded.`);
      return `That is ${T.money(tip.amountMicro, s.token)}. Game #${waiting.id} needs ${T.money(waiting.amountMicro, s.token)}. Not funded yet. The admins got pinged and will sort it.`;
    }
    await fundGame(deps, waiting.id, 'tip');
    const extraMicro = tip.amountMicro - waiting.amountMicro;
    if (extraMicro > 0) await deps.store.addBalance(from.id, extraMicro);
    const fresh = await deps.store.getGame(waiting.id);
    const where = fresh?.status === 'queued' ? 'It is queued and opens after the current game.' : 'The lobby is live in the group. Go hype it.';
    return [
      `<b>Done. Game #${waiting.id} is funded.</b>`,
      `Prize: ${T.money(waiting.prizeMicro, s.token)}. ${where}`,
      extraMicro > 0 ? `Extra ${T.money(extraMicro, s.token)} went to your entry balance.` : null,
    ].filter(Boolean).join('\n');
  }
  const bal = await deps.store.addBalance(from.id, tip.amountMicro);
  const entries = Math.floor(bal / s.entryPriceMicro);
  return [
    `<b>Got it. ${T.money(tip.amountMicro, s.token)} credited.</b>`,
    `Balance: ${T.money(bal, s.token)} (${entries} entr${entries === 1 ? 'y' : 'ies'}).`,
    entries > 0 ? "You're in the next paid round when an admin starts it." : `One entry is ${T.money(s.entryPriceMicro, s.token)}.`,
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
  const myEntries = user?.id ? await entriesOf(deps, user.id, s) : 0;
  const vault = T.isVault(user, s);
  const base = {
    brand: BRAND_NAME, freeLine: T.FREE_TO_PLAY, secondsPerQuestion: T.secs(s), entry: T.entryCopy(s),
    me: { id: user?.id ?? null, username: user?.username ?? null, entries: myEntries, isVault: vault },
    // Top-of-screen entry card: shown to someone with no entry (the vault gets the plain note instead).
    entryCard: T.entryCopy(s) && myEntries === 0 ? (vault ? { note: T.VAULT_SELF } : { ...T.entryCopy(s), steps: 'Paste it in the game group and send. Then forward Cwallet\'s "tipped" reply to me in DM.' }) : null,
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

export { cutFor, formatAmount };
