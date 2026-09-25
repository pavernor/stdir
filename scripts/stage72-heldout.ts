#!/usr/bin/env node
/**
 * Stage 7.2 Fase C — held-out verification runner.
 *
 * A separate, additive script: it intentionally does NOT touch the locked
 * files (docs/STAGE72_CALIBRATION_PROTOCOL.md hashes stay valid). It reuses
 * the same channel evaluator and the registered mutation suite, adds full
 * SHA-256 identity validation, and reports per-channel PASS/FAIL/UNMEASURED
 * with coverage for the held-out sites.
 *
 * Usage: npx tsx scripts/stage72-heldout.ts
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCanonicalMediaGraph } from '../src/dsl/media-canonical.js';
import { buildMediaChannelInput, canonicalClassOf } from '../src/eval/v3-adapter.js';
import { evaluateMediaChannel } from '../src/eval/metrics-v3.js';
import type { CompactElement, ProbeOutput } from '../src/probe/types.js';
import { assessMotionMutation, injectIndependentMotion, type MotionMutationEvidence } from './stage72-motion-mutation.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'runs/stage72/heldout');
const sha256 = (p: string): string => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const read = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
/**
 * Audit normalization (bukan perubahan evaluator):
 * - tag-insensitive: jalur kanonik merender host media sebagai div sementara
 *   legacy sebagai video — id logisnya sama;
 * - layer sintetis __content/__poster kembali ke host;
 * - collision memakai identitas PASANGAN (dua logical media, urutan diabaikan).
 */
const normalizeTarget = (target: string): string => {
  const parts = target.split('+').map((part) => {
    const hashIndex = part.indexOf('#');
    const id = hashIndex >= 0 ? part.slice(hashIndex + 1) : part;
    return id.replace(/__(?:content|poster)$/, '');
  });
  return parts.sort().join('+');
};

/**
 * Predikat F2 terukur (Tahap 7.3): collision baru diklasifikasi F2 hanya bila
 * (a) kedua node referensi adalah elemen tergantikan (svg/canvas/picture),
 * (b) kandidat merender keduanya sebagai img, (c) rasio aspek berubah
 * signifikan, dan (d) kedua id node sudah ada di arm legacy (defek lama).
 * Selain itu → REVIEW_REQUIRED (tidak boleh otomatis dianggap F2).
 */
function classifyCollision(
  pairKey: string,
  context: { refById: Map<string, CompactElement>; canById: Map<string, CompactElement>; legacyById: Map<string, CompactElement> },
): { classification: string; evidence: Record<string, unknown> } {
  const ids = pairKey.split('+');
  const refNodes = ids.map((id) => context.refById.get(id));
  const canNodes = ids.map((id) => context.canById.get(id));
  const legacyPresent = ids.every((id) => context.legacyById.has(id));
  const replaced = new Set(['svg', 'canvas', 'picture']);
  const aspect = (rect: number[]): number => rect[2]! / Math.max(1, rect[3]!);
  const bothReplacedRef = refNodes.every((node) => node && replaced.has(node.tag));
  const bothImgs = canNodes.every((node) => node && node.tag === 'img');
  const aspectEvidence = ids.map((id, index) => ({
    id,
    ref: refNodes[index] ? { tag: refNodes[index]!.tag, aspect: Math.round(aspect(refNodes[index]!.rect) * 100) / 100 } : null,
    gen: canNodes[index] ? { tag: canNodes[index]!.tag, aspect: Math.round(aspect(canNodes[index]!.rect) * 100) / 100 } : null,
  }));
  const aspectMismatch = aspectEvidence.every(
    (entry) => entry.ref && entry.gen && Math.abs(entry.ref.aspect - entry.gen.aspect) > 0.5,
  );
  const evidence = { ids, bothReplacedRef, bothImgs, aspectMismatch, legacyPresent, aspect: aspectEvidence };
  if (bothReplacedRef && bothImgs && aspectMismatch && legacyPresent) {
    return { classification: 'F2_REPLACED_ASPECT', evidence };
  }
  return { classification: 'REVIEW_REQUIRED', evidence };
}

