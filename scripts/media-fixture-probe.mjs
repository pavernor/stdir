#!/usr/bin/env node
/**
 * Stage 2 — minimal media fixture probe.
 *
 * Loads the five controlled fixtures, snapshots the loading and ready phases
 * with the shared observer (scripts/lib/media-observe.mjs), evaluates the
 * machine-checkable ground truth (fixtures/media/ground-truth.json), and runs
 * the whole suite twice to prove deterministic reproduction.
 *
 * Read-only with respect to the pipeline: no probe/DSL/compiler/evaluator code
 * is imported or modified.
 *
 * Usage:
 *   node scripts/media-fixture-probe.mjs [--out runs/fixtures] [--passes 2]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import {
  snapshotMedia,
  waitMediaReady,
  rectOffset,
} from './lib/media-observe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FIXTURES_DIR = path.join(ROOT, 'fixtures', 'media');
const GROUND_TRUTH = path.join(FIXTURES_DIR, 'ground-truth.json');

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const OUT_DIR = path.resolve(ROOT, option('out', 'runs/fixtures'));
const PASSES = Number.parseInt(option('passes', '2'), 10);

const LOADING_SNAPSHOT_DELAY_MS = 250;

// ── check helpers ────────────────────────────────────────────────────────────
const primaryOf = (snapshot) => snapshot.nodes.filter((n) => n.media && !n.inShadow);
const internalMediaOf = (snapshot) => snapshot.nodes.filter((n) => n.media && n.inShadow);

function findByTag(snapshot, tag, inShadow) {
  return snapshot.nodes.filter(
    (n) => n.tag === tag && (inShadow === undefined || n.inShadow === inShadow),
  );
}

function findHost(snapshot, selector) {
  const wanted = selector.replace(/^#/, '');
  return snapshot.nodes.find((n) => n.domId === wanted) ?? null;
}

function isGraySurface(color) {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color ?? '');
  if (!match) return false;
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return r === g && g === b && r >= 180 && r <= 230;
}

function offsetMatches(actual, expected, tolerancePx) {
  return actual.every((value, i) => Math.abs(value - expected[i]) <= tolerancePx);
}

function evaluateChecks(fixture, loading, ready) {
  const results = [];
  for (const check of fixture.checks) {
    let pass = false;
    let detail = '';
    const host = findHost(loading, fixture.host) ?? findHost(ready, fixture.host);
    switch (check.kind) {
      case 'primary-count':
        pass = primaryOf(loading).length === check.expected;
        detail = `primary=${primaryOf(loading).length} expected=${check.expected}`;
        break;
      case 'internal-count':
        pass = internalMediaOf(loading).length === check.expected;
        detail = `internal=${internalMediaOf(loading).length} expected=${check.expected}`;
        break;
      case 'internal-count-min':
        pass = internalMediaOf(loading).length >= check.expected;
        detail = `internal=${internalMediaOf(loading).length} min=${check.expected}`;
        break;
      case 'internals-not-primary': {
        const primaryPaths = new Set(primaryOf(loading).map((n) => n.path));
        pass = internalMediaOf(loading).every((n) => !primaryPaths.has(n.path) && n.inShadow);
        detail = `internals=${internalMediaOf(loading).length} tagged inShadow`;
        break;
      }
      case 'loading-offset':
      case 'ready-offset': {
        const snapshot = check.kind === 'loading-offset' ? loading : ready;
        const candidates = findByTag(snapshot, check.targetTag, true);
        const target = candidates[0] ?? findByTag(snapshot, check.targetTag)[0];
        if (!target || !host) {
          detail = `target=${Boolean(target)} host=${Boolean(host)}`;
          break;
        }
        const offset = rectOffset(host.rect, target.rect);
        pass = offsetMatches(offset, check.expected, check.tolerancePx);
        detail = `offset=${JSON.stringify(offset)} expected=${JSON.stringify(check.expected)} tol=${check.tolerancePx}`;
        break;
      }
      case 'loading-visibility':
      case 'ready-visibility': {
        const snapshot = check.kind === 'loading-visibility' ? loading : ready;
        const target = findByTag(snapshot, check.targetTag, true)[0]
          ?? findByTag(snapshot, check.targetTag)[0];
        pass = Boolean(target) && target.style.visibility === check.expected;
        detail = `visibility=${target ? target.style.visibility : 'missing'} expected=${check.expected}`;
        break;
      }
      case 'loading-poster-attr':
      case 'poster-attr-present': {
        const snapshot = check.kind === 'loading-poster-attr' ? loading : ready;
        const video = findByTag(snapshot, 'video')[0];
        pass = Boolean(video && video.posterAttr);
        detail = `posterAttr=${video ? video.posterAttr : 'missing'}`;
        break;
      }
      case 'loading-readyState': {
        const video = findByTag(loading, 'video')[0];
        pass = Boolean(video) && video.readyState === check.expected;
        detail = `readyState=${video ? video.readyState : 'missing'}`;
        break;
      }
      case 'ready-readyState-min': {
        const video = findByTag(ready, 'video')[0];
        pass = Boolean(video) && video.readyState >= check.expected;
        detail = `readyState=${video ? video.readyState : 'missing'}`;
        break;
      }
      case 'error-code-present': {
        const video = findByTag(ready, 'video')[0] ?? findByTag(loading, 'video')[0];
        pass = Boolean(video && video.errorCode !== null && video.errorCode !== undefined);
        detail = `errorCode=${video ? video.errorCode : 'missing'}`;
        break;
      }
      case 'host-not-gray': {
        const color = host ? host.style.backgroundColor : null;
        pass = Boolean(host) && !isGraySurface(color);
        detail = `hostBackground=${color}`;
        break;
      }
      default:
        detail = `unknown check kind ${check.kind}`;
    }
    results.push({ id: check.id, kind: check.kind, pass, detail });
  }
  return { fixture: fixture.description, checks: results, allPass: results.every((r) => r.pass) };
}

// ── volatile-field stripping for the replication diff ────────────────────────
const VOLATILE_KEYS = new Set(['capturedAtMs', 'epochMs', 'currentTime', 'duration', 'takenAt']);
function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (!VOLATILE_KEYS.has(key)) out[key] = stripVolatile(item);
    }
    return out;
  }
  return value;
}
function diffPaths(a, b, prefix = '', out = []) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${prefix} (len ${a.length} vs ${b.length})`);
    else a.forEach((item, i) => diffPaths(item, b[i], `${prefix}[${i}]`, out));
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(key in a)) out.push(`${prefix}.${key} only in B`);
      else if (!(key in b)) out.push(`${prefix}.${key} only in A`);
      else diffPaths(a[key], b[key], `${prefix}.${key}`, out);
    }
  } else if (a !== b) {
    out.push(`${prefix}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  }
  return out;
}

// ── suite run ────────────────────────────────────────────────────────────────
async function runPass(passIndex, browser, groundTruth) {
  const passDir = path.join(OUT_DIR, `pass${passIndex}`);
  await fs.promises.mkdir(passDir, { recursive: true });
  const observations = {};

  for (const [name, fixture] of Object.entries(groundTruth.fixtures)) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    try {
      const url = pathToFileURL(path.join(FIXTURES_DIR, `${name}.html`)).href;
      await page.goto(url, { waitUntil: 'load', timeout: 15000 });
      await page.waitForTimeout(LOADING_SNAPSHOT_DELAY_MS);

      const loading = await snapshotMedia(page);
      const readiness = await waitMediaReady(page, 5000);
      if (name === '03-shadow-media-element') {
        await page.waitForFunction(
          () => document.getElementById('shadow-host')?.getAttribute('data-phase') === 'ready',
          null, { timeout: 5000 },
        ).catch(() => undefined);
        await page.waitForTimeout(120);
      } else {
        await page.waitForTimeout(120);
      }
      const ready = await snapshotMedia(page);

      const verdict = evaluateChecks(fixture, loading, ready);
      const observation = {
        fixture: name,
        description: fixture.description,
        hostSelector: fixture.host,
        url,
        readiness,
        pageErrors: errors,
        loading,
        ready,
        verdict,
      };
      observations[name] = observation;
      const fixtureDir = path.join(passDir, name);
      await fs.promises.mkdir(fixtureDir, { recursive: true });
      await fs.promises.writeFile(path.join(fixtureDir, 'loading.json'), JSON.stringify(loading, null, 2));
      await fs.promises.writeFile(path.join(fixtureDir, 'ready.json'), JSON.stringify(ready, null, 2));
      await fs.promises.writeFile(path.join(fixtureDir, 'observation.json'), JSON.stringify(observation, null, 2));
      await fs.promises.writeFile(path.join(fixtureDir, 'verdict.json'), JSON.stringify(verdict, null, 2));

      const summary = verdict.allPass ? 'PASS' : 'FAIL';
      const failing = verdict.checks.filter((c) => !c.pass).map((c) => `${c.id}(${c.detail})`).join(' ');
      console.log(`[fixture] pass${passIndex} ${name.padEnd(24)} ${summary}${failing ? `  ${failing}` : ''}`);
    } finally {
      await page.close();
    }
  }
  await fs.promises.writeFile(path.join(passDir, 'observations.json'), JSON.stringify(observations, null, 2));
  return observations;
}

async function main() {
  const groundTruth = JSON.parse(await fs.promises.readFile(GROUND_TRUTH, 'utf8'));
  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const pass1 = await runPass(1, browser, groundTruth);
    const pass2 = PASSES >= 2 ? await runPass(2, browser, groundTruth) : null;

    // Replication: compare stripped observations claim-by-claim.
    let replication = null;
    if (pass2) {
      replication = {};
      let allEqual = true;
      for (const name of Object.keys(pass1)) {
        const diffs = diffPaths(stripVolatile(pass1[name]), stripVolatile(pass2[name]));
        replication[name] = { equal: diffs.length === 0, differences: diffs.slice(0, 25) };
        if (diffs.length > 0) allEqual = false;
      }
      replication.__allEqual = allEqual;
      await fs.promises.writeFile(path.join(OUT_DIR, 'replication.json'), JSON.stringify(replication, null, 2));
    }

    // Aggregate markdown summary.
    const lines = [
      '# Media fixture suite — summary',
      '',
      `Generated: ${new Date().toISOString()} · passes: ${PASSES} · observer: scripts/lib/media-observe.mjs`,
      '',
      '| Fixture | Checks | Verdict |',
      '|---|---|---|',
    ];
    for (const [name, observation] of Object.entries(pass1)) {
      const passed = observation.verdict.checks.filter((c) => c.pass).length;
      const total = observation.verdict.checks.length;
      lines.push(`| ${name} | ${passed}/${total} | ${observation.verdict.allPass ? 'PASS' : 'FAIL'} |`);
    }
    lines.push('', '## Check details (pass 1)', '');
    for (const [name, observation] of Object.entries(pass1)) {
      lines.push(`### ${name}`, '');
      for (const check of observation.verdict.checks) {
        lines.push(`- ${check.pass ? 'PASS' : 'FAIL'} — ${check.id}: ${check.detail}`);
      }
      lines.push('');
    }
    if (replication) {
      lines.push(`## Replication (pass 1 vs pass 2, volatile fields stripped)`, '');
      lines.push(`**All equal: ${replication.__allEqual}**`, '');
      for (const [name, result] of Object.entries(replication)) {
        if (name === '__allEqual') continue;
        lines.push(`- ${name}: ${result.equal ? 'identical' : `${result.differences.length} differences`}`);
      }
      lines.push('');
    }
    await fs.promises.writeFile(path.join(OUT_DIR, 'summary.md'), lines.join('\n'));
    await fs.promises.writeFile(
      path.join(OUT_DIR, 'summary.json'),
      JSON.stringify({ generatedAt: new Date().toISOString(), passes: PASSES, replication, pass1 }, null, 2),
    );
    console.log(`[fixture] summary: ${OUT_DIR}/summary.md`);
    if (replication && !replication.__allEqual) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

void main().catch((error) => {
  console.error(`[fixture] fatal: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
