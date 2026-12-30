// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Serverless modules cannot read files, so the question bank ships as a JS module.
// Regenerate after editing ../data/questions.json:   node scripts/build-bank.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', '..', 'data', 'questions.json');
const out = path.join(here, '..', 'tgcloud', 'lib', 'questionBank.js');
const bank = JSON.parse(fs.readFileSync(src, 'utf8')).map((q, i) => ({ id: i + 1, q: q.q, options: q.options, answer: q.answer, category: q.category ?? 'General' }));
const body = `// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// GENERATED from data/questions.json by serverless/scripts/build-bank.mjs. Edit the JSON, then regenerate.
export const QUESTION_BANK = ${JSON.stringify(bank, null, 1)};
`;
fs.writeFileSync(out, body);
console.log(`wrote ${bank.length} questions to ${path.relative(process.cwd(), out)}`);
