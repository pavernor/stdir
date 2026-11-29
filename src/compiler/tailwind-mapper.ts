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
  if (weight === 400) classes.push('font-normal');
  else if (weight === 700) classes.push('font-bold');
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
  if (typography.textAlign) {
    if (['left', 'center', 'right', 'justify', 'start', 'end'].includes(typography.textAlign)) {
      classes.push(`text-${typography.textAlign}`);
    }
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
  if (sizing.paddingTop) classes.push(`pt-[${sizing.paddingTop}]`);
  if (sizing.paddingBottom) classes.push(`pb-[${sizing.paddingBottom}]`);
  if (sizing.paddingLeft) classes.push(`pl-[${sizing.paddingLeft}]`);
  if (sizing.paddingRight) classes.push(`pr-[${sizing.paddingRight}]`);
  if (sizing.offsetY) classes.push(`mt-[${sizing.offsetY.replace(/\s+/g, '')}]`);
  if (sizing.offsetX) classes.push(`ml-[${sizing.offsetX.replace(/\s+/g, '')}]`);
  if (sizing.marginTop) classes.push(`mt-[${sizing.marginTop}]`);
  if (sizing.marginBottom) classes.push(`mb-[${sizing.marginBottom}]`);
  if (sizing.marginLeft) classes.push(`ml-[${sizing.marginLeft}]`);
  if (sizing.marginRight) classes.push(`mr-[${sizing.marginRight}]`);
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
  if (layout.paddingLeft) classes.push(`pl-[${layout.paddingLeft}]`);
  if (layout.paddingTop) classes.push(`pt-[${layout.paddingTop}]`);
  if (layout.overflowX === 'auto') {
    classes.push('overflow-x-auto', 'overflow-y-hidden');
  } else if (layout.overflowX === 'hidden') {
    // STAGE108: panggung fixed pada transform-scroll — kartu off-screen harus ter-clip.
    classes.push('overflow-x-hidden', 'overflow-y-hidden');
  }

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
  // Tag emphasis: gaya italic/bold bawaan browser harus dipertahankan —
  // tanpa ini aksen "&" roman pada wordmark dirender <p> (miring hilang).
  'em', 'strong', 'b', 'i', 'u', 's', 'small', 'mark', 'sup', 'sub',
]);
const VOID_TAGS = new Set(['img']);

// Tag yang model kontennya hanya phrasing content — anak block (div) di
// dalamnya invalid; browser menutup paksa tag tersebut dan merusak hidrasi
// React (ditemukan di GeneratedPage.tsx:206365: <p> membungkus __wrap div).
const NO_BLOCK_CHILD_TAGS = new Set([
  'p', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'em', 'strong', 'b', 'i', 'u', 's', 'small', 'mark', 'sup', 'sub',
]);

const PHRASING_TAGS = new Set([
  'span', 'a', 'em', 'strong', 'b', 'i', 'u', 's', 'small', 'mark', 'sup', 'sub', 'img', 'button',
]);

function hasBlockChild(node: STDIRNode, wrapIds?: Set<string>): boolean {
  for (const child of node.children) {
    if (wrapIds?.has(child.id)) return true;
    const childTag = resolveTag(child, wrapIds);
    if (!PHRASING_TAGS.has(childTag)) return true;
    if (hasBlockChild(child, wrapIds)) return true;
  }
  return false;
}

