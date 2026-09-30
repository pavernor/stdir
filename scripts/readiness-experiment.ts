/**
 * STAGE73 — Eksperimen kesiapan PRAREGISTRASI (validator langkah-penutupan #1).
 *
 * PROSEDUR (ditetapkan SEBELUM melihat hasil):
 *  - Artefak identik: build playground dari src/generated/<arm> (tanpa rebuild
 *    ulang spesifikasi); fresh load per kondisi (goto = dokumen baru).
 *  - Kondisi A (TANPA kesiapan): goto → domcontentloaded + 1200 ms tunggu →
 *    ukur langsung (tanpa scroll-dispatch apa pun sebelumnya).
 *  - Kondisi B (DENGAN kesiapan): goto → 1200 ms → init-nudge (scrollTo 1px,
 *    kembali 0, dispatch scroll) → 2×rAF + 250 ms → ukur.
 *  - Pengukuran: jendela kepala [0, 250] px, langkah 25 px, anchorTop
 *    (rect.top − translasi-sendiri) + scroll aktual direkam MENTAH per langkah.
 *  - Elemen: wits/sticky q0.1.12.0 (drift 12,7px) & q0.1.6 (rentang 86,4px
 *    menurut audit v2) — dua-duanya direkam pada ARM SAMA (artefak identik).
 *  - 2 run per kondisi (reproduksibilitas).
 *
 * ATURAN INTERPRETASI (praregistrasi):
 *  R1 Bila drift kepala PERSISTEN di kondisi B (rentang kondisi B ≈ kondisi A
 *     ≈ nilai audit v2) → pergeseran adalah PERILAKU NYATA halaman (bukan
 *     artefak inisialisasi); penjelasan "pra-siap" DITOLAK; konfirmasi palsu
 *     q0.1.12.0 = kegagalan konsumen menghormati deviasi terukur (dead-zone).
 *  R2 Bila drift HILANG di kondisi B → mekanisme pra-siap terkonfirmasi;
 *     prosedur kesiapan menjadi kandidat perbaikan produsen (masih perlu
 *     kalibrasi-delta).
 *  R3 Bila hasil campuran → laporkan apa adanya; tidak menggeneralisasi.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const GEN = 'written-in-the-stars-hold-sticky';
const PORT = 4323;
const ELEMENTS = ['q0.1.12.0', 'q0.1.6'];
const HEAD = [0, 250];
const STEP = 25;

const MEASURE = `async (args) => {
  const [ids, w0, w1, step] = args;
  const parseTy = (m) => { if (!m || m === 'none') return 0; const n = m.match(/matrix.*\\((.+)\\)/); if (!n) return 0; const v = n[1].split(',').map(Number); return v.length === 6 ? v[5] : (v.length === 16 ? v[13] : 0); };
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const snap = (id) => {
    const el = document.querySelector('[data-node="' + id + '"]');
    if (!el) { out[id] = null; return; }
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    out[id] = { scroll: window.scrollY, anchorTop: Math.round((r.top - parseTy(cs.transform)) * 10) / 10 };
  };
  const total = Math.ceil((w1 - w0) / step);
  const rows = [];
  for (let i = 0; i <= total; i++) {
    window.scrollTo(0, w0 + i * step);
    window.dispatchEvent(new Event('scroll'));
    await raf(); await wait(80);
    for (const id of ids) snap(id);
    rows.push(JSON.parse(JSON.stringify(out)));
  }
  return rows;
}`;

const NUDGE = `async () => {
  window.scrollTo(0, 1); window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll'));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 250));
}`;

async function main(): Promise<void> {
  fs.copyFileSync(path.join(ROOT, 'src/generated', GEN, 'GeneratedPage.tsx'), path.join(ROOT, 'playground/src/GeneratedPage.tsx'));
  const kin = path.join(ROOT, 'src/generated', GEN, 'kinetics.json');
  if (fs.existsSync(kin)) fs.copyFileSync(kin, path.join(ROOT, 'playground/src/kinetics.json'));
  const build = spawnSync('npm', ['run', 'build'], { cwd: path.join(ROOT, 'playground'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (build.status !== 0) throw new Error('build gagal');
  const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: path.join(ROOT, 'playground'), stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2500));
  const browser = await chromium.launch({ headless: true });
  const result: any = { generatedAt: new Date().toISOString(), artifact: GEN, head: HEAD, step: STEP, runs: [] };
  try {
    for (let run = 1; run <= 2; run += 1) {
      for (const withReadiness of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1911, height: 988 } });
        await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1200);
        if (withReadiness) await page.evaluate(`(${NUDGE})()`);
        const rows: any = await page.evaluate(`(${MEASURE})(${JSON.stringify([ELEMENTS, HEAD[0], HEAD[1], STEP])})`);
        const perEl: Record<string, any> = {};
        for (const id of ELEMENTS) {
          const tops = rows.map((r: any) => r[id]?.anchorTop).filter((v: any) => typeof v === 'number');
          perEl[id] = { first: tops[0], last: tops[tops.length - 1], range: Math.round((Math.max(...tops) - Math.min(...tops)) * 10) / 10, series: tops };
        }
        result.runs.push({ run, withReadiness, perEl });
        console.log(`run-${run} readiness=${withReadiness}: ` + ELEMENTS.map((id) => `${id} range=${perEl[id].range} (${perEl[id].first}→${perEl[id].last})`).join(' | '));
        await page.close();
      }
    }
  } finally {
    await browser.close();
    srv.kill('SIGTERM');
  }
  const a = result.runs.filter((r: any) => !r.withReadiness);
  const b = result.runs.filter((r: any) => r.withReadiness);
  const rangeOf = (arr: any[], id: string) => Math.max(...arr.map((r: any) => r.perEl[id].range));
  result.interpretation = {
    rule: 'R1 persisten→perilaku nyata (penjelasan pra-siap DITOLAK); R2 hilang→pra-siap terkonfirmasi; R3 campuran',
    withoutReadinessMax: Object.fromEntries(ELEMENTS.map((id) => [id, rangeOf(a, id)])),
    withReadinessMax: Object.fromEntries(ELEMENTS.map((id) => [id, rangeOf(b, id)])),
  };
  fs.mkdirSync(path.join(ROOT, 'runs/stage73/audit'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'runs/stage73/audit/readiness-experiment.json'), JSON.stringify(result, null, 2));
  console.log('→ runs/stage73/audit/readiness-experiment.json');
}

void main().catch((e) => { console.error(e); process.exit(1); });
