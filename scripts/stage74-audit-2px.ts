/**
 * STAGE74 — Audit 2px observer-vs-sensor (REVISI: bandingkan dalam rentang span).
 * Untuk setiap elemen confirmed, ambil span pvo TERPANJANG yang beririsan
 * jendela klaim; ukur observer pada 5 titik dalam span; bandingkan terhadap
 * rentang [anchorMin, anchorMax] sensor.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const PLAYGROUND = path.join(ROOT, 'playground');
const PORT = 4331;
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

const OBSERVE = `async (args) => {
  const [id, positions] = args;
  const el = document.querySelector('[data-node="' + id + '"]');
  if (!el) return null;
  const parseTy = (m) => { if (!m || m === 'none') return 0; const n = m.match(/matrix.*\\((.+)\\)/); if (!n) return 0; const v = n[1].split(',').map(Number); return v.length === 6 ? v[5] : (v.length === 16 ? v[13] : 0); };
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.scrollTo(0, 1); window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll'));
  await raf(); await wait(250);
  const results = [];
  for (const y of positions) {
    window.scrollTo(0, y); window.dispatchEvent(new Event('scroll'));
    await raf(); await wait(80);
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    results.push({ y: window.scrollY, anchorTop: Math.round((r.top - parseTy(cs.transform)) * 10) / 10 });
  }
  return results;
}`;

async function main(): Promise<void> {
  const SITES = ['locomotive', 'brittanychiang'];
  const allDiffs: number[] = [];
  const perSite: Record<string, any> = {};
  const browser = await chromium.launch({ headless: true });

  try {
    for (const slug of SITES) {
      const refPath = path.join(COHORT, slug, 'ref-attempt-1', 'trace.json');
      const candPath = path.join(COHORT, slug, 'candidate', 'probe-1', 'trace.json');
      if (!fs.existsSync(refPath) || !fs.existsSync(candPath)) continue;
      const ref = readJson(refPath);
      const cand = readJson(candPath);
      const candBy = new Map<string, any>(cand.elements.map((e: any) => [e.id, e]));
      const [vw, vh] = ref.metadata.viewport;
      const maxScroll = ref.metadata?.maxScroll ?? 3000;

      // Pilih hingga 10 elemen confirmed dengan pvo beririsan jendela
      const selected: Array<{ id: string; span: [number, number, number, number] }> = [];
      for (const el of ref.elements) {
        const c = candBy.get(el.id);
        if (!c?.pvo?.length) continue;
        const ys = (el.states ?? []).filter((s: any) => typeof s.y === 'number' && s.y <= maxScroll + 0.5).map((s: any) => s.y);
        if (ys.length < 4) continue;
        const w0 = Math.min(...ys); const w1 = Math.max(...ys);
        // Cari span TERPANJANG yang beririsan jendela
        let best: [number, number, number, number] | null = null;
        for (const span of c.pvo) {
          const [a, b] = span;
          if (Math.min(b, w1) - Math.max(a, w0) > 100) {
            if (!best || (b - a) > (best[1] - best[0])) best = span;
          }
        }
        if (best && best[1] - best[0] >= 400) {
          selected.push({ id: el.id, span: best });
          if (selected.length >= 10) break;
        }
      }
      if (selected.length === 0) { console.log(`${slug}: 0 elemen cocok → lewati`); continue; }

      // Serve kandidat
      const genDir = path.join(ROOT, 'src/generated', `stage73-${slug}`);
      if (!fs.existsSync(path.join(genDir, 'GeneratedPage.tsx'))) continue;
      fs.copyFileSync(path.join(genDir, 'GeneratedPage.tsx'), path.join(PLAYGROUND, 'src/GeneratedPage.tsx'));
      const kin = path.join(genDir, 'kinetics.json');
      if (fs.existsSync(kin)) fs.copyFileSync(kin, path.join(PLAYGROUND, 'src', 'kinetics.json'));
      else fs.rmSync(path.join(PLAYGROUND, 'src', 'kinetics.json'), { force: true });
      spawnSync('npm', ['run', 'build'], { cwd: PLAYGROUND, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' });
      await new Promise(r => setTimeout(r, 3000));

      try {
        const siteDiffs: number[] = [];
        for (const item of selected) {
          const [a, b, mn, mx] = item.span;
          // 5 titik dalam span
          const positions: number[] = [];
          for (let i = 0; i < 5; i++) {
            positions.push(Math.round(a + (b - a) * i / 4));
          }
          const page = await browser.newPage({ viewport: { width: vw, height: vh } });
          await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForTimeout(1200);
          const obs: any = await page.evaluate(`(${OBSERVE})(${JSON.stringify([item.id, positions])})`);
          await page.close();
          if (!obs) continue;

          for (const o of obs) {
            // Observer anchorTop harus berada dalam [mn, mx] (sensor rentang)
            // Diff = jarak observer terhadap rentang sensor
            const mid = (mn + mx) / 2;
            const diff = Math.abs(o.anchorTop - mid);
            // Juga catat diff terhadap batas terdekat
            const distToRange = o.anchorTop < mn ? mn - o.anchorTop : o.anchorTop > mx ? o.anchorTop - mx : 0;
            allDiffs.push(distToRange > 0 ? distToRange : diff);
            siteDiffs.push(distToRange > 0 ? distToRange : diff);
          }
        }
        const avg = siteDiffs.length > 0 ? siteDiffs.reduce((a2, b2) => a2 + b2, 0) / siteDiffs.length : 0;
        const max = siteDiffs.length > 0 ? Math.max(...siteDiffs) : 0;
        const within2 = siteDiffs.filter(d => d <= 2).length;
        perSite[slug] = { elements: selected.length, comparisons: siteDiffs.length,
          avgDiff: Math.round(avg * 100) / 100, maxDiff: Math.round(max * 100) / 100,
          within2px: within2, within2pxPct: siteDiffs.length > 0 ? Math.round(within2 / siteDiffs.length * 100) : 0 };
        console.log(`${slug}: ${selected.length} elemen, ${siteDiffs.length} perbandingan; avg=${avg.toFixed(2)}px max=${max.toFixed(2)}px; ≤2px=${within2}/${siteDiffs.length} (${perSite[slug].within2pxPct}%)`);
      } finally {
        server.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 500));
      }
    }
  } finally {
    await browser.close();
  }

  const total = allDiffs.length;
  const avg = total > 0 ? allDiffs.reduce((a, b) => a + b, 0) / total : 0;
  const max = total > 0 ? Math.max(...allDiffs) : 0;
  const within2 = allDiffs.filter(d => d <= 2).length;
  const within1 = allDiffs.filter(d => d <= 1).length;
  console.log(`\n=== AUDIT 2px AGREGAT ===`);
  console.log(`Total: ${total} perbandingan`);
  console.log(`Avg |Δ|: ${avg.toFixed(2)}px; Max: ${max.toFixed(2)}px`);
  console.log(`≤2px: ${within2}/${total} (${total > 0 ? Math.round(within2 / total * 100) : 0}%)`);
  console.log(`≤1px: ${within1}/${total}`);

  fs.writeFileSync(path.join(COHORT, 'audit-2px.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), perSite,
    aggregate: { total, avgDiff: Math.round(avg * 100) / 100, maxDiff: Math.round(max * 100) / 100,
      within2px: within2, within2pxPct: total > 0 ? Math.round(within2 / total * 100) : 0, within1px: within1 },
  }, null, 2));
  console.log('→ runs/stage73/cohort/audit-2px.json');
}

main().catch(e => { console.error(e); process.exit(1); });
