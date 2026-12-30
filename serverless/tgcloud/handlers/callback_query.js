// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Buttons: sponsor setup (sp:), lobby join (j:), in-chat answers (a:).

import { api } from 'sdk';
import { deps } from '../lib/deps.js';
import { joinGame, sponsorButton, submitAnswer } from '../lib/engine.js';
import { answerToast } from '../lib/texts.js';

export default async function (cq) {
  const data = cq.data ?? '';
  let text = '';
  let alert = false;
  try {
    let m;
    if ((m = /^sp:(\d+):([a-z]+):([a-z0-9_]+)$/.exec(data))) {
      text = await sponsorButton(deps, cq.from, Number(m[1]), m[2], m[3]);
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
    text = 'Something broke. Try again.';
  }
  await api.answerCallbackQuery({ callback_query_id: cq.id, text, show_alert: alert }).catch(() => undefined);
}
