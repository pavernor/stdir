#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { openSync, closeSync, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const BENCH = 'benchmarks/awwwards_nominees.json';
// Fase 4.6: OUT_BASE/REF_BASE are separable so a refreshed probe cohort
// (`BENCH93_OUT_BASE=runs/bench2`) can be built and evaluated against the
// original reference traces + reference textWidths (`runs/bench`).
const OUT_BASE = process.env.BENCH93_OUT_BASE ?? 'runs/bench';
const REF_BASE = process.env.BENCH93_REF_BASE ?? 'runs/bench';
const PROMPT_DIR = '/tmp/opencode/prompts93';
const EVAL_CHUNK = 12;
const EVAL_SHARDS = Number(process.env.BENCH93_SHARDS ?? 4);
// Allows a second evaluator instance to run beside the primary one without
// clobbering its playground shards, ports or report directory.
const SHARD_OFFSET = Number(process.env.BENCH93_SHARD_OFFSET ?? 0);
const EVAL_TIMEOUT_MS = Number(process.env.BENCH93_EVAL_TIMEOUT_MS ?? 300000);
const EVAL_OUT_DIR = process.env.EVAL_OUT_DIR && process.env.EVAL_OUT_DIR.length > 0
  ? process.env.EVAL_OUT_DIR
  : 'runs/eval';

function parseArgs(argv) {
  const options = { phase: 'all', shards: 4, limit: 93, methods: 'det,llm', genSuffix: '', specDir: '', armSuffix: '', only: '' };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    let flag;
    let value;
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    } else {
      flag = token;
      value = argv[i + 1];
      i += 1;
    }
    if (flag === '--phase') options.phase = value;
    else if (flag === '--shards') options.shards = Number(value);
    else if (flag === '--limit') options.limit = Number(value);
    else if (flag === '--methods') options.methods = value;
    else if (flag === '--gen-suffix' && value !== undefined) options.genSuffix = value;
    else if (flag === '--spec-dir' && value !== undefined) options.specDir = value;
    else if (flag === '--arm-suffix' && value !== undefined) options.armSuffix = value;
    else if (flag === '--only' && value !== undefined) options.only = value;
  }
  return options;
}

function run(command, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: opts.quiet ? 'pipe' : 'inherit', cwd: opts.cwd });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function runShard(task, index) {
  return new Promise((resolve) => {
    const logPath = path.join(OUT_BASE, `_probe-shard${index}.log`);
    const fd = openSync(logPath, 'w');
    const child = spawn(task.command, task.args, { stdio: ['ignore', fd, fd] });
    child.on('close', (code) => {
      closeSync(fd);
      console.log(`[bench93] shard ${index} exited ${code} (log: ${logPath})`);
      resolve(code ?? 1);
    });
  });
}

function runParallel(tasks) {
  return Promise.all(tasks.map((task, index) => runShard(task, index)));
}

