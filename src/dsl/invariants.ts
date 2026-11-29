import type { CompactElement, ProbeOutput } from '../probe/types.js';
import { staticTranslateOfTransform } from './kinetics-builder.js';
import { findDuplicateTextNodes, findLockedCompensationTracks } from './layout-helpers.js';
import type { STDIRNode, STDIRSpec } from './types.js';

export type InvariantCode =
  | 'I1_TEXT_FILL_RENDERABILITY'
  | 'I2_HIDDEN_CANVAS_INTEGRITY'
  | 'I3_FIXED_S0_POSE_CONSISTENCY'
  | 'I4_SETTLED_TIME_TRACK_CONFLICT'
  | 'I5_RELATIVE_MEDIA_URL'
  | 'I6_STRUCTURAL_TELEMETRY'
  | 'I7_INTERACTION_CONTROL_CLICKABILITY';

export interface InvariantRepair {
  code: InvariantCode;
  nodeId: string;
  detail: string;
}

export interface InvariantWarning {
  code: InvariantCode;
  nodeId: string;
  detail: string;
}

export interface InvariantAuditReport {
  /** Auto-repaired violations enforced during reconciliation (idempotent). */
  repairs: InvariantRepair[];
  /** Non-destructive diagnostic warnings (e.g. unlocalized bare relative media URLs). */
  warnings: InvariantWarning[];
  /** Structural telemetry bundled for single-pane inspection. */
  duplicateTextNodes: string[];
  lockedCompensationTracks: string[];
}

export interface ReconcileSTDIROptions {
  measuredInset?: 'post-transform' | 'pre-transform';
  /** Prior repairs from earlier sub-passes (e.g. I4 before scroll-track dedup). */
  priorRepairs?: InvariantRepair[];
}

const SAFE_MEDIA_URL_RE = /^(?:\/|https?:\/\/|\/\/|data:|blob:|#)/i;

function isBareRelativeMediaUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return !SAFE_MEDIA_URL_RE.test(trimmed);
}

function extractCssUrls(value: string | undefined): string[] {
  if (!value || !value.includes('url(')) return [];
  const out: string[] = [];
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    const candidate = match[2]?.trim();
    if (candidate) out.push(candidate);
  }
  return out;
}

/**
 * Invariant I4 — Authoritative `settledGeometry` reconciliation for `timeTracks`
 * vs `scrollTracks`.
 *
 * Enforces three symmetric geometric consistency rules against `settledGeometry`:
 *  - I4a (post-trigger vs `t.to` with scroll track): a one-shot `timeTrack`
 *    MUST NOT override a scroll-driven `translateX`/`translateY` track when any
 *    `afterStop` (`sg.progress > triggerProgress + 0.01`) contradicts `t.to`
 *    by `> 4px` (e.g. reversing show/hide navbars).
 *  - I4b (pre-trigger vs `t.from` with scroll track): a scroll-triggered
 *    `timeTrack` (`triggerProgress > 0.01`) MUST NOT shadow a scroll track when
 *    a non-zero `beforeStop` (`0.01 < sg.progress < triggerProgress - 0.01`)
 *    already moved away from `t.from` by `> 4px` (e.g. navbar hiding at s=0.25
 *    while timeTrack claims trigger at s=0.50).
 *  - I4c (zero net delta without scroll track): a scroll-triggered `timeTrack`
 *    claiming `|t.to - t.from| > 4px` with no scroll track MUST NOT survive when
 *    scroll-invariant `settledGeometry` across `beforeStops` and ALL `afterStops`
 *    proves the element never displaced (`|pos(after) - pos(before)| <= 2px`).
 */
