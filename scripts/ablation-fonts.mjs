#!/usr/bin/env node
/**
 * Font-scaffold ablation driver (Fase 4.5, Tahap 5/6).
 *
 * Runs `src/eval/run.ts` for a subset of variants in two arms:
 *   --font-mode on   captured @font-face + metric-clone fallbacks
 *   --font-mode off  no font scaffolding (pre-Fase-4.5 behaviour)
 *
 * Reports are written as `report{--suffix}{-nofonts?}.json` by the evaluator and
 * aggregated into `runs/eval/ablation-fonts.md` with the paired GBP / overflow
 * deltas that feed the paper's ablation table.
 *
 * Uses dedicated playground shards (playground-a0..a3) and ports 4330+ so it can
 * run alongside the main Bench-93 evaluation without clobbering its playgrounds.
 *
 * Usage:
 *   node scripts/ablation-fonts.mjs --variants numa,apc,havu --font-mode off --text-widths-only
 *   node scripts/ablation-fonts.mjs --variants-file runs/eval/ablation-arms.json
 *   node scripts/ablation-fonts.mjs --variants <csv> --aggregate
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const SHARDS = 4;
const BASE_PORT = 4330;
const OUT_DIR = process.env.EVAL_OUT_DIR && process.env.EVAL_OUT_DIR.length > 0
  ? process.env.EVAL_OUT_DIR
  : 'runs/eval';

function parseArgs(argv) {
  const options = {
    variants: '',
    variantsFile: '',
    suffix: '-det',
    fontMode: 'off',
    textWidthsOnly: false,
    aggregate: false,
    timeoutS: 300,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    let flag = token;
    let value = null;
    if (eq !== -1) {
      flag = token.slice(0, eq);
      value = token.slice(eq + 1);
    }
    const next = () => {
      if (value !== null) return value;
      i += 1;
      return argv[i];
    };
    if (flag === '--variants') options.variants = String(next());
    else if (flag === '--variants-file') options.variantsFile = String(next());
    else if (flag === '--suffix') options.suffix = String(next());
    else if (flag === '--font-mode') options.fontMode = String(next());
    else if (flag === '--text-widths-only') options.textWidthsOnly = true;
    else if (flag === '--aggregate') options.aggregate = true;
    else if (flag === '--timeout') options.timeoutS = Number(next());
  }
  return options;
}

async function ensurePlayground(index) {
  const dir = `playground-a${index}`;
  if (!existsSync(path.join(dir, 'node_modules'))) {
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
      await fs.copyFile(path.join('playground', file), path.join(dir, file));
    }
    for (const file of ['main.tsx', 'index.css']) {
      await fs.copyFile(path.join('playground', 'src', file), path.join(dir, 'src', file));
    }
    await fs.symlink(path.resolve('playground/node_modules'), path.join(dir, 'node_modules'), 'dir');
  }
  return dir;
}

function runVariant(slug, playground, port, options) {
  return new Promise((resolve) => {
    const logPath = path.join(OUT_DIR, `_ablation-${options.fontMode}-shard${port - BASE_PORT}.log`);
    const fd = openSync(logPath, 'a');
    const args = ['tsx', 'src/eval/run.ts', '--variants', slug, '--ref-dir', 'runs/bench',
      '--suffix', options.suffix, '--font-mode', options.fontMode];
    if (options.textWidthsOnly) args.push('--text-widths-only');
    const child = spawn('npx', args, {
      stdio: ['ignore', fd, fd],
      env: { ...process.env, EVAL_PLAYGROUND: playground, EVAL_PORT: String(port) },
    });
    const timeout = setTimeout(() => {
      console.log(`[ablation] ${options.fontMode} ${slug} TIMEOUT after ${options.timeoutS}s - killing`);
      child.kill('SIGKILL');
    }, options.timeoutS * 1000);
    child.on('close', (code) => {
      clearTimeout(timeout);
      closeSync(fd);
      resolve(code ?? 1);
    });
  });
}

const mean = (list, key) => {
  const values = list.map((r) => r[key]).filter((v) => typeof v === 'number');
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
};

async function aggregate(options, variantsOverride = []) {
  const variants = variantsOverride.length > 0
    ? variantsOverride
    : (options.variants || '').split(',').map((s) => s.trim()).filter(Boolean);
  const files = variants.length > 0
    ? variants
    : (await fs.readdir(OUT_DIR, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const load = async (slug, fontMode) => {
    const name = `report${options.suffix}${fontMode === 'off' ? '-nofonts' : ''}.json`;
    const file = path.join(OUT_DIR, slug, name);
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const on = [];
  const off = [];
  const pairs = [];
  for (const slug of files) {
    const onReport = await load(slug, 'on');
    const offReport = await load(slug, 'off');
    if (onReport) on.push(onReport);
    if (offReport) off.push(offReport);
    if (onReport && offReport) pairs.push({ slug, on: onReport, off: offReport });
  }
  const gbp = (list) => {
    const eligible = list.filter((r) => (r.gbpSamples ?? 0) > 0 && typeof r.gbp === 'number');
    return eligible.length ? eligible.reduce((s, r) => s + r.gbp, 0) / eligible.length : 0;
  };
  const keys = (list) => list.reduce((s, r) => s + (r.gbpSamples ?? 0), 0);
  const gbpEm = (list) => {
    const eligible = list.filter((r) => (r.gbpEmSamples ?? 0) > 0 && typeof r.gbpEm === 'number');
    return eligible.length ? eligible.reduce((s, r) => s + r.gbpEm, 0) / eligible.length : 0;
  };
  const emKeys = (list) => list.reduce((s, r) => s + (r.gbpEmSamples ?? 0), 0);
  const overflow = (list) => {
    const nodes = list.reduce((s, r) => s + (r.textNodes ?? 0), 0);
    const bad = list.reduce((s, r) => s + (r.textOverflowNodes ?? 0), 0);
    return { nodes, bad, rate: nodes > 0 ? bad / nodes : 0 };
  };
  const fontsMean = (list) => (list.length ? list.reduce((s, r) => s + (r.fonts ?? 0), 0) / list.length : 0);

  const pairedGbp = pairs.filter(
    (pair) => (pair.on.gbpEmSamples ?? 0) > 0 && (pair.off.gbpEmSamples ?? 0) > 0,
  );
  const deltas = pairedGbp.map((pair) => (pair.on.gbpEm ?? 0) - (pair.off.gbpEm ?? 0));
  const meanDelta = deltas.length ? deltas.reduce((s, d) => s + d, 0) / deltas.length : 0;
  const wins = deltas.filter((d) => d > 0.01).length;
  const losses = deltas.filter((d) => d < -0.01).length;
  const ties = deltas.length - wins - losses;

  const lines = [
    '# Font Scaffold Ablation (paired arms)',
    '',
    `generated: ${new Date().toISOString()}`,
    '',
    '| arm | n | GBP | GBP keys | GBPem | GBPem keys | text overflow | overflow nodes | mean captured fonts | mean fallbacks |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| without scaffold (off) | ${off.length} | ${gbp(off).toFixed(3)} | ${keys(off)} | ${gbpEm(off).toFixed(3)} | ${emKeys(off)} | ${(overflow(off).rate * 100).toFixed(2)}% | ${overflow(off).bad}/${overflow(off).nodes} | ${fontsMean(off).toFixed(2)} | ${mean(off, 'fontsFallback').toFixed(2)} |`,
    `| with scaffold (on) | ${on.length} | ${gbp(on).toFixed(3)} | ${keys(on)} | ${gbpEm(on).toFixed(3)} | ${emKeys(on)} | ${(overflow(on).rate * 100).toFixed(2)}% | ${overflow(on).bad}/${overflow(on).nodes} | ${fontsMean(on).toFixed(2)} | ${mean(on, 'fontsFallback').toFixed(2)} |`,
    '',
    `Paired (same ${pairedGbp.length} variants, GBPem): mean delta = ${meanDelta >= 0 ? '+' : ''}${meanDelta.toFixed(3)} ` +
      `(wins=${wins}, ties=${ties}, losses=${losses})`,
    '',
    '| slug | GBPem off | GBPem on | delta | overflow off | overflow on |',
    '|---|---|---|---|---|---|',
    ...pairedGbp.map((pair) => {
      const offRate = (pair.off.textOverflowNodes ?? 0) / Math.max(1, pair.off.textNodes ?? 1);
      const onRate = (pair.on.textOverflowNodes ?? 0) / Math.max(1, pair.on.textNodes ?? 1);
      return `| ${pair.slug} | ${(pair.off.gbpEm ?? 0).toFixed(3)} | ${(pair.on.gbpEm ?? 0).toFixed(3)} | ${((pair.on.gbpEm ?? 0) - (pair.off.gbpEm ?? 0)).toFixed(3)} | ${(offRate * 100).toFixed(1)}% | ${(onRate * 100).toFixed(1)}% |`;
    }),
    '',
  ];
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, 'ablation-fonts.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

async function main() {
  const options = parseArgs(process.argv);
  if (options.aggregate && !options.variants && !options.variantsFile) {
    await aggregate(options, []);
    return;
  }

  let variants = options.variants.split(',').map((s) => s.trim()).filter(Boolean);
  if (options.variantsFile) {
    const payload = JSON.parse(await fs.readFile(options.variantsFile, 'utf8'));
    variants = Array.isArray(payload) ? payload : (payload.variants ?? payload.slugs ?? []);
  }
  if (variants.length === 0) {
    console.error('[ablation] no variants given (use --variants or --variants-file)');
    process.exitCode = 1;
    return;
  }

  console.log(`[ablation] arm=${options.fontMode} variants=${variants.length} textWidthsOnly=${options.textWidthsOnly}`);
  const playgrounds = [];
  for (let i = 0; i < SHARDS; i += 1) playgrounds.push(await ensurePlayground(i));

  let cursor = 0;
  const workers = playgrounds.map((playground, index) => (async () => {
    while (cursor < variants.length) {
      const slug = variants[cursor];
      cursor += 1;
      if (!slug) break;
      const started = Date.now();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const code = await runVariant(slug, playground, BASE_PORT + index, options);
        if (code === 0) break;
        console.log(`[ablation] retry ${slug} (exit ${code})`);
      }
      console.log(`[ablation] ${options.fontMode} ${slug} done in ${Math.round((Date.now() - started) / 1000)}s`);
    }
  })());
  await Promise.all(workers);

  if (options.aggregate) await aggregate(options, variants);
}

void main().catch((error) => {
  console.error(`[ablation] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});