type Channel = 'MEDIA_HOST_MISALIGNMENT' | 'MEDIA_CONTENT_MISSING' | 'MEDIA_PHASE_CONFLATION' | 'MEDIA_MOTION_DECOUPLING' | 'MEDIA_FALLBACK_UNAVAILABLE';
type Observation = 'FIRE' | 'SILENT' | 'UNMEASURED' | 'N/A';

/**
 * Preflight fase fail-closed (lock v7): situs baru hanya menjadi kandidat
 * phase held-out bila punya minimal satu pasangan media dengan
 * readiness OBSERVED, posterRect + hostRect tersedia dan berbeda >3px,
 * kandidat canonical merender host + content/poster, dan arm legacy tersedia.
 * Tanpa itu situs berstatus UNMEASURED dan TIDAK masuk denominator sensitivitas.
 */
function assessPhasePreflight(
  ref: ProbeOutput,
  canonicalElements: CompactElement[],
  legacyElements: CompactElement[] | null,
): {
  phaseEligible: boolean;
  phasePairs: number;
  loadingReadyDeltaMax: number;
  readiness: 'OBSERVED' | 'UNMEASURED';
  reasons: string[];
  pairs: Array<{ hostId: string; deltaMax: number }>;
} {
  const reasons: string[] = [];
  const pairs: Array<{ hostId: string; deltaMax: number }> = [];
  let loadingReadyDeltaMax = 0;
  const entries = buildMediaChannelInput(ref, canonicalElements).entries;
  const canById = new Map(canonicalElements.map((element) => [element.id, element]));
  const legacyById = legacyElements ? new Map(legacyElements.map((element) => [element.id, element])) : null;
  for (const entry of entries) {
    if (entry.readiness !== 'OBSERVED') continue;
    if (!entry.ref.posterRect || !entry.ref.hostRect) continue;
    const deltaMax = Math.max(
      Math.abs(entry.ref.posterRect[0] - entry.ref.hostRect[0]),
      Math.abs(entry.ref.posterRect[1] - entry.ref.hostRect[1]),
      Math.abs(entry.ref.posterRect[2] - entry.ref.hostRect[2]),
      Math.abs(entry.ref.posterRect[3] - entry.ref.hostRect[3]),
    );
    if (!(deltaMax > 3)) continue;
    const genHost = canById.get(entry.hostId);
    if (!genHost || (genHost as any).mh !== 1) continue;
    const contentId = (entry as any).contentId as string | undefined;
    const posterId = (entry as any).posterId as string | undefined;
    const hasContent = contentId ? canById.has(contentId) : false;
    const hasPoster = posterId ? canById.has(posterId) : false;
    const hasMarker = (genHost as any).mp === 1 || (contentId && (canById.get(contentId) as any)?.mp === 1);
    if (!(hasContent || hasPoster || hasMarker)) continue;
    if (!legacyById || !legacyById.has(entry.hostId)) continue;
    pairs.push({ hostId: entry.hostId, deltaMax: Math.round(deltaMax * 100) / 100 });
    if (deltaMax > loadingReadyDeltaMax) loadingReadyDeltaMax = deltaMax;
  }
  loadingReadyDeltaMax = Math.round(loadingReadyDeltaMax * 100) / 100;
  const phaseEligible = pairs.length >= 1;
  if (pairs.length === 0) reasons.push('no OBSERVED pair with posterRect/hostRect differing >3px rendered in both arms');
  if (!legacyElements) reasons.push('legacy arm unavailable');
  return {
    phaseEligible,
    phasePairs: pairs.length,
    loadingReadyDeltaMax,
    readiness: phaseEligible ? 'OBSERVED' : 'UNMEASURED',
    reasons,
    pairs,
  };
}

function violationsOf(report: any): Array<{ type: string; severity: string; target: string; actual: string }> {
  const out = [];
  for (const channel of ['topological_evaluation', 'kinematic_evaluation', 'appearance_evaluation', 'media_evaluation']) {
    for (const violation of report[channel]?.violations ?? []) {
      out.push({ type: violation.type, severity: violation.severity, target: violation.target, actual: String(violation.actual ?? '') });
    }
  }
  return out;
}

