/**
 * Regression guard untuk deriveTimeTracks (Fase 4.7).
 *
 * Latar: dua kelas bug nyata yang pernah terjadi —
 *   (1) field mismatch `opacity`/`viewportY` vs `o`/`y` di jalur sampling
 *       (diuji lewat kontrak bentuk tstates di sini: hanya `o` yang dibaca);
 *   (2) ramp yang tidak di awal seri tidak terdeteksi (entrance pada posisi
 *       scroll tengah) dan fade-out yang tak kembali ikut ter-ekstrak.
 *
 * Jalankan: tsx src/dsl/time-tracks.test.ts
 */
import { deriveTimeTracks } from './build-stdir.js';
import type { ProbeOutput } from '../probe/types.js';

let failures = 0;
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name}`);
  }
}

const windowMs = 1000;

function makeTrace(
  series: Array<{ t: number; o?: number }>,
  elementId = 'elem_x',
): ProbeOutput {
  return {
    metadata: {
      url: 'https://example.com/',
      timeSampling: {
        windowMs,
        samples: series.length,
        positions: [0, 0.25, 0.5, 0.75, 1],
        interactions: [],
      },
    },
    legend: '',
    elements: [{ id: elementId, tstates: series }],
    screenshots: [],
  } as unknown as ProbeOutput;
}

// ── Kasus 1: ramp MID-SERIES (entrance di posisi scroll ke-3). ──────────────
{
  const series: Array<{ t: number; o?: number }> = [];
  for (let t = 0; t <= 5000; t += 100) {
    const o = t < 2200 ? 0 : t < 2800 ? Math.min(1, (t - 2100) / 700) : 1;
    series.push({ t, o: Math.round(o * 100) / 100 });
  }
  const tracks = deriveTimeTracks(makeTrace(series));
  const track = tracks[0];
  check('ramp mid-series terdeteksi', Boolean(track));
  check('from ≈ 0', Boolean(track && track.from < 0.2));
  check('to = 1', track?.to === 1);
  check('delay relatif jendela burst (≈ 200ms)', Boolean(track && Math.abs(track.delayMs - 200) <= 120));
  check('duration masuk akal (400–900ms)', Boolean(track && track.durationMs >= 400 && track.durationMs <= 900));
}

// ── Kasus 2: tak pernah tersembunyi → tidak ada trek. ────────────────────────
{
  const series = Array.from({ length: 40 }, (_, i) => ({ t: i * 100, o: 1 }));
  const spec = { timeTracks: deriveTimeTracks(makeTrace(series)) };
  check('elemen selalu terlihat → tanpa trek', (spec.timeTracks ?? []).length === 0);
}

// ── Kasus 3: fade-out yang tak pernah kembali → tidak ada trek. ──────────────
{
  const series = Array.from({ length: 40 }, (_, i) => ({
    t: i * 100,
    o: i < 15 ? 1 : Math.max(0, 1 - (i - 14) / 10),
  }));
  const spec = { timeTracks: deriveTimeTracks(makeTrace(series)) };
  check('fade-out terminal → tanpa trek', (spec.timeTracks ?? []).length === 0);
}

// ── Kasus 4: seri kosong / terlalu pendek → tidak crash, tanpa trek. ─────────
{
  const spec = { timeTracks: deriveTimeTracks(makeTrace([{ t: 0 }])) };
  check('seri pendek → tanpa trek', (spec.timeTracks ?? []).length === 0);
}

if (failures > 0) {
  console.error(`[time-tracks] ${failures} failure(s)`);
  process.exit(1);
}
console.log('[time-tracks] all deriveTimeTracks regression guards passed');