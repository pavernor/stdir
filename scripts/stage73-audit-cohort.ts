/**
 * STAGE73 — Adjudikasi butа kohor (browser mandiri; label DIKOMIT sebelum reveal).
 * Membaca audit-sample.json; mengukur setiap kasus dari halaman kandidat (vite preview).
 * TIDAK membaca keluaran instrumen apa pun (kebutaan pada penilaian).
 *
 * Pemakaian:
 *   1. Build kandidat yang akan diaudit + serve
 *   2. npx tsx scripts/stage73-audit-cohort.ts
 *   3. Commit adjudication.json (LABEL LOCK)
 *   4. npx tsx scripts/stage73-audit-cohort.ts --phase reveal
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const PLAYGROUND = path.join(ROOT, 'playground');
const PORT = 4327;

const PROTOCOL = {
  stepPx: 50,
  settleMs: 80,
  readinessSettleMs: 250,
  minMeasurableSteps: 4,
  minObservedFraction: 0.5,
  anchorStableMaxRangePx: 8,
  rules: 'L1 ≤8px | L2 >8px | L3 tak-cukup | L4 korespondensi-invalid',
};

const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));

function claimOf(refTrace: any, id: string): { window: [number, number] } | null {
  const el = (refTrace.elements ?? []).find((e: any) => e.id === id);
  if (!el) return null;
  const maxScroll = refTrace.metadata?.maxScroll ?? Math.max(0, (refTrace.metadata?.totalScrollHeight ?? 0) - (refTrace.metadata?.viewport?.[1] ?? 900));
  const ys = (el.states ?? []).filter((s: any) => typeof s.y === 'number' && s.y <= maxScroll + 0.5).map((s: any) => s.y as number);
  if (ys.length < 2) return null;
  return { window: [Math.min(...ys), Math.max(...ys)] };
}

const OBSERVE_FN = `async (args) => {
  const [id, w0, w1, stepPx, settleMs, readyMs] = args;
  const el = document.querySelector('[data-node="' + id + '"]');
  if (!el) return { found: false, steps: [] };
  const parseTy = (m) => { if (!m || m === 'none') return 0; const n = m.match(/matrix.*\\((.+)\\)/); if (!n) return 0; const v = n[1].split(',').map(Number); return v.length === 6 ? v[5] : (v.length === 16 ? v[13] : 0); };
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.scrollTo(0, 1); window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll'));
  await raf(); await wait(readyMs);
  const steps = [];
  const total = Math.max(1, Math.ceil((w1 - w0) / stepPx));
  for (let i = 0; i <= total; i++) {
    window.scrollTo(0, Math.min(w1, w0 + i * stepPx));
    window.dispatchEvent(new Event('scroll'));
    await raf(); await wait(settleMs);
    const actual = window.scrollY;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const ownTy = parseTy(cs.transform);
    steps.push({
      requested: Math.min(w1, w0 + i * stepPx), actual,
      anchorTop: Math.round((r.top - ownTy) * 10) / 10,
      measurable: r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
    });
  }
  return { found: true, steps };
}`;

async function serveCandidate(slug: string): Promise<{ server: any; url: string; refTrace: any }> {
  const genDir = path.join('src', 'generated', `stage73-${slug}`);
  const src = path.join(ROOT, genDir, 'GeneratedPage.tsx');
  if (!fs.existsSync(src)) throw new Error(`kandidat tidak ada: ${src}`);
  fs.copyFileSync(src, path.join(PLAYGROUND, 'src', 'GeneratedPage.tsx'));
  const kin = path.join(ROOT, genDir, 'kinetics.json');
  if (fs.existsSync(kin)) fs.copyFileSync(kin, path.join(PLAYGROUND, 'src', 'kinetics.json'));
  else fs.rmSync(path.join(PLAYGROUND, 'src', 'kinetics.json'), { force: true });

  const { spawnSync } = await import('node:child_process');
  const build = spawnSync('npm', ['run', 'build'], { cwd: PLAYGROUND, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (build.status !== 0) throw new Error(`build gagal untuk ${slug}: ${(build.stderr || '').slice(-400)}`);

  const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch { /* belum */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  const refTrace = readJson(path.join(COHORT, slug, 'ref-attempt-1', 'trace.json'));
  return { server, url: `http://localhost:${PORT}/`, refTrace };
}

