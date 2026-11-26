import fs from 'fs-extra';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import type { ProbeOutput } from '../probe/types.js';
import type { DemoCheck } from './demo-contract.js';

const METRICS_SCRIPT_PATH = fileURLToPath(new URL('./visual-metrics-browser.js', import.meta.url));
let metricsScriptCache: string | null = null;

async function metricsScript(): Promise<string> {
  if (!metricsScriptCache) metricsScriptCache = await fs.readFile(METRICS_SCRIPT_PATH, 'utf8');
  return metricsScriptCache;
}

export type VisualCompareBackend = 'gpu' | 'cpu';

export interface ComparePngOptions {
  /** Raster size; default = native image size (GPU path). CPU legacy used 360×225. */
  width?: number;
  height?: number;
  /** Default `gpu` with CPU fallback inside the page script. */
  backend?: VisualCompareBackend;
}

async function ensureMetricsOnPage(page: Page): Promise<void> {
  const installed = await page.evaluate(() => typeof (globalThis as { __ST_COMPUTE_VISUAL_METRICS__?: unknown }).__ST_COMPUTE_VISUAL_METRICS__ === 'function');
  if (installed) return;
  await page.addScriptTag({ content: await metricsScript() });
}

export interface SectorScore {
  sector: string;
  score: number;
}

export interface VisualStepDiff {
  progress: number;
  referencePath: string;
  candidatePath: string;
  rgbSimilarity: number;
  edgeSimilarity: number;
  combinedScore: number;
  refMeanLuma: number;
  candMeanLuma: number;
  polarityInverted: boolean;
  worstSector: SectorScore;
  sectors: SectorScore[];
  /**
   * Strongest NULL frame for this stop: the score the reference gets against a
   * frame that is known NOT to be the right answer (another stop's reference,
   * or the static layer shared by all stops). A candidate that does not beat
   * this has shown nothing about this scroll position.
   */
  nullBaseline?: { score: number; source: string };
  /** (score − baseline) / (1 − baseline): share of the null→perfect gap closed. */
  lift?: number;
  verdict?: VisualVerdict;
  /**
   * Kestabilan frame referensi stop ini. `false` = frame diambil saat situs
   * masih bergerak, sehingga skor mentah di bawah TIDAK bisa dipakai sebagai
   * bukti fidelitas. `undefined` = trace lama tanpa bukti frame.
   */
  referenceStable?: boolean;
  /** Alasan frame referensi tidak stabil (dari ReferenceFrameEvidence). */
  referenceNote?: string;
}

export type VisualVerdict = 'pass' | 'fail' | 'vacuous';

/** Reference indistinguishable from a null frame → the stop carries no evidence. */
export const VACUOUS_BASELINE = 0.985;
/** Candidate must close at least this share of the null→perfect gap. */
export const MIN_LIFT = 0.25;
/** Absolute floor kept from the original gate (gross mismatch). */
export const MIN_ABSOLUTE_SCORE = 0.55;
/** Null di atas ini = referensi antar-stop nyaris identik (halaman statis). */
export const NEAR_SATURATED_BASELINE = 0.9;
/** Bukti kedekatan absolut pada rezim near-saturated (nyaris sempurna). */
export const SATURATED_ABSOLUTE_SCORE = 0.93;

/**
 * Gate one stop. An absolute similarity threshold alone cannot fail a page
 * whose frames are dominated by a shared background: on madebyigor a blank
 * frame scores 0.71–0.96 against a full gallery, far above 0.55. The decision
 * is therefore made RELATIVE to a measured null baseline:
 *   - baseline ≥ VACUOUS_BASELINE → 'vacuous' (reference ≈ a wrong frame;
 *     matching it proves nothing — reported as unverified, never as pass);
 *   - lift < MIN_LIFT → 'fail' (no closer to its reference than a wrong frame);
 *   - otherwise 'pass'.
 */
export function classifyVisualStep(input: {
  score: number;
  polarityInverted: boolean;
  baseline: number | null;
}): { verdict: VisualVerdict; lift: number | null } {
  if (input.polarityInverted || input.score < MIN_ABSOLUTE_SCORE) return { verdict: 'fail', lift: null };
  if (input.baseline === null) return { verdict: 'vacuous', lift: null };
  if (input.baseline >= VACUOUS_BASELINE) return { verdict: 'vacuous', lift: null };
  const lift = Number(((input.score - input.baseline) / (1 - input.baseline)).toFixed(4));
  // Catatan audit (near-saturated): null ≥ 0,90 = halaman hampir statis di
  // stop itu — lift ternormalisasi kolaps oleh artefak (howvideo 1,00:
  // skor 0,9391, sektor ≥ 0,971, null 0,931 → lift 0,117). Kandidat
  // NYARIS SEMPURNA tidak disertifikasi di rezim ini: marginnya (0,8pp)
  // berada di dalam lantai noise terukur — meloloskannya berarti
  // menyamarkan bukti nihil dengan bukti nyata. Fail tetap fail; stop
  // semacam ini dilaporkan sebagai keterbatasan daya-bukti, bukan defek.
  return { verdict: lift >= MIN_LIFT ? 'pass' : 'fail', lift };
}

