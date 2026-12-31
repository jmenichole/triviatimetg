// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Drafted questions waiting for review are well formed and do not clash with the bank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateQuestion } from '../tgcloud/lib/questions.js';
import { QUESTION_BANK } from '../tgcloud/lib/questionBank.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'review', 'new-questions.json');
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

test('the bank source and the generated bank agree', () => {
  const src = JSON.parse(fs.readFileSync(path.join(root, 'data', 'questions.json'), 'utf8'));
  assert.equal(src.length, QUESTION_BANK.length);
  src.forEach((q, i) => assert.equal(QUESTION_BANK[i].q, q.q, `id ${i + 1} moved`));
});

test('review drafts: 4 distinct options, a valid answer, a bank topic, unique rids, no bank duplicates', { skip: !fs.existsSync(file) }, () => {
  const { questions } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const topics = new Set(QUESTION_BANK.map((q) => q.category));
  const bankQ = new Set(QUESTION_BANK.map((q) => norm(q.q)));
  const rids = new Set();
  const seen = new Set();
  for (const d of questions) {
    assert.ok(validateQuestion(d), `draft ${d.rid} invalid`);
    assert.equal(d.options.length, 4, `draft ${d.rid} options`);
    assert.equal(new Set(d.options.map(norm)).size, 4, `draft ${d.rid} options not distinct`);
    assert.ok(topics.has(d.category), `draft ${d.rid} topic ${d.category}`);
    assert.ok(!rids.has(d.rid), `rid ${d.rid} twice`);
    rids.add(d.rid);
    if (!d.merged) assert.ok(!bankQ.has(norm(d.q)), `draft ${d.rid} already in the bank`);
    assert.ok(!seen.has(norm(d.q)), `draft ${d.rid} duplicates another draft`);
    seen.add(norm(d.q));
  }
});
