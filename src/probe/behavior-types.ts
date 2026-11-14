/** Explicit, bounded interaction coverage; selectors are supplied by the operator. */
/**
 * Replayable computed properties. `position` is deliberately excluded: the
 * reference's static/absolute swap depends on wrapper flow that pruning
 * removes, so replaying it teleports the node (Mistral slide → x=0 overlap).
 * Position evidence stays in the scroll-state channel (`ps`).
 * `height` is the used box (px). Replay writes it inline so an accordion
 * that opens only by growing — not by display/opacity — is visible.
 */
export const BEHAVIOR_STYLES = ['opacity', 'transform', 'visibility', 'display', 'color', 'backgroundColor', 'height'] as const;
export type BehaviorStyle = (typeof BEHAVIOR_STYLES)[number];
export const BEHAVIOR_ATTRIBUTES = ['aria-selected', 'aria-expanded', 'aria-hidden', 'data-active', 'data-open'] as const;
export type BehaviorAttribute = (typeof BEHAVIOR_ATTRIBUTES)[number];

export interface InteractionPlan {
  id: string;
  scope: string;
  initial: string;
  /** Optional local control clicks to establish the initial state. */
  setup?: string[];
  targets: Record<string, {
    selector: string;
    /** Pick the (index+1)-th match when repeated utility classes make a unique selector impractical. */
    index?: number;
    styles?: BehaviorStyle[];
    attributes?: BehaviorAttribute[];
    /** Preserve renderable descendants, including opacity-zero slide content. */
    subtree?: boolean;
  }>;
  /** Ordered, measured edges. Unrecorded edges are never invented. */
  steps: Array<{ control: string; from: string; to: string }>;
  settleMs?: number;
}

export interface BehaviorValue {
  style: Partial<Record<BehaviorStyle, string>>;
  attributes: Partial<Record<BehaviorAttribute, string | null>>;
}
export interface BehaviorFrame {
  t: number;
  values: Record<string, BehaviorValue>;
}
export interface InteractionRecording {
  id: string;
  scopeId: string;
  initial: string;
  states: Record<string, Record<string, BehaviorValue>>;
  transitions: Array<{ controlId: string; from: string; to: string; frames: BehaviorFrame[] }>;
}

export interface NodeBinding { id: string; selector: string; tag: string }
export interface TimeObservation {
  targetId: string;
  trigger: { kind: 'load' } | { kind: 'scroll'; progress: number };
  /** Separate windows: no interpolation between loads, scroll positions or clicks. */
  samples: Array<{ t: number; opacity: number; x: number; y: number }>;
}
