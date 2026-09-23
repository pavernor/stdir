import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const PORT = 4179;
const BASE = `http://localhost:${PORT}`;
const PLAYGROUND = 'playground';
const OUT_DIR = 'runs/playground-verify';

const INTERP_EPSILON = 2;
const OPACITY_EPSILON = 0.05;
const MIN_PROGRESS = 0.005;

function interp(pivots, progress) {
  if (progress <= pivots[0].progress) return pivots[0].value;
  const last = pivots[pivots.length - 1];
  if (progress >= last.progress) return last.value;
  for (let index = 1; index < pivots.length; index += 1) {
    const a = pivots[index - 1];
    const b = pivots[index];
    if (progress >= a.progress && progress <= b.progress) {
      const span = b.progress - a.progress || 1;
      const t = (progress - a.progress) / span;
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`preview server did not start at ${url}`);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: options.stdio ?? 'inherit' });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
    child.on('error', reject);
  });
}

const AUDIT_SOURCE = `
({ epsilon, opacityEpsilon }) => {
  const { gsap, ScrollTrigger, KINETICS } = window.__probeHooks;
  const triggerById = window.__kineticTriggers || {};
  const triggers = ScrollTrigger.getAll();
  const checked = [];
  for (const timeline of KINETICS) {
    if (timeline.pin) continue;
    const triggerEl = document.querySelector('[data-node="' + timeline.triggerId + '"]');
    if (!triggerEl) { checked.push({ id: timeline.id, target: '-', property: '-', issue: 'trigger element missing' }); continue; }
    const st = triggerById[timeline.id] || triggers.find((candidate) => candidate.trigger === triggerEl);
    if (!st) { checked.push({ id: timeline.id, target: '-', property: '-', issue: 'no ScrollTrigger bound' }); continue; }
    const progress = st.progress;
    for (const track of timeline.tracks) {
      const target = document.querySelector('[data-node="' + track.targetId + '"]');
      if (!target) { checked.push({ id: timeline.id, target: track.targetId, property: track.property, issue: 'target missing in DOM' }); continue; }
      const expected = (() => {
        if (progress <= track.pivots[0].progress) return track.pivots[0].value;
        const last = track.pivots[track.pivots.length - 1];
        if (progress >= last.progress) return last.value;
        for (let i = 1; i < track.pivots.length; i += 1) {
          const a = track.pivots[i - 1];
          const b = track.pivots[i];
          if (progress >= a.progress && progress <= b.progress) {
            const span = b.progress - a.progress || 1;
            const t = (progress - a.progress) / span;
            return a.value + (b.value - a.value) * t;
          }
        }
        return last.value;
      })();
      const actual = gsap.getProperty(target, track.property);
      const numericActual = typeof actual === 'number' ? actual : Number.parseFloat(actual) || 0;
      const tolerance = track.property === 'opacity' || track.property === 'scale' ? opacityEpsilon : epsilon;
      checked.push({
        id: timeline.id,
        target: track.targetId,
        property: track.property,
        progress,
        expected,
        actual: numericActual,
        delta: Math.abs(numericActual - expected),
        skipped: progress < 0.005,
        ok: progress < 0.005 ? true : Math.abs(numericActual - expected) <= tolerance,
      });
    }
  }
  return checked;
}
`;