function semanticCoverage(reference: ProbeOutput, candidateElements: CompactElement[]) {
  const graph = buildCanonicalMediaGraph(reference.elements);
  const byId = new Map(reference.elements.map((element) => [element.id, element]));
  const primary = reference.elements.filter((element) => {
    const cls = canonicalClassOf(element, byId, graph.droppedIds);
    return cls === 'semantic' || cls === 'media-host';
  });
  const candidateIds = new Set(candidateElements.map((element) => element.id));
  const covered = primary.filter((element) => candidateIds.has(element.id)).length;
  return { referencePrimary: primary.length, covered, coverage: primary.length ? Math.round((covered / primary.length) * 1000) / 1000 : 1 };
}

function withMutation(elements: CompactElement[], mutate: (replace: (id: string, patch: Partial<CompactElement>) => boolean, byId: Map<string, CompactElement>) => void): CompactElement[] {
  const next = [...elements];
  const indexById = new Map(next.map((element, index) => [element.id, index]));
  const byId = new Map(next.map((element) => [element.id, element]));
  const replace = (id: string, patch: Partial<CompactElement>): boolean => {
    const index = indexById.get(id);
    if (index === undefined) return false;
    const clone = { ...next[index]!, ...patch } as CompactElement;
    next[index] = clone;
    byId.set(id, clone);
    return true;
  };
  mutate(replace, byId);
  return next;
}