export function reconcileTimeTracksAgainstSettled(
  spec: STDIRSpec,
  trace?: ProbeOutput,
): InvariantRepair[] {
  const repairs: InvariantRepair[] = [];
  const timeTracks = spec.timeTracks;
  if (!timeTracks || timeTracks.length === 0) return repairs;
  const settledGeoms = trace?.metadata.settledGeometry ?? [];
  if (settledGeoms.length === 0) return repairs;

  const scrollTrackKeys = new Set<string>();
  for (const tl of spec.kinetics ?? []) {
    for (const tr of tl.tracks) {
      scrollTrackKeys.add(`${tr.targetId}:${tr.property}`);
    }
  }

  const traceById = new Map<string, CompactElement>();
  for (const el of trace?.elements ?? []) traceById.set(el.id, el);

  const fixedOrInFixed = new Set<string>();
  const stickyOrInSticky = new Set<string>();
  const markPositionContext = (node: STDIRNode, inFixed: boolean, inSticky: boolean): void => {
    const nextFixed = inFixed || node.layout?.position === 'fixed';
    const nextSticky = inSticky || node.layout?.position === 'sticky';
    if (nextFixed) fixedOrInFixed.add(node.id);
    if (nextSticky) stickyOrInSticky.add(node.id);
    for (const child of node.children) markPositionContext(child, nextFixed, nextSticky);
  };
  markPositionContext(spec.root, false, false);

  const isHorizontalScroll = trace?.metadata.scrollDriver?.driver === 'x-window';

  const kept = timeTracks.filter((t) => {
    if (t.property !== 'translateX' && t.property !== 'translateY') return true;
    const axis = t.property === 'translateX' ? 0 : 1;
    const triggerProgress = t.trigger?.kind === 'scroll' ? t.trigger.progress : 0;
    const hasScrollTrack = scrollTrackKeys.has(`${t.targetId}:${t.property}`);

    if (hasScrollTrack) {
      // I4a: post-trigger stops contradicting `t.to`
      const afterStops = settledGeoms.filter(
        (sg) => sg.progress > triggerProgress + 0.01 && Boolean(sg.boxes?.[t.targetId]),
      );
      const contradictingAfter = afterStops.find((sg) => {
        const box = sg.boxes[t.targetId]!;
        const disp = (box.rendered?.[axis] ?? 0) - (box.layout?.[axis] ?? 0);
        return Math.abs(disp - t.to) > 4;
      });
      if (contradictingAfter) {
        const box = contradictingAfter.boxes[t.targetId]!;
        const disp = Math.round(((box.rendered?.[axis] ?? 0) - (box.layout?.[axis] ?? 0)) * 10) / 10;
        repairs.push({
          code: 'I4_SETTLED_TIME_TRACK_CONFLICT',
          nodeId: t.targetId,
          detail: `dropped one-shot timeTrack ${t.property} (to=${t.to}) contradicting settledGeometry disp=${disp}px at s=${contradictingAfter.progress}`,
        });
        return false;
      }

      // I4b: non-zero pre-trigger stops contradicting `t.from`
      if (t.trigger?.kind === 'scroll' && triggerProgress > 0.01) {
        const beforeStops = settledGeoms.filter(
          (sg) => sg.progress > 0.01 && sg.progress < triggerProgress - 0.01 && Boolean(sg.boxes?.[t.targetId]),
        );
        const contradictingBefore = beforeStops.find((sg) => {
          const box = sg.boxes[t.targetId]!;
          const disp = (box.rendered?.[axis] ?? 0) - (box.layout?.[axis] ?? 0);
          return Math.abs(disp - t.from) > 4;
        });
        if (contradictingBefore) {
          const box = contradictingBefore.boxes[t.targetId]!;
          const disp = Math.round(((box.rendered?.[axis] ?? 0) - (box.layout?.[axis] ?? 0)) * 10) / 10;
          repairs.push({
            code: 'I4_SETTLED_TIME_TRACK_CONFLICT',
            nodeId: t.targetId,
            detail: `dropped one-shot timeTrack ${t.property} (from=${t.from} @ s=${triggerProgress}) contradicting pre-trigger settledGeometry disp=${disp}px at s=${contradictingBefore.progress}`,
          });
          return false;
        }
      }
      return true;
    }

    // I4c: scroll-triggered timeTrack with NO scroll track where scroll-invariant
    // settledGeometry proves zero net displacement across `triggerProgress`.
    if (t.trigger?.kind === 'scroll' && triggerProgress > 0.01 && Math.abs(t.to - t.from) > 4) {
      const el = traceById.get(t.targetId);
      const isFixed = fixedOrInFixed.has(t.targetId) || el?.style?.pos === 'fixed';
      const isStickyOrPinned = stickyOrInSticky.has(t.targetId) || el?.style?.pos === 'sticky' || Boolean(el?.pin?.length);
      const canMeasureInvariantPos =
        (axis === 0 && !isHorizontalScroll) ||
        (axis === 1 && (isFixed || !isStickyOrPinned));
      if (canMeasureInvariantPos) {
        const invariantPos = (sg: (typeof settledGeoms)[number]): number => {
          const box = sg.boxes[t.targetId]!;
          if (axis === 0) return box.rendered?.[0] ?? 0;
          return isFixed ? (box.rendered?.[1] ?? 0) : (box.rendered?.[1] ?? 0) + (sg.scrollY ?? 0);
        };
        const beforeStops = settledGeoms.filter(
          (sg) => sg.progress < triggerProgress - 0.01 && Boolean(sg.boxes?.[t.targetId]),
        );
        const afterStops = settledGeoms.filter(
          (sg) => sg.progress >= triggerProgress - 0.01 && Boolean(sg.boxes?.[t.targetId]),
        );
        if (beforeStops.length > 0 && afterStops.length > 0) {
          const basePos = invariantPos(beforeStops[0]!);
          const allStationary = afterStops.every((sg) => Math.abs(invariantPos(sg) - basePos) <= 2);
          if (allStationary) {
            const claimed = Math.round((t.to - t.from) * 10) / 10;
            repairs.push({
              code: 'I4_SETTLED_TIME_TRACK_CONFLICT',
              nodeId: t.targetId,
              detail: `dropped phantom scroll timeTrack ${t.property} (from=${t.from} to=${t.to}, delta=${claimed}px @ s=${triggerProgress}): settledGeometry stationary across ${afterStops.length} post-trigger stops`,
            });
            return false;
          }
        }
      }
    }

    return true;
  });

  if (kept.length > 0) {
    spec.timeTracks = kept;
  } else {
    delete spec.timeTracks;
  }
  return repairs;
}

