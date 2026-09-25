#!/usr/bin/env node
/**
 * Stage 7.2 — dev-set calibration runner (protocol: docs/STAGE72_CALIBRATION_PROTOCOL.md).
 *
 * Runs the pre-registered mutation suite on development traces (COLLINS,
 * foodnia, moremedia-r + legacy arms) and reports, per channel:
 * detected / missed / false positives / unmeasured, plus coverage.
 * No new sites are touched here; held-out recording waits for the code freeze.
 *
 * Usage: npx tsx scripts/stage72-calibrate.ts
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCanonicalMediaGraph } from '../src/dsl/media-canonical.js';
import { buildMediaChannelInput } from '../src/eval/v3-adapter.js';
import { evaluateMediaChannel } from '../src/eval/metrics-v3.js';
import type { CompactElement, ProbeOutput } from '../src/probe/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(ROOT, 'runs/stage72');
const sha16 = (p: string): string => createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);

// Tahap 7.4-dev: referensi direkam ulang dengan sensor readiness (vr/vn/ic)
// agar pasangan dev kembali OBSERVED dan gate dev aktif. Path lama (wearecollins
// -v3 / demo-stage7) tetap di git history; kalibrasi memakai rekaman baru.
const SOURCES = [
  { name: 'collins', arm: 'canonical', ref: 'runs/demo-stage74/wearecollins/trace.json', cand: 'runs/eval-stage74/wearecollins-canonical/wearecollins/candidate-stage74/trace.json' },
  { name: 'foodnia', arm: 'canonical', ref: 'runs/demo-stage74/foodnia/trace.json', cand: 'runs/eval-stage74/foodnia-canonical/foodnia/candidate-stage74/trace.json' },
  { name: 'moremedia-r', arm: 'canonical', ref: 'runs/demo-stage74/moremedia-r/trace.json', cand: 'runs/eval-stage74/moremedia-r-canonical/moremedia-r/candidate-stage74/trace.json' },
  { name: 'foodnia', arm: 'legacy', ref: 'runs/demo-stage74/foodnia/trace.json', cand: 'runs/eval-stage74/foodnia-legacy/foodnia/candidate-stage74-legacy/trace.json' },
  { name: 'moremedia-r', arm: 'legacy', ref: 'runs/demo-stage74/moremedia-r/trace.json', cand: 'runs/eval-stage74/moremedia-r-legacy/moremedia-r/candidate-stage74-legacy/trace.json' },
];

type Channel = 'MEDIA_HOST_MISALIGNMENT' | 'MEDIA_CONTENT_MISSING' | 'MEDIA_PHASE_CONFLATION' | 'MEDIA_MOTION_DECOUPLING' | 'MEDIA_FALLBACK_UNAVAILABLE';
type Observation = 'FIRE' | 'SILENT' | 'UNMEASURED' | 'N/A';

const read = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));

/** Shallow array copy; mutate elements by replacement (never mutating shared objects). */
function withMutation(
  elements: CompactElement[],
  mutate: (replace: (id: string, patch: Partial<CompactElement>) => boolean, byId: Map<string, CompactElement>) => void,
): CompactElement[] {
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

function evaluate(ref: ProbeOutput, elements: CompactElement[]) {
  const result = evaluateMediaChannel(buildMediaChannelInput(ref, elements));
  const fired = new Set(result.violations.map((violation) => violation.type));
  return { result, fired };
}

function motionUnmeasured(result: ReturnType<typeof evaluateMediaChannel>, hostId: string): boolean {
  const entry = result.diagnostics.logical_media.find((item) => item.hostId === hostId);
  return Boolean(entry && (entry.motion_coupling_error === null || entry.ref_motion_coupling === null));
}

function classify(channel: Channel, fired: Set<string>, unmeasured: boolean): Observation {
  if (fired.has(channel)) return 'FIRE';
  if (unmeasured) return 'UNMEASURED';
  return 'SILENT';
}

function runSource(source: (typeof SOURCES)[number], mutateForReal = true) {
  const ref = read(path.join(ROOT, source.ref)) as ProbeOutput;
  const cand = read(path.join(ROOT, source.cand)) as ProbeOutput;
  const graph = buildCanonicalMediaGraph(ref.elements);
  const videoMedia = graph.media.filter((media) => media.lifecycle);
  const entries = buildMediaChannelInput(ref, cand.elements).entries;
  const baseline = evaluate(ref, cand.elements);
  const results: Array<{ code: string; channel: Channel; expected: 'FIRE' | 'SILENT' | 'UNMEASURED'; observed: Observation; detail: string }> = [];

  const push = (code: string, channel: Channel, expected: 'FIRE' | 'SILENT' | 'UNMEASURED', observed: Observation, detail = '') =>
    results.push({ code, channel, expected, observed, detail });

  // C0 control
  {
    const observedPerChannel: Array<[Channel, Observation]> = [
      ['MEDIA_HOST_MISALIGNMENT', classify('MEDIA_HOST_MISALIGNMENT', baseline.fired, false)],
      ['MEDIA_CONTENT_MISSING', classify('MEDIA_CONTENT_MISSING', baseline.fired, false)],
      ['MEDIA_PHASE_CONFLATION', classify('MEDIA_PHASE_CONFLATION', baseline.fired, false)],
      ['MEDIA_MOTION_DECOUPLING', classify('MEDIA_MOTION_DECOUPLING', baseline.fired, false)],
      ['MEDIA_FALLBACK_UNAVAILABLE', classify('MEDIA_FALLBACK_UNAVAILABLE', baseline.fired, false)],
    ];
    for (const [channel, observed] of observedPerChannel) push('C0', channel, 'SILENT', observed);
  }
  if (!mutateForReal) return { source, videoMedia: videoMedia.length, results, baselineDiagnostics: baseline.result.diagnostics };

  // Injeksi hanya pada sumber kanonik: arm legacy adalah kontrol (mode legacy
  // memang tidak memiliki layer), sehingga mutasi layer tidak berlaku di sana.
  if (source.arm !== 'canonical') {
    return { source, videoMedia: videoMedia.length, results, baselineDiagnostics: baseline.result.diagnostics };
  }

  const firstEntry = entries[0];

  // C1 / M1: host shift below / above threshold — koordinat KANDIDAT sendiri
  // (bukan koordinat referensi; probe kandidat bisa berada di state scroll lain).
  {
    const candidateHost = firstEntry ? cand.elements.find((element) => element.id === firstEntry.hostId) : undefined;
    if (candidateHost) {
      const shifted = (dy: number) => withMutation(cand.elements, (replace) => {
        replace(firstEntry.hostId, { rect: [candidateHost.rect[0], candidateHost.rect[1] + dy, candidateHost.rect[2], candidateHost.rect[3]] });
      });
      push('C1', 'MEDIA_HOST_MISALIGNMENT', 'SILENT', classify('MEDIA_HOST_MISALIGNMENT', evaluate(ref, shifted(2)).fired, false), 'host +2px (candidate frame)');
      push('M1a', 'MEDIA_HOST_MISALIGNMENT', 'FIRE', classify('MEDIA_HOST_MISALIGNMENT', evaluate(ref, shifted(84)).fired, false), 'host +84px (candidate frame)');
    }
  }

  // M2: content layer removed (host tetap bertanda mh → mode canonical)
  {
    const contentIds = new Set(entries.flatMap((entry) => (entry.contentId ? [entry.contentId, `${entry.hostId}__content`] : [])));
    const stripped = cand.elements.filter((element) => !contentIds.has(element.id));
    push('M2', 'MEDIA_CONTENT_MISSING', 'FIRE', classify('MEDIA_CONTENT_MISSING', evaluate(ref, stripped).fired, false), 'content layer removed');
  }

  // M3: poster presence removed
  {
    const hasRefPoster = entries.some((entry) => entry.ref.posterRect !== undefined);
    if (!hasRefPoster) {
      push('M3', 'MEDIA_FALLBACK_UNAVAILABLE', 'FIRE', 'N/A', 'no reference poster in this source');
    } else {
      const posterIds = new Set(entries.flatMap((entry) => entry.posterId ? [entry.posterId, `${entry.hostId}__poster`] : []));
      const stripped = cand.elements
        .filter((element) => !posterIds.has(element.id))
        .map((element) => (element.mp === 1 ? { ...element, mp: undefined } : element));
      push('M3', 'MEDIA_FALLBACK_UNAVAILABLE', 'FIRE', classify('MEDIA_FALLBACK_UNAVAILABLE', evaluate(ref, stripped).fired, false), 'poster layer/marker removed');
    }
  }

  // M4: phase conflation (host frozen at the reference loading rect).
  // Hanya berlaku bila geometri loading ≠ ready di referensi; pada media
  // tunggal (poster = atribut, rect sama) tidak ada fase yang bisa ditukar.
  {
    const aligned = (a?: number[], b?: number[]): boolean =>
      Boolean(a && b && [0, 1, 2, 3].every((i) => Math.abs(a[i]! - b[i]!) <= 3));
    const entry = entries.find((item) =>
      item.ref.posterRect !== undefined && item.ref.hostRect !== undefined
      && !aligned(item.ref.posterRect, item.ref.hostRect));
    if (!entry) {
      push('M4', 'MEDIA_PHASE_CONFLATION', 'FIRE', 'N/A', 'no distinct loading vs ready geometry in reference');
    } else {
      const mutated = withMutation(cand.elements, (replace) => {
        replace(entry.hostId, { rect: [...entry.ref.posterRect!] as [number, number, number, number] });
      });
      push('M4', 'MEDIA_PHASE_CONFLATION', 'FIRE', classify('MEDIA_PHASE_CONFLATION', evaluate(ref, mutated).fired, false), 'host at reference loading rect');
    }
  }

  // M5a / C2 / C3 / U1: motion suite on a pair with measured baseline motion
  {
    const measured = entries.find((entry) =>
      entry.gen.motion !== null && entry.ref.motion !== null && entry.contentId,
    );
    const target = measured ?? entries.find((entry) => entry.contentId);
    if (!target || !target.contentId) {
      push('M5a', 'MEDIA_MOTION_DECOUPLING', 'FIRE', 'N/A', 'no content pair');
    } else {
      const hostId = target.hostId;
      const contentEl = cand.elements.find((element) => element.id === target.contentId);
      const hostEl = cand.elements.find((element) => element.id === hostId);
      const addIndependentMotion = (gain: number) => withMutation(cand.elements, (replace, byId) => {
        const content = byId.get(target.contentId!);
        if (!content) return;
        // Bangun states sekali: gerak independen ditambahkan pada lm yang ada,
        // atau dibuat linear pada rentang progress bila lm belum terekam.
        const states = content.states;
        const mutatedStates = states.length >= 2
          ? (() => {
              const first = states[0]!.s;
              const last = states[states.length - 1]!.s;
              const span = last - first || 1;
              return states.map((state) => ({
                ...state,
                lm: [
                  state.lm?.[0] ?? 0,
                  (state.lm?.[1] ?? 0) + gain * ((state.s - first) / span),
                ] as [number, number],
              }));
            })()
          : [
              { s: 0, y: 0, v: 1 as const, lm: [0, 0] as [number, number] },
              { s: 1, y: 0, v: 1 as const, lm: [0, gain] as [number, number] },
            ];
        replace(target.contentId!, { states: mutatedStates });
        void hostEl;
      });
      const decoupled = addIndependentMotion(60);
      const decoupledEval = evaluate(ref, decoupled);
      push('M5a', 'MEDIA_MOTION_DECOUPLING', 'FIRE', classify('MEDIA_MOTION_DECOUPLING', decoupledEval.fired, motionUnmeasured(decoupledEval.result, hostId)), 'content +60px independent motion');

      const constant = withMutation(cand.elements, (replace, byId) => {
        const content = byId.get(target.contentId!);
        if (!content) return;
        replace(target.contentId!, {
          states: content.states.map((state) => ({ ...state, lm: [(state.lm?.[0] ?? 0), (state.lm?.[1] ?? 0) + 30] as [number, number] })),
        });
      });
      const constantEval = evaluate(ref, constant);
      push('C3', 'MEDIA_MOTION_DECOUPLING', 'SILENT', classify('MEDIA_MOTION_DECOUPLING', constantEval.fired, motionUnmeasured(constantEval.result, hostId)), 'constant +30px inset');

      // C2: sampling berbeda TIDAK boleh dihukum. 1/2 harus tetap terukur dan
      // senyap; 1/3 boleh jatuh ke UNMEASURED (bukan false positive) bila
      // tinggal <2 sampel — dilaporkan sebagai kategori tersendiri.
      for (const step of [2, 3]) {
        const subsampled = withMutation(cand.elements, (replace, byId) => {
          const content = byId.get(target.contentId!);
          if (content) replace(target.contentId!, { states: content.states.filter((_, index) => index % step === 0) });
          const host = byId.get(hostId);
          if (host) replace(hostId, { states: host.states.filter((_, index) => index % step === 0) });
        });
        const subEval = evaluate(ref, subsampled);
        const expected = step === 2 ? 'SILENT' : 'UNMEASURED';
        push(`C2.1/${step}`, 'MEDIA_MOTION_DECOUPLING', expected, classify('MEDIA_MOTION_DECOUPLING', subEval.fired, motionUnmeasured(subEval.result, hostId)), `states subsampled 1/${step}`);
      }

      const emptied = withMutation(cand.elements, (replace) => {
        replace(target.contentId!, { states: [] });
      });
      const emptyEval = evaluate(ref, emptied);
      push('U1', 'MEDIA_MOTION_DECOUPLING', 'UNMEASURED', classify('MEDIA_MOTION_DECOUPLING', emptyEval.fired, motionUnmeasured(emptyEval.result, hostId)), 'content states emptied');
    }
  }

  return { source, videoMedia: videoMedia.length, results, baselineDiagnostics: baseline.result.diagnostics };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const runs = SOURCES.map((source) => {
    const run = runSource(source);
    return {
      name: source.name,
      arm: source.arm,
      referenceHash: sha16(path.join(ROOT, source.ref)),
      candidateHash: sha16(path.join(ROOT, source.cand)),
      mediaHosts: run.videoMedia,
      results: run.results,
      readiness: {
        reference: run.baselineDiagnostics.reference_readiness,
        counts: run.baselineDiagnostics.readiness_counts,
        gateEligible: run.baselineDiagnostics.gate_eligible,
      },
      coverage: {
        motion: run.baselineDiagnostics.motion_coverage,
        motionMeasured: run.baselineDiagnostics.motion_pairs_measured,
        motionUnmeasured: run.baselineDiagnostics.motion_pairs_unmeasured,
        hc: run.baselineDiagnostics.hc_coverage,
      },
    };
  });

  const channels: Record<string, any> = {};
  for (const channel of ['MEDIA_HOST_MISALIGNMENT', 'MEDIA_CONTENT_MISSING', 'MEDIA_PHASE_CONFLATION', 'MEDIA_MOTION_DECOUPLING', 'MEDIA_FALLBACK_UNAVAILABLE'] as Channel[]) {
    const relevant = runs.flatMap((run) =>
      run.results.filter((result) => result.channel === channel && result.observed !== 'N/A'),
    );
    const injected = relevant.filter((result) => result.expected === 'FIRE');
    const controls = relevant.filter((result) => result.expected === 'SILENT');
    const detected = injected.filter((result) => result.observed === 'FIRE').length;
    const missed = injected.length - detected;
    const falsePositives = controls.filter((result) => result.observed === 'FIRE');
    const unmeasured = relevant.filter((result) => result.observed === 'UNMEASURED');
    const na = runs.flatMap((run) => run.results).filter((result) => result.channel === channel && result.observed === 'N/A').length;
    const canonicalRuns = runs.filter((run) => run.arm === 'canonical');
    const coveragePass = channel === 'MEDIA_MOTION_DECOUPLING'
      ? canonicalRuns.every((run) => run.coverage.motion >= 0.8)
      : canonicalRuns.every((run) => run.coverage.hc === 1);
    channels[channel] = {
      injected: injected.length,
      detected,
      missed,
      controls: controls.length,
      falsePositives: falsePositives.length,
      unmeasured: unmeasured.length,
      notApplicable: na,
      sensitivity: injected.length ? Math.round((detected / injected.length) * 1000) / 1000 : null,
      falsePositiveRate: controls.length ? Math.round((falsePositives.length / controls.length) * 1000) / 1000 : null,
      coveragePass,
      falsePositiveDetails: falsePositives.map((result) => `${result.code}@${result.detail}`),
    };
  }

  const devVerdicts: Record<string, { decision: string; reason: string }> = {};
  for (const [channel, stats] of Object.entries(channels)) {
    const high = channel === 'MEDIA_HOST_MISALIGNMENT' || channel === 'MEDIA_CONTENT_MISSING';
    const sensitivityOk = stats.sensitivity !== null && stats.sensitivity >= 0.9;
    const specificityOk = stats.falsePositives === 0;
    const coverageOk = stats.coveragePass === true;
    let decision = 'RETAIN_DIAGNOSTIC';
    let reason = '';
    if (high) {
      decision = sensitivityOk && specificityOk ? 'MAINTAIN_GATE' : 'REVIEW_GATE';
      reason = `sensitivity=${stats.sensitivity} specificity=${stats.falsePositives === 0}`;
    } else if (!coverageOk) {
      decision = 'BLOCKED_UNMEASURED';
      reason = 'coverage below pre-registered minimum (0.8 motion / 1.0 hc) on canonical dev sources';
    } else if (sensitivityOk && specificityOk) {
      decision = 'PROMOTE_CANDIDATE';
      reason = 'dev-set criteria met; held-out still required before promotion';
    } else {
      reason = `sensitivity=${stats.sensitivity} falsePositives=${stats.falsePositives}`;
    }
    devVerdicts[channel] = { decision, reason };
  }

  const payload = {
    protocol: 'docs/STAGE72_CALIBRATION_PROTOCOL.md',
    generatedAt: new Date().toISOString(),
    sources: runs,
    channels,
    devVerdicts,
    note: 'Dev-set only; promotion requires the frozen held-out phase (protocol §5 Fase C/D).',
  };
  fs.writeFileSync(path.join(OUT_DIR, 'calibration.json'), JSON.stringify(payload, null, 2));

  const lines = ['# Stage 7.2 — dev-set calibration', '', `Generated: ${payload.generatedAt}`, '', '## Channels', '', '| Channel | injected | detected | missed | controls | false positive | unmeasured | n/a | sensitivity | coverage | dev decision |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const [channel, stats] of Object.entries(channels)) {
    lines.push(`| ${channel} | ${stats.injected} | ${stats.detected} | ${stats.missed} | ${stats.controls} | ${stats.falsePositives} | ${stats.unmeasured} | ${stats.notApplicable} | ${stats.sensitivity} | ${stats.coveragePass} | ${devVerdicts[channel]!.decision} |`);
  }
  lines.push('', '## Sources (coverage & readiness)', '', '| Source | arm | media hosts | readiness | observed/unobserved/unmeasured | motion coverage | measured/unmeasured |', '|---|---|---|---|---|---|---|');
  for (const run of runs) lines.push(`| ${run.name} | ${run.arm} | ${run.mediaHosts} | ${run.readiness.reference}${run.readiness.gateEligible ? '' : ' (ungated)'} | ${run.readiness.counts?.observed ?? '-'}/${run.readiness.counts?.unobserved ?? '-'}/${run.readiness.counts?.unmeasured ?? '-'} | ${run.coverage.motion} | ${run.coverage.motionMeasured}/${run.coverage.motionUnmeasured} |`);
  lines.push('', '## Notes', '');
  lines.push('- Dev-set only: foodnia/moremedia are development/regression data; promotion decisions wait for the frozen held-out phase.');
  lines.push('- UNMEASURED is a separate category, never counted as success (protocol §4.6).');
  lines.push('');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), lines.join('\n'));

  for (const [channel, stats] of Object.entries(channels)) {
    console.log(`[7.2] ${channel.padEnd(28)} det=${stats.detected}/${stats.injected} fp=${stats.falsePositives}/${stats.controls} unmeasured=${stats.unmeasured} coverage=${stats.coveragePass} -> ${devVerdicts[channel]!.decision}`);
  }
}

main();
