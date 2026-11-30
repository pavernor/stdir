#!/usr/bin/env node
/**
 * taste-01 — blind pairwise + difference detection.
 * No role labels unless the protocol's question states them; order × repetition;
 * negative controls on identical frames. Protocols frozen in PROTOCOL-2.md / PROTOCOL-3.md.
 *
 * Usage: node blind-pair.cjs <pairs.json> --out DIR
 * pair fields: id, a, b, aLabel, bLabel, reps, identical?, mode?: "pair"|"diff", question?
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = process.env.Z_AI_BASE_URL || 'https://api.z.ai/api/coding/paas/v4';
const MODEL = process.env.Z_AI_VISION_MODEL || 'glm-4.6v';
const MAX_TOKENS = 2048;
const DEFAULT_QUESTION =
  'You are shown two screenshots of web pages, Frame 1 and Frame 2. ' +
  'Question: which of these two pages has a stronger visual identity — one you would recognise again from a single frame? ' +
  'Answer with strict JSON only: {"winner":1|2|"tie","evidence":"what you saw that decided it, one sentence"}. ' +
  'Do not measure pixels, sizes or counts. If a detail is unclear say "unclear" — never invent. No flattery.';

function loadApiKey() {
  if (process.env.Z_AI_API_KEY) return process.env.Z_AI_API_KEY;
  const cfgPath = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const env = (((cfg.mcp || {})['zai-mcp-server'] || {}).environment) || {};
  if (env.Z_AI_API_KEY) return env.Z_AI_API_KEY;
  throw new Error('Z_AI_API_KEY not found');
}

function dataUrl(p) {
  const ext = path.extname(p).slice(1).toLowerCase();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  return `data:${mime};base64,${fs.readFileSync(path.resolve(p)).toString('base64')}`;
}

async function ask(key, question, images) {
  const body = {
    model: MODEL,
    messages: [{ role: 'user', content: [{ type: 'text', text: question }, ...images.map((p) => ({ type: 'image_url', image_url: { url: dataUrl(p) } }))] }],
    max_tokens: MAX_TOKENS,
    temperature: 0.2,
  };
  const res = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const txt = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`);
  const json = JSON.parse(txt);
  return (json.choices?.[0]?.message?.content) || '';
}

function extractJson(s) {
  const m = String(s).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

const pickOf = (winner) => (winner === 1 ? 'frame1' : winner === 2 ? 'frame2' : winner === 'tie' || winner === 'Tie' ? 'tie' : 'unparsed');

async function main() {
  const [, , pairsPath, ...rest] = process.argv;
  const outIdx = rest.indexOf('--out');
  const out = path.resolve(outIdx >= 0 ? rest[outIdx + 1] : '/tmp/opencode/taste-01');
  const key = loadApiKey();
  const plan = JSON.parse(fs.readFileSync(pairsPath, 'utf8'));
  fs.mkdirSync(out, { recursive: true });

  const results = [];
  for (const pair of plan) {
    const mode = pair.mode || 'pair';
    const question = pair.question || DEFAULT_QUESTION;
    const runs = [];
    for (let rep = 1; rep <= pair.reps; rep += 1) {
      for (const order of pair.identical ? [['a', 'a']] : [['a', 'b'], ['b', 'a']]) {
        const images = order.map((k) => pair[k]);
        const raw = await ask(key, question, images);
        const j = extractJson(raw);
        const orderKey = pair[order[0] + 'Label'] + '→' + pair[order[1] + 'Label'];
        if (mode === 'diff') {
          const diffs = Array.isArray(j?.differences) ? j.differences : null;
          runs.push({ rep, order: orderKey, count: diffs ? diffs.length : null, differences: diffs, raw: diffs ? undefined : raw.slice(0, 600) });
          process.stderr.write(`${pair.id} rep${rep} ${orderKey} → ${diffs ? diffs.length + ' differences' : 'UNPARSED'}\n`);
        } else {
          const pick = pickOf(j?.winner);
          const chosenLabel = pick === 'tie' || pick === 'unparsed' ? pick : pair[order[pick === 'frame1' ? 0 : 1] + 'Label'];
          runs.push({ rep, order: orderKey, pick, chosen: chosenLabel, evidence: j?.evidence ?? raw.slice(0, 200) });
          process.stderr.write(`${pair.id} rep${rep} ${orderKey} → ${pick} (${chosenLabel})\n`);
        }
      }
    }
    const entry = { id: pair.id, kind: pair.identical ? 'negative-control' : 'real', mode, question, a: pair.a, b: pair.b, aLabel: pair.aLabel, bLabel: pair.bLabel, runs };
    if (mode !== 'diff') entry.counts = runs.reduce((acc, r) => ((acc[r.chosen] = (acc[r.chosen] || 0) + 1), acc), {});
    results.push(entry);
  }

  const payload = { protocol: 'taste-01', model: MODEL, generatedAt: new Date().toISOString(), singleFamily: true, results };
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(payload, null, 2));

  const lines = ['# taste-01 blind runs', '', `- model: ${MODEL} (single family)`, ''];
  for (const r of results) {
    lines.push(`## ${r.id} (${r.kind}, ${r.mode})`, '', `A = ${r.aLabel} · B = ${r.bLabel}`, '', `question: ${r.question}`, '');
    if (r.mode === 'diff') {
      lines.push('| rep | order | n | differences |', '|---|---|---|---|');
      for (const run of r.runs) lines.push(`| ${run.rep} | ${run.order} | ${run.count ?? '?'} | ${(run.differences || []).map((d) => `[${d.where}] 1: ${d.frame1} — 2: ${d.frame2}`).join(' ‖ ').replace(/\|/g, '/') || String(run.raw).replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
    } else {
      lines.push('| rep | order | pick | chosen | evidence |', '|---|---|---|---|---|');
      for (const run of r.runs) lines.push(`| ${run.rep} | ${run.order} | ${run.pick} | ${run.chosen} | ${String(run.evidence).replace(/\|/g, '/')} |`);
    }
    lines.push('');
    if (r.counts) lines.push(`counts: ${JSON.stringify(r.counts)}`, '');
  }
  fs.writeFileSync(path.join(out, 'results.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

main().catch((e) => { console.error('ERR', e.message); process.exit(1); });
