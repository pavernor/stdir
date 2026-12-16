/**
 * Storyboard assembly: one Figma frame per scroll stop.
 *
 * Why this exists: pages built around pinned sections have no single "rest"
 * layout. On `runs/raw-sondaven`, 11 pinned stages share y=8991 in the exported
 * app — at any one scroll position exactly one of them is on screen, but a single
 * measured snapshot at s=0 stacks all 11 on top of each other and the frame is
 * meaningless. A storyboard measures each stop separately and lays the panels out
 * side by side, which is also how the site actually reads.
 */
import type { IRPage, IRNode } from './types.js';
import type { Measurement } from './measure.js';

export interface StoryboardOptions {
  /** Scroll stops as fractions of max scroll. */
  stops: number[];
  viewport: [number, number];
  /** Measurements taken at each stop, in the same order as `stops`. */
  measurements: Measurement[];
  /** IR built for each stop, in the same order. */
  panels: IRPage[];
  title: string;
  url: string;
  /** Gap between panels on the Figma canvas. */
  gap?: number;
}

/** Detects pages whose layout changes with scroll, so a single state cannot represent them. */
export function detectScrollDriven(measurements: Measurement[]): { driven: boolean; movedFraction: number } {
  if (measurements.length < 2) return { driven: false, movedFraction: 0 };
  const first = measurements[0]!;
  const last = measurements[measurements.length - 1]!;
  const lastById = new Map(last.elements.map((el) => [el.id, el]));
  let compared = 0;
  let moved = 0;
  for (const el of first.elements) {
    const other = lastById.get(el.id);
    if (!other) continue;
    compared += 1;
    // Box position in document space; a pinned element keeps its viewport offset,
    // so its document position shifts by exactly the scroll delta.
    if (Math.abs(other.box.y - el.box.y) > 8) moved += 1;
  }
  const fraction = compared > 0 ? moved / compared : 0;
  return { driven: fraction > 0.05, movedFraction: fraction };
}

export function assembleStoryboard(options: StoryboardOptions): IRPage {
  const gap = options.gap ?? 80;
  const nodes: IRNode[] = [];
  const assets: IRPage['assets'] = {};
  const fontsById = new Map<string, IRPage['fonts'][number]>();
  const panels: NonNullable<IRPage['panels']> = [];

  let cursorX = 0;
  for (let panelIndex = 0; panelIndex < options.panels.length; panelIndex += 1) {
    const panel = options.panels[panelIndex]!;
    const stop = options.stops[panelIndex] ?? 0;
    const width = panel.page.width;
    const height = panel.page.height;
    panels.push({
      index: panelIndex,
      // Label with the offset that was actually measured. `documentHeight * stop`
      // is not it: scroll range is (documentHeight - viewportHeight) * stop, which
      // was off by up to one viewport (labelled 33203px for a 32303px measurement).
      name: `stop ${stop.toFixed(2)} @ ${Math.round(options.measurements[panelIndex]?.scrollY ?? 0)}px`,
      scrollY: Math.round((options.measurements[panelIndex]?.scrollY ?? 0)),
      height,
    });

    // Panel wrapper: everything in the panel shifts by (cursorX, 0) and is
    // parented to this frame instead of the page root.
    const wrapperIndex = nodes.length;
    nodes.push({
      id: `panel_${panelIndex}`,
      parent: null,
      panel: panelIndex,
      kind: 'frame',
      name: `Panel ${panelIndex + 1} · stop ${stop.toFixed(2)}`,
      x: cursorX,
      y: 0,
      w: width,
      h: height,
      clipsContent: true,
      fills: [{ type: 'solid', color: panel.page.background }],
    });

    const offsetByOldIndex = new Map<number, number>();
    for (let i = 0; i < panel.nodes.length; i += 1) {
      const node = panel.nodes[i]!;
      const newIndex = nodes.length;
      offsetByOldIndex.set(i, newIndex);
      const parent =
        node.parent === null ? wrapperIndex : offsetByOldIndex.get(node.parent) ?? wrapperIndex;
      nodes.push({
        ...node,
        parent,
        panel: panelIndex,
        x: Math.round((node.x + cursorX) * 100) / 100,
        y: node.y,
      });
    }

    Object.assign(assets, panel.assets);
    for (const font of panel.fonts) fontsById.set(`${font.family}::${font.style}`, font);
    cursorX += width + gap;
  }

  const hidden = nodes.filter((n) => n.visible === false).length;
  const annotated = nodes.filter((n) => n.notes?.length).length;
  return {
    version: 'stdir-figma/0.1',
    meta: {
      title: options.title,
      url: options.url,
      viewport: options.viewport,
      documentHeight: options.panels[0]?.meta.documentHeight ?? 0,
      geometrySource: 'measured-render',
      measuredNodes: options.panels.reduce((a, p) => a + p.meta.measuredNodes, 0),
      totalNodes: nodes.length,
      generatedAt: new Date().toISOString(),
      mode: 'storyboard',
    },
    page: {
      name: `${options.title || 'ST-DIR'} · storyboard`,
      width: Math.max(1, cursorX - gap),
      height: Math.max(1, ...panels.map((p) => p.height)),
      background: options.panels[0]?.page.background ?? '#ffffff',
    },
    panels,
    fonts: [...fontsById.values()],
    assets,
    nodes,
    stats: {
      frames: nodes.filter((n) => n.kind === 'frame').length,
      texts: nodes.filter((n) => n.kind === 'text').length,
      images: nodes.filter((n) => n.kind === 'image').length,
      svgs: nodes.filter((n) => n.kind === 'svg').length,
      rects: nodes.filter((n) => n.kind === 'rect').length,
      hidden,
      annotated,
    },
  };
}