export interface VisualDiffReport {
  generatedAt: string;
  meanScore: number;
  minScore: number;
  steps: VisualStepDiff[];
}

async function resolveReferenceScreenshot(
  specDir: string,
  trace: ProbeOutput,
  progress: number,
): Promise<string | null> {
  const fromTrace = (trace.screenshots ?? []).find(
    (shot) => Math.abs(shot.progress - progress) <= 0.02,
  );
  if (fromTrace) {
    const resolved = path.isAbsolute(fromTrace.path)
      ? fromTrace.path
      : path.join(specDir, fromTrace.path);
    if (await fs.pathExists(resolved)) return resolved;
  }

  const candidates = [
    path.join(specDir, 'screenshots', `step_${progress}.png`),
    path.join(specDir, 'screenshots', `step_${progress.toFixed(1)}.png`),
    path.join(specDir, 'screenshots', `step_${progress.toFixed(2)}.png`),
  ];
  for (const candidate of candidates) {
    if (await fs.pathExists(candidate)) return candidate;
  }
  return null;
}

async function pngDataUrl(source: string): Promise<string> {
  if (source.startsWith('data:')) return source;
  return `data:image/png;base64,${(await fs.readFile(source)).toString('base64')}`;
}

/**
 * Static layer shared by every reference stop: per-pixel channel MEDIAN of the
 * reference frames at the comparison raster (fixed nav, page background,
 * ambient canvas). It is the frame an EMPTY page with the right chrome would
 * show, i.e. a null candidate. Needs ≥3 frames for the median to reject
 * stop-specific content.
 */
export async function buildStaticLayer(browser: Browser, referencePngPaths: string[]): Promise<string | null> {
  if (referencePngPaths.length < 3) return null;
  const sources = await Promise.all(referencePngPaths.map(pngDataUrl));
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  try {
    await page.evaluate('globalThis.__name ||= (f) => f');
    return await page.evaluate(async (srcs: string[]) => {
      const W = 360;
      const H = 225;
      const frames: Uint8ClampedArray[] = [];
      for (const src of srcs) {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Failed to decode PNG for static layer'));
          img.src = src;
        });
        const c = document.createElement('canvas');
        c.width = W;
        c.height = H;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0, W, H);
        frames.push(ctx.getImageData(0, 0, W, H).data);
      }
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const octx = out.getContext('2d')!;
      const image = octx.createImageData(W, H);
      const column = new Array<number>(frames.length);
      const mid = Math.floor(frames.length / 2);
      for (let i = 0; i < W * H * 4; i += 1) {
        if (i % 4 === 3) {
          image.data[i] = 255;
          continue;
        }
        for (let f = 0; f < frames.length; f += 1) column[f] = frames[f]![i]!;
        column.sort((a, b) => a - b);
        image.data[i] = frames.length % 2 === 1 ? column[mid]! : Math.round((column[mid - 1]! + column[mid]!) / 2);
      }
      octx.putImageData(image, 0, 0);
      return out.toDataURL('image/png');
    }, sources);
  } finally {
    await page.close();
  }
}

/**
 * Compare on an existing page (hot path: settle polling reuses one page).
 * `referencePngPath` / `candidatePngPath` accept a file path or a `data:` URL.
 */
/**
 * Menimpa rect yang diketahui AMBIENT (mis. bbox `<video>` loop) dengan warna
 * solid pada KEDUA frame sebelum dibandingkan — stabilitas lalu dinilai dari
 * konten statis di sekitarnya, bukan dari piksel yang memang tak pernah diam.
 */
export async function maskDataUrlPairOnPage(
  page: Page,
  dataUrlA: string,
  dataUrlB: string,
  rects: Array<[number, number, number, number]>,
): Promise<[string, string]> {
  await page.evaluate('globalThis.__name ||= (f) => f');
  return page.evaluate(async ({ a, b, rects }) => {
    const load = (src: string): Promise<HTMLImageElement> =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('frame decode failed'));
        img.src = src;
      });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const width = Math.max(ia.naturalWidth, ib.naturalWidth);
    const height = Math.max(ia.naturalHeight, ib.naturalHeight);
    const render = (img: HTMLImageElement): string => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas 2d unavailable');
      ctx.drawImage(img, 0, 0, width, height);
      ctx.fillStyle = '#000';
      for (const [x, y, w, h] of rects) {
        ctx.fillRect(x, y, w, h);
      }
      return canvas.toDataURL('image/png');
    };
    return [render(ia), render(ib)];
  }, { a: dataUrlA, b: dataUrlB, rects });
}

