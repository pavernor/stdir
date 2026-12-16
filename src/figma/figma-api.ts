#!/usr/bin/env node
/**
 * PAT-authenticated Figma REST API toolkit for ST-DIR → Figma verification.
 *
 * Capabilities (official Figma REST API v1 with Personal Access Token):
 *  - `inspect`: list pages & frames in a real Figma file
 *  - `pull-shots`: render & download real PNGs from Figma's own cloud rasteriser
 *    (`GET /v1/images/:key`) named `panel_0.png`..`panel_N.png` for `verify.ts --figma-shots`
 *  - `audit`: inspect a real Figma frame's node tree against `ir.json` (actual fonts,
 *    substitution rate, text wrapping, geometry drift, image fills, vectors), pull its
 *    real Figma screenshot, and optionally score it pixel-for-pixel against the exported app
 *  - `--comment`: optionally post a concise audit summary back to the Figma file
 *
 * Platform boundary (documented by Figma):
 *  - Personal Access Tokens (`X-Figma-Token`) authenticate REST API v1 (read, render,
 *    comments, Enterprise variables). They CANNOT create/write canvas layers — Figma has
 *    no REST write endpoint for canvas nodes, and Figma's remote MCP (`mcp.figma.com/mcp`)
 *    requires interactive OAuth rather than a PAT. Writing layers uses `plugin/` (Figma
 *    Desktop Plugin API) or `mcp/` (official OAuth Figma MCP `use_figma`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Command } from 'commander';
import { chromium } from 'playwright';
import type { IRNode, IRPage } from './types.js';
import { captureAtOffsets } from './capture.js';
import { comparePngPairInBrowser } from '../eval/visual-diff.js';

const FIGMA_API = 'https://api.figma.com/v1';

export interface FigmaBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  absoluteBoundingBox?: FigmaBox;
  characters?: string;
  style?: {
    fontFamily?: string;
    fontPostScriptName?: string;
    fontWeight?: number;
    fontSize?: number;
    lineHeightPx?: number;
  };
  fills?: Array<{ type: string; visible?: boolean; imageRef?: string }>;
  effects?: Array<{ type: string; visible?: boolean }>;
  children?: FigmaNode[];
}

export interface TextDriftItem {
  irId: string;
  figmaId: string;
  figmaName: string;
  characters: string;
  irFont: string;
  figmaFont: string;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  unexpectedWrap: boolean;
}

export interface FigmaAuditReport {
  figmaFrameId: string;
  figmaFrameName: string;
  figmaFrameBox: FigmaBox | null;
  counts: {
    totalNodes: number;
    byType: Record<string, number>;
    visibleTextNodes: number;
    imageFills: number;
    vectorNodes: number;
    effectsNodes: number;
  };
  fonts: {
    expected: Array<{ css: string; figmaExpected: string }>;
    observedInFigma: Array<{ family: string; weight: number | null; count: number }>;
    matchedExpected: number;
    substitutedToInter: number;
  };
  textAudit: {
    matchedByElemId: number;
    unexpectedWraps: TextDriftItem[];
    geometryDrifts: TextDriftItem[];
    allChecked: TextDriftItem[];
  };
}

/** Extracts the Figma `fileKey` from a full Figma URL or returns a raw key unchanged. */
export function parseFigmaFileKey(input: string): string {
  const trimmed = (input ?? '').trim();
  const m = /figma\.com\/(?:file|design|proto|board)\/([a-zA-Z0-9]+)/.exec(trimmed);
  if (m) return m[1]!;
  if (/^[a-zA-Z0-9]{10,}$/.test(trimmed)) return trimmed;
  throw new Error(`Invalid Figma file URL or key: ${trimmed}`);
}

/**
 * Loads a Figma Personal Access Token without ever printing or embedding it.
 * Precedence: explicit `token` arg → `FIGMA_TOKEN` env → `tokenFile` (default `./figma_api.key`).
 */
