#!/usr/bin/env node
/**
 * Build-check the direct-baseline pages (Fase 4.6) in scratch playgrounds, so
 * build failures are caught (and repaired) before the scored evaluation.
 *
 * Usage: node scripts/build-check-direct.mjs [--shards 2] [--suffixes -direct-qwen,-direct-ds]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const SHARDS = Number.parseInt(option('shards', '2'), 10);
const SUFFIXES = option('suffixes', '-direct-qwen,-direct-ds').split(',').map((value) => value.trim()).filter(Boolean);
const COHORT = JSON.parse(await fs.readFile('runs/eval/ablation-arms.json', 'utf8')).variants;
const OUT = 'runs/direct-baseline/build-check.json';

async function ensureShard(index) {
  const dir = `playground-${14 + index}`;
  const has = await fs.stat(path.join(dir, 'node_modules')).catch(() => null);
  if (!has) {
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
      await fs.copyFile(path.join('playground', file), path.join(dir, file));
    }
    for (const file of ['main.tsx', 'index.css']) {
      await fs.copyFile(path.join('playground', 'src', file), path.join(dir, 'src', file));
    }
    await fs.symlink(path.resolve('playground/node_modules'), path.join(dir, 'node_modules'), 'dir').catch(() => undefined);
  }
  for (const file of ['main.tsx', 'index.css']) {
    await fs.copyFile(path.join('playground', 'src', file), path.join(dir, 'src', file));
  }
  return dir;
}

function build(playground, code) {
  return new Promise(async (resolve) => {
    await fs.writeFile(path.join(playground, 'src', 'GeneratedPage.tsx'), code);
    await fs.writeFile(path.join(playground, 'src', 'fonts.css'), '/* direct baseline */\n');
    const child = spawn('npm', ['run', 'build'], { cwd: playground, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ ok: (code ?? 1) === 0, stderr: stderr.slice(-2000) }));
  });
}

const targets = [];
for (const slug of COHORT) {
  for (const suffix of SUFFIXES) {
    const file = path.join('src/generated', `${slug}${suffix}`, 'GeneratedPage.tsx');
    const code = await fs.readFile(file, 'utf8').catch(() => null);
    if (code) targets.push({ slug, suffix, file, code });
  }
}

const results = [];
let cursor = 0;
const workers = Array.from({ length: SHARDS }, async (_, index) => {
  const playground = await ensureShard(index);
  while (cursor < targets.length) {
    const target = targets[cursor];
    cursor += 1;
    const outcome = await build(playground, target.code);
    results.push({ slug: target.slug, suffix: target.suffix, ok: outcome.ok, errorTail: outcome.ok ? undefined : outcome.stderr });
    console.log(`[build-check] ${outcome.ok ? 'OK  ' : 'FAIL'} ${target.slug}${target.suffix}${outcome.ok ? '' : ` :: ${outcome.stderr.split('\n').slice(-4).join(' | ').slice(0, 300)}`}`);
  }
});
await Promise.all(workers);

await fs.mkdir(path.dirname(OUT), { recursive: true });
await fs.writeFile(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
const failed = results.filter((result) => !result.ok);
console.log(`[build-check] ${results.length - failed.length}/${results.length} build clean; failures: ${failed.map((result) => `${result.slug}${result.suffix}`).join(', ') || 'none'}`);
if (failed.length > 0) process.exitCode = 1;