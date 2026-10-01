import path from 'node:path';
import { createHash } from 'node:crypto';
import fs from 'fs-extra';
import { chromium, type Browser, type Page } from 'playwright';
import { installDomPruner } from './dom-pruner.js';
import { installSomOverlay } from './som-overlay.js';
import { installScrollSampler, parseMatrixNumbers, sampleHorizontalPass, sampleScrollStates } from './scroll-sampler.js';
import { captureEnvironment, waitForMeasurementProtocol } from './protocol.js';
import { inverse, isPureTranslation, parseMatrix2D, withOrigin } from './matrix.js';
import type {
  BrowserPrunedElement,
  CompactElement,
  CompactScrollState,
  CompactStyle,
  DenseScrollSample,
  ProbeConfig,
  ProbeOutput,
  ProbeRunResult,
  RenderingParadigm,
  ScrollState,
} from './types.js';

export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
export const DEFAULT_STEPS = [0, 0.25, 0.5, 0.75, 1];
export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EPS_OPACITY = 0.08;
const PIN_SCROLL_DELTA = 40;
const FLOW_DEVIATION_PX = 16;
const MAX_TEXT_LENGTH = 120;
const LM_THRESHOLD_PX = 4;

const TRACE_LEGEND =
  'rect=[x,y,w,h] viewport px at s=0 | style: fs=font-size px, fw=font-weight (omitted when 400), ' +
  'c=color hex, bg=background hex (omitted when transparent), br=border-radius px (omitted when 0), ' +
  'ls=letter-spacing px (omitted when normal/0), tt=text-transform upper|lower|cap (omitted when none) | ' +
  'p=nearest retained parent id (omitted for roots), d=DOM depth (body=0, omitted when 0) | ' +
  'states=extracted scroll keyframes: s=scroll progress, y=viewport Y px, v=1 visible, o=opacity (omitted when 1), ' +
  't=CSS transform matrix (omitted when none), p=1 pinned (fixed/sticky/scroll-locked, omitted when false), ' +
  'lm=[dx,dy] px local-motion residual vs retained parent (motion from wrappers pruned out of the AST; ' +
  'singular-parent fallback is pure translation; omitted when <4px) | ' +
  'keyframes whose only change follows normal document flow are omitted';

const CONSENT_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  '#CybotCookiebotDialogBodyButtonAccept',
  '.cky-btn-accept',
  '#hs-eu-confirmation-button',
  '#axeptio_btn_acceptAll',
  '#accept-cookie-notification',
  '#cookie-accept',
  '.cookie-accept',
  '.js-cookie-consent-accept',
  '[data-testid="cookie-policy-manage-dialog-accept-button"]',
  '[data-testid="uc-accept-all-button"]',
  '[aria-label="Accept cookies"]',
  '[aria-label="Accept all"]',
  '#cookiescript_accept',
  '.cc-btn.cc-allow',
  '#didomi-notice-agree-button',
  '#truste-consent-button',
  '.osano-cm-accept-all',
  '.qc-cmp2-summary-buttons button[mode="primary"]',
];

const STRONG_CONSENT_SOURCE =
  '(accept all|accept cookies|accept and close|allow all|agree to all|agree and close|i agree|i accept|allow cookies|got it|i understand|setuju|terima semua|izinkan semua|mengerti)';

const WEAK_CONSENT_SOURCE = '^(accept|agree|allow|ok|okay|close|dismiss|tutup|setuju|terima)$';

const activeBrowsers = new Set<Browser>();

export async function closeAllBrowsers(): Promise<void> {
  await Promise.allSettled([...activeBrowsers].map((browser) => browser.close()));
  activeBrowsers.clear();
}

export function slugifyUrl(url: string): string {
  const fallback = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'target';
  try {
    const parsed = new URL(url);
    return fallback(`${parsed.hostname}${parsed.pathname}`);
  } catch {
    return fallback(url);
  }
}

export function createConfig(partial: Partial<ProbeConfig> & { url: string }): ProbeConfig {
  const steps =
    partial.steps && partial.steps.length > 0
      ? [...new Set(partial.steps)].filter((step) => step >= 0 && step <= 1).sort((a, b) => a - b)
      : [...DEFAULT_STEPS];
  return {
    url: partial.url,
    outDir: partial.outDir ?? path.join('runs', slugifyUrl(partial.url)),
    viewport: partial.viewport ?? { ...DEFAULT_VIEWPORT },
    steps: steps.length > 0 ? steps : [...DEFAULT_STEPS],
    settleMs: partial.settleMs ?? 300,
    warmupMs: partial.warmupMs ?? 1000,
    mediaTimeoutMs: partial.mediaTimeoutMs ?? 8000,
    timeoutMs: partial.timeoutMs ?? 45000,
    maxElements: partial.maxElements ?? 40,
    denseScan: partial.denseScan ?? true,
    denseStepPx: partial.denseStepPx ?? 675,
    denseSettleMs: partial.denseSettleMs ?? 50,
    minDenseSamples: partial.minDenseSamples ?? 8,
    maxDenseSamples: partial.maxDenseSamples ?? 200, // STAGE74: dinaikkan dari 60 (S3 degenerasi); 200 ≈ halaman 50k px @ 250px
    maxKeyframes: partial.maxKeyframes ?? 3,
    captureScreenshots: partial.captureScreenshots ?? true,
    headless: partial.headless ?? true,
    channel: partial.channel ?? null,
    deviceScaleFactor: partial.deviceScaleFactor ?? 1,
    dismissCookies: partial.dismissCookies ?? true,
    userAgent: partial.userAgent ?? DEFAULT_USER_AGENT,
    locale: partial.locale ?? 'en-US',
    colorScheme: partial.colorScheme ?? 'light',
    reducedMotion: partial.reducedMotion ?? 'no-preference',
    showScrollbars: partial.showScrollbars ?? false,
    hpass: partial.hpass ?? false,
    hStepPx: partial.hStepPx ?? 25,
  };
}

