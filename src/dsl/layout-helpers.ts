import type { CompactElement, CompactStyle } from '../probe/types.js';
import { median } from './theme-media.js';
import type { STDIRLayout, STDIRNode, STDIRSpec } from './types.js';

const TEXT_RUN_STYLE_KEYS = [
  'va', 'fk', 'lh', 'fs', 'fw', 'c', 'ff', 'ls', 'tt', 'fvs', 'wsp', 'wspace', 'ow', 'hy', 'tw', 'tsw', 'tsc', 'tfc',
] as const satisfies readonly (keyof CompactStyle)[];

/**
 * A synthesized text-run sibling inherits the parent's type, not its box.
 * Copying the whole style paints the parent's dashed rule (and background)
 * onto the tail, so the line appears on the wrong sibling.
 */
export function styleForTextRun(style: CompactStyle | undefined): CompactStyle | undefined {
  if (!style) return undefined;
  const out: CompactStyle = {};
  for (const key of TEXT_RUN_STYLE_KEYS) {
    const value = style[key];
    if (value !== undefined) Object.assign(out, { [key]: value });
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mapRole(element: CompactElement, display: STDIRLayout['display']): STDIRNode['role'] {
  switch (element.role) {
    case 'button':
      return 'button';
    case 'media':
      return 'media';
    case 'card':
      return 'card';
    case 'heading':
    case 'typography':
      return 'text';
    default:
      return display === 'grid' ? 'grid' : 'section';
  }
}

export function inferLayout(
  children: CompactElement[],
  parentRect: [number, number, number, number],
): STDIRLayout | undefined {
  if (children.length < 2) return undefined;
  const rects = children.map((child) => child.rect);
  const sortedByY = [...children].sort((a, b) => a.rect[1] - b.rect[1]);

  const bands: CompactElement[][] = [];
  for (const child of sortedByY) {
    const band = bands[bands.length - 1];
    const previous = band?.[band.length - 1];
    if (
      previous &&
      Math.abs(child.rect[1] + child.rect[3] / 2 - (previous.rect[1] + previous.rect[3] / 2)) <
        0.5 * Math.min(child.rect[3], previous.rect[3])
    ) {
      band.push(child);
    } else {
      bands.push([child]);
    }
  }

  const multiChildBands = bands.filter((band) => band.length >= 2).length;

  if (bands.length >= 2 && multiChildBands >= 2) {
    const columns = Math.max(...bands.map((band) => band.length));
    const horizontalGaps: number[] = [];
    for (const band of bands) {
      const row = [...band].sort((a, b) => a.rect[0] - b.rect[0]);
      for (let index = 1; index < row.length; index += 1) {
        horizontalGaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
      }
    }
    const gap = Math.round(Math.min(...horizontalGaps.filter((value) => value >= 0), 1e9));
    return { display: 'grid', direction: 'row', columns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${Math.max(0, gap)}px` };
  }

  if (bands.length >= 2) {
    const gaps: number[] = [];
    for (let index = 1; index < sortedByY.length; index += 1) {
      const previous = sortedByY[index - 1];
      const current = sortedByY[index];
      if (!previous || !current) continue;
      gaps.push(current.rect[1] - (previous.rect[1] + previous.rect[3]));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const lefts = rects.map(([x]) => x);
    const allLeftAligned = lefts.every((left) => Math.abs(left - (lefts[0] ?? 0)) < 8);
    return {
      display: 'flex',
      direction: 'col',
      gap: `${Math.max(0, gap)}px`,
      ...(allLeftAligned ? { align: 'start' as const } : {}),
    };
  }

  if (bands.length === 1 && children.length >= 2) {
    const row = [...children].sort((a, b) => a.rect[0] - b.rect[0]);
    const gaps: number[] = [];
    for (let index = 1; index < row.length; index += 1) {
      gaps.push((row[index]?.rect[0] ?? 0) - ((row[index - 1]?.rect[0] ?? 0) + (row[index - 1]?.rect[2] ?? 0)));
    }
    const gap = Math.round(median(gaps.filter((value) => value >= -2)));
    const first = row[0];
    const last = row[row.length - 1];
    let justify: STDIRLayout['justify'];
    if (first && last && Math.abs(first.rect[0] - parentRect[0]) < 8 && Math.abs(last.rect[0] + last.rect[2] - (parentRect[0] + parentRect[2])) < 8) {
      justify = 'between';
    }
    return { display: 'flex', direction: 'row', gap: `${Math.max(0, gap)}px`, ...(justify ? { justify } : {}) };
  }

  return { display: 'flow' };
}

/** Rejoin per-glyph probe text ("K\\no\\nr…") into a normal inline word. */
export function collapseInlineLetterSplit(text: string): string {
  const lines = text.split('\n');
  const nonempty = lines.filter((line) => line.length > 0);
  if (nonempty.length >= 2 && nonempty.every((line) => [...line].length <= 1)) {
    return lines.map((line) => (line.length === 0 ? ' ' : line)).join('').replace(/ +/g, ' ').trim();
  }
  // Spasi tepi adalah PEMISAH antar segmen inline: span teks bold situs nyata
  // membawa spasi di dalamnya (' Playback' — howvideo; margin nol). Trim
  // menghapusnya → kata bergabung ('toPlayback'). Pertahankan satu spasi
  // tepi bila aslinya ber-whitespace; runtuhkan sisanya.
  const lead = /^\s/.test(text) ? ' ' : '';
  const trail = /\s$/.test(text) ? ' ' : '';
  return lead + text.replace(/\n+/g, ' ').replace(/ +/g, ' ').trim() + trail;
}

export function countNodes(node: STDIRNode): { count: number; depth: number } {
  if (node.children.length === 0) return { count: 1, depth: 1 };
  let count = 1;
  let depth = 1;
  for (const child of node.children) {
    const nested = countNodes(child);
    count += nested.count;
    depth = Math.max(depth, nested.depth + 1);
  }
  return { count, depth };
}

/**
 * Pemeriksaan provenance teks (dinamis, dijalankan pada setiap build): konten
 * host yang GABUNGAN teks turunan daunnya — dalam urutan DOM — sama dengan
 * konten host itu tanda duplikat render (host mencetak salinan di alur di
 * samping anak absolutnya; lume elem_8 "Lume" + span huruf "L","u","m","e").
 * Host dengan `contentSegments` dikecualikan: jalur segmen tidak pernah
 * mencetak `content`, anaknya melebur ke dalam baris konten.
 */
export function findDuplicateTextNodes(spec: STDIRSpec): string[] {
  const stripWs = (value: string): string => (value ?? '').replace(/\s+/g, '');
  const leafText = (node: STDIRNode): string => {
    if (node.children.length === 0) return stripWs(node.content ?? '');
    return node.children.map(leafText).join('');
  };
  const flagged: string[] = [];
  const walk = (node: STDIRNode): void => {
    const content = stripWs(node.content ?? '');
    if (content && !node.contentSegments?.length && node.children.length > 0) {
      if (node.children.map(leafText).join('') === content) {
        flagged.push(node.id);
      }
    }
    for (const child of node.children) walk(child);
  };
  walk(spec.root);
  return flagged;
}

/**
 * Pemeriksaan konsistensi gerak terkunci (dinamis, dijalankan pada setiap
 * build): simpul yang posisi viewport-nya dimiliki CSS (`position: fixed`
 * atau `sticky`) tidak boleh membawa trek `translateY` yang menjangkau
 * ≈ seluruh rentang scroll — itu kompensasi scroll yang dihitung dua kali
 * (brittany elem_2: drift settle 0→2959.6 = maxScroll pada header fixed;
 * locomotive elem_7: wrapper `lm` +5698 = maxScroll pada stage fixed).
 * Span kecil sah: slide/hide lokal elemen terkunci (nav-hide −225px).
 */
export function findLockedCompensationTracks(spec: STDIRSpec): string[] {
  const viewport = spec.metadata?.viewport?.[1] ?? 900;
  const maxScroll = Math.max(1, (spec.metadata?.totalScrollHeight ?? viewport) - viewport);
  const positions = new Map<string, string>();
  const index = (node: STDIRNode): void => {
    positions.set(node.id, node.layout?.position ?? '');
    for (const child of node.children) index(child);
  };
  index(spec.root);
  const flagged: string[] = [];
  for (const timeline of spec.kinetics ?? []) {
    for (const track of timeline.tracks) {
      if (track.property !== 'translateY') continue;
      const id = track.targetId.replace(/__wrap$/, '');
      if (!['fixed', 'sticky'].includes(positions.get(id) ?? '')) continue;
      const pivots = track.pivots;
      if (pivots.length < 2) continue;
      const first = pivots[0]!.value;
      const last = pivots[pivots.length - 1]!.value;
      if (typeof first !== 'number' || typeof last !== 'number') continue;
      if (Math.abs(last - first) >= 0.8 * maxScroll) {
        flagged.push(`${id} (${timeline.id}: 0→${Math.round(last)}px ≈ maxScroll ${Math.round(maxScroll)})`);
      }
    }
  }
  return flagged;
}