export function resolveTag(node: STDIRNode, wrapIds?: Set<string>): string {
  const tag = node.tag?.toLowerCase() ?? '';
  // Crossfade multi-fase menang: div ber-img per-stop (kontrak §12 piksel).
  if (node.visual?.canvasFrames && node.visual.canvasFrames.length >= 2) return 'div';
  // Kontrak videoFreeze: poster beku dirender sebagai <img> deterministik —
  // <video> autoplay-loop tidak dapat diparitasikan framenya.
  if (node.visual?.frozenPoster && node.visual?.poster) return 'img';
  if (node.children.length > 0 && (tag === 'img' || tag === 'video' || tag === 'mux-video' || tag === 'mux-player')) return 'div';
  // STAGE123: hanya turunkan tag phrasing (h1..h6, p, span, em, strong) ke
  // <div> bila ADA anak block atau wrapper __wrap div di dalamnya. Heading
  // dengan anak murni phrasing (mis. SplitText <span>/<em>) tetap <h1>..<h6>
  // semantik yang sah HTML5 (0px drift di desktop karena Tailwind preflight).
  if (node.children.length > 0 && NO_BLOCK_CHILD_TAGS.has(tag) && hasBlockChild(node, wrapIds)) return 'div';
  // PERBAIKAN STAGE74: media-role dengan children juga harus jadi div —
  // svg ber-anak (path LinkedIn icon) yang di-resolve ke img (void) kehilangan
  // anaknya diam-diam (penyebab 35 elemen hilang di brittanychiang kohor).
  if (node.children.length > 0 && node.role === 'media') return 'div';
  if (tag === 'video' || tag === 'mux-video' || tag === 'mux-player') return 'video';
  if (node.visual?.mediaType === 'video') return 'video';
  if (node.visual?.src && (node.visual.src.includes('.m3u8') || node.visual.src.includes('.mp4') || node.visual.src.includes('stream.mux.com'))) {
    return 'video';
  }
  if (tag && SAFE_TAGS.has(tag)) return tag;
  if (node.role === 'button') return 'button';
  if (node.role === 'media') return 'img';
  if (node.role === 'text') return node.children.length > 0 ? 'div' : 'p';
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
  // Nilai arbitrary Tailwind tidak boleh mengandung spasi (scanner memecah
  // token) → underscore, seperti clip-path/transform. Tanpa ini
  // `bg-[rgb(20, 7, 0)]` tak pernah digenerate (seksi gelap jadi putih).
  if (!visual.suppressColor) classes.push(`text-[${color.replace(/ /g, '_')}]`);
  if (background) classes.push(`bg-[${background.replace(/ /g, '_')}]`);
  // clipPath di-emit lewat inlineStyle di react-generator agar aman dari kutip/path SVG dan kompatibel WebKit.
  // Konten dclip terukur (figure): anak yang lebih besar tidak boleh bocor.
  // clip vs hidden: keduanya memotong, hanya clip yang tidak menciptakan
  // scroll container (sticky keturunan tetap menempel ke viewport).
  if (visual.overflowClip) classes.push('overflow-clip');
  else if (visual.overflowHidden) classes.push('overflow-hidden');
  // Aksen garis terukur: lebar + warna per sisi (preflight Tailwind sudah
  // menetapkan border-style solid, jadi cukup width & color).
  if (visual.borderLeftWidth) classes.push(`border-l-[${visual.borderLeftWidth.replace(/ /g, '_')}]`);
  if (visual.borderLeftColor) classes.push(`border-l-[${visual.borderLeftColor.replace(/ /g, '_')}]`);
  if (visual.borderTopWidth) classes.push(`border-t-[${visual.borderTopWidth.replace(/ /g, '_')}]`);
  if (visual.borderTopColor) classes.push(`border-t-[${visual.borderTopColor.replace(/ /g, '_')}]`);
  // transform awal TIDAK lewat kelas: `transform-gpu` (properti sama) akan
  // menimpanya. Generator mengemitnya sebagai inline style (menang, dan tetap
  // bisa ditimpa GSAP saat scrub berjalan).
  return classes;
}

export function rootClasses(theme: STDIRTheme): string[] {
  // STAGE112B: latar akar = kanvas dokumen terukur bila ada (html → body);
  // "ground" tema hanya fallback (ia warna seksi dominan, bukan kanvas).
  const ground = (theme.colors.canvas ?? theme.colors.ground).replace(/ /g, '_');
  const ink = theme.colors.ink.replace(/ /g, '_');
  return ['relative', 'overflow-x-clip', 'min-h-screen', 'w-full', `bg-[${ground}]`, `text-[${ink}]`];
}
