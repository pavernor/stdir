import type { STDIRNode, STDIRSpec } from '../dsl/types.js';
import { relativeLuminance } from '../dsl/build-stdir.js';
import { isVoidTag, mapLayout, mapSizing, mapTypography, mapVisual, resolveTag, rootClasses } from './tailwind-mapper.js';
import { buildKineticsModule } from './gsap-builder.js';

export interface CompileResult {
  source: string;
  nodeCount: number;
  wrapperCount: number;
  timelineCount: number;
  trackCount: number;
}

function escapeContent(content: string): string {
  return JSON.stringify(content);
}

function joinClasses(parts: string[]): string {
  return parts.filter(Boolean).join(' ');
}

function countNodes(node: STDIRNode): number {
  return node.children.reduce((sum, child) => sum + countNodes(child), 1);
}

const TEXT_STACK_ROLES = new Set(['text', 'button']);
const TEXT_STACK_MAX_GAP = 220;

function textStackTop(node: STDIRNode): number | null {
  if (!TEXT_STACK_ROLES.has(node.role)) return null;
  if (node.children.length > 0) return null;
  if (node.layout?.position !== 'absolute') return null;
  const match = /top-\[(-?\d+(?:\.\d+)?)px\]/.exec(node.layout.inset ?? '');
  if (!match) return null;
  const top = Number.parseFloat(match[1] ?? '');
  return Number.isFinite(top) ? top : null;
}

function horizontalInsetOf(node: STDIRNode): string {
  const match = /(right-\[[^\]]+\]|left-\[[^\]]+\])/.exec(node.layout?.inset ?? '');
  return match?.[1] ?? 'left-[0px]';
}

function toFlowChild(node: STDIRNode): STDIRNode {
  const layout = node.layout ?? {};
  const { position: _position, inset: _inset, zIndex: _zIndex, ...flowLayout } = layout;
  const next: STDIRNode = { ...node };
  if (Object.keys(flowLayout).length > 0) next.layout = flowLayout;
  else delete next.layout;
  return next;
}

export function coalesceTextStacks(node: STDIRNode): STDIRNode {
  const kids = (node.children ?? []).map((child) => coalesceTextStacks(child));
  const output: STDIRNode[] = [];
  let index = 0;

  while (index < kids.length) {
    const first = kids[index];
    const firstTop = first ? textStackTop(first) : null;
    if (!first || firstTop === null) {
      if (first) output.push(first);
      index += 1;
      continue;
    }

    const run: STDIRNode[] = [first];
    const runInset = horizontalInsetOf(first);
    let cursor = index + 1;
    while (cursor < kids.length) {
      const next = kids[cursor];
      const nextTop = next ? textStackTop(next) : null;
      if (!next || nextTop === null) break;
      const previousTop = textStackTop(run[run.length - 1] as STDIRNode);
      if (previousTop === null) break;
      const delta = nextTop - previousTop;
      if (delta <= 0 || delta > TEXT_STACK_MAX_GAP) break;
      if (horizontalInsetOf(next) !== runInset) break;
      run.push(next);
      cursor += 1;
    }

    if (run.length < 2) {
      output.push(first);
      index += 1;
      continue;
    }

    const deltas: number[] = [];
    for (let step = 1; step < run.length; step += 1) {
      const a = textStackTop(run[step - 1] as STDIRNode);
      const b = textStackTop(run[step] as STDIRNode);
      if (a !== null && b !== null) deltas.push(b - a);
    }
    const sorted = [...deltas].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1
      ? sorted[middle] ?? 16
      : ((sorted[middle - 1] ?? 16) + (sorted[middle] ?? 16)) / 2;
    const gap = Math.min(400, Math.max(0, Math.round(median)));

    const wrapper: STDIRNode = {
      id: `${first.id.replace(/__wrap$/, '')}__stack`,
      tag: 'div',
      kind: 'container',
      role: 'section',
      layout: {
        position: 'absolute',
        inset: `top-[${Math.round(firstTop)}px] ${horizontalInsetOf(first)}`,
        ...(first.layout?.zIndex !== undefined ? { zIndex: first.layout.zIndex } : {}),
        display: 'flex',
        direction: 'col',
        gap: `${gap}px`,
      },
      sizing: { width: 'max-content' },
      children: run.map(toFlowChild),
    };

    output.push(wrapper);
    index = cursor;
  }

  return { ...node, children: output };
}

function mediaClasses(tag: string, role: string, spec: STDIRSpec): string[] {
  const isDarkGround = spec.theme.colors.ground ? relativeLuminance(spec.theme.colors.ground) < 0.5 : true;
  if (tag === 'video') {
    if (role === 'media' && !isDarkGround) {
      return ['bg-gradient-to-br', 'from-slate-900', 'via-neutral-900', 'to-indigo-950', 'border', 'border-white/10', 'rounded-3xl', 'shadow-2xl', 'object-cover'];
    }
    return isDarkGround
      ? ['bg-gradient-to-br', 'from-neutral-800', 'to-neutral-900', 'border', 'border-white/15', 'rounded-2xl', 'shadow-xl', 'object-cover']
      : ['bg-gradient-to-br', 'from-slate-100', 'to-slate-200', 'border', 'border-slate-300/60', 'rounded-2xl', 'shadow-md', 'object-cover'];
  }
  if (isVoidTag(tag)) {
    return isDarkGround
      ? ['bg-gradient-to-br', 'from-neutral-800', 'to-neutral-900', 'border', 'border-white/10', 'rounded-2xl', 'shadow-lg', 'object-cover']
      : ['bg-gradient-to-br', 'from-neutral-100', 'to-neutral-200', 'border', 'border-neutral-200', 'rounded-2xl', 'shadow-sm', 'object-cover'];
  }
  return [];
}

