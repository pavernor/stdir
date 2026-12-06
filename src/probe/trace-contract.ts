import type { ProbeOutput } from './types.js';

export type ProbeContractCode =
  | 'P1_CORE_METADATA'
  | 'P2_ELEMENT_GRAPH_INTEGRITY'
  | 'P3_SCROLL_STATE_MONOTONICITY'
  | 'P4_SCROLL_DRIVER_COHERENCE'
  | 'P5_SETTLED_REFERENCE_ALIGNMENT'
  | 'P6_MEDIA_URL_HYGIENE'
  | 'P7_UPSTREAM_SEMANTIC_GUARD'
  | 'P8_PAGE_INTEGRITY';

export interface ProbeContractIssue {
  code: ProbeContractCode;
  severity: 'error' | 'warning';
  elementId?: string;
  detail: string;
}

export interface ProbeContractResult {
  /** True iff zero hard structural errors were found (`errors.length === 0`). */
  valid: boolean;
  errors: ProbeContractIssue[];
  warnings: ProbeContractIssue[];
  summary: {
    elements: number;
    screenshots: number;
    settledStops: number;
    scrollable: boolean;
    errorCount: number;
    warningCount: number;
  };
}

const SAFE_URL_RE = /^(?:\/|https?:\/\/|\/\/|data:|blob:|#)/i;

function isBareRelativeUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return !SAFE_URL_RE.test(trimmed);
}

function hasDeepRoutePath(pageUrl: string | undefined): boolean {
  if (!pageUrl) return false;
  try {
    const segs = new URL(pageUrl).pathname.split('/').filter(Boolean);
    return segs.length >= 2;
  } catch {
    return false;
  }
}

/**
 * STAGE117 — Probe-Output Contract Validator (`ProbeOutput` / `trace.json`).
 *
 * Enforces structural & semantic invariants at the Probe → DSL boundary so
 * upstream regressions (dangling DOM links, NaN rects, non-monotonic scroll
 * samples, stuck scroll-owner at `scrollY === 0`, misaligned reference frames,
 * bare relative media URLs on deep routes) are caught immediately at probe
 * time instead of leaking silently downstream.
 */