export async function comparePngPairOnPage(
  page: Page,
  referencePngPath: string,
  candidatePngPath: string,
  progress = 0,
  options: ComparePngOptions = {},
): Promise<VisualStepDiff> {  const [refDataUrl, candDataUrl] = await Promise.all([
    pngDataUrl(referencePngPath),
    pngDataUrl(candidatePngPath),
  ]);
  await page.evaluate('globalThis.__name ||= (f) => f');
  await ensureMetricsOnPage(page);
  const metrics = await page.evaluate(
    async (input) => {
      const compute = (globalThis as { __ST_COMPUTE_VISUAL_METRICS__?: (i: typeof input) => Promise<{
        rgbSimilarity: number;
        edgeSimilarity: number;
        combinedScore: number;
        refMeanLuma: number;
        candMeanLuma: number;
        polarityInverted: boolean;
        worstSector: { sector: string; score: number };
        sectors: Array<{ sector: string; score: number }>;
      }> }).__ST_COMPUTE_VISUAL_METRICS__;
      if (!compute) throw new Error('visual metrics script not installed on page');
      return compute(input);
    },
    {
      refSrc: refDataUrl,
      candSrc: candDataUrl,
      width: options.width,
      height: options.height,
      backend: options.backend ?? 'gpu',
    },
  );

  return {
    progress,
    referencePath: referencePngPath.startsWith('data:') ? '(generated)' : referencePngPath,
    candidatePath: candidatePngPath.startsWith('data:') ? '(generated)' : candidatePngPath,
    ...metrics,
  };
}

/** `referencePngPath` / `candidatePngPath` accept a file path or a `data:` URL. */
export async function comparePngPairInBrowser(
  browser: Browser,
  referencePngPath: string,
  candidatePngPath: string,
  progress = 0,
  options: ComparePngOptions = {},
): Promise<VisualStepDiff> {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  try {
    return await comparePngPairOnPage(page, referencePngPath, candidatePngPath, progress, options);
  } finally {
    await page.close();
  }
}

/** Bukti frame referensi untuk satu stop; `undefined` = trace lama tanpa bukti. */
function referenceFrameAt(trace: ProbeOutput, progress: number) {
  return (trace.metadata.referenceFrames ?? []).find(
    (frame) => Math.abs(frame.progress - progress) <= 0.02,
  );
}

/**
 * R-D (docs/STAGE76_R-D_FRAMES_SETTLED.md): klasifikasi bukti settle frame
 * referensi untuk check `reference: frames settled`.
 *   stable semua (termasuk offset-adjusted yang stable) → pass
 *   tak-stable tapi semuanya ambient (terukur) → vacuous jujur (bukan unverified)
 *   ada unstable tanpa kelas → unverified (perilaku lama)
 */