async function dismissConsent(page: Page): Promise<{ label: string; reason: string } | null> {
  const result = await page.evaluate(
    ({ selectors, strongSource, weakSource }) => {
      const strong = new RegExp(strongSource, 'i');
      const weak = new RegExp(weakSource, 'i');
      const labelOf = (el: HTMLElement): string => {
        const input = el as HTMLInputElement;
        const raw = el.innerText || el.getAttribute('aria-label') || input.value || '';
        return String(raw).replace(/\s+/g, ' ').trim();
      };
      const isVisible = (el: HTMLElement): boolean => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        return parseFloat(cs.opacity) > 0.05;
      };
      const click = (el: HTMLElement, reason: string): { label: string; reason: string } => {
        el.click();
        return { label: labelOf(el).slice(0, 60) || el.tagName.toLowerCase(), reason };
      };
      const inConsentSurface = (el: HTMLElement): boolean =>
        Boolean(
          el.closest(
            'dialog, [role="dialog"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i], [class*="gdpr" i], [id*="gdpr" i], [class*="cmp" i], [id*="cmp" i]',
          ),
        );

      for (const selector of selectors) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el && isVisible(el)) return click(el, `selector:${selector}`);
      }

      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button, a, [role="button"], input[type="button"], input[type="submit"]',
        ),
      );

      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label) && inConsentSurface(el)) return click(el, 'strong-in-surface');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label)) return click(el, 'strong');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (weak.test(label) && inConsentSurface(el)) return click(el, 'weak-in-surface');
      }
      return null;
    },
    {
      selectors: CONSENT_SELECTORS,
      strongSource: STRONG_CONSENT_SOURCE,
      weakSource: WEAK_CONSENT_SOURCE,
    },
  );
  if (result) await page.waitForTimeout(600);
  return result;
}

interface CapturedAsset {
  url: string;
  path: string;
  bytes: number;
}

const FONT_URL_RE = /\.(woff2|woff|otf|ttf)(\?.*)?$/i;
const MODEL_URL_RE = /\.(glb|gltf|splat|obj|fbx)(\?.*)?$/i;
const MEDIA_URL_RE = /\.(png|jpe?g|webp|gif|svg|avif|mp4|webm|m4v|ogv)(\?.*)?$/i;
const MAX_ASSET_BYTES = 30 * 1024 * 1024;

function sanitizeAssetName(url: string, existing: Set<string>): string {
  const clean = url.split('?')[0] ?? url;
  const base = clean.split('/').pop() || 'asset.bin';
  let name = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  if (!name || name === '.' || name === '..') name = 'asset.bin';
  if (existing.has(name)) {
    const hash = createHash('sha1').update(url).digest('hex').slice(0, 8);
    name = `${hash}_${name}`;
  }
  existing.add(name);
  return name;
}