async function loadTargets(limit) {
  const raw = JSON.parse(await fs.readFile(BENCH, 'utf8'));
  return raw
    .filter((entry) => typeof entry?.live_url === 'string' && /^https?:\/\//i.test(entry.live_url))
    .slice(0, limit);
}

async function listSlugs() {
  if (!existsSync(OUT_BASE)) return [];
  const entries = await fs.readdir(OUT_BASE, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory() && e.name !== '_gate').map((e) => e.name);
}

async function probePhase(options) {
  const targets = await loadTargets(options.limit);
  const slugOf = (entry) => (entry.slug && entry.slug.length > 0
    ? entry.slug
    : String(entry.live_url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
  const pending = targets.filter((entry) => !existsSync(path.join(OUT_BASE, slugOf(entry), 'trace.json')));
  console.log(`[bench93] probe: ${targets.length} targets total, ${pending.length} pending (resume)`);
  if (pending.length === 0) {
    console.log('[bench93] probe: nothing to do');
    return;
  }
  await fs.mkdir(OUT_BASE, { recursive: true });
  const shardSize = Math.ceil(pending.length / options.shards);
  const tasks = [];
  for (let shard = 0; shard < options.shards; shard += 1) {
    const offset = shard * shardSize;
    if (offset >= pending.length) break;
    const slice = pending.slice(offset, offset + shardSize);
    tasks.push({
      command: 'npx',
      args: ['tsx', 'src/probe/run.ts', '--benchmark', BENCH,
        '--targets', slice.map((entry) => entry.live_url).join(','),
        '--limit', String(slice.length),
        '--out', OUT_BASE, '--channel', 'chrome', '--warmup', '1500', '--timeout', '60000',
        '--media-timeout', '8000'],
    });
  }
  console.log(`[bench93] probe: ${pending.length} targets in ${tasks.length} shards of <=${shardSize}`);
  const started = Date.now();
  await runParallel(tasks);
  console.log(`[bench93] probe done in ${Math.round((Date.now() - started) / 1000)}s`);
}

/**
 * Fase 4.6 sync-refs: a refreshed probe cohort carries new traces but must reuse
 * the reference font metadata (fontMetrics/textWidths from the Fase 4.5 sweep)
 * and the original LLM raws. Copies the rich manifest, links the captured font
 * binaries and carries stdir-llm-raw.json across.
 */
async function syncRefsPhase() {
  if (path.resolve(OUT_BASE) === path.resolve(REF_BASE)) {
    console.log('[bench93] sync-refs: OUT_BASE === REF_BASE, nothing to sync');
    return;
  }
  const slugs = await listSlugs();
  let synced = 0;
  for (const slug of slugs) {
    const dstDir = path.join(OUT_BASE, slug);
    if (!existsSync(path.join(dstDir, 'trace.json'))) continue;
    const srcDir = path.join(REF_BASE, slug);
    if (!existsSync(srcDir)) continue;
    await fs.mkdir(path.join(dstDir, 'assets'), { recursive: true });

    const srcManifest = path.join(srcDir, 'assets', 'manifest.json');
    const dstManifest = path.join(dstDir, 'assets', 'manifest.json');
    if (existsSync(srcManifest)) {
      // Keep the fresh probe's captured 3D assets - the Fase 4.5 reference
      // manifest predates the model capture and records `models: []`.
      const fresh = existsSync(dstManifest)
        ? JSON.parse(await fs.readFile(dstManifest, 'utf8'))
        : {};
      const reference = JSON.parse(await fs.readFile(srcManifest, 'utf8'));
      await fs.writeFile(
        dstManifest,
        JSON.stringify({ ...reference, models: fresh.models ?? reference.models ?? [] }, null, 2),
      );
    }
    const srcFonts = path.join(srcDir, 'assets', 'fonts');
    if (existsSync(srcFonts)) {
      const dstFonts = path.join(dstDir, 'assets', 'fonts');
      await fs.rm(dstFonts, { recursive: true, force: true });
      await fs.symlink(path.relative(path.dirname(dstFonts), srcFonts), dstFonts, 'dir').catch(async () => {
        await fs.copy(srcFonts, dstFonts);
      });
    }
    const srcRaw = path.join(srcDir, 'stdir-llm-raw.json');
    const dstRaw = path.join(dstDir, 'stdir-llm-raw.json');
    if (existsSync(srcRaw) && !existsSync(dstRaw)) {
      await fs.copyFile(srcRaw, dstRaw);
    }
    synced += 1;
  }
  console.log(`[bench93] sync-refs: ${synced}/${slugs.length} slugs synced from ${REF_BASE}`);
  await fs.writeFile(
    path.join(OUT_BASE, '_sync-refs.json'),
    JSON.stringify({ syncedAt: new Date().toISOString(), source: REF_BASE, slugs: synced }, null, 2),
  );
}

async function promptPhase() {
  const slugs = await listSlugs();
  let pending = 0;
  for (const slug of slugs) {
    const trace = path.join(OUT_BASE, slug, 'trace.json');
    const raw = path.join(OUT_BASE, slug, 'stdir-llm-raw.json');
    if (!existsSync(trace) || existsSync(raw)) continue;
    pending += 1;
    await run('npx', ['tsx', 'src/agent/export-prompt.ts', '--traces', trace, '--out-dir', PROMPT_DIR], { quiet: true });
  }
  console.log(`[bench93] prompts exported to ${PROMPT_DIR} (${pending} pending LLM extraction)`);

  const manifest = [];
  for (const slug of slugs) {
    const trace = path.join(OUT_BASE, slug, 'trace.json');
    const raw = path.join(OUT_BASE, slug, 'stdir-llm-raw.json');
    if (!existsSync(trace) || existsSync(raw)) continue;
    const meta = JSON.parse(await fs.readFile(trace, 'utf8'));
    manifest.push({
      slug,
      prompt: path.join(PROMPT_DIR, `${meta.metadata.slug}.txt`),
      out: path.resolve(raw),
    });
  }
  await fs.writeFile(path.join(OUT_BASE, '_llm-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`[bench93] manifest: ${OUT_BASE}/_llm-manifest.json (${manifest.length} entries)`);
}

async function buildPhase(options) {
  const methods = options.methods;
  const g = options.genSuffix;
  const slugs = await listSlugs();
  for (const slug of slugs) {
    const dir = path.join(OUT_BASE, slug);
    const trace = path.join(dir, 'trace.json');
    if (!existsSync(trace)) continue;
    if (methods.includes('det')) {
      await run('npx', ['tsx', 'src/dsl/run.ts', '--trace', trace], { quiet: true });
      await run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(dir, 'stdir.json'), '--out', `src/generated/${slug}-det${g}`], { quiet: true });
    }
    const raw = path.join(dir, 'stdir-llm-raw.json');
    if (methods.includes('llm') && existsSync(raw)) {
      await run('npx', ['tsx', 'src/agent/merge.ts', '--trace', trace, '--raw', raw], { quiet: true });
      await run('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(dir, 'stdir-llm.json'), '--out', `src/generated/${slug}-llm${g}`], { quiet: true });
    }
  }
  console.log('[bench93] build done');
}

async function ensureShardPlayground(index) {
  if (index === 0) return 'playground';
  const dir = `playground-${index}`;
  if (!existsSync(path.join(dir, 'node_modules'))) {
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
      await fs.copyFile(path.join('playground', file), path.join(dir, file));
    }
    await fs.symlink(path.resolve('playground/node_modules'), path.join(dir, 'node_modules'), 'dir');
  }
  // Harness entry files are always refreshed so shards pick up main.tsx changes
  // (e.g. the KINETICS-tolerant import added for the direct baseline arm).
  for (const file of ['main.tsx', 'index.css']) {
    await fs.copyFile(path.join('playground', 'src', file), path.join(dir, 'src', file));
  }
  return dir;
}

function runEvalShard(slug, suffix, playground, index, specDir) {
  return new Promise((resolve) => {
    const logPath = path.join('runs/eval', `_eval${suffix}-shard${index}.log`);
    const fd = openSync(logPath, 'a');
    const evalArgs = ['tsx', 'src/eval/run.ts', '--variants', slug, '--ref-dir', REF_BASE, '--spec-ref-dir', specDir, '--suffix', suffix];
    if (process.env.BENCH93_FONT_MODE === 'off') evalArgs.push('--font-mode', 'off');
    if (process.env.BENCH93_GENERIC_CENSUS === '1') evalArgs.push('--generic-census');
    const child = spawn('npx', evalArgs, {
      stdio: ['ignore', fd, fd],
      env: { ...process.env, EVAL_PLAYGROUND: playground, EVAL_PORT: String(4300 + index), EVAL_OUT_DIR },
    });
    const timeout = setTimeout(() => {
      console.log(`[bench93]   eval ${suffix} ${slug} TIMEOUT after ${Math.round(EVAL_TIMEOUT_MS / 1000)}s - killing`);
      child.kill('SIGKILL');
    }, EVAL_TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timeout);
      closeSync(fd);
      resolve(code ?? 1);
    });
  });
}

async function evalPhase(options) {
  const methods = options.methods;
  const g = options.genSuffix;
  const specDir = options.specDir || REF_BASE;
  const slugs = await listSlugs();
  const wanted = options.armSuffix
    ? [options.armSuffix]
    : methods === 'det' ? [`-det${g}`] : methods === 'llm' ? [`-llm${g}`] : [`-det${g}`, `-llm${g}`];
  for (const suffix of wanted) {
    const eligible = slugs.filter((slug) =>
      (options.only.length === 0 || options.only.split(',').map((value) => value.trim()).includes(slug)) &&
      existsSync(`src/generated/${slug}${suffix}/GeneratedPage.tsx`) &&
      existsSync(path.join(REF_BASE, slug, 'trace.json')));
    console.log(`[bench93] eval ${suffix}: ${eligible.length} variants across ${EVAL_SHARDS} shards`);

    const playgrounds = [];
    for (let i = 0; i < EVAL_SHARDS; i += 1) playgrounds.push(await ensureShardPlayground(i + SHARD_OFFSET));

    let cursor = 0;
    const workers = playgrounds.map((playground, index) => (async () => {
      while (cursor < eligible.length) {
        const slug = eligible[cursor];
        cursor += 1;
        if (!slug) break;
        const started = Date.now();
        await runEvalShard(slug, suffix, playground, index + SHARD_OFFSET, specDir);
        console.log(`[bench93]   eval ${suffix} ${slug} done in ${Math.round((Date.now() - started) / 1000)}s`);
      }
    })());
    await Promise.all(workers);

    const reports = [];
    const fontSuffix = process.env.BENCH93_FONT_MODE === 'off' ? '-nofonts' : '';
    for (const slug of eligible) {
      const reportPath = path.join(EVAL_OUT_DIR, slug, `report${suffix}${fontSuffix}.json`);
      if (existsSync(reportPath)) {
        reports.push(JSON.parse(await fs.readFile(reportPath, 'utf8')));
      }
    }
    await fs.mkdir(EVAL_OUT_DIR, { recursive: true });
    await fs.writeFile(path.join(EVAL_OUT_DIR, `summary-93${suffix}.json`), JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2));
    console.log(`[bench93] wrote ${EVAL_OUT_DIR}/summary-93${suffix}.json (${reports.length} variants)`);
  }
}

