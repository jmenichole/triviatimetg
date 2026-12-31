// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Buttons: sponsor amount (sa:), sponsor setup (sp:), lobby join (j:), in-chat answers (a:),
// admin settings menu (st:), Get an entry (en).

import { api } from 'sdk';
import { settingsButton } from '../lib/adminMenu.js';
import { deps } from '../lib/deps.js';
import { entryCard, joinGame, sponsorButton, startSponsorDraft, submitAnswer } from '../lib/engine.js';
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
      text = sent ? 'Now pick your settings.' : "Couldn't start it. Try /sponsor again.";
    } else if (data.startsWith('st:')) {
      const r = await settingsButton(deps, cq);
      text = r.text;
      alert = !!r.alert;
    } else if (data === 'en') {
      const chat = cq.message?.chat ?? { id: cq.from.id, type: 'private' };
      const card = await entryCard(deps, cq.from, chat);
      await api.sendMessage({ chat_id: chat.id, text: card.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...card.extra }).catch(() => undefined);
      text = 'Entry steps are up.';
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