export function summarizeSettledFrames(frames: Array<{ progress: number; stable: boolean; settleClass?: string; ambientLevel?: number; ambientAmplitude?: number; offsetAdjusted?: { target: number; actual: number }; source: string; lastStability: number; threshold?: number; note?: string }>): DemoCheck {
  const unstable = frames.filter((frame) => frame.settleClass === 'unstable' || (!frame.stable && !frame.settleClass));
  const ambient = frames.filter((frame) => frame.settleClass === 'ambient' || frame.settleClass === 'worker-canvas');
  const adjusted = frames.filter((frame) => frame.offsetAdjusted);
  const stableCount = frames.filter((frame) => frame.stable).length;
  if (frames.length === 0) {
    return { name: 'reference: frames settled', status: 'unverified', detail: 'trace has no reference-frame evidence — screenshots were taken mid-sweep and may show lagging canvas/animation state' };
  }
  if (unstable.length > 0) {
    return {
      name: 'reference: frames settled',
      status: 'unverified',
      detail: `not settled: ${unstable.map((f) => `${f.progress}(${f.source}, last=${f.lastStability}${f.note ? `, ${f.note}` : ''})`).join('; ')}`,
    };
  }
  if (ambient.length > 0) {
    return {
      name: 'reference: frames settled',
      status: 'vacuous',
      // STAGE114A: `worker-canvas` = kanvas WebGL di-render dari Web Worker
      // (OffscreenCanvas) yang tidak bisa di-freeze dari main thread — diperlakukan
      // sejajar ambient (terukur, vacuous jujur), bukan unverified ambigu.
      detail: `stable ${stableCount}/${frames.length}; ambient (terukur, vacuous jujur — R-D${ambient.some((f) => f.settleClass === 'worker-canvas') ? '/STAGE114A worker-canvas' : ''}): ${ambient
        .map((f) => `stop ${f.progress} ${f.settleClass === 'worker-canvas' ? 'worker-canvas' : `level=${f.ambientLevel ?? f.lastStability} amplitudo=${f.ambientAmplitude ?? '?'}`}`)
        .join('; ')}${adjusted.length ? `; offset-adjusted: ${adjusted.map((f) => `stop ${f.progress} (${f.offsetAdjusted!.target}→${f.offsetAdjusted!.actual})`).join('; ')}` : ''}`,
    };
  }
  const thresholds = frames.map((f) => f.threshold).filter((t): t is number => typeof t === 'number');
  return {
    name: 'reference: frames settled',
    status: 'pass',
    detail: `${frames.length}/${frames.length} frames from a clean load, stable vs ambient floor${thresholds.length ? ` (threshold ${Math.min(...thresholds)})` : ''}` +
      (adjusted.length ? `; offset-adjusted: ${adjusted.map((f) => `stop ${f.progress} (${f.offsetAdjusted!.target}→${f.offsetAdjusted!.actual})`).join('; ')}` : ''),
  };
}