async function verifyVariant(slug, { expectedNodes }) {
  const result = { slug, errors: [], warnings: [] };

  await fs.copyFile(
    path.join('src/generated', slug, 'GeneratedPage.tsx'),
    path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'),
  );
  await run('npm', ['run', 'build'], { cwd: PLAYGROUND, stdio: 'pipe' });

  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: PLAYGROUND,
    stdio: 'ignore',
  });
  try {
    await waitForServer(BASE);

    const browser = await chromium.launch({ headless: true, args: ['--hide-scrollbars'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const consoleErrors = [];
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`console: ${message.text().slice(0, 160)}`);
    });

    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(800);

    result.nodeCount = await page.locator('[data-node]').count();
    if (result.nodeCount !== expectedNodes) {
      result.errors.push(`data-node count ${result.nodeCount} != expected ${expectedNodes} (element nodes + wrappers)`);
    }

    result.rootBackground = await page.evaluate(
      () => getComputedStyle(document.body.firstElementChild?.firstElementChild ?? document.body).backgroundColor,
    );
    result.consoleErrors = consoleErrors;
    if (consoleErrors.length > 0) {
      result.errors.push(`console/page errors: ${consoleErrors.join(' | ').slice(0, 300)}`);
    }

    const hooks = await page.evaluate(() => Boolean(window.__probeHooks));
    if (!hooks) result.errors.push('__probeHooks missing from playground');

    const stCount = await page.evaluate(() => window.__probeHooks.ScrollTrigger.getAll().length);
    result.scrollTriggerCount = stCount;
    if (stCount === 0) result.errors.push('no ScrollTriggers registered');

    const auditFn = new Function(`return (${AUDIT_SOURCE.trim()})`)();
    const audit = () =>
      page.evaluate(auditFn, {
        epsilon: INTERP_EPSILON,
        opacityEpsilon: OPACITY_EPSILON,
      });

    await page.evaluate(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(max * 0.3));
    });
    await page.waitForTimeout(700);
    const at30 = await audit();

    await page.evaluate(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(max * 0.7));
    });
    await page.waitForTimeout(700);
    const at70 = await audit();

    const merged = new Map();
    for (const entry of [...at30, ...at70]) {
      const key = `${entry.id}|${entry.target}|${entry.property}`;
      const previous = merged.get(key);
      if (!previous || (!previous.ok && entry.ok)) merged.set(key, entry);
    }
    const checks = [...merged.values()];
    const skipped = checks.filter((entry) => entry.skipped && !entry.issue).length;
    const failures = checks.filter((entry) => !entry.ok);

    result.kinematicChecks = checks.filter((entry) => !entry.issue).length;
    result.kinematicSkipped = skipped;
    result.kinematicFailures = failures;
    if (failures.length > 0) {
      for (const failure of failures.slice(0, 6)) {
        result.errors.push(
          `kinematics ${failure.id}/${failure.target}:${failure.property} ` +
            (failure.issue
              ? failure.issue
              : `progress=${failure.progress.toFixed(3)} expected=${failure.expected.toFixed(1)} actual=${failure.actual.toFixed(1)} delta=${failure.delta.toFixed(1)}`),
        );
      }
    }

    await page.evaluate(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT_DIR, `${slug}_s0.png`) });
    await page.evaluate(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(max * 0.5));
    });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT_DIR, `${slug}_s05.png`) });

    await browser.close();
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return result;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  if (!existsSync(path.join(PLAYGROUND, 'node_modules'))) {
    throw new Error('playground/node_modules missing - run npm install in playground/');
  }

  const variants = [
    await verifyVariant('p2-fixture', { expectedNodes: 4 }),
    await verifyVariant('numa', { expectedNodes: 40 }),
    await verifyVariant('velour-check', { expectedNodes: 50 }),
  ];

  for (const variant of variants) {
    console.log(
      `[verify] ${variant.slug.padEnd(14)} nodes=${variant.nodeCount} ST=${variant.scrollTriggerCount} ` +
        `kinChecks=${variant.kinematicChecks} skipped(progress=0)=${variant.kinematicSkipped} ` +
        `kinFails=${variant.kinematicFailures.length} bg=${variant.rootBackground} ` +
        `consoleErrors=${variant.consoleErrors.length} -> ${variant.errors.length === 0 ? 'PASS' : 'FAIL'}`,
    );
    for (const error of variant.errors) console.log(`[verify]   ! ${error}`);
  }

  await fs.writeFile(
    path.join(OUT_DIR, 'verify.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), variants }, null, 2),
  );
  console.log(`[verify] report  : ${OUT_DIR}/verify.json`);
  process.exitCode = variants.every((variant) => variant.errors.length === 0) ? 0 : 1;
}

await main();