/**
 * STAGE116 — Unified, idempotent Post-Build Invariants & Reconciliation Engine.
 *
 * Enforces cross-cutting semantic & geometric contracts across the final
 * `STDIRSpec` right before `validateSTDIR(spec)`:
 *  - I1 (`I1_TEXT_FILL_RENDERABILITY`): strips bare `textFill: 'transparent'`
 *    lacking both `textStroke` and `backgroundImage` (prevents invisible headings).
 *  - I2 (`I2_HIDDEN_CANVAS_INTEGRITY`): restores `visibility: 'hidden'` on
 *    `<canvas>` elements proven `hid === 1` with zero visible states (and not
 *    interaction-owned).
 *  - I3 (`I3_FIXED_S0_POSE_CONSISTENCY`): prevents double-applied static
 *    transform translation on viewport-fixed root nodes whose `top`/`left`
 *    inset still holds post-transform `rect` at `s = 0`.
 *  - I4 (`I4_SETTLED_TIME_TRACK_CONFLICT`): drops one-shot `translateX`/`translateY`
 *    `timeTracks` contradicting `settledGeometry` when a scroll track exists.
 *  - I5 (`I5_RELATIVE_MEDIA_URL`): flags any bare relative media URL remaining
 *    in `src`, `poster`, `backgroundImage`, or `canvasFrames`.
 *  - I6 (`I6_STRUCTURAL_TELEMETRY`): reports `duplicateTextNodes` and
 *    `lockedCompensationTracks`.
 */