function captureNetworkAssets(page: Page, outDir: string): { fonts: CapturedAsset[]; models: CapturedAsset[]; media: CapturedAsset[] } {
  const fonts: CapturedAsset[] = [];
  const models: CapturedAsset[] = [];
  const media: CapturedAsset[] = [];
  const seen = new Set<string>();
  const fontNames = new Set<string>();
  const modelNames = new Set<string>();
  const mediaNames = new Set<string>();

  page.on('response', (response) => {
    const url = response.url();
    // Playwright tahu pasti: resourceType 'font' juga menangkap font dari CDN
    // yang URL-nya tanpa ekstensi (.woff2/.ttf) — regex saja buta.
    const resourceType = (() => {
      try { return response.request().resourceType(); } catch { return ''; }
    })();
    const contentType = response.headers()['content-type'] ?? '';
    const isFont = resourceType === 'font' || FONT_URL_RE.test(url);
    const isModel = MODEL_URL_RE.test(url);
    const isMedia = resourceType === 'image' || resourceType === 'media' || contentType.startsWith('image/') || contentType.startsWith('video/') || MEDIA_URL_RE.test(url);
    if (!isFont && !isModel && !isMedia) return;
    if (seen.has(url)) return;
    seen.add(url);

    void (async () => {
      try {
        if (response.status() !== 200) return;
        const length = Number.parseInt(response.headers()['content-length'] ?? '0', 10);
        if (Number.isFinite(length) && length > MAX_ASSET_BYTES) return;
        const body = await response.body();
        if (!body || body.byteLength === 0 || body.byteLength > MAX_ASSET_BYTES) return;
        const folder = isFont ? 'fonts' : isModel ? 'models' : 'media';
        const name = sanitizeAssetName(url, isFont ? fontNames : isModel ? modelNames : mediaNames);
        const absolute = path.join(outDir, 'assets', folder, name);
        await fs.ensureDir(path.dirname(absolute));
        await fs.writeFile(absolute, body);
        const record: CapturedAsset = {
          url,
          path: path.posix.join('assets', folder, name),
          bytes: body.byteLength,
        };
        if (isFont) fonts.push(record);
        else if (isModel) models.push(record);
        else media.push(record);
      } catch {
        /* an asset capture failure must never fail the probe */
      }
    })();
  });

  return { fonts, models, media };
}

async function detectRenderingParadigm(page: Page): Promise<RenderingParadigm> {
  return page.evaluate(() => {
    const viewportArea = window.innerWidth * window.innerHeight;
    let webglArea = 0;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      let isWebGL = false;
      try {
        isWebGL = Boolean(
          canvas.getContext('webgl2') ||
            canvas.getContext('webgl') ||
            canvas.getContext('experimental-webgl'),
        );
      } catch {
        isWebGL = false;
      }
      if (isWebGL) webglArea += rect.width * rect.height;
    }
    const ratio = viewportArea === 0 ? 0 : Math.min(1, webglArea / viewportArea);
    if (ratio < 0.2) return 'dom';
    if (ratio >= 0.9) return 'webgl-canvas';
    return 'hybrid';
  });
}

async function hideConsentResidue(page: Page): Promise<number> {
  return page.evaluate(() => {
    let hidden = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < window.innerWidth * window.innerHeight * 0.35) continue;
      const z = Number.parseInt(cs.zIndex, 10);
      if (Number.isFinite(z) && z < 50) continue;
      const text = (el.innerText || '').slice(0, 400).toLowerCase();
      if (!/(cookie|consent|privacy|gdpr|persetujuan|kebijakan privasi)/.test(text)) continue;
      el.style.setProperty('display', 'none', 'important');
      hidden += 1;
    }
    return hidden;
  });
}

function isActiveState(state: ScrollState): boolean {
  return state.isVisible || state.opacity < 0.99 || state.transformMatrix !== null || state.isPinned;
}

function computeLocalMotionResidual(
  samples: DenseScrollSample[],
  childId: string,
  parentId: string,
): Map<number, [number, number]> | null {
  const residuals = new Map<number, [number, number]>();
  let baselineIndex = -1;
  let baselineLocal: [number, number] | null = null;

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const child = sample?.states[childId];
    const parent = sample?.states[parentId];
    if (!sample || !child || !parent) continue;

    const delta: [number, number] = [
      child.viewportX - parent.viewportX,
      child.viewportY - parent.viewportY,
    ];
    const parentMatrix = parseMatrix2D(parent.transformMatrix);
    let local: [number, number];

    if (parentMatrix && !isPureTranslation(parentMatrix)) {
      const originX = parent.width / 2;
      const originY = parent.height / 2;
      const originAdjusted = withOrigin(parentMatrix, originX, originY);
      const inverseMatrix = inverse(originAdjusted);
      if (!inverseMatrix) {
        local = delta;
      } else {
        const dx = delta[0] - originX;
        const dy = delta[1] - originY;
        local = [inverseMatrix.a * dx + inverseMatrix.c * dy, inverseMatrix.b * dx + inverseMatrix.d * dy];
      }
    } else {
      local = delta;
    }

    if (baselineIndex === -1) {
      baselineIndex = index;
      baselineLocal = local;
      continue;
    }

    const own = parseMatrix2D(child.transformMatrix);
    const ownBaselineState = samples[baselineIndex]?.states[childId];
    const ownBaseline = parseMatrix2D(ownBaselineState?.transformMatrix ?? null);
    const ownDeltaX = (own?.e ?? 0) - (ownBaseline?.e ?? 0);
    const ownDeltaY = (own?.f ?? 0) - (ownBaseline?.f ?? 0);
    const base = baselineLocal ?? [0, 0];
    residuals.set(index, [
      local[0] - base[0] - ownDeltaX,
      local[1] - base[1] - ownDeltaY,
    ]);
  }
  return residuals.size > 0 ? residuals : null;
}