export function compileReact(spec: STDIRSpec): CompileResult {
  const kinetics = buildKineticsModule(spec);
  const root = coalesceTextStacks(spec.root);
  const wrapIds = kinetics.wrapIds;
  let wrapperCount = 0;

  const renderNode = (node: STDIRNode, depth: number): string => {
    const pad = '  '.repeat(depth + 2);
    const innerPad = '  '.repeat(depth + 3);
    const tag = resolveTag(node);
    const animated = spec.kinetics.some((timeline) =>
      timeline.tracks.some((track) => track.targetId === node.id),
    );
    const classes = joinClasses([
      ...mapVisual(node.visual, spec.theme),
      ...mapLayout(node.layout),
      ...mapSizing(node.sizing),
      ...mapTypography(node.typography),
      ...mediaClasses(tag, node.role, spec),
      ...(node.role === 'button' && node.children.length === 0 ? ['rounded-full', 'flex', 'items-center', 'justify-center'] : []),
      ...(animated ? ['transform-gpu', 'will-change-transform'] : []),
    ]);
    const classAttr = classes.length > 0 ? ` className="${classes}"` : '';
    const dataAttr = ` data-node="${node.id}"`;
    // Fase 4.5: display runs must use the authentic display family, not the body
    // stack (condensed/display faces are up to 2x narrower - see GBP ablation).
    const displayFamily = spec.theme.typography.displayFamily;
    const fontFamilyStyle = node.typography?.fontRole === 'display' && displayFamily
      ? ` style={{ fontFamily: "'${displayFamily.replace(/'/g, '')}', system-ui, sans-serif" }}`
      : node.typography?.fontRole === 'mono'
        ? ' style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}'
        : '';

    const openTag = (extra: string): string =>
      `${pad}<${tag}${dataAttr}${classAttr}${tag === 'button' ? ' type="button"' : ''}${fontFamilyStyle}${extra}`;
    const childrenJsx = node.children.map((child) => renderNode(child, depth + 1)).join('\n');
    const altAttr = ` alt=${escapeContent(node.content ?? '')}`;
    const contentLine = node.content ? `${innerPad}${escapeContent(node.content)}` : '';

    let element: string;
    if (isVoidTag(tag)) {
      const srcAttr = ` src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E"`;
      element = `${openTag(srcAttr + altAttr)} />`;
    } else if (tag === 'video') {
      element = `${openTag(' muted playsInline')} />`;
    } else if (node.children.length > 0 && contentLine) {
      element = `${openTag('')}>\n${contentLine}\n${childrenJsx}\n${pad}</${tag}>`;
    } else if (node.children.length > 0) {
      element = `${openTag('')}>\n${childrenJsx}\n${pad}</${tag}>`;
    } else if (node.content) {
      element = `${openTag('')}>{${escapeContent(node.content)}}</${tag}>`;
    } else {
      element = `${openTag('')}></${tag}>`;
    }

    if (wrapIds.has(node.id)) {
      wrapperCount += 1;
      return `${pad}<div data-node="${node.id}__wrap" className="transform-gpu will-change-transform">\n${element}\n${pad}</div>`;
    }
    return element;
  };

  const rootChildren = root.children.map((child) => renderNode(child, 1)).join('\n');

  const docHeight = spec.metadata?.totalScrollHeight;
  const bodyFamily = spec.theme.typography.bodyFamily;
  const scopeStyle = [
    docHeight ? `minHeight: ${docHeight}` : '',
    bodyFamily ? `fontFamily: "'${bodyFamily.replace(/'/g, '')}', system-ui, sans-serif"` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const scopeStyleAttr = scopeStyle.length > 0 ? ` style={{ ${scopeStyle} }}` : '';

  const source = [
    '/* Generated by the OpenCode ST-DIR lowering compiler. Do not edit by hand. */',
    'import { useEffect, useRef } from "react";',
    ...kinetics.source.split('\n'),
    '',
    'export default function GeneratedPage() {',
    '  const scopeRef = useRef<HTMLDivElement | null>(null);',
    '',
    '  useEffect(() => {',
    '    applyKinetics(scopeRef.current, KINETICS);',
    '  }, []);',
    '',
    '  return (',
    `    <div ref={scopeRef} className=${JSON.stringify(joinClasses(rootClasses(spec.theme)))}${scopeStyleAttr}>`,
    rootChildren,
    '    </div>',
    '  );',
    '}',
    '',
  ].join('\n');

  return {
    source,
    nodeCount: countNodes(root),
    wrapperCount,
    timelineCount: kinetics.timelineCount,
    trackCount: kinetics.trackCount,
  };
}