async function summarizePhase(options) {
  const methods = options.methods;
  const g = options.genSuffix;
  const wanted = options.armSuffix
    ? [options.armSuffix]
    : methods === 'det' ? [`-det${g}`] : methods === 'llm' ? [`-llm${g}`] : [`-det${g}`, `-llm${g}`];
  const slugs = await listSlugs();
  for (const suffix of wanted) {
    const reports = [];
    const fontSuffix = process.env.BENCH93_FONT_MODE === 'off' ? '-nofonts' : '';
    const onlySet = new Set(options.only.split(',').map((value) => value.trim()).filter(Boolean));
    for (const slug of slugs) {
      if (onlySet.size > 0 && !onlySet.has(slug)) continue;
      const reportPath = path.join(EVAL_OUT_DIR, slug, `report${suffix}${fontSuffix}.json`);
      if (existsSync(reportPath)) reports.push(JSON.parse(await fs.readFile(reportPath, 'utf8')));
    }
    await fs.mkdir(EVAL_OUT_DIR, { recursive: true });
    await fs.writeFile(
      path.join(EVAL_OUT_DIR, `summary-93${suffix}.json`),
      JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2),
    );
    console.log(`[bench93] summarized ${EVAL_OUT_DIR}/summary-93${suffix}.json (${reports.length} reports)`);
  }
}