export function matrixChanged(previous: string | null, current: string | null): boolean {
  if (previous === current) return false;
  if (!previous || !current) return true;
  const numbersPrevious = parseMatrixNumbers(previous);
  const numbersCurrent = parseMatrixNumbers(current);
  if (numbersPrevious.length !== numbersCurrent.length || numbersPrevious.length === 0) return true;
  const count = numbersPrevious.length;
  for (let index = 0; index < count; index += 1) {
    const before = numbersPrevious[index] ?? 0;
    const after = numbersCurrent[index] ?? 0;
    const isTranslation =
      count === 6
        ? index === 4 || index === 5
        : count === 16
          ? index === 12 || index === 13 || index === 14
          : false;
    const tolerance = isTranslation ? 1 : 0.005;
    if (Math.abs(after - before) > tolerance) return true;
  }
  return false;
}

function significance(previous: ScrollState, current: ScrollState, scrollDelta: number): number {
  const flowDeviation = Math.abs(current.viewportY - previous.viewportY + scrollDelta);
  return (
    Math.abs(current.opacity - previous.opacity) * 120 +
    Math.min(240, flowDeviation) +
    (matrixChanged(previous.transformMatrix, current.transformMatrix) ? 70 : 0) +
    (current.isPinned !== previous.isPinned ? 90 : 0) +
    (current.isVisible !== previous.isVisible ? 40 : 0)
  );
}

function decimateKeyframes(
  raw: Array<ScrollState | null>,
  samples: DenseScrollSample[],
  kept: number[],
  maxKeyframes: number,
): number[] {
  if (kept.length <= maxKeyframes) return kept;
  const first = kept[0];
  const last = kept[kept.length - 1];
  if (first === undefined || last === undefined) return kept;
  const middle = kept.slice(1, -1).map((index, position) => {
    const previousIndex = kept[position] ?? first;
    const current = raw[index];
    const previous = raw[previousIndex];
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[previousIndex]?.actualY ?? 0),
    );
    const score = current && previous ? significance(previous, current, scrollDelta) : 0;
    return { index, score };
  });
  middle.sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = new Set<number>([first, last]);
  for (const entry of middle) {
    if (chosen.size >= maxKeyframes) break;
    chosen.add(entry.index);
  }
  return [...chosen].sort((a, b) => a - b);
}