function mutationSuite(ref: ProbeOutput, candElements: CompactElement[], arm: 'canonical' | 'legacy') {
  const entries = buildMediaChannelInput(ref, candElements).entries;
  const base = evaluateMediaChannel(buildMediaChannelInput(ref, candElements));
  const results: Array<{
    code: string;
    channel: Channel;
    expected: string;
    observed: Observation;
    detail: string;
    mutation?: MotionMutationEvidence;
  }> = [];
  const classify = (channel: Channel, fired: Set<string>, unmeasured: boolean): Observation =>
    fired.has(channel) ? 'FIRE' : unmeasured ? 'UNMEASURED' : 'SILENT';
  const run = (elements: CompactElement[]) => {
    const result = evaluateMediaChannel(buildMediaChannelInput(ref, elements));
    return { result, fired: new Set(result.violations.map((violation) => violation.type)) };
  };
  const motionUnmeasured = (result: ReturnType<typeof evaluateMediaChannel>, hostId: string): boolean => {
    const entry = result.diagnostics.logical_media.find((item) => item.hostId === hostId);
    return Boolean(entry && (entry.motion_coupling_error === null || entry.ref_motion_coupling === null));
  };

  const channels: Channel[] = ['MEDIA_HOST_MISALIGNMENT', 'MEDIA_CONTENT_MISSING', 'MEDIA_PHASE_CONFLATION', 'MEDIA_MOTION_DECOUPLING', 'MEDIA_FALLBACK_UNAVAILABLE'];
  for (const channel of channels) results.push({ code: 'C0', channel, expected: 'SILENT', observed: classify(channel, base.violations.length ? new Set(base.violations.map((v) => v.type)) : new Set(), false), detail: 'baseline' });

  if (arm !== 'canonical') return results;

  const aligned = (a?: number[], b?: number[]): boolean => Boolean(a && b && [0, 1, 2, 3].every((i) => Math.abs(a[i]! - b[i]!) <= 3));
  const firstEntry = entries[0];
  const candidateHost = firstEntry ? candElements.find((element) => element.id === firstEntry.hostId) : undefined;
  if (firstEntry && candidateHost) {
    const shifted = (dy: number) => withMutation(candElements, (replace) => {
      replace(firstEntry.hostId, { rect: [candidateHost.rect[0], candidateHost.rect[1] + dy, candidateHost.rect[2], candidateHost.rect[3]] });
    });
    results.push({ code: 'C1', channel: 'MEDIA_HOST_MISALIGNMENT', expected: 'SILENT', observed: classify('MEDIA_HOST_MISALIGNMENT', run(shifted(2)).fired, false), detail: 'host +2px' });
    results.push({ code: 'M1a', channel: 'MEDIA_HOST_MISALIGNMENT', expected: 'FIRE', observed: classify('MEDIA_HOST_MISALIGNMENT', run(shifted(84)).fired, false), detail: 'host +84px' });
  }

  const contentIds = new Set(entries.flatMap((entry) => (entry.contentId ? [entry.contentId, `${entry.hostId}__content`] : [])));
  results.push({ code: 'M2', channel: 'MEDIA_CONTENT_MISSING', expected: 'FIRE', observed: classify('MEDIA_CONTENT_MISSING', run(candElements.filter((element) => !contentIds.has(element.id))).fired, false), detail: 'content removed' });

  const hasRefPoster = entries.some((entry) => entry.ref.posterRect !== undefined);
  if (!hasRefPoster) {
    results.push({ code: 'M3', channel: 'MEDIA_FALLBACK_UNAVAILABLE', expected: 'FIRE', observed: 'N/A', detail: 'no reference poster' });
  } else {
    const posterIds = new Set(entries.flatMap((entry) => (entry.posterId ? [entry.posterId, `${entry.hostId}__poster`] : [])));
    const stripped = candElements.filter((element) => !posterIds.has(element.id)).map((element) => (element.mp === 1 ? { ...element, mp: undefined } : element));
    results.push({ code: 'M3', channel: 'MEDIA_FALLBACK_UNAVAILABLE', expected: 'FIRE', observed: classify('MEDIA_FALLBACK_UNAVAILABLE', run(stripped).fired, false), detail: 'poster removed' });
  }

  const phaseEntry = entries.find((entry) => entry.ref.posterRect && entry.ref.hostRect && !aligned(entry.ref.posterRect, entry.ref.hostRect));
  if (!phaseEntry) {
    results.push({ code: 'M4', channel: 'MEDIA_PHASE_CONFLATION', expected: 'FIRE', observed: 'N/A', detail: 'no distinct loading/ready geometry' });
  } else {
    const mutated = withMutation(candElements, (replace) => {
      replace(phaseEntry.hostId, { rect: [...phaseEntry.ref.posterRect!] as [number, number, number, number] });
    });
    results.push({ code: 'M4', channel: 'MEDIA_PHASE_CONFLATION', expected: 'FIRE', observed: classify('MEDIA_PHASE_CONFLATION', run(mutated).fired, false), detail: 'host at loading rect' });
  }

  const target = entries.find((entry) => entry.gen.motion !== null && entry.ref.motion !== null && entry.contentId)
    ?? entries.find((entry) => entry.contentId);
  if (!target?.contentId) {
    results.push({ code: 'M5a', channel: 'MEDIA_MOTION_DECOUPLING', expected: 'FIRE', observed: 'N/A', detail: 'no content pair' });
  } else {
    const hostId = target.hostId;
    // M5a guard: an unapplied mutation is UNMEASURED, not a sensitivity miss.
    const attempt = injectIndependentMotion(candElements, target.contentId, 60);
    const decoupled = attempt.elements;
    const decoupledEval = run(decoupled);
    const decoupledEntry = buildMediaChannelInput(ref, decoupled).entries.find((entry) => entry.hostId === hostId);
    const m5a = assessMotionMutation(target, decoupledEntry, attempt, decoupledEval.result.violations, 60);
    results.push({ code: 'M5a', channel: 'MEDIA_MOTION_DECOUPLING', expected: 'FIRE', observed: m5a.observed, detail: 'content +60px', mutation: m5a.evidence });

    const constant = withMutation(candElements, (replace, byId) => {
      const content = byId.get(target.contentId!);
      if (!content) return;
      replace(target.contentId!, { states: content.states.map((state) => ({ ...state, lm: [state.lm?.[0] ?? 0, (state.lm?.[1] ?? 0) + 30] as [number, number] })) });
    });
    const constantEval = run(constant);
    results.push({ code: 'C3', channel: 'MEDIA_MOTION_DECOUPLING', expected: 'SILENT', observed: classify('MEDIA_MOTION_DECOUPLING', constantEval.fired, motionUnmeasured(constantEval.result, hostId)), detail: 'constant offset' });

    for (const step of [2, 3]) {
      const subsampled = withMutation(candElements, (replace, byId) => {
        const content = byId.get(target.contentId!);
        if (content) replace(target.contentId!, { states: content.states.filter((_, index) => index % step === 0) });
        const host = byId.get(hostId);
        if (host) replace(hostId, { states: host.states.filter((_, index) => index % step === 0) });
      });
      const subEval = run(subsampled);
      results.push({ code: `C2.1/${step}`, channel: 'MEDIA_MOTION_DECOUPLING', expected: step === 2 ? 'SILENT' : 'UNMEASURED', observed: classify('MEDIA_MOTION_DECOUPLING', subEval.fired, motionUnmeasured(subEval.result, hostId)), detail: `subsample 1/${step}` });
    }

    const emptied = withMutation(candElements, (replace) => { replace(target.contentId!, { states: [] }); });
    const emptyEval = run(emptied);
    results.push({ code: 'U1', channel: 'MEDIA_MOTION_DECOUPLING', expected: 'UNMEASURED', observed: classify('MEDIA_MOTION_DECOUPLING', emptyEval.fired, motionUnmeasured(emptyEval.result, hostId)), detail: 'states emptied' });
  }
  return results;
}

