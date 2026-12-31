// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Buttons: sponsor amount (sa:), sponsor setup (sp:), lobby join (j:), in-chat answers (a:),
// admin settings menu (st:), Tip the pot (pt; en from old posts), sponsor Start (ss:), admin Start a free round (sr),
// admin online check Yes/No (ao:).

import { api } from 'sdk';
import { settingsButton } from '../lib/adminMenu.js';
import { deps } from '../lib/deps.js';
import { adminOnlineAnswer, isAdmin, joinGame, potCard, sponsorButton, sponsorStart, startPotRound, startSponsorDraft, submitAnswer } from '../lib/engine.js';
import { answerToast } from '../lib/texts.js';

export default async function (cq) {
  const data = cq.data ?? '';
  let text = '';
  let alert = false;
  try {
    let m;
    if ((m = /^sp:(\d+):([a-z]+):([a-z0-9_]+)$/.exec(data))) {
      text = await sponsorButton(deps, cq.from, Number(m[1]), m[2], m[3]);
    } else if ((m = /^sa:(\d+)$/.exec(data))) {
      const chatId = cq.message?.chat?.id ?? cq.from.id;
      const sent = await startSponsorDraft(deps, cq.from, chatId, Number(m[1]));
      text = sent ? 'Answer four quick ones.' : "Couldn't start it. Try /sponsor again.";
    } else if ((m = /^ao:(\d+):([yn])$/.exec(data))) {
      text = await adminOnlineAnswer(deps, cq.from, Number(m[1]), m[2] === 'y');
      if (cq.message) await api.editMessageReplyMarkup({ chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => undefined);
    } else if ((m = /^ss:(\d+)$/.exec(data))) {
      text = await sponsorStart(deps, cq.from, Number(m[1]));
      alert = text.startsWith('Need');
    } else if (data === 'sr') {
      text = (await isAdmin(deps, cq.from.id)) ? (await startPotRound(deps)).text : 'Admins only.';
    } else if (data.startsWith('st:')) {
      const r = await settingsButton(deps, cq);
      text = r.text;
      alert = !!r.alert;
    } else if (data === 'pt' || data === 'en') {
      const chat = cq.message?.chat ?? { id: cq.from.id, type: 'private' };
      const card = await potCard(deps, cq.from, chat);
      await api.sendMessage({ chat_id: chat.id, text: card.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...card.extra }).catch(() => undefined);
      text = 'Pot steps are up.';
    } else if ((m = /^j:(\d+)$/.exec(data))) {
      const r = await joinGame(deps, Number(m[1]), cq.from);
      text = r.text;
      alert = r.code !== 'ok' && r.code !== 'already';
    } else if ((m = /^a:(\d+):(\d+):(\d+)$/.exec(data))) {
      const opt = Number(m[3]);
      text = answerToast(await submitAnswer(deps, Number(m[1]), cq.from, Number(m[2]), opt), opt);
    }
  } catch (e) {
    console.error('callback failed', data, e);
    text = 'Something broke on our end. Tap it again, or ping an admin.';
  }
  await api.answerCallbackQuery({ callback_query_id: cq.id, text, show_alert: alert }).catch(() => undefined);
}
