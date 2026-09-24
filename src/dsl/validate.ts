import type { STDIRPivot, STDIRSpec, STDIRTrack } from './types.js';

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
    if (offset !== undefined && !/^[0-9]+px$/.test(offset)) {
      const axis = index === 0 ? 'offsetX' : 'offsetY';
      errors.push(`${node.id}: ${axis} "${offset}" must match ^[0-9]+px$ (negative offsets are forbidden)`);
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

  return { valid: errors.length === 0, errors, warnings };
}
