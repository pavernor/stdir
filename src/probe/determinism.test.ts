/**
 * STAGE127 — semantik `INSTALL_DETERMINISM_SCRIPT`: mode `free` wajib setara native
 * untuk PEMBATALAN, sementara mode `pump`/`freeze` mempertahankan semantik sintetisnya.
 *
 * Regresi yang dijaga (insiden 2026-12-03, contentarchitecture.dev): sejak script
 * ini pertama disuntikkan (5a5864c, 16 Nov 2026) `clearTimeout`/`clearInterval`
 * adalah no-op untuk id native, dan sejak STAGE113 `cancelAnimationFrame` juga. Situs
 * yang membatalkan timer/rAF-nya berperilaku lain di bawah probe — pada referensi
 * itu pool konteks WebGL memanggil `loseContext()` pada konteks yang sedang dipakai
 * (React crash 7/17 run; 0/20 setelah perbaikan).
 *
 * Tiap pemeriksaan = SATU ekspresi string mandiri di halaman kosong Chromium headless.
 * Helper `__sleep`/`__frames` mengikat fungsi native saat init, SEBELUM script
 * determinisme dipasang — bila tidak, helper ikut terbungkus dan uji `freeze` menjadi
 * uji yang tidak pernah selesai.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { INSTALL_DETERMINISM_SCRIPT } from './determinism.js';

const NATIVE_HELPERS = `(() => {
  const st = window.setTimeout.bind(window);
  const raf = window.requestAnimationFrame.bind(window);
  globalThis.__sleep = (ms) => new Promise((resolve) => st(resolve, ms));
  globalThis.__frames = (n) => new Promise((resolve) => {
    let k = 0;
    const step = () => { k += 1; if (k >= n) resolve(); else raf(step); };
    raf(step);
  });
})();`;

type Check = [label: string, expression: string, expected: unknown];

/** [label, ekspresi halaman, hasil yang diharapkan] */
const CHECKS: Check[] = [
  ['free: setTimeout(id) yang di-clearTimeout TIDAK menyala',
    '(() => { let fired = false; const id = setTimeout(() => { fired = true; }, 20); clearTimeout(id); return __sleep(150).then(() => fired === false); })()',
    true],
  ['free: rAF yang di-cancelAnimationFrame TIDAK menyala',
    '(() => { let fired = false; const id = requestAnimationFrame(() => { fired = true; }); cancelAnimationFrame(id); return __frames(5).then(() => fired === false); })()',
    true],
  ['free: clearTimeout(0/undefined/null/"x") tanpa error & tanpa efek ke timer lain',
    '(() => { let fired = false; let threw = false; setTimeout(() => { fired = true; }, 10); try { clearTimeout(0); clearTimeout(undefined); clearTimeout(null); clearTimeout("x"); clearInterval(0); cancelAnimationFrame(undefined); } catch (e) { threw = true; } return __sleep(150).then(() => fired === true && threw === false); })()',
    true],
  ['free: clearTimeout tidak membatalkan rAF dan cancelAnimationFrame tidak membatalkan timer (ruang id terpisah)',
    '(() => { let t = false; let r = false; const ti = setTimeout(() => { t = true; }, 10); const ri = requestAnimationFrame(() => { r = true; }); cancelAnimationFrame(ti); clearTimeout(ri); return __sleep(150).then(() => __frames(3)).then(() => t === true && r === true); })()',
    true],
  ['pump: timer sintetis yang dibatalkan tidak menyala; pasangannya menyala',
    '(async () => { const d = __det; let a = false; let b = false; let runs = 0; setInterval(() => { runs += 1; if (runs < 2) return; const ia = setTimeout(() => { a = true; }, 50); setTimeout(() => { b = true; }, 50); clearTimeout(ia); }, 10); await __sleep(80); d.pump(2); d.pump(6); return { a, b }; })()',
    { a: false, b: true }],
  ['beku→unfreeze: rAF native yang dibatalkan tidak menyala',
    '(async () => { const d = __det; let a = false; let b = false; d.freeze(); requestAnimationFrame(() => { const ia = requestAnimationFrame(() => { a = true; }); requestAnimationFrame(() => { b = true; }); cancelAnimationFrame(ia); }); d.unfreeze(); await __frames(4); return { a, b }; })()',
    { a: false, b: true }],
  ['freeze: permintaan rAF & timer SAAT BEKU tertunda; unfreeze menjalankan keduanya',
    '(async () => { const d = __det; let r = false; let t = false; d.freeze(); requestAnimationFrame(() => { r = true; }); setTimeout(() => { t = true; }, 10); await __sleep(300); const deferred = r === false && t === false; d.unfreeze(); await __frames(6); await __sleep(400); return { deferred, r, t }; })()',
    { deferred: true, r: true, t: true }],
  ['regresi ruang-id: setelah pump membuat timer sintetis, timer native baru tetap bisa dibatalkan',
    '(async () => { const d = __det; let runs = 0; let syn = 0; let nat = false; setInterval(() => { runs += 1; if (runs < 2) return; setTimeout(() => { syn += 1; }, 50); }, 10); await __sleep(80); d.pump(2); d.pump(6); const id = setTimeout(() => { nat = true; }, 20); clearTimeout(id); await __sleep(150); return { synPos: syn > 0, nat }; })()',
    { synPos: true, nat: false }],
  ['freeze: timer yang dibuat lalu dibatalkan saat beku tidak menyala setelah unfreeze',
    '(async () => { const d = __det; let fired = false; d.freeze(); const id = setTimeout(() => { fired = true; }, 10); clearTimeout(id); d.unfreeze(); await __sleep(300); return fired === false; })()',
    true],
];

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await context.addInitScript({ content: NATIVE_HELPERS });
  await context.addInitScript({ content: INSTALL_DETERMINISM_SCRIPT });
  const page = await context.newPage();
  await page.goto('data:text/html,<h1>halo</h1>');

  console.log('STAGE127 — determinism script: pembatalan native + semantik pump/freeze');
  for (const [label, expression, expected] of CHECKS) {
    const result = await Promise.race([
      page.evaluate(expression as never),
      new Promise((resolve) => setTimeout(() => resolve('TIMEOUT 8 dtk (callback tertunda tidak pernah dijalankan)'), 8000)),
    ]);
    assert.deepEqual(
      result,
      expected,
      `${label}\n   hasil: ${JSON.stringify(result)}\n   diharapkan: ${JSON.stringify(expected)}`,
    );
    console.log(`  ok  ${label}`);
  }
} finally {
  await browser.close();
}

console.log(`\nPASS: ${CHECKS.length} determinism-script semantic checks (STAGE127)`);