/** Translasi-Y dari matriks transform (px); 0 bila tak ada/ tak terbaca. */
function ownTyOf(matrix: string | null): number {
  if (!matrix) return 0;
  const nums = parseMatrixNumbers(matrix);
  if (nums.length === 6) return nums[5] ?? 0;
  if (nums.length === 16) return nums[13] ?? 0;
  return 0;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const round1 = (v: number): number => Math.round(v * 10) / 10;

export const PIN_ANCHOR_EPS_PX = 2;      // kestabilan jangkar lintas lompatan
export const FLOW_CONTRA_MIN_PX = 8;     // gerak bermakna melawan klaim anchor
export const FLOW_CONTRA_RATIO = 0.5;    // …dan sebanding scroll (≈ ikut dokumen)

export interface AnchorEvidenceSpans {
  /**
   * Interval scroll-px [y0, y1] dengan anchoring TERVERIFIKASI perilaku (frame
   *  jangkar stabil melintasi lompatan scroll ≥ PIN_SCROLL_DELTA, kedua sampel
   *  terlihat), + RENTANG POSISI JANGKAR [anchorMin, anchorMax] (px) atas
   *  sampel-sampel span itu — dihitung terhadap ACUAN BERSAMA (koordinat
   *  viewport), bukan selisih ujung. Kontrak §12: drift neto |akhir − awal|
   *  menyembunyikan gerak pergi–kembali (100→220→100: neto 0, simpangan 120)
   *  dan dua span datar di posisi berbeda; rentang min–maks menangkap keduanya.
   *  KOORDINAT KANONIK = piksel scroll aktual (actualY) — bukan progress
   *  ternormalisasi (bridge referensi memakai y/docHeight, probe memakai
   *  y/maxScroll; keduanya TIDAK sama dan tidak boleh dibandingkan langsung).
   */
  pvc: Array<[number, number, number, number]>;
  /** Interval scroll-px dengan bukti BERTENTANGAN: posisi jangkar bergeser ≥
   *  max(FLOW_CONTRA_MIN_PX, FLOW_CONTRA_RATIO×Δscroll) — konsisten ikut
   *  dokumen. Konsumsi WAJIB memeriksa ini (kontrak temporal §10). */
  pfc: Array<[number, number]>;
  /**
   * Kontrak §13 (audit v2 — penutupan celah dead-zone): span observasi PENUH —
   * SEMUA interval berurutan yang terukur (kedua sampel terlihat) APA PUN
   * besarnya pergeseran, dengan rentang posisi jangkarnya. Pergeseran 2–60px
   * pada lompatan 121px tidak masuk pvc/pfc tetapi TEREKAM di sini. Konsumen
   * menghitung deviasi acuan-bersama dari pvo (seluruh sampel terukur dalam
   * jendela) — coverage pvc = dukungan verifikasi, TIDAK boleh menyembunyikan
   * pergeseran yang sudah terukur.
   */
  pvo: Array<[number, number, number, number]>;
}

function mergeSpans(spans: Array<[number, number]>): Array<[number, number]> {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [sorted[0]!];
  for (const [start, end] of sorted.slice(1)) {
    const last = out[out.length - 1]!;
    if (start <= last[1] + 1e-6) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Gabungkan interval terverifikasi dalam koordinat scroll-px, mempertahankan
 *  RENTANG POSISI JANGKAR (min–maks) per span terhadap acuan bersama.
 *  Kontrak §12: simpangan sepanjang jendela, bukan selisih ujung. */
function mergeVerified(
  spans: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }>,
): Array<[number, number, number, number]> {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.y0 - b.y0);
  const out: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [sorted[0]!];
  for (const span of sorted.slice(1)) {
    const last = out[out.length - 1]!;
    if (span.y0 <= last.y1 + 1e-6) {
      last.y1 = Math.max(last.y1, span.y1);
      last.anchorMin = Math.min(last.anchorMin, span.anchorMin);
      last.anchorMax = Math.max(last.anchorMax, span.anchorMax);
    } else {
      out.push({ ...span });
    }
  }
  return out.map((sp) => [round1(sp.y0), round1(sp.y1), round1(sp.anchorMin), round1(sp.anchorMax)]);
}

/** Bukti anchoring dari seri MENTAH (pra-decimation): verifikasi perilaku
 *  per interval + interval bertentangan. Frame JANGKAR (viewportY −
 *  translasi-sendiri) — konsisten dengan kanal anchor-flow, sehingga
 *  animasi entrance pada elemen fixed tidak memutus verifikasi.
 *  Semua interval dalam PIKSEL SCROLL AKTUAL (kontrak §12 — koordinat
 *  kanonik lintas produsen). */
function anchorEvidenceSpans(id: string, samples: DenseScrollSample[]): AnchorEvidenceSpans {
  const verified: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const contradicted: Array<[number, number]> = [];
  const observed: Array<{ y0: number; y1: number; anchorMin: number; anchorMax: number }> = [];
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);
  for (let index = 1; index < samples.length; index += 1) {
    const current = samples[index]?.states[id];
    const previous = samples[index - 1]?.states[id];
    if (!current || !previous) continue;
    const scrollDelta = Math.abs((samples[index]?.actualY ?? 0) - (samples[index - 1]?.actualY ?? 0));
    if (scrollDelta < PIN_SCROLL_DELTA) continue;
    if (!current.isVisible || !previous.isVisible) continue;
    const y0 = samples[index - 1]!.actualY;
    const y1 = samples[index]!.actualY;
    const a0 = anchorY(previous);
    const a1 = anchorY(current);
    const delta = Math.abs(a1 - a0);
    // pvo (kontrak §13): SEMUA interval terukur — termasuk dead-zone predikat.
    observed.push({ y0, y1, anchorMin: Math.min(a0, a1), anchorMax: Math.max(a0, a1) });
    if (delta <= PIN_ANCHOR_EPS_PX) {
      verified.push({ y0, y1, anchorMin: Math.min(a0, a1), anchorMax: Math.max(a0, a1) });
    } else if (delta >= Math.max(FLOW_CONTRA_MIN_PX, FLOW_CONTRA_RATIO * scrollDelta)) {
      contradicted.push([y0, y1]);
    }
  }
  return { pvc: mergeVerified(verified), pfc: mergeSpans(contradicted), pvo: mergeVerified(observed) };
}