export function validateProbeTrace(trace: ProbeOutput): ProbeContractResult {
  const errors: ProbeContractIssue[] = [];
  const warnings: ProbeContractIssue[] = [];

  const pushError = (code: ProbeContractCode, detail: string, elementId?: string): void => {
    errors.push({ code, severity: 'error', ...(elementId ? { elementId } : {}), detail });
  };
  const pushWarning = (code: ProbeContractCode, detail: string, elementId?: string): void => {
    warnings.push({ code, severity: 'warning', ...(elementId ? { elementId } : {}), detail });
  };

  const meta = trace.metadata;
  const elements = Array.isArray(trace.elements) ? trace.elements : [];
  const screenshots = Array.isArray(trace.screenshots) ? trace.screenshots : [];
  const settledGeometry = meta?.settledGeometry ?? [];

  // ── P1: Core metadata invariants ─────────────────────────────────────────
  const vw = meta?.viewport?.[0];
  const vh = meta?.viewport?.[1];
  if (typeof vw !== 'number' || !Number.isFinite(vw) || vw <= 0 || typeof vh !== 'number' || !Number.isFinite(vh) || vh <= 0) {
    pushError('P1_CORE_METADATA', `invalid viewport=${JSON.stringify(meta?.viewport)}`);
  }
  const totalH = meta?.totalScrollHeight;
  if (typeof totalH !== 'number' || !Number.isFinite(totalH) || totalH < 0) {
    pushError('P1_CORE_METADATA', `invalid totalScrollHeight=${String(totalH)}`);
  }
  if (typeof meta?.elementCount === 'number' && meta.elementCount !== elements.length) {
    pushError(
      'P1_CORE_METADATA',
      `metadata.elementCount (${meta.elementCount}) !== elements.length (${elements.length})`,
    );
  }
  if (
    meta?.scrollProgressMode !== undefined &&
    meta.scrollProgressMode !== 'maxScroll' &&
    meta.scrollProgressMode !== 'document'
  ) {
    pushError('P1_CORE_METADATA', `unknown scrollProgressMode="${String(meta.scrollProgressMode)}"`);
  }

  const maxScroll = Math.max(0, (Number.isFinite(totalH) ? totalH : 0) - (Number.isFinite(vh) ? vh : 900));
  const scrollable = maxScroll > 20;

  // ── P2: Element graph integrity (unique IDs, finite rects, valid parent pointers)
  const idSet = new Set<string>();
  const parentOf = new Map<string, string | undefined>();
  for (const el of elements) {
    if (!el.id || typeof el.id !== 'string') {
      pushError('P2_ELEMENT_GRAPH_INTEGRITY', 'element missing non-empty string id');
      continue;
    }
    if (idSet.has(el.id)) {
      pushError('P2_ELEMENT_GRAPH_INTEGRITY', `duplicate element id "${el.id}"`, el.id);
    }
    idSet.add(el.id);
    parentOf.set(el.id, el.p);

    const rect = el.rect;
    if (
      !Array.isArray(rect) ||
      rect.length !== 4 ||
      rect.some((n) => typeof n !== 'number' || !Number.isFinite(n)) ||
      rect[2] < 0 ||
      rect[3] < 0
    ) {
      pushError('P2_ELEMENT_GRAPH_INTEGRITY', `invalid rect=${JSON.stringify(rect)}`, el.id);
    }
  }

  // Verify parent pointers resolve and form a DAG (no cycles).
  for (const el of elements) {
    if (!el.id || !el.p) continue;
    if (el.p === el.id) {
      pushError('P2_ELEMENT_GRAPH_INTEGRITY', `self-parent cycle on "${el.id}"`, el.id);
      continue;
    }
    if (!idSet.has(el.p)) {
      pushError('P2_ELEMENT_GRAPH_INTEGRITY', `dangling parent pointer p="${el.p}"`, el.id);
      continue;
    }
    // Cycle detection (bounded walk)
    const seen = new Set<string>([el.id]);
    let cur: string | undefined = el.p;
    while (cur) {
      if (seen.has(cur)) {
        pushError('P2_ELEMENT_GRAPH_INTEGRITY', `parent cycle involving "${el.id}" -> "${cur}"`, el.id);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }

  // ── P3: Scroll state monotonicity & finiteness ───────────────────────────
  for (const el of elements) {
    const states = el.states ?? [];
    let prevS = -1;
    for (let i = 0; i < states.length; i += 1) {
      const st = states[i]!;
      if (typeof st.s !== 'number' || !Number.isFinite(st.s) || st.s < -1e-4 || st.s > 1.001) {
        pushError('P3_SCROLL_STATE_MONOTONICITY', `state[${i}].s=${String(st.s)} out of [0, 1]`, el.id);
        break;
      }
      if (st.s < prevS - 1e-6) {
        pushError(
          'P3_SCROLL_STATE_MONOTONICITY',
          `non-monotonic state[${i}].s=${st.s} < prev=${prevS}`,
          el.id,
        );
        break;
      }
      if (typeof st.y !== 'number' || !Number.isFinite(st.y)) {
        pushError('P3_SCROLL_STATE_MONOTONICITY', `state[${i}].y=${String(st.y)} is non-finite`, el.id);
        break;
      }
      prevS = st.s;
    }
  }

  // ── P4: Scroll driver & scrollSteps coherence ────────────────────────────
  const steps = meta?.scrollSteps ?? [];
  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i]!;
    if (typeof st !== 'number' || !Number.isFinite(st)) {
      pushError('P4_SCROLL_DRIVER_COHERENCE', `scrollSteps[${i}] is non-finite`);
      break;
    }
    if (i > 0 && st < steps[i - 1]! - 1e-6) {
      pushError('P4_SCROLL_DRIVER_COHERENCE', `scrollSteps not monotonic at index ${i} (${st} < ${steps[i - 1]})`);
      break;
    }
  }
  const driver = meta?.scrollDriver;
  if (driver && scrollable && driver.driver === 'container') {
    if (!driver.selector) {
      pushError(
        'P4_SCROLL_DRIVER_COHERENCE',
        'scrollDriver="container" missing container selector',
      );
    }
    if (
      driver.method === 'wheel-verified' &&
      driver.wheelMovedPx.container <= 0 &&
      driver.wheelMovedPx.window > 0
    ) {
      pushError(
        'P4_SCROLL_DRIVER_COHERENCE',
        `scrollDriver="container" contradicts wheel evidence (window=${driver.wheelMovedPx.window}px, container=${driver.wheelMovedPx.container}px)`,
      );
    }
  }

  // ── P5: Settled geometry & reference frame alignment ─────────────────────
  for (let i = 0; i < screenshots.length; i += 1) {
    const sc = screenshots[i]!;
    if (typeof sc.progress !== 'number' || !Number.isFinite(sc.progress) || sc.progress < -1e-4 || sc.progress > 1.001) {
      pushError('P5_SETTLED_REFERENCE_ALIGNMENT', `screenshots[${i}].progress=${String(sc.progress)} invalid`);
    }
    if (!sc.path || typeof sc.path !== 'string') {
      pushError('P5_SETTLED_REFERENCE_ALIGNMENT', `screenshots[${i}].path is empty`);
    }
  }

  const refFrames = meta?.referenceFrames;
  if (Array.isArray(refFrames) && screenshots.length > 0) {
    if (refFrames.length !== screenshots.length) {
      pushError(
        'P5_SETTLED_REFERENCE_ALIGNMENT',
        `referenceFrames.length (${refFrames.length}) !== screenshots.length (${screenshots.length})`,
      );
    } else {
      for (let i = 0; i < refFrames.length; i += 1) {
        const rf = refFrames[i]!;
        const sc = screenshots[i]!;
        if (Math.abs(rf.progress - sc.progress) > 1e-3) {
          pushError(
            'P5_SETTLED_REFERENCE_ALIGNMENT',
            `referenceFrames[${i}].progress (${rf.progress}) !== screenshots[${i}].progress (${sc.progress})`,
          );
        }
      }
    }
  }

  if (settledGeometry.length > 0) {
    const isTransformDriver = driver?.driver === 'transform';
    const isHorizontalDriver = driver?.driver === 'x-window' || driver?.driver === 'x-container';
    for (let i = 0; i < settledGeometry.length; i += 1) {
      const sg = settledGeometry[i]!;
      if (typeof sg.progress !== 'number' || !Number.isFinite(sg.progress) || sg.progress < -1e-4 || sg.progress > 1.001) {
        pushError('P5_SETTLED_REFERENCE_ALIGNMENT', `settledGeometry[${i}].progress=${String(sg.progress)} invalid`);
        continue;
      }
      if (typeof sg.scrollY !== 'number' || !Number.isFinite(sg.scrollY)) {
        pushError('P5_SETTLED_REFERENCE_ALIGNMENT', `settledGeometry[${i}].scrollY=${String(sg.scrollY)} non-finite`);
        continue;
      }
      if (scrollable && !isTransformDriver && !isHorizontalDriver && sg.progress >= 0.25 && sg.scrollY <= 1) {
        pushWarning(
          'P5_SETTLED_REFERENCE_ALIGNMENT',
          `settledGeometry[${i}] at progress=${sg.progress} has scrollY=${sg.scrollY} on scrollable page (maxScroll=${Math.round(maxScroll)}px) — possible scroll-owner stall`,
        );
      }
    }
  }

  // ── P6: Media URL hygiene on deep routes (<base href="/"> regression guard)
  const deepRoute = hasDeepRoutePath(meta?.url);
  for (const el of elements) {
    const checkUrl = (field: 'src' | 'poster', raw: string | undefined): void => {
      if (raw === undefined) return;
      const trimmed = raw.trim();
      if (!trimmed) return;
      if (/^javascript:/i.test(trimmed)) {
        pushWarning('P6_MEDIA_URL_HYGIENE', `unsafe ${field}="${trimmed}"`, el.id);
        return;
      }
      if (deepRoute && isBareRelativeUrl(trimmed)) {
        pushWarning(
          'P6_MEDIA_URL_HYGIENE',
          `bare relative ${field}="${trimmed}" on deep route "${meta?.url}" (check <base href> resolution)`,
          el.id,
        );
      }
    };
    checkUrl('src', el.src);
    checkUrl('poster', el.poster);
  }

  // ── P7: Upstream semantic guard (early visibility for known renderer hazards)
  for (const el of elements) {
    if (el.text?.trim() && el.style?.tfc === 'transparent' && !el.style.tsw && !el.style.bgi) {
      pushWarning(
        'P7_UPSTREAM_SEMANTIC_GUARD',
        'text element carries -webkit-text-fill-color:transparent without text-stroke or background-image (will be guarded by DSL I1)',
        el.id,
      );
    }
  }

  // ── P8: Page integrity (STAGE127) — dokumen yang direkam masih dokumen yang diukur?
  // Error page sisi klien menjawab HTTP 200 dan lolos P1–P7 (terukur: trace 6 elemen
  // "This page couldn't load" = VALID). Probe yang runtuh kini gagal sebelum menulis
  // trace; kontrak ini menjaga produsen lain dan trace lama.
  const integrity = meta?.pageIntegrity;
  if (integrity?.collapsed === true) {
    pushError(
      'P8_PAGE_INTEGRITY',
      `page collapsed during capture${integrity.collapseReason ? `: ${integrity.collapseReason}` : ''} — error page recorded as the reference`,
    );
  }
  if (integrity && integrity.pageErrors.length > 0) {
    pushWarning(
      'P8_PAGE_INTEGRITY',
      `${integrity.pageErrors.length} uncaught page error(s) during capture (page intact); first: ${integrity.pageErrors[0]!.split('\n')[0]!.slice(0, 160)}`,
    );
  }
  for (const frame of refFrames ?? []) {
    if (!frame.documentCollapsed) continue;
    const collapsed = frame.documentCollapsed;
    pushWarning(
      'P8_PAGE_INTEGRITY',
      `reference frame ${frame.progress}: document collapsed after arrival ` +
        `(${collapsed.reason === 'title' ? 'empty document title' : `scroll range ${collapsed.expected ?? '?'} → ${collapsed.actual}`}) — visual stop is vacuous`,
    );
  }
  // Trace tanpa bukti integritas (probe pra-STAGE127): kalibrasi sempat mengukur
  // rentang sehat lalu tinggi akhir runtuh >50% — kemungkinan besar error page
  // (terukur contentarchitecture.dev: windowMax 20414 → 900px). Sinyal tunggal → peringatan.
  if (!integrity && driver && driver.driver === 'window' && driver.windowMax >= (vh ?? 900) * 3) {
    const finalRange = Math.max(0, (Number.isFinite(totalH) ? totalH : 0) - (vh ?? 900));
    if (finalRange <= driver.windowMax * 0.5) {
      pushWarning(
        'P8_PAGE_INTEGRITY',
        `scroll range collapsed since calibration (${Math.round(driver.windowMax)} → ${finalRange}px) — trace may be an error page recorded as the reference`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: {
      elements: elements.length,
      screenshots: screenshots.length,
      settledStops: settledGeometry.length,
      scrollable,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  };
}
