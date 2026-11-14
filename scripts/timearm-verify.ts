#!/usr/bin/env node
/**
 * Time-arm verification (Fase 4.7): KTF-time minimal.
 *
 * Memuat halaman kandidat (hasil compiler dengan `timeTracks`), lalu untuk
 * setiap trek: scroll elemen ke viewport, sampel opacity pada grid wall-clock
 * (60ms), deteksi ramp (onset -> settle), dan bandingkan delay/duration yang
 * TERUKUR di kandidat terhadap yang TERSIMPAN di spec (toleransi generos:
 * ±max(300ms, 40%) — ease dan mid-sample ikut memengaruhi deteksi tepi).
 *
 *   npx tsx scripts/timearm-verify.ts --url http://127.0.0.1:4199 \
 *                                     --spec runs/timearm-demo/stdir.json
 */
import { chromium } from 'playwright';
import fs from 'fs-extra';
import type { STDIRSpec, STDIRTimeTrack } from '../src/dsl/types.js';

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1]! : fallback;
};

interface Ramp {
  onsetMs: number;
  settleMs: number;
  durationMs: number;
  from: number;
  to: number;
}

async function measureRamp(page: import('playwright').Page, track: STDIRTimeTrack): Promise<Ramp | null> {
  return page.evaluate(async (targetId) => {
    const el = document.querySelector(`[data-node="${targetId}"]`) as HTMLElement | null;
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const t0 = performance.now();
    const samples: Array<{ t: number; o: number }> = [];
    const deadline = t0 + 4000;
    while (performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      samples.push({ t: Math.round(performance.now() - t0), o: parseFloat(getComputedStyle(el).opacity) || 0 });
      if (samples.length > 5 && samples.slice(-4).every((point) => point.o >= 0.985)) break;
    }
    const first = samples[0]?.o ?? 1;
    const last = samples[samples.length - 1]?.o ?? 1;
    if (last < 0.95 || first >= 0.985) return null; // tidak ada ramp yang teramati
    let onset = samples[0]!.t;
    let settle = onset;
    for (const point of samples) {
      if (Math.abs(point.o - first) > 0.02) { onset = point.t; break; }
    }
    for (const point of samples) {
      if (point.o < 0.985) settle = point.t;
    }
    return { onsetMs: onset, settleMs: settle, durationMs: Math.max(1, settle - onset), from: first, to: last } as Ramp;
  }, track.targetId);
}

async function main(): Promise<void> {
  const url = option('url', 'http://127.0.0.1:4199');
  const specPath = option('spec', 'runs/timearm-demo/stdir.json');
  const spec = (await fs.readJson(specPath)) as STDIRSpec;
  const tracks = spec.timeTracks ?? [];
  console.log(`[ktf-time] ${url} — ${tracks.length} timeTrack(s) in ${specPath}`);
  if (tracks.length === 0) {
    console.log('[ktf-time] no timeTracks: nothing to verify (time-arm found no time-driven tweens)');
    return;
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));
  await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(600);

  const tol = (measured: number, expected: number): boolean =>
    Math.abs(measured - expected) <= Math.max(300, expected * 0.4);

  let pass = 0;
  const rows: string[][] = [];
  for (const track of tracks) {
    const ramp = await measureRamp(page, track);
    if (!ramp) {
      rows.push([track.targetId, track.property, `${track.from}->${track.to}`, `${track.durationMs}ms`, '-', '-', 'FAIL: no ramp observed']);
      continue;
    }
    const delayOk = tol(ramp.onsetMs, track.delayMs);
    const durOk = tol(ramp.durationMs, track.durationMs);
    const ok = delayOk && durOk;
    if (ok) pass += 1;
    rows.push([
      track.targetId,
      track.property,
      `${track.from}->${track.to}`,
      `${track.durationMs}ms (delay ${track.delayMs}ms)`,
      `${ramp.durationMs}ms`,
      `${ramp.onsetMs}ms`,
      ok ? 'PASS' : `FAIL (${!delayOk ? 'delay' : ''}${!delayOk && !durOk ? '+' : ''}${!durOk ? 'duration' : ''})`,
    ]);
  }
  await browser.close();

  const header = ['target', 'prop', 'spec', 'spec dur(delay)', 'measured dur', 'measured onset', 'result'];
  const widths = header.map((title, index) => Math.max(title.length, ...rows.map((row) => String(row[index]).length)));
  const line = (cells: string[]): string => cells.map((cell, index) => String(cell).padEnd(widths[index]!)).join('  ');
  console.log(line(header));
  for (const row of rows) console.log(line(row));
  const ktfTime = tracks.length === 0 ? 0 : pass / tracks.length;
  console.log(`[ktf-time] KTF-time = ${ktfTime.toFixed(3)} (${pass}/${tracks.length})${errors.length ? ' | pageerrors: ' + errors.join(' | ') : ''}`);
  if (pass < tracks.length) process.exitCode = 1;
}

await main().catch((error) => {
  console.error(`[ktf-time] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
