// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Moves reviewed drafts from review/new-questions.json into the bank (data/questions.json), then
// regenerates tgcloud/lib/questionBank.js. Dry run by default; add --write to apply.
//
//   node scripts/merge-questions.mjs                     list what would merge
//   node scripts/merge-questions.mjs --drop 12,40 --write   merge all approved drafts except 12 and 40
//   node scripts/merge-questions.mjs --only 3,4,5 --write   merge just these
//   node scripts/merge-questions.mjs --topic Science --write
//
// A draft is skipped when it has "approved": false, is already merged, or is in --drop. Merged drafts
// are appended (bank ids are position + 1, so existing ids never move) and marked "merged": true in
// the review file. Then run the tests and deploy as usual.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { norm, writeMarkdown } from './generate-questions.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const BANK = path.join(root, 'data', 'questions.json');
const REVIEW = path.join(root, 'review', 'new-questions.json');

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : null;
};
const ids = (s) => new Set(String(s ?? '').split(',').map((x) => Number(x.trim())).filter(Number.isInteger));
const drop = ids(arg('drop'));
const only = arg('only') ? ids(arg('only')) : null;
const topic = arg('topic')?.toLowerCase() ?? null;
const write = args.includes('--write');

const bank = JSON.parse(fs.readFileSync(BANK, 'utf8'));
const review = JSON.parse(fs.readFileSync(REVIEW, 'utf8'));
const have = new Set(bank.map((q) => norm(q.q)));

const picked = review.questions.filter((d) =>
  !d.merged && d.approved !== false && !drop.has(d.rid) && (!only || only.has(d.rid)) && (!topic || d.category.toLowerCase() === topic) && !have.has(norm(d.q)),
);
const byTopic = {};
for (const d of picked) byTopic[d.category] = (byTopic[d.category] ?? 0) + 1;
console.log(`${picked.length} drafts ${write ? 'merged' : 'would merge'}: ${JSON.stringify(byTopic)}`);
if (!write) {
  console.log('Dry run. Add --write to apply.');
  process.exit(0);
}
for (const d of picked) {
  bank.push({ q: d.q, options: d.options, answer: d.answer, category: d.category });
  d.merged = true;
}
fs.writeFileSync(BANK, `${JSON.stringify(bank, null, 2)}\n`);
fs.writeFileSync(REVIEW, JSON.stringify(review, null, 1));
writeMarkdown(review);
execFileSync(process.execPath, [path.join(here, 'build-bank.mjs')], { stdio: 'inherit' });
console.log(`Bank now has ${bank.length} questions. Run npm test, then deploy.`);
