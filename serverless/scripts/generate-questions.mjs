// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Drafts new multiple-choice questions with the Groq API into review/new-questions.json for a human
// to skim. Nothing here touches the live bank; scripts/merge-questions.mjs does that after review.
//
//   GROQ_API_KEY=... node scripts/generate-questions.mjs [--target 50] [--topic Science] [--parallel 1] [--model openai/gpt-oss-120b]
// Resumable: it tops each topic up to --target counting drafts already in the review file.
// Behind a proxy that injects the key, run with NODE_USE_ENV_PROXY=1 and no GROQ_API_KEY.
//
// Each draft is checked: 4 distinct options, one answer index, no emojis, no "all/none of the above",
// not a duplicate (or near duplicate) of a bank or earlier draft question, and a second model, asked blind
// in one call per batch, must pick the same answer and be sure. Drafts that fail the blind check are dropped, and so are drafts whose correct
// answer is already the correct answer of another question in the topic (numbers excepted).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const BANK = path.join(root, 'data', 'questions.json');
const OUT = path.join(root, 'review', 'new-questions.json');
const MD = path.join(root, 'review', 'new-questions.md');

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const TARGET = Number(arg('target', 50));
const ONLY = arg('topic', null);
const MODEL = arg('model', 'openai/gpt-oss-120b');
const CHECK_MODEL = arg('check-model', 'openai/gpt-oss-20b');
const BATCH = 25;

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\uFE0F\u200D]/u;
export const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set('the a an of in on is was what which who how many to for and by with at from as that this its it are does did do s'.split(' '));
const words = (s) => new Set(norm(s).split(' ').filter((w) => w && !STOP.has(w)));
function similar(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return false;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size) >= 0.8 && n >= 2;
}