function buildKeyframeStates(
  id: string,
  parentRef: string | null,
  samples: DenseScrollSample[],
  maxKeyframes: number,
): { states: CompactScrollState[]; evidence: AnchorEvidenceSpans } {
  const raw = samples.map((sample) => sample.states[id] ?? null);
  const residuals = parentRef ? computeLocalMotionResidual(samples, id, parentRef) : null;
  const evidence = anchorEvidenceSpans(id, samples);
  const anchorY = (st: ScrollState): number => st.viewportY - ownTyOf(st.transformMatrix);

  for (let index = 1; index < raw.length; index += 1) {
    const current = raw[index];
    const previous = raw[index - 1];
    if (!current || !previous) continue;
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[index - 1]?.actualY ?? 0),
    );
    if (
      current.isVisible &&
      previous.isVisible &&
      scrollDelta >= PIN_SCROLL_DELTA &&
      // FRAME JANGKAR (bukan visual): konsisten dengan kanal — animasi
      // entrance pada fixed tidak memutus verifikasi; fixed-di-dalam-leluhur
      // ber-transform tetap TIDAK terverifikasi (jangkarnya ikut dokumen).
      Math.abs(anchorY(current) - anchorY(previous)) <= PIN_ANCHOR_EPS_PX
    ) {
      current.isPinned = true;
      current.isPinVerified = true; // kontrak A: verifikasi perilaku (interval ada di evidence.pvc)
    }
  }

  const kept: number[] = [];
  let lastIndex = -1;
  for (let index = 0; index < raw.length; index += 1) {
    const state = raw[index];
    if (!state) continue;
    if (lastIndex === -1) {
      if (isActiveState(state)) {
        kept.push(index);
        lastIndex = index;
      }
      continue;
    }
    const previous = raw[lastIndex];
    if (!previous) continue;
    const scrollDelta = Math.abs(
      (samples[index]?.actualY ?? 0) - (samples[lastIndex]?.actualY ?? 0),
    );
    const flowDeviation = Math.abs(state.viewportY - previous.viewportY + scrollDelta);
    const becameActive = isActiveState(state) !== isActiveState(previous);
    const changedWhileActive =
      isActiveState(state) &&
      (Math.abs(state.opacity - previous.opacity) > EPS_OPACITY ||
        matrixChanged(previous.transformMatrix, state.transformMatrix) ||
        state.isPinned !== previous.isPinned ||
        flowDeviation > FLOW_DEVIATION_PX);
    if (becameActive || changedWhileActive) {
      kept.push(index);
      lastIndex = index;
    }
  }

  const selected = decimateKeyframes(raw, samples, kept, Math.max(2, maxKeyframes));
  const states = selected.flatMap((index) => {
    const state = raw[index];
    if (!state) return [];
    const compact: CompactScrollState = {
      s: state.scrollProgress,
      y: state.viewportY,
      v: state.isVisible ? 1 : 0,
    };
    if (state.opacity !== 1) compact.o = state.opacity;
    if (state.transformMatrix) compact.t = state.transformMatrix;
    if (state.clipPath) compact.clip = state.clipPath;
    if (state.isPinned) compact.p = 1;
    if (state.isPinVerified) compact.pv = 1; // kontrak A: bukti perilaku (rentang penuh ada di evidence.pvc)
    const residual = residuals?.get(index);
    if (residual && (Math.abs(residual[0]) > LM_THRESHOLD_PX || Math.abs(residual[1]) > LM_THRESHOLD_PX)) {
      compact.lm = [
        Math.round(residual[0] * 10) / 10,
        Math.round(residual[1] * 10) / 10,
      ];
    }
    return [compact];
  });
  return { states, evidence };
}

function pxToNumber(value: string): number | undefined {
  const match = /^(-?[\d.]+)px$/.exec(value.trim());
  if (!match) return undefined;
  const parsed = Number.parseFloat(match[1] ?? '');
  return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : undefined;
}