export async function loadFigmaToken(options: { token?: string; tokenFile?: string } = {}): Promise<string> {
  if (options.token?.trim()) return options.token.trim();
  if (process.env.FIGMA_TOKEN?.trim()) return process.env.FIGMA_TOKEN.trim();
  const filePath = path.resolve(options.tokenFile || 'figma_api.key');
  const raw = await fs.readFile(filePath, 'utf8').catch(() => '');
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      `No Figma PAT found. Provide --token-file <path>, set FIGMA_TOKEN, or create ${filePath}.`,
    );
  }
  return trimmed;
}

/** Authenticated fetch wrapper against Figma REST API v1 with retry on transient network/5xx/429 errors. */
export async function figmaRequest<T>(
  endpoint: string,
  token: string,
  init: RequestInit = {},
  retries = 3,
): Promise<T> {
  const url = endpoint.startsWith('http') ? endpoint : `${FIGMA_API}${endpoint}`;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          'X-Figma-Token': token,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
      if ((res.status === 429 || res.status >= 500) && attempt + 1 < retries) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Figma API ${res.status} on ${endpoint}: ${body.slice(0, 240)}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      const msg = String(err);
      const isHttpErr = msg.includes('Figma API 4') && !msg.includes('Figma API 429');
      if (isHttpErr || attempt + 1 >= retries) throw err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export async function getFileSummary(fileKey: string, token: string, depth = 2) {
  const data = await figmaRequest<{
    name: string;
    lastModified: string;
    version: string;
    document: { children?: FigmaNode[] };
  }>(`/files/${encodeURIComponent(fileKey)}?depth=${depth}`, token);
  const pages = (data.document?.children ?? []).map((page) => ({
    id: page.id,
    name: page.name,
    frames: (page.children ?? []).map((child) => ({
      id: child.id,
      name: child.name,
      type: child.type,
      box: child.absoluteBoundingBox ?? null,
      children: child.children?.length ?? 0,
    })),
  }));
  return { name: data.name, lastModified: data.lastModified, version: data.version, pages };
}

export async function getNodes(
  fileKey: string,
  nodeIds: string[],
  token: string,
): Promise<Record<string, { document: FigmaNode }>> {
  const qs = encodeURIComponent(nodeIds.join(','));
  const data = await figmaRequest<{ nodes: Record<string, { document: FigmaNode }> }>(
    `/files/${encodeURIComponent(fileKey)}/nodes?ids=${qs}`,
    token,
  );
  return data.nodes ?? {};
}

/**
 * Renders the specified Figma node IDs through Figma's cloud rasteriser and saves
 * them as `panel_0.png`..`panel_N.png` (ready for `verify.ts --figma-shots`).
 */
export async function exportFrameImages(
  fileKey: string,
  nodeIds: string[],
  token: string,
  outDir: string,
  options: { scale?: number; format?: 'png' | 'svg' } = {},
): Promise<Array<{ index: number; nodeId: string; path: string; bytes: number }>> {
  const format = options.format ?? 'png';
  const scale = options.scale ?? 1;
  const qs = encodeURIComponent(nodeIds.join(','));
  const res = await figmaRequest<{ err?: string | null; images: Record<string, string | null> }>(
    `/images/${encodeURIComponent(fileKey)}?ids=${qs}&format=${format}&scale=${scale}`,
    token,
  );
  if (res.err) throw new Error(`Figma image export error: ${res.err}`);
  await fs.mkdir(outDir, { recursive: true });
  const saved: Array<{ index: number; nodeId: string; path: string; bytes: number }> = [];
  for (let i = 0; i < nodeIds.length; i += 1) {
    const id = nodeIds[i]!;
    const imgUrl = res.images[id];
    if (!imgUrl) throw new Error(`Figma returned no rendered image URL for node ${id}`);
    const dl = await fetch(imgUrl);
    if (!dl.ok) throw new Error(`Failed downloading Figma render for ${id}: HTTP ${dl.status}`);
    const buf = Buffer.from(await dl.arrayBuffer());
    const outPath = path.join(outDir, `panel_${i}.${format}`);
    await fs.writeFile(outPath, buf);
    saved.push({ index: i, nodeId: id, path: outPath, bytes: buf.byteLength });
  }
  return saved;
}

export async function postFileComment(
  fileKey: string,
  token: string,
  message: string,
  nodeId?: string,
): Promise<{ id: string }> {
  const payload: Record<string, unknown> = { message };
  if (nodeId) {
    payload.client_meta = { node_id: nodeId, node_offset: { x: 0, y: 0 } };
  }
  return figmaRequest<{ id: string }>(`/files/${encodeURIComponent(fileKey)}/comments`, token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

function normFont(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/**
 * Audits a real Figma frame tree against an ST-DIR `IRPage` (single page or specific
 * storyboard panel), measuring real fonts used, image fills, vector counts, geometry
 * drift, and single-line text wrapping inside Figma's own layout engine.
 */
export function auditFigmaTree(
  figmaRoot: FigmaNode,
  ir: IRPage,
  panelIndex = 0,
): FigmaAuditReport {
  const byType: Record<string, number> = {};
  let totalNodes = 0;
  let visibleTextNodes = 0;
  let imageFills = 0;
  let vectorNodes = 0;
  let effectsNodes = 0;

  const fontCounts = new Map<string, { family: string; weight: number | null; count: number }>();
  const figmaTexts: FigmaNode[] = [];

  const walk = (n: FigmaNode, parentVisible: boolean): void => {
    totalNodes += 1;
    byType[n.type] = (byType[n.type] ?? 0) + 1;
    const isVisible = parentVisible && n.visible !== false;
    if (n.type === 'VECTOR' || n.type === 'BOOLEAN_OPERATION') vectorNodes += 1;
    if (n.effects && n.effects.some((e) => e.visible !== false)) effectsNodes += 1;
    for (const fill of n.fills ?? []) {
      if (fill.type === 'IMAGE' && fill.visible !== false && fill.imageRef) imageFills += 1;
    }
    if (n.type === 'TEXT' && isVisible) {
      visibleTextNodes += 1;
      figmaTexts.push(n);
      const fam = n.style?.fontFamily ?? '(unknown)';
      const wt = n.style?.fontWeight ?? null;
      const k = `${fam}::${wt ?? ''}`;
      const prev = fontCounts.get(k);
      if (prev) prev.count += 1;
      else fontCounts.set(k, { family: fam, weight: wt, count: 1 });
    }
    for (const child of n.children ?? []) walk(child, isVisible);
  };
  walk(figmaRoot, true);

  // Slice IR nodes for the target panel (or full page in single mode).
  const isStoryboard = ir.meta.mode === 'storyboard' && Boolean(ir.panels?.length);
  const panelWrapper = isStoryboard ? ir.nodes.find((n) => n.id === `panel_${panelIndex}`) : null;
  const panelOffsetX = panelWrapper?.x ?? 0;
  const irNodes: IRNode[] = isStoryboard
    ? ir.nodes.filter((n) => n.panel === panelIndex && n.id !== `panel_${panelIndex}`)
    : ir.nodes;

  const irTextByElem = new Map<string, IRNode>();
  for (const n of irNodes) {
    if (n.kind !== 'text' || n.visible === false || !n.text) continue;
    const baseId = n.id.replace(/::text$/, '');
    irTextByElem.set(baseId, n);
  }

  const rootOriginX = figmaRoot.absoluteBoundingBox?.x ?? 0;
  const rootOriginY = figmaRoot.absoluteBoundingBox?.y ?? 0;

  const allChecked: TextDriftItem[] = [];
  for (const ft of figmaTexts) {
    const idMatch = /\b(elem_\d+)\b/.exec(ft.name ?? '');
    let irNode = idMatch ? irTextByElem.get(idMatch[1]!) : undefined;
    if (!irNode && ft.characters) {
      const targetChars = ft.characters.trim();
      irNode = [...irTextByElem.values()].find((n) => n.text?.characters.trim() === targetChars);
    }
    if (!irNode || !irNode.text || !ft.absoluteBoundingBox) continue;

    const fx = ft.absoluteBoundingBox.x - rootOriginX;
    const fy = ft.absoluteBoundingBox.y - rootOriginY;
    const fw = ft.absoluteBoundingBox.width;
    const fh = ft.absoluteBoundingBox.height;
    const ix = irNode.x - panelOffsetX;
    const iy = irNode.y;
    const iw = irNode.w;
    const ih = irNode.h;
    const unexpectedWrap = Boolean(irNode.text.nowrap) && fh > Math.max(ih * 1.45, irNode.text.lineHeightPx * 1.45);

    allChecked.push({
      irId: irNode.id,
      figmaId: ft.id,
      figmaName: ft.name,
      characters: (ft.characters ?? '').slice(0, 40),
      irFont: `${irNode.text.fontFamily} ${irNode.text.fontStyle}`,
      figmaFont: `${ft.style?.fontFamily ?? '?'} ${ft.style?.fontWeight ?? ''}`.trim(),
      dx: round(fx - ix, 1),
      dy: round(fy - iy, 1),
      dw: round(fw - iw, 1),
      dh: round(fh - ih, 1),
      unexpectedWrap,
    });
  }

  const expectedFonts = ir.fonts.map((f) => ({
    css: `${f.family} ${f.style}`,
    figmaExpected: `${f.figmaFamily ?? f.family} ${f.figmaStyle ?? f.style}`,
    normKeys: [normFont(f.family), ...(f.figmaFamily ? [normFont(f.figmaFamily)] : [])],
  }));
  const observedFamilies = new Set([...fontCounts.values()].map((f) => normFont(f.family)));
  let matchedExpected = 0;
  for (const ef of expectedFonts) {
    if (ef.normKeys.some((k) => observedFamilies.has(k))) matchedExpected += 1;
  }
  const substitutedToInter = allChecked.filter(
    (t) =>
      normFont(t.figmaFont).startsWith('inter') &&
      !normFont(t.irFont).startsWith('inter'),
  ).length;

  return {
    figmaFrameId: figmaRoot.id,
    figmaFrameName: figmaRoot.name,
    figmaFrameBox: figmaRoot.absoluteBoundingBox ?? null,
    counts: {
      totalNodes,
      byType,
      visibleTextNodes,
      imageFills,
      vectorNodes,
      effectsNodes,
    },
    fonts: {
      expected: expectedFonts.map(({ css, figmaExpected }) => ({ css, figmaExpected })),
      observedInFigma: [...fontCounts.values()].sort((a, b) => b.count - a.count),
      matchedExpected,
      substitutedToInter,
    },
    textAudit: {
      matchedByElemId: allChecked.length,
      unexpectedWraps: allChecked.filter((t) => t.unexpectedWrap),
      geometryDrifts: allChecked.filter(
        (t) => Math.abs(t.dx) > 2 || Math.abs(t.dy) > 2 || Math.abs(t.dw) > 2 || Math.abs(t.dh) > 2,
      ),
      allChecked,
    },
  };
}

async function main(): Promise<void> {
  const program = new Command()
    .name('stdir-figma-api')
    .description('PAT-authenticated Figma REST API toolkit: inspect files, export real Figma renders, and audit against IR');

  program
    .command('inspect')
    .requiredOption('--file <url-or-key>', 'Figma design URL or file key')
    .option('--token-file <path>', 'path to Figma PAT file', 'figma_api.key')
    .option('--depth <n>', 'node tree traversal depth', '2')
    .option('--json', 'print JSON')
    .action(async (opts: { file: string; tokenFile: string; depth: string; json?: boolean }) => {
      const token = await loadFigmaToken({ tokenFile: opts.tokenFile });
      const fileKey = parseFigmaFileKey(opts.file);
      const summary = await getFileSummary(fileKey, token, Number(opts.depth) || 2);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
        return;
      }
      process.stdout.write(`File    ${summary.name} (${fileKey})\nUpdated ${summary.lastModified}\n`);
      for (const page of summary.pages) {
        process.stdout.write(`\nPage ${page.id} · ${page.name}\n`);
        for (const f of page.frames) {
          const dim = f.box ? `${Math.round(f.box.width)}×${Math.round(f.box.height)} @ (${Math.round(f.box.x)},${Math.round(f.box.y)})` : 'no-box';
          process.stdout.write(`  ${f.id.padEnd(8)} ${f.type.padEnd(10)} ${dim.padEnd(28)} ${f.name} (${f.children} children)\n`);
        }
      }
    });

  program
    .command('pull-shots')
    .requiredOption('--file <url-or-key>', 'Figma design URL or file key')
    .requiredOption('--ids <list>', 'comma-separated Figma frame node IDs (e.g. 5:8 or 5:8,6:2)')
    .requiredOption('--out <dir>', 'output directory for panel_0.png..panel_N.png')
    .option('--token-file <path>', 'path to Figma PAT file', 'figma_api.key')
    .option('--scale <n>', 'render scale (1..4)', '1')
    .action(async (opts: { file: string; ids: string; out: string; tokenFile: string; scale: string }) => {
      const token = await loadFigmaToken({ tokenFile: opts.tokenFile });
      const fileKey = parseFigmaFileKey(opts.file);
      const ids = opts.ids.split(',').map((s) => s.trim()).filter(Boolean);
      const saved = await exportFrameImages(fileKey, ids, token, path.resolve(opts.out), {
        scale: Number(opts.scale) || 1,
        format: 'png',
      });
      for (const item of saved) {
        process.stdout.write(`panel_${item.index} (${item.nodeId}) → ${item.path} (${Math.round(item.bytes / 1024)} KB)\n`);
      }
    });

  program
    .command('audit')
    .requiredOption('--file <url-or-key>', 'Figma design URL or file key')
    .requiredOption('--node <id>', 'Figma frame node ID to audit (e.g. 5:8)')
    .requiredOption('--ir <file>', 'ir.json from src/figma/run.ts')
    .option('--panel <n>', 'storyboard panel index to compare against', '0')
    .option('--app <dir>', 'optional exported ST-DIR app directory to run real pixel diff against Figma render')
    .option('--out <dir>', 'directory to save real Figma render, audit JSON, and Markdown report')
    .option('--token-file <path>', 'path to Figma PAT file', 'figma_api.key')
    .option('--comment', 'post a short audit summary comment onto the Figma frame')
    .option('--json', 'print JSON')
    .action(
      async (opts: {
        file: string;
        node: string;
        ir: string;
        panel: string;
        app?: string;
        out?: string;
        tokenFile: string;
        comment?: boolean;
        json?: boolean;
      }) => {
        const token = await loadFigmaToken({ tokenFile: opts.tokenFile });
        const fileKey = parseFigmaFileKey(opts.file);
        const ir = JSON.parse(await fs.readFile(path.resolve(opts.ir), 'utf8')) as IRPage;
        const panelIndex = Number(opts.panel) || 0;
        const outDir = path.resolve(opts.out ?? path.dirname(path.resolve(opts.ir)));
        const shotsDir = path.join(outDir, 'figma-shots');

        const nodes = await getNodes(fileKey, [opts.node], token);
        const entry = nodes[opts.node];
        if (!entry?.document) throw new Error(`Node ${opts.node} not found in Figma file ${fileKey}`);

        const audit = auditFigmaTree(entry.document, ir, panelIndex);
        const exported = await exportFrameImages(fileKey, [opts.node], token, shotsDir, { scale: 1, format: 'png' });
        const figmaPng = exported[0]!.path;

        let pixelDiff: {
          combinedScore: number;
          rgbSimilarity: number;
          edgeSimilarity: number;
          worstSector: { sector: string; score: number };
          appShot: string;
          figmaShot: string;
        } | null = null;

        if (opts.app) {
          const distDir = path.join(path.resolve(opts.app), 'dist');
          const scrollY = ir.panels?.[panelIndex]?.scrollY ?? 0;
          const viewport: [number, number] = ir.meta.viewport ?? [1440, 900];
          const browser = await chromium.launch({ headless: true });
          try {
            const appCap = await captureAtOffsets({
              siteDir: distDir,
              entry: 'index.html',
              viewport,
              offsets: [scrollY],
              outDir: path.join(outDir, 'capture', 'app'),
              prefix: `figma_ref_p${panelIndex}`,
              browser,
              settleMs: 2500,
              settleCapMs: 15000,
            });
            const refPath = appCap.shots[0]?.path;
            if (refPath) {
              const diff = await comparePngPairInBrowser(browser, refPath, figmaPng, panelIndex);
              pixelDiff = {
                combinedScore: round(diff.combinedScore, 4),
                rgbSimilarity: round(diff.rgbSimilarity, 4),
                edgeSimilarity: round(diff.edgeSimilarity, 4),
                worstSector: diff.worstSector,
                appShot: refPath,
                figmaShot: figmaPng,
              };
            }
          } finally {
            await browser.close();
          }
        }

        const fullReport = {
          generatedAt: new Date().toISOString(),
          fileKey,
          nodeId: opts.node,
          panel: panelIndex,
          figmaShot: figmaPng,
          audit,
          pixelDiff,
        };
        await fs.writeFile(path.join(outDir, 'figma-audit.json'), JSON.stringify(fullReport, null, 2));

        const mdLines = [
          `# Live Figma Audit — ${audit.figmaFrameName} (${opts.node})`,
          '',
          `- File: \`https://www.figma.com/design/${fileKey}\``,
          `- Rendered Figma PNG: \`${figmaPng}\``,
          `- Layers: ${audit.counts.totalNodes} (${Object.entries(audit.counts.byType).map(([k, v]) => `${k}: ${v}`).join(', ')})`,
          `- Image fills: ${audit.counts.imageFills} · Vector nodes: ${audit.counts.vectorNodes} · Effects: ${audit.counts.effectsNodes}`,
          `- Fonts matched: ${audit.fonts.matchedExpected}/${audit.fonts.expected.length} · Substituted to Inter: ${audit.fonts.substitutedToInter}`,
          `- Text checked: ${audit.textAudit.matchedByElemId} · Unexpected wraps: ${audit.textAudit.unexpectedWraps.length} · Geometry drift (>2px): ${audit.textAudit.geometryDrifts.length}`,
          ...(pixelDiff
            ? [
                `- **Real Figma rasteriser vs App score**: **${pixelDiff.combinedScore.toFixed(4)}** (RGB ${pixelDiff.rgbSimilarity.toFixed(4)} · Edge ${pixelDiff.edgeSimilarity.toFixed(4)} · worst ${pixelDiff.worstSector.sector} ${pixelDiff.worstSector.score.toFixed(4)})`,
              ]
            : []),
          '',
        ];
        await fs.writeFile(path.join(outDir, 'figma-audit.md'), `${mdLines.join('\n')}\n`);

        if (opts.comment) {
          const msg = [
            `[ST-DIR Auto-Audit] ${audit.figmaFrameName} (${opts.node})`,
            `Layers: ${audit.counts.totalNodes} | Images: ${audit.counts.imageFills} | Vectors: ${audit.counts.vectorNodes}`,
            `Fonts matched: ${audit.fonts.matchedExpected}/${audit.fonts.expected.length} | Wraps: ${audit.textAudit.unexpectedWraps.length} | Drifts: ${audit.textAudit.geometryDrifts.length}`,
            ...(pixelDiff ? [`Real Figma vs App score: ${pixelDiff.combinedScore.toFixed(3)} (RGB ${pixelDiff.rgbSimilarity.toFixed(3)}, Edge ${pixelDiff.edgeSimilarity.toFixed(3)})`] : []),
          ].join('\n');
          await postFileComment(fileKey, token, msg, opts.node);
        }

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(fullReport, null, 2)}\n`);
        } else {
          process.stdout.write(`${mdLines.join('\n')}\n`);
          if (audit.textAudit.allChecked.length > 0) {
            process.stdout.write('Text checks:\n');
            for (const t of audit.textAudit.allChecked) {
              process.stdout.write(
                `  ${t.irId.padEnd(14)} "${t.characters}" | ${t.irFont} -> ${t.figmaFont} | d=(${t.dx},${t.dy},${t.dw},${t.dh})${t.unexpectedWrap ? ' [WRAP!]' : ''}\n`,
              );
            }
          }
        }
      },
    );

  await program.parseAsync(process.argv);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