async function groq(messages, { json = true, temperature = 0.8, model = MODEL } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (process.env.GROQ_API_KEY) headers.authorization = `Bearer ${process.env.GROQ_API_KEY}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages, temperature, ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}), ...(json ? { response_format: { type: 'json_object' } } : {}) }),
    });
    if (r.status === 429 || r.status >= 500) {
      const wait = Number(r.headers.get('retry-after') ?? 10) * 1000;
      if (wait > 120000) throw new Error(`groq rate limit: retry after ${Math.round(wait / 60000)} min`);
      await new Promise((res) => setTimeout(res, wait + 500));
      continue;
    }
    const d = await r.json();
    if (!r.ok) throw new Error(`groq ${r.status}: ${d?.error?.message ?? 'error'}`);
    return d.choices[0].message.content;
  }
  throw new Error('groq: gave up after retries');
}

function shuffleOptions(options, answer) {
  const order = options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { options: order.map((i) => options[i]), answer: order.indexOf(answer) };
}

function check(d, known) {
  if (!d || typeof d.q !== 'string' || !Array.isArray(d.options) || d.options.length !== 4) return 'shape';
  const opts = d.options.map((o) => String(o).trim());
  if (!Number.isInteger(d.answer) || d.answer < 0 || d.answer > 3) return 'answer index';
  if (opts.some((o) => !o) || new Set(opts.map(norm)).size !== 4) return 'options not distinct';
  const all = [d.q, ...opts].join(' ');
  if (EMOJI.test(all)) return 'emoji';
  if (/\b(all|none|both) of the (above|these)\b/i.test(all)) return 'all/none of the above';
  if (d.q.length > 160 || opts.some((o) => o.length > 60)) return 'too long';
  const nq = norm(d.q);
  for (const k of known) if (norm(k) === nq || similar(k, d.q)) return 'duplicate';
  return null;
}

/** One call checks a whole batch with a second model that never sees the answer key. */
async function blindAnswers(list) {
  const letters = 'ABCD';
  const body = list.map((q, i) => `${i + 1}) ${q.q}\n${q.options.map((o, j) => `${letters[j]}. ${o}`).join('\n')}`).join('\n\n');
  const prompt = `Answer each multiple-choice question.\n\n${body}\n\nReply with JSON {"answers":[{"n":1,"answer":"A|B|C|D","sure":true|false}]}, one entry per question. "sure" is false if more than one option could be argued correct or the question is ambiguous.`;
  const out = JSON.parse(await groq([{ role: 'user', content: prompt }], { temperature: 0, model: CHECK_MODEL }));
  const res = list.map(() => null);
  for (const a of out.answers ?? []) {
    const i = Number(a.n) - 1;
    if (i >= 0 && i < list.length) res[i] = { index: letters.indexOf(String(a.answer ?? '').trim().toUpperCase()[0]), sure: a.sure !== false };
  }
  return res;
}

async function draftBatch(topic, n, examples, avoid) {
  const sys = 'You write pub-quiz trivia for a Telegram group game. Plain, friendly, short questions a casual player can read in a few seconds. Facts that are stable and widely documented; no trick questions, no opinions, no dates of recent events, no questions whose answer changes over time. Exactly 4 options, exactly one clearly correct, the 3 wrong ones plausible but definitely wrong. No emojis. No "all of the above" or "none of the above". Mix easy and medium difficulty.';
  const user = `Topic: ${topic}\nWrite ${n} new questions in this topic.\nStyle examples:\n${examples.map((e) => JSON.stringify({ q: e.q, options: e.options, answer: e.answer })).join('\n')}\n\nDo NOT repeat or rephrase any of these existing questions:\n${avoid.map((a) => `- ${a}`).join('\n')}\n\nReturn JSON {"questions":[{"q":"...","options":["...","...","...","..."],"answer":0}]} where answer is the 0-based index of the correct option.`;
  const out = JSON.parse(await groq([{ role: 'system', content: sys }, { role: 'user', content: user }]));
  return Array.isArray(out.questions) ? out.questions : [];
}

async function main() {
  const bank = JSON.parse(fs.readFileSync(BANK, 'utf8'));
  const review = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { note: '', questions: [] };
  const topics = [...new Set(bank.map((q) => q.category).filter((c) => c && c.toLowerCase() !== 'general'))];
  const stats = {};
  let rid = review.questions.reduce((m, q) => Math.max(m, q.rid), 0);
  const save = () => {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(review, null, 1));
  };
  const runTopic = async (topic) => {
    const inBank = bank.filter((q) => q.category === topic);
    const drafted = () => review.questions.filter((q) => q.category === topic && !q.merged);
    const need = () => TARGET - inBank.length - drafted().length;
    const dropped = {};
    let tries = 0;
    while (need() > 0 && tries < 8) {
      tries++;
      const known = [...bank.map((q) => q.q), ...review.questions.map((q) => q.q)];
      const avoid = [...inBank.map((q) => q.q), ...drafted().map((q) => q.q)];
      const examples = (inBank.length ? inBank : bank).slice(0, 3);
      let batch;
      try {
        batch = await draftBatch(topic, Math.min(BATCH, need() + 3), examples, avoid);
      } catch (e) {
        console.error(`${topic}: ${e.message}`);
        continue;
      }
      const answers = new Set([...inBank, ...drafted()].map((q) => norm(q.options[q.answer])));
      const fresh = [];
      for (const d of batch) {
        const why = check(d, [...known, ...fresh.map((f) => f.q)]);
        if (why) { dropped[why] = (dropped[why] ?? 0) + 1; continue; }
        const key = norm(d.options[d.answer]);
        if (!/^[0-9 .,]+$/.test(key) && answers.has(key)) { dropped['same answer as another question'] = (dropped['same answer as another question'] ?? 0) + 1; continue; }
        answers.add(key);
        fresh.push({ q: d.q.trim(), options: d.options.map((o) => String(o).trim()), answer: d.answer });
      }
      const blinds = fresh.length ? await blindAnswers(fresh).catch(() => fresh.map(() => null)) : [];
      fresh.forEach((q, i) => {
        const blind = blinds[i];
        if (need() <= 0) return;
        if (!blind) { dropped['blind check failed'] = (dropped['blind check failed'] ?? 0) + 1; return; }
        if (blind.index !== q.answer || !blind.sure) { dropped['blind check disagreed'] = (dropped['blind check disagreed'] ?? 0) + 1; return; }
        const s = shuffleOptions(q.options, q.answer);
        review.questions.push({ rid: ++rid, category: topic, q: q.q, options: s.options, answer: s.answer, approved: true });
      });
      save();
    }
    stats[topic] = { inBank: inBank.length, drafted: drafted().length, dropped };
    console.log(`${topic}: bank ${inBank.length}, drafts ${drafted().length}, dropped ${JSON.stringify(dropped)}`);
  };
  const todo = topics.filter((t) => !ONLY || ONLY.toLowerCase() === t.toLowerCase());
  const CONC = Number(arg('parallel', 1));
  for (let i = 0; i < todo.length; i += CONC) await Promise.all(todo.slice(i, i + CONC).map(runTopic));
  review.note = 'Drafts for review. Not live. Set "approved": false on any you do not want (or pass --drop to the merge script), then run: node scripts/merge-questions.mjs --write';
  fs.writeFileSync(OUT, JSON.stringify(review, null, 1));
  writeMarkdown(review);
}

export function writeMarkdown(review, file = MD) {
  const letters = 'ABCD';
  const pending = review.questions.filter((q) => !q.merged);
  const byTopic = new Map();
  for (const q of pending) (byTopic.get(q.category) ?? byTopic.set(q.category, []).get(q.category)).push(q);
  const lines = ['# New questions for review', '', 'Not live yet. Correct answer is in bold. To drop some, note their numbers and run', '`node scripts/merge-questions.mjs --drop 12,40 --write` (or set "approved": false in new-questions.json).', ''];
  lines.push(`${pending.length} drafts: ${[...byTopic].map(([t, l]) => `${t} ${l.length}`).join(', ')}`, '');
  for (const [topic, list] of [...byTopic].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`## ${topic} (${list.length})`, '');
    for (const q of list) {
      const opts = q.options.map((o, i) => (i === q.answer ? `**${letters[i]}. ${o}**` : `${letters[i]}. ${o}`)).join(' | ');
      lines.push(`${q.rid}. ${q.approved === false ? '[dropped] ' : ''}${q.q}`, `   ${opts}`, '');
    }
  }
  fs.writeFileSync(file, lines.join('\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