async function adjudicate(): Promise<void> {
  const sample = readJson(path.join(COHORT, 'audit-sample.json'));
  const bySlug = new Map<string, any[]>();
  for (const c of sample.cases) {
    const slug = c.pair.split(':')[1];
    bySlug.set(slug, [...(bySlug.get(slug) ?? []), c]);
  }

  const browser = await chromium.launch({ headless: true });
  const results: any[] = [];

  try {
    for (const [slug, cases_] of bySlug) {
      console.log(`[adj] ${slug} (${cases_.length} kasus) — build + serve…`);
      const { server, url, refTrace } = await serveCandidate(slug);
      const [vw, vh] = refTrace.metadata?.viewport ?? [1911, 988];
      try {
        for (const c of cases_) {
          const claim = claimOf(refTrace, c.id);
          if (!claim) { results.push({ caseId: c.caseId, group: c.group, pair: c.pair, id: c.id, label: 'L3', reason: 'claim-window-tidak-layak' }); continue; }
          const [w0, w1] = claim.window;
          const page = await browser.newPage({ viewport: { width: vw, height: vh } });
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForTimeout(1200);
          const obs: any = await page.evaluate(`(${OBSERVE_FN})(${JSON.stringify([c.id, w0, w1, PROTOCOL.stepPx, PROTOCOL.settleMs, PROTOCOL.readinessSettleMs])})`);
          await page.close();

          if (!obs.found) { results.push({ caseId: c.caseId, group: c.group, pair: c.pair, id: c.id, label: 'L4', reason: 'element-not-found' }); continue; }
          const measurable = obs.steps.filter((s: any) => s.measurable);
          const observedFraction = obs.steps.length > 0 ? measurable.length / obs.steps.length : 0;
          const actuals = obs.steps.map((s: any) => s.actual).filter((y: any) => typeof y === 'number');
          const achieved = actuals.length ? Math.min(w1, Math.max(...actuals)) - Math.max(w0, Math.min(...actuals.filter((y: any) => y >= w0))) : 0;
          const achievedFraction = Math.max(0, Math.min(1, achieved / (w1 - w0)));

          let label: string; let reason = ''; let pattern = '';
          if (measurable.length < PROTOCOL.minMeasurableSteps || observedFraction < PROTOCOL.minObservedFraction) {
            label = 'L3'; reason = measurable.length === 0 ? 'unmeasurable' : 'observation-gaps';
          } else if (achievedFraction < 0.9) {
            label = 'L3'; reason = 'scroll-not-achieved';
          } else {
            const tops = measurable.map((s: any) => s.anchorTop);
            const range = Math.max(...tops) - Math.min(...tops);
            if (range <= PROTOCOL.anchorStableMaxRangePx) label = 'L1';
            else {
              label = 'L2';
              const first = measurable[0]; const last = measurable[measurable.length - 1];
              const dScroll = (last.actual ?? 0) - (first.actual ?? 0);
              const dAnchor = (last.anchorTop ?? 0) - (first.anchorTop ?? 0);
              pattern = Math.abs(dAnchor + dScroll) <= Math.max(8, 0.15 * Math.abs(dScroll)) ? 'ikut-dokumen' : 'unstable';
            }
          }
          results.push({
            caseId: c.caseId, group: c.group, pair: c.pair, id: c.id,
            window: claim.window, steps: obs.steps.length, measurableSteps: measurable.length,
            observedFraction: Math.round(observedFraction * 100) / 100,
            achievedScrollFraction: Math.round(achievedFraction * 100) / 100,
            label, reason, pattern,
            anchorRange: measurable.length ? Math.round((Math.max(...measurable.map((s: any) => s.anchorTop)) - Math.min(...measurable.map((s: any) => s.anchorTop))) * 10) / 10 : null,
          });
        }
      } finally {
        server.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } finally {
    await browser.close();
  }

  const tally: Record<string, number> = {};
  for (const r of results) tally[r.label] = (tally[r.label] ?? 0) + 1;
  fs.writeFileSync(path.join(COHORT, 'adjudication.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), protocol: PROTOCOL, blinded: true, results,
  }, null, 2));
  console.log(`[adj] ${results.length} kasus → ${JSON.stringify(tally)} — KUNCI LABEL via commit sebelum reveal`);
}

async function reveal(): Promise<void> {
  const adj = readJson(path.join(COHORT, 'adjudication.json'));
  const evalData = readJson(path.join(COHORT, 'evaluation.json'));
  const rows: any[] = [];
  for (const r of adj.results) {
    const slug = r.pair.split(':')[1];
    const siteEval = evalData.sites[`S${['locomotive','cuberto','pudding-ew','lume-land','howvideo','overreacted','brittanychiang'].indexOf(slug) + 1}`];
    const pvoMode = siteEval?.perMode?.pvo;
    const instrument = r.group === 'confirmed' ? 'confirmed-clean' : 'BK';
    let fit: string;
    if (r.group === 'confirmed') fit = r.label === 'L1' ? 'SESUAI' : (r.label === 'L2' ? 'KONFIRMASI-PALSU' : 'ABSTENSI-PASCA-KONFIRMASI');
    else fit = r.label === 'L2' ? 'BIAYA-ABSTENSI (blind: L2)' : (r.label === 'L1' ? 'BIAYA-ABSTENSI (blind: L1)' : 'SESUAI (ketidakpastian beralasan)');
    rows.push({
      caseId: r.caseId, pair: r.pair, id: r.id, group: r.group,
      blindLabel: `${r.label}${r.pattern ? `/${r.pattern}` : ''}${r.reason ? ` (${r.reason})` : ''}`,
      anchorRange: r.anchorRange, achievedScrollFraction: r.achievedScrollFraction,
      instrument, fit,
    });
  }
  const fitTally: Record<string, number> = {};
  for (const row of rows) fitTally[row.fit] = (fitTally[row.fit] ?? 0) + 1;
  fs.writeFileSync(path.join(COHORT, 'reveal.json'), JSON.stringify({ generatedAt: new Date().toISOString(), fitTally, rows }, null, 2));
  console.log(`[reveal] ${JSON.stringify(fitTally)}`);
}

async function main(): Promise<void> {
  const phase = process.argv[process.argv.indexOf('--phase') + 1] ?? 'adjudicate';
  if (phase === 'adjudicate') await adjudicate();
  else if (phase === 'reveal') await reveal();
}

void main().catch((e) => { console.error(e); process.exit(1); });