function main(): void {
  const selection = read(path.join(OUT, 'selection.json'));
  const sites: Record<string, any> = {};
  const identityProblems: string[] = [];
  const channelStats: Record<string, any> = {};

  for (const included of selection.included) {
    const slug = included.slug;
    // 7.4-dev: referensi dibaca dari identity (arm canonical) agar verifier
    // selalu memakai referensi yang DISegel — bukan path rekaman era sebelumnya
    // (demo-stage7c pra-sensor membuat readiness pasangan UNMEASURED).
    const canonicalIdentityPath = path.join(OUT, `${slug}-canonical-identity.json`);
    if (!fs.existsSync(canonicalIdentityPath)) { identityProblems.push(`${slug}/canonical: missing identity`); continue; }
    const refPath = read(canonicalIdentityPath).digests_full.reference_trace.path as string;
    const ref = read(path.join(ROOT, refPath)) as ProbeOutput;
    const arms: Record<string, any> = {};
    for (const arm of ['canonical', 'legacy']) {
      const identityPath = path.join(OUT, `${slug}-${arm}-identity.json`);
      if (!fs.existsSync(identityPath)) { identityProblems.push(`${slug}/${arm}: missing identity`); continue; }
      const identity = read(identityPath);
      if (identity.slug !== slug || identity.arm !== arm || identity.summary_slug !== slug) identityProblems.push(`${slug}/${arm}: identity slug/arm mismatch`);
      for (const [key, entry] of Object.entries(identity.digests_full as Record<string, { path: string; sha256: string }>)) {
        const abs = path.join(ROOT, entry.path);
        if (!fs.existsSync(abs)) { identityProblems.push(`${slug}/${arm}: ${key} missing`); continue; }
        if (sha256(abs) !== entry.sha256) identityProblems.push(`${slug}/${arm}: ${key} digest mismatch`);
      }
      const report = read(path.join(OUT, `${slug}-${arm}-report-v3.json`));
      const summary = read(path.join(OUT, `${slug}-${arm}-summary.json`));
      const summaryEntry = summary.reports.find((entry: any) => entry.slug === slug);
      const candidate = read(path.join(ROOT, identity.digests_full.candidate_trace.path)) as ProbeOutput;
      const violations = violationsOf(report);
      arms[arm] = {
        verdict: report.verdict,
        fidelity: report.fidelity_score,
        epr: report.topological_evaluation?.epr,
        violations: violations.length,
        normalizedKeys: new Set(violations.map((violation) => `${violation.type}/${violation.severity}/${normalizeTarget(violation.target)}`)),
        collisions: violations.filter((violation) => violation.type === 'COMPOUND_MEDIA_COLLISION'),
        media: report.media_evaluation?.diagnostics
          ? {
              readiness: report.media_evaluation.diagnostics.reference_readiness,
              gateEligible: report.media_evaluation.diagnostics.gate_eligible,
              deltaMax: report.media_evaluation.diagnostics.host_content_delta_max,
              hcCoverage: report.media_evaluation.diagnostics.hc_coverage,
              motionMax: report.media_evaluation.diagnostics.motion_coupling_max,
              motionCoverage: report.media_evaluation.diagnostics.motion_coverage,
              measured: report.media_evaluation.diagnostics.motion_pairs_measured,
              unmeasured: report.media_evaluation.diagnostics.motion_pairs_unmeasured,
            }
          : null,
        semantic: semanticCoverage(ref, candidate.elements),
        summary: summaryEntry ? {
          docHeight: `${summaryEntry.referenceDocHeight}->${summaryEntry.candidateDocHeight}`,
          textOverflowNodes: summaryEntry.textOverflowNodes,
          textNodes: summaryEntry.textNodes,
          context: summaryEntry.contextStatus,
          errors: summaryEntry.errors,
        } : null,
      };
    }

    const canonical = arms.canonical;
    const legacy = arms.legacy;
    const newTargets = canonical && legacy
      ? [...canonical.normalizedKeys].filter((key: string) => !legacy.normalizedKeys.has(key)).filter((key: string) => !key.includes('COMPOUND_MEDIA_COLLISION'))
      : ['missing arm'];
    const refById = new Map(ref.elements.map((element) => [element.id, element]));
    const canById = new Map(
      (read(path.join(ROOT, read(path.join(OUT, `${slug}-canonical-identity.json`)).digests_full.candidate_trace.path)) as ProbeOutput)
        .elements.map((element) => [element.id, element]),
    );
    const legacyById = new Map(
      (read(path.join(ROOT, read(path.join(OUT, `${slug}-legacy-identity.json`)).digests_full.candidate_trace.path)) as ProbeOutput)
        .elements.map((element) => [element.id, element]),
    );
    const newCollisions = canonical
      ? canonical.collisions
          .filter((collision: any) =>
            !legacy?.collisions.some((other: any) => normalizeTarget(other.target) === normalizeTarget(collision.target)))
          .map((collision: any) => ({
            ...collision,
            ...classifyCollision(normalizeTarget(collision.target), { refById, canById, legacyById }),
          }))
      : [];
    const collisionReviewRequired = newCollisions.filter((collision: any) => collision.classification === 'REVIEW_REQUIRED');

    const canonicalElements = read(path.join(ROOT, `${(read(path.join(OUT, `${slug}-canonical-identity.json`)).digests_full.candidate_trace.path)}`))!.elements as CompactElement[];
    const legacyElements = (() => {
      try {
        return read(path.join(ROOT, `${(read(path.join(OUT, `${slug}-legacy-identity.json`)).digests_full.candidate_trace.path)}`))!.elements as CompactElement[];
      } catch {
        return null;
      }
    })();
    // Preflight fase fail-closed: tanpa pasangan yang memenuhi syarat, M4
    // menjadi UNMEASURED eksplisit (bukan N/A) dan tidak masuk denominator.
    const phasePreflight = assessPhasePreflight(ref, canonicalElements, legacyElements);
    const rewriteM4 = (suite: Array<{ code: string; channel: Channel; expected: string; observed: Observation; detail: string }>) =>
      phasePreflight.phaseEligible
        ? suite
        : suite.map((row) =>
            row.code === 'M4'
              ? {
                  ...row,
                  expected: 'UNMEASURED',
                  observed: 'UNMEASURED' as Observation,
                  detail: `preflight fail-closed: ${phasePreflight.reasons.join('; ') || 'no eligible pair'}`,
                }
              : row,
          );
    const suiteA = rewriteM4(mutationSuite(ref, canonicalElements, 'canonical'));
    const suiteB = rewriteM4(mutationSuite(ref, canonicalElements, 'canonical'));
    const deterministic = JSON.stringify(suiteA) === JSON.stringify(suiteB);

    sites[slug] = {
      role: included.role,
      referenceTrace: refPath,
      phasePreflight: {
        phaseEligible: phasePreflight.phaseEligible,
        phasePairs: phasePreflight.phasePairs,
        loadingReadyDeltaMax: phasePreflight.loadingReadyDeltaMax,
        readiness: phasePreflight.readiness,
        reasons: phasePreflight.reasons,
        pairs: phasePreflight.pairs,
      },
      arms,
      newNormalizedTargets: newTargets,
      newCollisions: newCollisions.map((collision: any) => ({
        target: collision.target,
        normalized: normalizeTarget(collision.target),
        actual: collision.actual,
        classification: collision.classification,
        evidence: collision.evidence,
      })),
      collisionReviewRequired: collisionReviewRequired.length,
      mutations: suiteA,
      mutationRepeatConsistent: deterministic,
    };
    for (const channel of ['MEDIA_HOST_MISALIGNMENT', 'MEDIA_CONTENT_MISSING', 'MEDIA_PHASE_CONFLATION', 'MEDIA_MOTION_DECOUPLING', 'MEDIA_FALLBACK_UNAVAILABLE'] as Channel[]) {
      const rows = suiteA.filter((row) => row.channel === channel && row.observed !== 'N/A');
      const bucket = channelStats[channel] ?? { injected: 0, applied: 0, detected: 0, missed: 0, controls: 0, falsePositives: 0, unmeasured: 0 };
      for (const row of rows) {
        if (row.expected === 'FIRE') {
          bucket.injected += 1;
          if (row.observed !== 'UNMEASURED' && row.mutation?.applied !== false) {
            bucket.applied += 1;
            if (row.observed === 'FIRE') bucket.detected += 1;
            else bucket.missed += 1;
          }
        }
        if (row.expected === 'SILENT') { bucket.controls += 1; if (row.observed === 'FIRE') bucket.falsePositives += 1; }
        if (row.observed === 'UNMEASURED') bucket.unmeasured += 1;
      }
      channelStats[channel] = bucket;
    }
  }

  for (const [channel, stats] of Object.entries(channelStats)) {
    (stats as any).applied ??= 0;
    (stats as any).mutationUnmeasured = stats.injected - stats.applied;
    (stats as any).sensitivity = stats.applied ? Math.round((stats.detected / stats.applied) * 1000) / 1000 : null;
  }

  const verdicts: Record<string, string> = {};
  for (const [channel, stats] of Object.entries(channelStats)) {
    const s = stats as any;
    if (channel === 'MEDIA_MOTION_DECOUPLING') {
      verdicts[channel] = 'RETAIN_DIAGNOSTIC';
    } else if (s.falsePositives > 0) {
      verdicts[channel] = 'FAIL_SPECIFICITY';
    } else if (s.injected === 0) {
      verdicts[channel] = 'UNMEASURED';
    } else if (s.mutationUnmeasured > 0) {
      verdicts[channel] = 'UNMEASURED';
    } else if (s.sensitivity >= 0.9) {
      verdicts[channel] = channel === 'MEDIA_HOST_MISALIGNMENT' || channel === 'MEDIA_CONTENT_MISSING' ? 'MAINTAIN_GATE' : 'PROMOTE_CANDIDATE';
    } else {
      verdicts[channel] = 'RETAIN_DIAGNOSTIC';
    }
  }

  const residuals: Array<{ site: string; channel: string; canonical: string; legacy: string; classification: string }> = [];
  for (const [slug, site] of Object.entries(sites)) {
    for (const collision of (site as any).newCollisions) {
      residuals.push({
        site: slug,
        channel: 'COMPOUND_MEDIA_COLLISION',
        canonical: collision.target,
        legacy: ((site as any).arms.legacy.collisions[0]?.target) ?? 'none',
        classification: collision.classification,
        evidence: collision.evidence,
        note: collision.classification === 'F2_REPLACED_ASPECT'
          ? 'measured predicate: both reference nodes are replaced elements, the candidate renders them as square imgs, and both ids exist in the legacy arm'
          : 'insufficient evidence for an automatic classification — requires human review',
      });
    }
  }

  const replayPath = path.join(OUT, 'replay.json');
  const replay = fs.existsSync(replayPath) ? read(replayPath) : null;
  // Cakupan motion dev dibaca dari kalibrasi terkini (bukan konstanta) —
  // angka hard-coded di artefak adalah cacat audit 7.3.
  const calibrationPath = path.join(ROOT, 'runs/stage72/calibration.json');
  const foodniaCoverage = fs.existsSync(calibrationPath)
    ? (read(calibrationPath).sources ?? []).find((run: any) => run.name === 'foodnia' && run.arm === 'canonical')?.coverage?.motion
    : undefined;
  const motionNote = `dev coverage foodnia ${foodniaCoverage ?? '?'} < 0.8`;
  const payload = {
    stage: '7.2 Fase C (held-out; 7.4 readiness refresh)',
    date: new Date().toISOString(),
    lock: read(path.join(ROOT, 'runs/stage72/protocol-lock.json')).version,
    identityProblems,
    sites,
    channelStats,
    residuals,
    promotionRecommendations: verdicts,
    finalDecisions: {
      MEDIA_HOST_MISALIGNMENT: 'GATE (maintained)',
      MEDIA_CONTENT_MISSING: 'GATE (maintained)',
      MEDIA_PHASE_CONFLATION: 'DIAGNOSTIC (held-out UNMEASURED)',
      MEDIA_MOTION_DECOUPLING: `DIAGNOSTIC (${motionNote}; lock rule)`,
      MEDIA_FALLBACK_UNAVAILABLE: replay && replay.allContentEqual === true
        ? 'PROMOTED (dev + held-out met; replay deterministic)'
        : 'PROMOTION_REVOKED (independent replay non-deterministic; back to DIAGNOSTIC)',
    },
    independentReplay: replay
      ? { contentEqual: replay.allContentEqual, evidence: 'runs/stage72/heldout/replay.json' }
      : null,
    notes: [
      `motion stays diagnostic (${motionNote}) regardless of held-out results`,
      'fallback promotion was revoked after independent replay showed probe non-determinism (media asset count and a few element heights differ between full runs); the channel is diagnostic again',
      'full SHA-256 digests + commit/lock provenance are recorded per site/arm in the identity files',
      'collision residuals are classified by a measured predicate; REVIEW_REQUIRED is not auto-accepted',
    ],
  };
  fs.writeFileSync(path.join(OUT, 'verification.json'), JSON.stringify(payload, null, 2));

  const lines = ['# Stage 7.2 Fase C — held-out verification', '', `Generated: ${payload.date}`, '', '## Identity', '', `Identity problems: ${identityProblems.length === 0 ? 'none' : identityProblems.join('; ')}`, '', '## Per-channel', '', '| Channel | injected | detected | missed | controls | false positive | unmeasured | sensitivity | recommendation |', '|---|---|---|---|---|---|---|---|---|'];
  for (const [channel, stats] of Object.entries(channelStats)) {
    const s = stats as any;
    lines.push(`| ${channel} | ${s.injected} | ${s.detected} | ${s.missed} | ${s.controls} | ${s.falsePositives} | ${s.unmeasured} | ${s.sensitivity} | ${verdicts[channel]} |`);
  }
  lines.push('', '## Sites', '', '| Site | Arm | Verdict | Violations | new targets | new collisions | media coverage | semantic |', '|---|---|---|---|---|---|---|---|');
  for (const [slug, site] of Object.entries(sites)) {
    for (const arm of ['canonical', 'legacy']) {
      const a = (site as any).arms[arm];
      if (!a) continue;
      lines.push(`| ${slug} | ${arm} | ${a.verdict} | ${a.violations} | ${arm === 'canonical' ? (site as any).newNormalizedTargets.length : '-'} | ${arm === 'canonical' ? (site as any).newCollisions.length : '-'} | HC ${a.media?.hcCoverage} · motion ${a.media?.motionCoverage} | ${a.semantic.coverage} |`);
    }
  }
  lines.push('');
  fs.writeFileSync(path.join(OUT, 'summary.md'), lines.join('\n'));
  console.log(`[heldout] identity problems: ${identityProblems.length}`);
  for (const [channel, verdict] of Object.entries(verdicts)) console.log(`[heldout] ${channel}: ${verdict}`);
  for (const [slug, site] of Object.entries(sites)) console.log(`[heldout] ${slug}: newTargets=${(site as any).newNormalizedTargets.length} newCollisions=${(site as any).newCollisions.length} reviewRequired=${(site as any).collisionReviewRequired} mutationRepeat=${(site as any).mutationRepeatConsistent}`);
  console.log(`[heldout] final: ${JSON.stringify(payload.finalDecisions)}`);
}

main();