function compactColor(value: string): string | undefined {
  if (!value || value === 'transparent' || value === 'rgba(0,0,0,0)') return undefined;
  const match = /^rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)$/.exec(value);
  if (!match) return value === 'none' ? undefined : value;
  const alpha = match[4] === undefined ? 1 : Number.parseFloat(match[4]);
  if (!Number.isFinite(alpha) || alpha === 0) return undefined;
  const hex = `#${[match[1], match[2], match[3]]
    .map((channel) => Number.parseInt(channel ?? '0', 10).toString(16).padStart(2, '0'))
    .join('')}`;
  if (alpha >= 1) return hex;
  return `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

function toCompactElement(
  item: BrowserPrunedElement,
  samples: DenseScrollSample[],
  maxKeyframes: number,
  dominantFontFamily: string,
): CompactElement {
  const style: CompactStyle = {};
  const fontSize = pxToNumber(item.styles.fontSize);
  const fontWeight = Number.parseInt(item.styles.fontWeight, 10);
  const borderRadius = pxToNumber(item.styles.borderRadius);
  const mediaHost = item.semanticRole === 'media' ||
    ['img', 'video', 'picture', 'svg', 'canvas', 'model-viewer', 'mux-player', 'mux-video'].includes(item.tagName.toLowerCase());
  // `color` is inherited on media/SVG hosts and does not prove a painted
  // pixel.  In particular, COLLINS arrow SVGs inherit the page ink while
  // their painted fill is transparent.
  const color = mediaHost ? undefined : compactColor(item.styles.color);
  const background = compactColor(item.styles.bg);
  const family = item.styles.fontFamily;
  if (fontSize !== undefined) style.fs = fontSize;
  if (Number.isFinite(fontWeight) && fontWeight !== 400) style.fw = fontWeight;
  if (color) style.c = color;
  if (background) style.bg = background;
  if (borderRadius !== undefined && borderRadius > 0) style.br = borderRadius;
  if (family && family !== dominantFontFamily && family !== 'sans-serif' && family !== 'serif' && family !== 'monospace') {
    style.ff = family;
  }
  // Fase 4.6: typographic tracking/transform fidelity for glyph-box parity.
  const letterSpacing = pxToNumber(item.styles.letterSpacing);
  if (letterSpacing !== undefined && letterSpacing !== 0) {
    style.ls = Math.round(letterSpacing * 100) / 100;
  }
  const transform = item.styles.textTransform;
  if (transform === 'uppercase') style.tt = 'upper';
  else if (transform === 'lowercase') style.tt = 'lower';
  else if (transform === 'capitalize') style.tt = 'cap';

  const compact: CompactElement = {
    id: item.id,
    tag: item.tagName,
    role: item.semanticRole,
    rect: [item.rect.x, item.rect.y, item.rect.width, item.rect.height],
    states: [],
  };
  // Kontrak A §10 (semantik temporal): bukti anchoring sebagai RENTANG, bukan
  // titik — pvc = interval terverifikasi perilaku (frame jangkar stabil
  // lintas lompatan), pfc = interval bukti bertentangan (ikut dokumen).
  {
    const built = buildKeyframeStates(item.id, item.parentRef, samples, maxKeyframes);
    compact.states = built.states;
    if (built.evidence.pvc.length > 0) compact.pvc = built.evidence.pvc;
    if (built.evidence.pfc.length > 0) compact.pfc = built.evidence.pfc;
    if (built.evidence.pvo.length > 0) compact.pvo = built.evidence.pvo;
  }
  // P1: text-align terukur untuk SETIAP simpul (nilai computed mentah;
  // normalisasi start/end → left/right dilakukan evaluator).
  if (item.styles.textAlign) compact.ta = item.styles.textAlign;
  if (item.text) compact.text = item.text;
  if (Object.keys(style).length > 0) compact.style = style;
  if (item.parentRef) compact.p = item.parentRef;
  if (item.domDepth > 0) compact.d = item.domDepth;
  // Tahap 6.1: mode render kanonik vs legacy diamati dari marker DOM —
  // kandidat kanonik membawa data-media-host/poster/content/fallback.
  if (item.mediaFlags?.host) compact.mh = 1;
  if (item.mediaFlags?.poster) compact.mp = 1;
  if (item.mediaFlags?.content) compact.mc = 1;
  if (item.mediaFlags?.fallback) compact.mf = 1;
  // Tahap 7.4: readiness per-media ikut terekam di arm kandidat.
  if (item.mediaReady?.readyState !== undefined) compact.vr = item.mediaReady.readyState;
  if (item.mediaReady?.networkState !== undefined) compact.vn = item.mediaReady.networkState;
  if (item.mediaReady?.complete !== undefined) compact.ic = item.mediaReady.complete ? 1 : 0;
  return compact;
}

function estimateTokens(output: ProbeOutput): number {
  const payload = `${output.legend}${JSON.stringify(output.elements)}`;
  return Math.round(Buffer.byteLength(payload, 'utf8') / 4);
}

export async function runProbe(config: ProbeConfig): Promise<ProbeRunResult> {
  const screenshotsDirAbs = path.join(config.outDir, 'screenshots');
  await fs.ensureDir(screenshotsDirAbs);

  // Playwright menambahkan --hide-scrollbars secara default pada headless;
  // referensi dengan gutter scrollbar (innerWidth > clientWidth) hanya bisa
  // direproduksi bila flag itu dilepas (P0: lebar layout harus identik).
  const browser = await chromium.launch({
    headless: config.headless,
    channel: config.channel ?? undefined,
    args: config.showScrollbars ? ['--disable-dev-shm-usage'] : ['--hide-scrollbars', '--disable-dev-shm-usage'],
    ...(config.showScrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}),
  });
  activeBrowsers.add(browser);

  try {
    const context = await browser.newContext({
      viewport: config.viewport,
      deviceScaleFactor: config.deviceScaleFactor,
      userAgent: config.userAgent,
      locale: config.locale,
      reducedMotion: config.reducedMotion,
      colorScheme: config.colorScheme,
    });
    context.setDefaultTimeout(15000);
    await context.addInitScript({
      content: 'globalThis.__name = globalThis.__name || ((fn) => fn);',
    });

    const page = await context.newPage();
    const capturedAssets = captureNetworkAssets(page, config.outDir);
    page.on('dialog', (dialog) => {
      void dialog.dismiss().catch(() => undefined);
    });

    await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: config.timeoutMs });
    await page.waitForLoadState('load').catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    // P0: protokol font/media bersama dengan sensor referensi.
    const protocol = await waitForMeasurementProtocol(page, { mediaTimeoutMs: config.mediaTimeoutMs });
    await page.waitForTimeout(config.warmupMs);

    const title = (await page.title()).trim();
    const renderingParadigm = await detectRenderingParadigm(page).catch(() => 'dom' as RenderingParadigm);

    let consentDismissed: string | null = null;
    if (config.dismissCookies) {
      const consent = await dismissConsent(page).catch(() => null);
      if (consent) {
        consentDismissed = consent.label;
        await hideConsentResidue(page).catch(() => 0);
      }
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    const topDeadline = Date.now() + 2000;
    while (Date.now() < topDeadline) {
      const y = await page.evaluate(() => window.scrollY);
      if (Math.abs(y) < 2) break;
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(config.settleMs);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );

    await page.evaluate(installDomPruner);
    await page.evaluate(installSomOverlay);
    await page.evaluate(installScrollSampler);
    const environment = await captureEnvironment(page, protocol);

    const rawDomNodeCount = await page.evaluate(() => document.querySelectorAll('*').length);
    const domHtmlLength = await page.evaluate(() => document.documentElement.outerHTML.length);
    const pruned = await page.evaluate(
      (options) => window.__PROBE__!.prune(options),
      {
        maxElements: config.maxElements,
        minWidth: 0.5,
        minHeight: 0.5,
        maxTextLength: MAX_TEXT_LENGTH,
        viewport: { ...config.viewport },
      },
    );

    await page.evaluate(() => window.__PROBE__!.prepareScroll());

    const { dense, visual, totalScrollHeight } = await sampleScrollStates(page, {
      steps: config.steps,
      settleMs: config.settleMs,
      denseScan: config.denseScan,
      denseStepPx: config.denseStepPx,
      denseSettleMs: config.denseSettleMs,
      minDenseSamples: config.minDenseSamples,
      maxDenseSamples: config.maxDenseSamples,
      captureScreenshots: config.captureScreenshots,
      screenshotsDirAbs,
    });

    // P3: stimulus horizontal — sama dengan scrubH referensi, dijalankan di
    // ujung V-pass (window di bawah) dengan langkah yang sama.
    const hpass = config.hpass
      ? await sampleHorizontalPass(page, { stepPx: config.hStepPx, settleMs: config.denseSettleMs })
      : null;
    const pruneAudit = await page.evaluate(() => window.__PROBE__!.pruneAudit ?? null);

    const fontFamilyCounts = new Map<string, number>();
    for (const item of pruned) {
      const family = item.styles.fontFamily;
      if (family) fontFamilyCounts.set(family, (fontFamilyCounts.get(family) ?? 0) + 1);
    }
    let dominantFontFamily = '';
    let dominantFamilyCount = -1;
    for (const [family, count] of fontFamilyCounts) {
      if (count > dominantFamilyCount) {
        dominantFamilyCount = count;
        dominantFontFamily = family;
      }
    }

    const elements = pruned.map((item) =>
      toCompactElement(item, dense, config.maxKeyframes, dominantFontFamily),
    );
    if (hpass) {
      const scrollerById = new Map(
        hpass.record.scrollers.filter((scroller) => scroller.id).map((scroller) => [scroller.id!, scroller]),
      );
      for (const element of elements) {
        const scroller = scrollerById.get(element.id);
        if (scroller) element.hscroll = { sw: scroller.sw, cw: scroller.cw, sl: 0 };
        const series = hpass.hx[element.id];
        if (series) element.hx = series;
      }
    }

    await page.waitForTimeout(150);
    await fs.ensureDir(path.join(config.outDir, 'assets'));
    await fs.writeJson(
      path.join(config.outDir, 'assets', 'manifest.json'),
      {
        generatedAt: new Date().toISOString(),
        fonts: capturedAssets.fonts,
        models: capturedAssets.models,
        media: capturedAssets.media,
      },
      { spaces: 2 },
    );

    const elementsWithKeyframes = elements.filter((element) => element.states.length > 0).length;

    const output: ProbeOutput = {
      metadata: {
        url: config.url,
        slug: slugifyUrl(config.url),
        title,
        viewport: [config.viewport.width, config.viewport.height],
        totalScrollHeight: Math.round(totalScrollHeight),
        scrollSteps: visual.length > 0 ? visual.map((sample) => sample.progress) : [...config.steps],
        denseScanCount: dense.length,
        keyframeCoverage:
          elements.length === 0 ? 0 : Math.round((elementsWithKeyframes / elements.length) * 100) / 100,
        sampledAt: new Date().toISOString(),
        elementCount: elements.length,
        rawDomNodeCount,
        domTokensEstimate: Math.round(domHtmlLength / 4),
        estimatedTokens: 0,
        renderingParadigm,
        dominantFontFamily,
        capturedAssets: {
          fonts: capturedAssets.fonts.length,
          models: capturedAssets.models.length,
          media: capturedAssets.media.length,
        },
        consentDismissed,
        userAgent: config.userAgent,
        environment,
        observability: {
          textAlign: 'explicit',
          ...(pruneAudit ? { dataNodes: pruneAudit } : {}),
          ...(hpass ? { hpass: hpass.record } : {}),
        },
      },
      legend: TRACE_LEGEND,
      elements,
      screenshots: visual.map((sample) => ({
        progress: sample.progress,
        path: sample.screenshot,
      })),
    };
    output.metadata.estimatedTokens = estimateTokens(output);

    const tracePath = path.join(config.outDir, 'trace.json');
    await fs.writeJson(tracePath, output, { spaces: 2 });

    return { ...output, outDir: config.outDir, tracePath, denseSamples: dense };
  } finally {
    activeBrowsers.delete(browser);
    await browser.close().catch(() => undefined);
  }
}