async function aggregatePhase(options) {
  const g = options.genSuffix;
  const arms = options.methods === 'det'
    ? [{ label: `det${g}`, suffix: `-det${g}` }]
    : options.methods === 'llm'
      ? [{ label: `llm${g}`, suffix: `-llm${g}` }]
      : [{ label: `det${g}`, suffix: `-det${g}` }, { label: `llm${g}`, suffix: `-llm${g}` }];
  const load = async (file) => (existsSync(file) ? (JSON.parse(await fs.readFile(file, 'utf8')).reports ?? []) : []);
  const mean = (list, key) => (list.length ? list.reduce((s, r) => s + (r[key] ?? 0), 0) / list.length : 0);
  const meanEligible = (list, key) => {
    const eligible = list.filter((r) => typeof r[key] === 'number' && Number.isFinite(r[key]));
    return eligible.length ? eligible.reduce((s, r) => s + r[key], 0) / eligible.length : 0;
  };
  const docErr = (list) => (list.length ? Math.round(list.reduce((s, r) => s + Math.abs((r.candidateDocHeight ?? 0) - (r.referenceDocHeight ?? 0)), 0) / list.length) : -1);
  const gbpMean = (list) => {
    const eligible = list.filter((r) => (r.gbpSamples ?? 0) > 0 && typeof r.gbp === 'number');
    return eligible.length ? eligible.reduce((s, r) => s + r.gbp, 0) / eligible.length : 0;
  };
  const gbpKeys = (list) => list.reduce((s, r) => s + (r.gbpSamples ?? 0), 0);
  const gbpCoverage = (list) => {
    const eligible = list.filter((r) => (r.gbpSamples ?? 0) > 0);
    return eligible.length ? eligible.reduce((s, r) => s + (r.gbpCoverage ?? 0), 0) / eligible.length : 0;
  };
  const gbpEmMean = (list) => {
    const eligible = list.filter((r) => (r.gbpEmSamples ?? 0) > 0 && typeof r.gbpEm === 'number');
    return eligible.length ? eligible.reduce((s, r) => s + r.gbpEm, 0) / eligible.length : 0;
  };
  const gbpEmKeys = (list) => list.reduce((s, r) => s + (r.gbpEmSamples ?? 0), 0);
  const gbpEmCoverage = (list) => {
    const eligible = list.filter((r) => (r.gbpEmSamples ?? 0) > 0);
    return eligible.length ? eligible.reduce((s, r) => s + (r.gbpEmCoverage ?? 0), 0) / eligible.length : 0;
  };
  const overflowRate = (list) => {
    const nodes = list.reduce((s, r) => s + (r.textNodes ?? 0), 0);
    const bad = list.reduce((s, r) => s + (r.textOverflowNodes ?? 0), 0);
    return nodes > 0 ? bad / nodes : 0;
  };
  const mobileSpill = (list) => {
    const nodes = list.reduce((s, r) => s + (r.overflowByWidth?.['390']?.nodes ?? 0), 0);
    const bad = list.reduce((s, r) => s + (r.overflowByWidth?.['390']?.bad ?? 0), 0);
    return nodes > 0 ? bad / nodes : 0;
  };
  const fontsMean = (list) => (list.length ? list.reduce((s, r) => s + (r.fonts ?? 0), 0) / list.length : 0);

  const lines = [
    '# Bench-93 Aggregation',
    '',
    `generated: ${new Date().toISOString()}`,
    `out-base: ${OUT_BASE} | ref-base: ${REF_BASE} | gen-suffix: ${g || '(none)'}`,
    '',
    '| method | n | KTF_win | KVF | KVF samples | RCI | RCIw | spill@390 | docH abs-err | GBP | GBP keys | GBP cov | GBPem | GBPem keys | GBPem cov | fonts/variant | text overflow |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const arm of arms) {
    const reports = await load(path.join(EVAL_OUT_DIR, `summary-93${arm.suffix}.json`));
    lines.push(
      `| ${arm.label} | ${reports.length} | ${mean(reports, 'ktfWin').toFixed(3)} | ${mean(reports, 'kvf').toFixed(3)} | ${reports.reduce((s, r) => s + (r.kvfSamples ?? 0), 0)} | ` +
        `${mean(reports, 'rci').toFixed(3)} | ${meanEligible(reports, 'rciWidths').toFixed(3)} | ${(mobileSpill(reports) * 100).toFixed(2)}% | ${docErr(reports)}px | ` +
        `${gbpMean(reports).toFixed(3)} | ${gbpKeys(reports)} | ${gbpCoverage(reports).toFixed(3)} | ${gbpEmMean(reports).toFixed(3)} | ${gbpEmKeys(reports)} | ${gbpEmCoverage(reports).toFixed(3)} | ` +
        `${fontsMean(reports).toFixed(2)} | ${(overflowRate(reports) * 100).toFixed(2)}% |`,
    );
  }
  await fs.writeFile(path.join(EVAL_OUT_DIR, 'bench93-aggregation.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

const options = parseArgs(process.argv);
if (options.phase === 'probe' || options.phase === 'all') await probePhase(options);
if (options.phase === 'sync-refs') await syncRefsPhase();
if (options.phase === 'prompts' || options.phase === 'all') await promptPhase();
if (options.phase === 'build' || options.phase === 'all') await buildPhase(options);
if (options.phase === 'eval' || options.phase === 'all') await evalPhase(options);
if (options.phase === 'summarize') await summarizePhase(options);
if (options.phase === 'aggregate') await aggregatePhase(options);
