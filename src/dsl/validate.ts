import type { STDIRPivot, STDIRSpec, STDIRTrack } from './types.js';
import { BEHAVIOR_ATTRIBUTES, BEHAVIOR_STYLES, type BehaviorValue } from '../probe/behavior-types.js';
import { validateSceneIR } from '../scene/validate.js';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const ROLES = new Set(['section', 'grid', 'hero', 'card', 'text', 'media', 'button']);
const KINDS = new Set(['container', 'leaf']);
const TRACK_PROPERTIES = new Set(['translateY', 'translateX', 'translateZ', 'scale', 'scaleX', 'scaleY', 'scaleZ', 'opacity', 'rotate', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY', 'clipPath', 'backgroundColor', 'color']);

function collectIds(node: STDIRSpec['root'], ids: Set<string>, path: string, errors: string[]): void {
  if (!node || typeof node !== 'object') {
    errors.push(`${path}: node is not an object`);
    return;
  }
  if (typeof node.id !== 'string' || node.id.length === 0) {
    errors.push(`${path}: missing id`);
  } else if (ids.has(node.id)) {
    errors.push(`${path}: duplicate node id "${node.id}"`);
  } else {
    ids.add(node.id);
  }
  if (!KINDS.has(node.kind)) errors.push(`${node.id}: invalid kind "${String(node.kind)}"`);
  if (!ROLES.has(node.role)) errors.push(`${node.id}: invalid role "${String(node.role)}"`);
  const offsets = [node.sizing?.offsetX, node.sizing?.offsetY];
  for (const [index, offset] of offsets.entries()) {
    if (offset !== undefined && !/^-?[0-9]+px$/.test(offset)) {
      const axis = index === 0 ? 'offsetX' : 'offsetY';
      errors.push(`${node.id}: ${axis} "${offset}" must match ^-?[0-9]+px$ (finite px offset required; negative is valid measured geometry — an element can sit above/left of its anchor)`);
    }
  }
  if (!Array.isArray(node.children)) {
    errors.push(`${node.id}: children must be an array`);
    return;
  }
  node.children.forEach((child, index) => collectIds(child, ids, `${path}/${index}`, errors));
}

function validatePivots(track: STDIRTrack, timelineId: string, errors: string[], warnings: string[]): void {
  if (!TRACK_PROPERTIES.has(track.property)) {
    errors.push(`${timelineId}: invalid track property "${String(track.property)}"`);
  }
  if (!Array.isArray(track.pivots) || track.pivots.length === 0) {
    errors.push(`${timelineId}: track ${track.targetId}/${track.property} has no pivots`);
    return;
  }
  let previous = -1;
  track.pivots.forEach((pivot: STDIRPivot, index: number) => {
    if (typeof pivot.progress !== 'number' || pivot.progress < 0 || pivot.progress > 1) {
      errors.push(`${timelineId}: pivot ${index} progress out of [0,1]`);
    }
    if (pivot.progress < previous) {
      errors.push(`${timelineId}: pivots not sorted by progress at index ${index}`);
    }
    previous = pivot.progress;
    if (pivot.value === undefined) {
      errors.push(`${timelineId}: pivot ${index} missing value`);
    }
  });
  if (track.pivots.length === 1) {
    warnings.push(`${timelineId}: single-pivot track ${track.targetId}/${track.property} is static`);
  }
}

export function validateSTDIR(spec: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!spec || typeof spec !== 'object') {
    return { valid: false, errors: ['spec is not an object'], warnings };
  }
  const candidate = spec as STDIRSpec;

  if (candidate.version !== '2.0') errors.push('version must be "2.0"');

  const theme = candidate.theme;
  if (!theme || typeof theme !== 'object') {
    errors.push('missing theme');
  } else {
    const colors = theme.colors;
    if (!colors || !colors.ground || !colors.ink || !colors.accent) {
      errors.push('theme.colors requires ground, ink, accent');
    }
    const typography = theme.typography;
    if (!typography || !typography.displayFamily || !typography.bodyFamily || !Array.isArray(typography.typeScale)) {
      errors.push('theme.typography requires displayFamily, bodyFamily, typeScale');
    } else if (typography.typeScale.length < 2) {
      warnings.push('theme.typography.typeScale has fewer than 2 entries');
    }
    if (typeof theme.scaleRange !== 'number' || Number.isNaN(theme.scaleRange)) {
      errors.push('theme.scaleRange must be a number');
    } else if (theme.scaleRange < 10) {
      warnings.push(`theme.scaleRange=${theme.scaleRange} below the M4 >= 10.0 target`);
    }
  }

  if (!candidate.root || typeof candidate.root !== 'object') {
    errors.push('missing root node');
  } else {
    const ids = new Set<string>();
    collectIds(candidate.root, ids, 'root', errors);
    for (const track of candidate.timeTracks ?? []) {
      if (!ids.has(track.targetId)) errors.push(`timeTracks: missing target ${track.targetId}`);
      if (!['opacity', 'translateX', 'translateY'].includes(track.property)) errors.push('timeTracks: unsupported property');
      if (![track.from, track.to, track.durationMs, track.delayMs].every(Number.isFinite) || track.durationMs <= 0 || track.delayMs < 0) errors.push('timeTracks: invalid timing/value');
      if (track.trigger && track.trigger.kind !== 'load' && (track.trigger.kind !== 'scroll' || !Number.isFinite(track.trigger.progress) || track.trigger.progress < 0 || track.trigger.progress > 1)) errors.push('timeTracks: invalid trigger');
      if (track.samples) {
        if (track.samples.length < 2 || track.samples[0]?.t !== 0 || track.samples.at(-1)?.t !== track.durationMs) errors.push('timeTracks: sample duration mismatch');
        track.samples.forEach((point, i) => { if (!Number.isFinite(point.t) || !Number.isFinite(point.value) || point.t < 0 || (i > 0 && point.t <= track.samples![i - 1]!.t)) errors.push('timeTracks: invalid sample sequence'); });
      }
    }
    const graphIds = new Set<string>();
    for (const graph of candidate.interactions ?? []) {
      if (!graph.id || graphIds.has(graph.id) || !ids.has(graph.scopeId)) errors.push('interactions: invalid graph id/scope');
      graphIds.add(graph.id);
      if (!graph.states?.[graph.initial] || !Array.isArray(graph.transitions) || !graph.transitions.length) { errors.push(`${graph.id}: missing initial state/transitions`); continue; }
      const targetIds = Object.keys(graph.states[graph.initial]!);
      const valuesValid = (values: Record<string, BehaviorValue>) => {
        if (!values || Object.keys(values).length !== targetIds.length) { errors.push(`${graph.id}: state target coverage mismatch`); return; }
        for (const id of targetIds) {
          const value = values[id];
          if (!ids.has(id) || !value?.style || !value.attributes) { errors.push(`${graph.id}: missing target/value ${id}`); continue; }
          for (const [key, v] of Object.entries(value.style)) if (!BEHAVIOR_STYLES.includes(key as typeof BEHAVIOR_STYLES[number]) || typeof v !== 'string') errors.push(`${graph.id}: invalid style ${key}`);
          for (const [key, v] of Object.entries(value.attributes)) if (!BEHAVIOR_ATTRIBUTES.includes(key as typeof BEHAVIOR_ATTRIBUTES[number]) || (v !== null && typeof v !== 'string')) errors.push(`${graph.id}: invalid attribute ${key}`);
        }
      };
      Object.values(graph.states).forEach(valuesValid);
      const edges = new Set<string>();
      const reachable = new Set([graph.initial]);
      for (const edge of graph.transitions) {
        const key = `${edge.from}/${edge.controlId}`;
        if (!ids.has(edge.controlId) || !graph.states[edge.from] || !graph.states[edge.to] || edges.has(key)) errors.push(`${graph.id}: invalid/ambiguous edge ${key}`);
        edges.add(key);
        if (!edge.frames?.length || edge.frames[0]?.t !== 0) { errors.push(`${graph.id}: missing transition frames`); continue; }
        edge.frames.forEach((frame, i) => {
          if (!Number.isFinite(frame.t) || frame.t < 0 || (i > 0 && frame.t < edge.frames[i - 1]!.t)) errors.push(`${graph.id}: invalid frame time`);
          valuesValid(frame.values);
        });
      }
      for (let i = 0; i < Object.keys(graph.states).length; i++) for (const edge of graph.transitions) if (reachable.has(edge.from)) reachable.add(edge.to);
      if (Object.keys(graph.states).some(s => !reachable.has(s))) errors.push(`${graph.id}: unreachable state`);
    }

    if (!Array.isArray(candidate.kinetics)) {
      errors.push('kinetics must be an array');
    } else {
      const timelineIds = new Set<string>();
      candidate.kinetics.forEach((timeline, index) => {
        const label = `kinetics[${index}]`;
        if (!timeline || typeof timeline.id !== 'string' || timeline.id.length === 0) {
          errors.push(`${label}: missing id`);
          return;
        }
        if (timelineIds.has(timeline.id)) errors.push(`${label}: duplicate timeline id "${timeline.id}"`);
        timelineIds.add(timeline.id);
        if (typeof timeline.triggerId !== 'string' || timeline.triggerId.length === 0) {
          errors.push(`${timeline.id}: missing triggerId`);
        } else if (!ids.has(timeline.triggerId.replace(/__wrap$/, ''))) {
          errors.push(`${timeline.id}: triggerId "${timeline.triggerId}" does not resolve to a node`);
        }
        if (typeof timeline.start !== 'string' || typeof timeline.end !== 'string') {
          errors.push(`${timeline.id}: start/end must be strings`);
        }
        if (!Array.isArray(timeline.tracks)) {
          errors.push(`${timeline.id}: tracks must be an array`);
          return;
        }
        timeline.tracks.forEach((track) => {
          if (!track || typeof track.targetId !== 'string') {
            errors.push(`${timeline.id}: track missing targetId`);
            return;
          }
          if (!ids.has(track.targetId.replace(/__wrap$/, ''))) {
            errors.push(`${timeline.id}: track targetId "${track.targetId}" does not resolve to a node`);
          }
          validatePivots(track, timeline.id, errors, warnings);
        });
      });
    }
  }

  if (candidate.scene !== undefined) {
    const sceneValidation = validateSceneIR(candidate.scene);
    for (const err of sceneValidation.errors) errors.push(`scene: ${err}`);
  }

  return { valid: errors.length === 0, errors, warnings };
}