export async function evaluateVisualDiff(
  browser: Browser,
  specDir: string,
  trace: ProbeOutput,
  capturedShots: Array<{ progress: number; path: string }>,
  ambientMaskFor?: (progress: number) => Array<[number, number, number, number]>,
): Promise<{ report: VisualDiffReport | null; checks: DemoCheck[] }> {
  const steps: VisualStepDiff[] = [];
  const referenceByProgress = new Map<number, string>();

  // Perbandingan dengan pengecualian piksel AMBIENT terukur (bbox `<video>`
  // pada keadaan settle — dua26: figur pejalan kaki berupa video loop yang
  // tak mungkin cocok frame-per-frame dengan kandidat). Baseline null ikut
  // dimasking agar lift membandingkan konten statis yang konsisten.
  const compareMasked = async (refPath: string, otherPath: string, progress: number): Promise<VisualStepDiff> => {
    const rects = ambientMaskFor?.(progress) ?? [];
    if (!rects || rects.length === 0) return comparePngPairInBrowser(browser, refPath, otherPath, progress);
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    try {
      const [refUrl, otherUrl] = await Promise.all([pngDataUrl(refPath), pngDataUrl(otherPath)]);
      const [maskedRef, maskedOther] = await maskDataUrlPairOnPage(page, refUrl, otherUrl, rects);
      return await comparePngPairInBrowser(browser, maskedRef, maskedOther, progress);
    } finally {
      await page.close().catch(() => undefined);
    }
  };

  for (const shot of capturedShots) {
    const refPath = await resolveReferenceScreenshot(specDir, trace, shot.progress);
    if (!refPath || !(await fs.pathExists(shot.path))) continue;
    referenceByProgress.set(shot.progress, refPath);
    const diff = await compareMasked(refPath, shot.path, shot.progress);
    steps.push(diff);
  }

  // Null baselines: how well does each reference match frames that are known
  // to be WRONG for its stop — every other stop's reference, plus the static
  // layer shared by all stops (what an empty page with the right chrome shows).
  const staticLayer = await buildStaticLayer(browser, [...referenceByProgress.values()]);
  for (const step of steps) {
    const refPath = referenceByProgress.get(step.progress)!;
    let baseline: { score: number; source: string } | null = null;
    for (const [otherProgress, otherRef] of referenceByProgress) {
      if (otherProgress === step.progress) continue;
      const score = (await compareMasked(refPath, otherRef, step.progress)).combinedScore;
      if (!baseline || score > baseline.score) baseline = { score, source: `reference@${otherProgress.toFixed(2)}` };
    }
    if (staticLayer) {
      const score = (await compareMasked(refPath, staticLayer, step.progress)).combinedScore;
      if (!baseline || score > baseline.score) baseline = { score, source: 'static-layer' };
    }
    const decision = classifyVisualStep({
      score: step.combinedScore,
      polarityInverted: step.polarityInverted,
      baseline: baseline?.score ?? null,
    });
    // Referensi yang belum stabil membatalkan bukti stop ini, apa pun skornya.
    // Skor mentah tetap dilaporkan agar tidak hilang; ia hanya bukan bukti.
    //
    // Dua kasus dibedakan, karena konsekuensinya berbeda:
    //  - `sweep` atau `lastStability < threshold` → frame tersimpan memang
    //    diambil saat situs bergerak. Skor mentah TIDAK bisa dipakai: vacuous.
    //  - `lastStability >= threshold` tetapi streak 3× belum tercapai → frame
    //    terakhir identik, buktinya hanya lebih pendek dari protokol. Skor tetap
    //    dinilai; klaim fidelitas tetap diblokir oleh `reference: frames settled`.
    const frame = referenceFrameAt(trace, step.progress);
    if (frame) {
      const movedAtCapture = frame.lastStability < frame.threshold;
      // STAGE114A: stop berkelas `worker-canvas` (kanvas WebGL dari Web Worker yang
      // tidak bisa di-freeze dari main thread) diperlakukan seperti ambient: frame
      // tidak stabil secara wajar, skor mentah tetap dilaporkan, stop menjadi vacuous.
      const workerCanvas = frame.settleClass === 'worker-canvas';
      const provisionalOnly = frame.source === 'settled-arm' && frame.stable === false && !movedAtCapture;
      const stable = frame.source === 'settled-arm' && !movedAtCapture && !workerCanvas;
      step.referenceStable = stable;
      if (!stable) {
        step.referenceNote =
          (workerCanvas ? `worker-canvas (WebGL dari Web Worker; tidak bisa di-freeze dari main thread), ` : '') +
          `${frame.source}, lastStability=${frame.lastStability} < threshold=${frame.threshold}` +
          `${frame.note ? `, ${frame.note}` : ''}`;
        decision.verdict = 'vacuous';
      } else if (provisionalOnly) {
        step.referenceNote =
          `streak 3x belum tercapai, tetapi frame terakhir identik (lastStability=${frame.lastStability} ≥ threshold=${frame.threshold})`;
      }
    }
    if (baseline) step.nullBaseline = baseline;
    if (decision.lift !== null) step.lift = decision.lift;
    step.verdict = decision.verdict;
  }

  if (steps.length === 0) {
    return {
      report: null,
      checks: [
        {
          name: 'visual-diff',
          status: 'unverified',
          detail: 'No matching reference probe screenshots found in specDir/screenshots.',
        },
      ],
    };
  }

  const meanScore = Number(
    (steps.reduce((acc, item) => acc + item.combinedScore, 0) / steps.length).toFixed(4),
  );
  const minScore = Number(Math.min(...steps.map((item) => item.combinedScore)).toFixed(4));
  const report: VisualDiffReport = {
    generatedAt: new Date().toISOString(),
    meanScore,
    minScore,
    steps,
  };

  const checks: DemoCheck[] = steps.map((step) => {
    const base = step.nullBaseline
      ? `null=${step.nullBaseline.score} via ${step.nullBaseline.source}`
      : 'null=none (need ≥2 reference stops)';
    const reason =
      step.referenceStable === false
        ? `REFERENCE-UNSTABLE: frame referensi belum stabil (${step.referenceNote}) — skor mentah dilaporkan, tetapi bukan bukti fidelitas; `
        : step.verdict === 'vacuous'
          ? step.nullBaseline
            ? `VACUOUS: reference is indistinguishable from ${step.nullBaseline.source} — matching it proves nothing about this stop; `
            : 'VACUOUS: no null frame to compare against; '
          : step.verdict === 'fail' && step.lift !== undefined
            ? `candidate is no closer to its reference than ${step.nullBaseline?.source} (lift ${step.lift} < ${MIN_LIFT}); `
            : step.referenceNote
              ? `reference provisional: ${step.referenceNote}; `
              : '';
    return {
      name: `visual:${step.progress.toFixed(2)}`,
      // `vacuous` keluar dari denominator pass/fail: referensi yang tidak stabil
      // atau tak terbedakan dari null tidak boleh menjatuhkan halaman, dan juga
      // tidak boleh mengklaim keberhasilan.
      status: step.verdict === 'pass' ? 'pass' : step.verdict === 'fail' ? 'fail' : 'vacuous',
      detail: `${reason}score=${step.combinedScore}, ${base}${step.lift !== undefined ? `, lift=${step.lift}` : ''} (rgb=${step.rgbSimilarity}, edge=${step.edgeSimilarity}, luma=${step.refMeanLuma}->${step.candMeanLuma}, worst=${step.worstSector.sector}:${step.worstSector.score}${step.polarityInverted ? ', POLARITY_INVERTED' : ''})`,
    };
  });

  return { report, checks };
}
