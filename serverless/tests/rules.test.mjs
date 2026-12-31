// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Guards for Jamie's copy rules and the platform's module rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.tgcloud', 'tests'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|mjs|html|css|md|jsonc|json)$/.test(e.name)) out.push(p);
  }
  return out;
}
const files = walk(root);
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}\u{FE0F}\u{200D}\u{2B50}\u{2B06}\u{2194}-\u{21FF}]/u;

test('no emoji anywhere', () => {
  for (const f of files) assert.ok(!EMOJI.test(fs.readFileSync(f, 'utf8')), `emoji in ${path.relative(root, f)}`);
});

test('players get an "entry"; no other bot is named; the old brand is gone from the serverless copy', () => {
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    const rel = path.relative(root, f);
    assert.ok(!/buy[- ]?in/i.test(t), `"buy-in" in ${rel}`);
    assert.ok(!/bingo\s*time/i.test(t), `other bot named in ${rel}`);
    if (rel !== 'README.md') assert.ok(!/degen arena/i.test(t), `old brand in ${rel}`);
  }
});

test('the brand name is written in exactly one code file', () => {
  const { BRAND_NAME } = { BRAND_NAME: fs.readFileSync(path.join(root, 'tgcloud/lib/brand.js'), 'utf8').match(/BRAND_NAME = '([^']+)'/)[1] };
  assert.equal(BRAND_NAME, 'Tilt Games');
  const hits = files.filter((f) => /\.(js|html)$/.test(f) && fs.readFileSync(f, 'utf8').includes(BRAND_NAME));
  assert.deepEqual(hits.map((f) => path.relative(root, f)), ['tgcloud/lib/brand.js']);
});

test('tgcloud modules: only sdk and relative .js imports inside tgcloud/; flat handlers/endpoints/tasks', () => {
  const tg = path.join(root, 'tgcloud');
  for (const f of walk(tg)) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec === 'sdk' || spec.startsWith('sdk/')) continue;
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `bare import ${spec} in ${f}`);
      assert.ok(spec.endsWith('.js'), `missing .js: ${spec} in ${f}`);
      const target = path.resolve(path.dirname(f), spec);
      assert.ok(target.startsWith(tg + path.sep), `import leaves tgcloud/: ${spec}`);
      assert.ok(fs.existsSync(target), `missing module ${spec} from ${f}`);
    }
    assert.ok(!/\bsetTimeout\b|\bsetInterval\b/.test(t), `timer in ${f}`);
    assert.ok(!/\brequire\(|node:/.test(t), `node-only API in ${f}`);
  }
  for (const d of ['handlers', 'endpoints', 'tasks']) {
    for (const e of fs.readdirSync(path.join(tg, d), { withFileTypes: true })) assert.ok(e.isFile() && e.name.endsWith('.js'), `${d}/${e.name}`);
  }
});

test('pure lib modules do not import the sdk (so they run under plain node)', () => {
  const allowed = new Set(['store.js', 'deps.js']);
  for (const f of fs.readdirSync(path.join(root, 'tgcloud/lib'))) {
    if (allowed.has(f)) continue;
    assert.ok(!/from\s+['"]sdk/.test(fs.readFileSync(path.join(root, 'tgcloud/lib', f), 'utf8')), f);
  }
});

test('every round is free: no paid entry, pot floor or house cut left in the bot or the Mini App', () => {
  for (const f of files) {
    const rel = path.relative(root, f);
    if (!rel.startsWith('tgcloud/') && !rel.startsWith('public/')) continue;
    // helper.js only matches what players type ("paid round?"), it never says it.
    const t = fs.readFileSync(f, 'utf8').replace(rel === 'tgcloud/lib/helper.js' ? /W\(\/\\bpaid round\\b\/, [\d.]+\)/ : /$^/, '');
    assert.ok(!/paid round|get an entry|entry price|minPotMicro|cutBps|\d+(\.\d+)?% (house )?cut|house cut is/i.test(t), `paid-entry copy in ${rel}`);
  }
});