export function reconcileAndAuditSTDIR(
  spec: STDIRSpec,
  trace?: ProbeOutput,
  options: ReconcileSTDIROptions = {},
): InvariantAuditReport {
  const repairs: InvariantRepair[] = [...(options.priorRepairs ?? [])];
  const warnings: InvariantWarning[] = [];

  // Index source elements if trace is available.
  const traceById = new Map<string, CompactElement>();
  for (const el of trace?.elements ?? []) {
    traceById.set(el.id, el);
  }

  // Interaction-owned visibility/opacity nodes (must not be re-hidden by I2)
  // and registered interaction controls (must stay clickable for native hit-test, I7).
  const interactionOwnedVis = new Set<string>();
  const interactionControlIds = new Set<string>();
  for (const graph of spec.interactions ?? []) {
    for (const edge of graph.transitions) {
      interactionControlIds.add(edge.controlId);
    }
    for (const state of Object.values(graph.states)) {
      for (const [id, value] of Object.entries(state)) {
        if ('visibility' in value.style || 'opacity' in value.style) {
          interactionOwnedVis.add(id);
        }
      }
    }
  }

  // Ancestors of registered interaction controls (excluding root): if an
  // ancestor already establishes a low z-index stacking context (e.g. zi=1)
  // while synthetic depth-1 siblings receive z-[10], lift that ancestor to 20
  // so source stacking order (zi=1 > zi=auto) is preserved.
  const interactionControlAncestors = new Set<string>();
  if (interactionControlIds.size > 0) {
    const markControlAncestors = (node: STDIRNode): boolean => {
      let hasControl = interactionControlIds.has(node.id);
      for (const child of node.children) {
        if (markControlAncestors(child)) hasControl = true;
      }
      if (hasControl && !interactionControlIds.has(node.id) && node.id !== spec.root.id) {
        interactionControlAncestors.add(node.id);
      }
      return hasControl;
    };
    markControlAncestors(spec.root);
  }

  // Nodes with an active translateX/translateY scroll-track (GSAP owns their transform).
  const scrollTranslatedIds = new Set<string>();
  for (const tl of spec.kinetics ?? []) {
    for (const tr of tl.tracks) {
      if (tr.property === 'translateX' || tr.property === 'translateY') {
        scrollTranslatedIds.add(tr.targetId.replace(/__wrap$/, ''));
      }
    }
  }

  // Run I4 (idempotent if already executed earlier in buildSTDIR).
  repairs.push(...reconcileTimeTracksAgainstSettled(spec, trace));

  const checkFixedPose = options.measuredInset !== 'post-transform';

  const walk = (node: STDIRNode, insideFixedOrSticky: boolean): void => {
    const visual = node.visual;
    const el = traceById.get(node.id);

    // ── I1: Renderability of transparent textFill ──────────────────────────
    if (visual?.textFill === 'transparent' && !visual.textStroke && !visual.backgroundImage) {
      delete visual.textFill;
      repairs.push({
        code: 'I1_TEXT_FILL_RENDERABILITY',
        nodeId: node.id,
        detail: 'removed bare textFill="transparent" lacking textStroke or backgroundImage',
      });
    }

    // ── I2: Hidden canvas integrity ────────────────────────────────────────
    if (
      el &&
      node.tag === 'canvas' &&
      el.hid === 1 &&
      !el.states.some((s) => s.v === 1) &&
      !interactionOwnedVis.has(node.id) &&
      visual?.visibility !== 'hidden'
    ) {
      node.visual = { ...(node.visual ?? {}), visibility: 'hidden' };
      repairs.push({
        code: 'I2_HIDDEN_CANVAS_INTEGRITY',
        nodeId: node.id,
        detail: 'restored visibility="hidden" on canvas with hid=1 and zero visible scroll states',
      });
    }

    // ── I3: Fixed element s = 0 pose consistency (anti-double-translate) ───
    if (
      checkFixedPose &&
      !insideFixedOrSticky &&
      node.layout?.position === 'fixed' &&
      node.layout.inset &&
      visual?.transform &&
      el &&
      !scrollTranslatedIds.has(node.id)
    ) {
      const staticT = staticTranslateOfTransform(visual.transform);
      if (staticT && (Math.abs(staticT[0]) > 2 || Math.abs(staticT[1]) > 2)) {
        const topMatch = /\btop-\[(-?[\d.]+)px\]/.exec(node.layout.inset);
        const leftMatch = /\bleft-\[(-?[\d.]+)px\]/.exec(node.layout.inset);
        if (topMatch && leftMatch) {
          const insetY = Number.parseFloat(topMatch[1]!);
          const insetX = Number.parseFloat(leftMatch[1]!);
          const rectX = el.rect[0];
          const rectY = el.rect[1];
          // Double-apply signature: inset still equals post-transform rect[0..1],
          // so applying staticT on top would shift the box to rect + staticT.
          const insetMatchesPostRect =
            Math.abs(insetX - rectX) <= 2 && Math.abs(insetY - rectY) <= 2;
          if (insetMatchesPostRect) {
            const preX = Math.round(insetX - staticT[0]);
            const preY = Math.round(insetY - staticT[1]);
            node.layout.inset = node.layout.inset
              .replace(/\btop-\[-?[\d.]+px\]/, `top-[${preY}px]`)
              .replace(/\bleft-\[-?[\d.]+px\]/, `left-[${preX}px]`);
            repairs.push({
              code: 'I3_FIXED_S0_POSE_CONSISTENCY',
              nodeId: node.id,
              detail: `subtracted static translate (${Math.round(staticT[0])}, ${Math.round(staticT[1])}) from fixed inset (${insetX}, ${insetY}) -> (${preX}, ${preY})`,
            });
          }
        }
      }
    }

    // ── I7: Interaction control clickability & z-order ─────────────────────
    if (interactionControlIds.has(node.id)) {
      if (visual?.pointerEvents === 'none') {
        delete visual.pointerEvents;
        repairs.push({
          code: 'I7_INTERACTION_CONTROL_CLICKABILITY',
          nodeId: node.id,
          detail: 'removed pointerEvents="none" on registered interaction control so native hit-test succeeds',
        });
      }
      if (
        node.layout &&
        node.layout.position !== 'fixed' &&
        (node.layout.zIndex === undefined || node.layout.zIndex < 20)
      ) {
        const prevZ = node.layout.zIndex;
        if (!node.layout.position) node.layout.position = 'relative';
        node.layout.zIndex = 20;
        repairs.push({
          code: 'I7_INTERACTION_CONTROL_CLICKABILITY',
          nodeId: node.id,
          detail: `elevated interaction control zIndex (${prevZ ?? 'auto'} -> 20) above synthetic z-[10] sibling containers`,
        });
      }
    } else if (
      interactionControlAncestors.has(node.id) &&
      node.layout &&
      node.layout.position !== 'fixed' &&
      node.layout.zIndex !== undefined &&
      node.layout.zIndex < 20
    ) {
      const prevZ = node.layout.zIndex;
      node.layout.zIndex = 20;
      repairs.push({
        code: 'I7_INTERACTION_CONTROL_CLICKABILITY',
        nodeId: node.id,
        detail: `elevated interaction control stacking ancestor zIndex (${prevZ} -> 20) so synthetic z-[10] siblings cannot occlude controls`,
      });
    }

    // ── I5: Bare relative media URL audit (diagnostic warning) ─────────────
    if (visual) {
      if (isBareRelativeMediaUrl(visual.src)) {
        warnings.push({
          code: 'I5_RELATIVE_MEDIA_URL',
          nodeId: node.id,
          detail: `bare relative visual.src="${visual.src}"`,
        });
      }
      if (isBareRelativeMediaUrl(visual.poster)) {
        warnings.push({
          code: 'I5_RELATIVE_MEDIA_URL',
          nodeId: node.id,
          detail: `bare relative visual.poster="${visual.poster}"`,
        });
      }
      for (const bgUrl of extractCssUrls(visual.backgroundImage)) {
        if (isBareRelativeMediaUrl(bgUrl)) {
          warnings.push({
            code: 'I5_RELATIVE_MEDIA_URL',
            nodeId: node.id,
            detail: `bare relative visual.backgroundImage url="${bgUrl}"`,
          });
        }
      }
      for (const frame of visual.canvasFrames ?? []) {
        if (isBareRelativeMediaUrl(frame.src)) {
          warnings.push({
            code: 'I5_RELATIVE_MEDIA_URL',
            nodeId: node.id,
            detail: `bare relative canvasFrames[].src="${frame.src}"`,
          });
        }
      }
    }

    const nextFixed =
      insideFixedOrSticky ||
      node.layout?.position === 'fixed' ||
      node.layout?.position === 'sticky';
    for (const child of node.children) {
      walk(child, nextFixed);
    }
  };

  walk(spec.root, false);

  // ── I6: Structural telemetry ───────────────────────────────────────────────
  const duplicateTextNodes = findDuplicateTextNodes(spec);
  const lockedCompensationTracks = findLockedCompensationTracks(spec);

  return {
    repairs,
    warnings,
    duplicateTextNodes,
    lockedCompensationTracks,
  };
}
