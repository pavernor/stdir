import type { STDIRLayout, STDIRNode, STDIRSizing, STDIRTheme, STDIRTypography } from '../dsl/types.js';

const FLUID_CLAMP_RE = /^clamp\(([^,]+),([^,]+),([^,]+)\)$/;

export function mapTypography(typography: STDIRTypography | undefined): string[] {
  if (!typography) return [];
  const classes: string[] = [];

  if (typography.fluidClamp) {
    const compact = typography.fluidClamp.replace(/\s+/g, '');
    if (FLUID_CLAMP_RE.test(compact)) classes.push(`text-[${compact}]`);
  }

  const weight = typography.fontWeight;
  if (weight === 700) classes.push('font-bold');
  else if (weight === 600) classes.push('font-semibold');
  else if (weight === 500) classes.push('font-medium');
  else if (weight === 300) classes.push('font-light');
  else if (weight !== undefined && weight !== 400) classes.push(`font-[${weight}]`);

  if (typography.lineHeight !== undefined) {
    classes.push(`leading-[${typography.lineHeight}]`);
  }

  // Fase 4.6: tracking/transform capture (Awwwards pages routinely use
  // -0.04em tracking and uppercase display runs; without these the glyph boxes
  // miss by tens of px). Values are em so they scale with the fluid clamp.
  if (typography.letterSpacing !== undefined && Math.abs(typography.letterSpacing) >= 0.0005) {
    classes.push(`tracking-[${typography.letterSpacing}em]`);
  }
  if (typography.textTransform) {
    classes.push(typography.textTransform);
  }

  if (typography.fontRole === 'mono') classes.push('font-mono');

  return classes;
}

export function mapSizing(sizing: STDIRSizing | undefined): string[] {
  if (!sizing) return [];
  const classes: string[] = [];
  if (sizing.width) classes.push(`w-[${sizing.width.replace(/\s+/g, '')}]`);
  if (sizing.maxWidth) classes.push(`max-w-[${sizing.maxWidth.replace(/\s+/g, '')}]`);
  if (sizing.minHeight) classes.push(`min-h-[${sizing.minHeight.replace(/\s+/g, '')}]`);
  if (sizing.containerType === 'inline-size') classes.push('[container-type:inline-size]');
  if (sizing.offsetY) classes.push(`mt-[${sizing.offsetY.replace(/\s+/g, '')}]`);
  if (sizing.offsetX) classes.push(`ml-[${sizing.offsetX.replace(/\s+/g, '')}]`);
  return classes;
}

export function mapLayout(layout: STDIRLayout | undefined): string[] {
  if (!layout) return [];
  const classes: string[] = [];

  if (layout.position === 'fixed') classes.push('fixed');
  else if (layout.position === 'absolute') classes.push('absolute');
  else if (layout.position === 'relative') classes.push('relative');
  else if (layout.position === 'sticky') classes.push('sticky');

  if (layout.inset) classes.push(layout.inset);
  if (layout.zIndex !== undefined) classes.push(`z-[${layout.zIndex}]`);

  if (layout.display === 'flex') {
    classes.push('flex', layout.direction === 'row' ? 'flex-row' : 'flex-col');
  } else if (layout.display === 'grid') {
    classes.push('grid');
    if (layout.columns) classes.push(`grid-cols-[${layout.columns.replace(/\s+/g, '')}]`);
  }

  if (layout.gap) classes.push(`gap-[${layout.gap.replace(/\s+/g, '')}]`);

  switch (layout.align) {
    case 'start': classes.push('items-start'); break;
    case 'center': classes.push('items-center'); break;
    case 'end': classes.push('items-end'); break;
    case 'stretch': classes.push('items-stretch'); break;
    default: break;
  }

  switch (layout.justify) {
    case 'start': classes.push('justify-start'); break;
    case 'center': classes.push('justify-center'); break;
    case 'end': classes.push('justify-end'); break;
    case 'between': classes.push('justify-between'); break;
    case 'around': classes.push('justify-around'); break;
    default: break;
  }

  return classes;
}

const SAFE_TAGS = new Set([
  'section', 'div', 'header', 'footer', 'nav', 'main', 'article', 'aside',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a',
  'button', 'img', 'video', 'figure', 'figcaption', 'blockquote', 'form',
]);
const VOID_TAGS = new Set(['img']);

export function resolveTag(node: STDIRNode): string {
  const tag = node.tag?.toLowerCase() ?? '';
  if (node.children.length > 0 && (tag === 'img' || tag === 'video')) return 'div';
  if (tag && SAFE_TAGS.has(tag)) return tag;
  if (node.role === 'button') return 'button';
  if (node.role === 'media') return 'img';
  if (node.role === 'text') return 'p';
  return 'div';
}

export function isVoidTag(tag: string): boolean {
  return VOID_TAGS.has(tag);
}

export function mapVisual(visual: STDIRNode['visual'], theme: STDIRTheme): string[] {
  if (!visual) return [];
  const classes: string[] = [];
  const color = visual.color ?? theme.colors.ink;
  const background = visual.background;
  classes.push(`text-[${color}]`);
  if (background) classes.push(`bg-[${background}]`);
  return classes;
}

export function rootClasses(theme: STDIRTheme): string[] {
  return ['relative', 'overflow-hidden', 'min-h-screen', 'w-full', `bg-[${theme.colors.ground}]`, `text-[${theme.colors.ink}]`];
}

