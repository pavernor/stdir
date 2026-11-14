import { readFileSync } from 'node:fs';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { validateSTDIR } from '../dsl/validate.js';
import type { STDIRNode, STDIRSpec } from '../dsl/types.js';
import type { ProbeOutput } from '../probe/types.js';
import { parseMatrix2D } from '../probe/matrix.js';
import { buildRepairPrompt, buildSystemPrompt, buildUserPrompt } from './prompt-templates.js';
import {
  buildDiagnosticPrompt,
  violationTargetIds,
  type DiagnosticFeedback,
} from './feedback.js';
import {
  chatCompletion,
  healthProbe,
  imageDataUrl,
  loadEnvFile,
  PROVIDERS,
  PROVIDER_ORDER,
  resolveApiKey,
  type ChatMessage,
  type ProviderId,
} from './providers.js';

export type GeneratorProvider = ProviderId | 'auto' | 'deterministic';

export interface GenerateOptions {
  provider: GeneratorProvider;
  mode?: 'hybrid' | 'raw';
  model?: string;
  screenshotPaths?: string[];
  envFile?: string;
  temperature?: number;
  maxRepairAttempts?: number;
  /**
   * Umpan balik evaluator v3 (Pilar 4): pelanggaran konkret + bukti visual
   * multi-fase. Target yang terkena membuka kunci kinetika/AST-nya untuk LLM.
   */
  feedback?: DiagnosticFeedback;
  /** Override daftar node id yang kunci kinetikanya dibuka (default: dari feedback). */
  unlockedKinetics?: string[];
}

export interface GenerateResult {
  spec: STDIRSpec;
  generatedBy: 'deterministic' | 'llm' | 'hybrid';
  warnings: string[];
  provider?: ProviderId;
  model?: string;
  attempts?: number;
}

function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('LLM response contained no JSON object');
  return JSON.parse(text.slice(start, end + 1));
}

function indexDetTree(node: STDIRNode, byId: Map<string, STDIRNode>, parent: Map<string, string>): void {
  byId.set(node.id, node);
  for (const child of node.children) {
    parent.set(child.id, node.id);
    indexDetTree(child, byId, parent);
  }
}

function collectIds(node: STDIRNode, ids: Set<string>): void {
  ids.add(node.id);
  for (const child of node.children) collectIds(child, ids);
}

const VALID_ROLES = new Set(['section', 'grid', 'hero', 'card', 'text', 'media', 'button']);
const ROLE_ALIASES: Record<string, string> = {
  gallery: 'grid',
  listing: 'grid',
  matrix: 'grid',
  row: 'grid',
  wrapper: 'section',
  group: 'section',
  block: 'section',
  container: 'section',
  heading: 'text',
  paragraph: 'text',
  label: 'text',
  copy: 'text',
  image: 'media',
  video: 'media',
  picture: 'media',
  link: 'button',
  cta: 'button',
  nav: 'section',
  navigation: 'section',
  footer: 'section',
  header: 'section',
};

export function normalizeSTDIR(raw: unknown): STDIRSpec {
  const spec = raw as STDIRSpec;
  const walk = (node: STDIRNode): STDIRNode => {
    const role = VALID_ROLES.has(node.role)
      ? node.role
      : ((ROLE_ALIASES[String(node.role).toLowerCase()] ?? 'section') as STDIRNode['role']);
    return {
      ...node,
      role,
      children: Array.isArray(node.children) ? node.children.map(walk) : [],
    };
  };
  return { ...spec, root: walk(spec.root) };
}

export function synthesizeEnvelope(
  node: STDIRNode,
  rectById: Map<string, [number, number, number, number]>,
  docBoxMap: Map<STDIRNode, [number, number, number, number]>,
  isRoot = false,
  detById?: Map<string, STDIRNode>,
): [number, number, number, number] | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const own = rectById.get(node.id);
  if (own) {
    minX = own[0];
    minY = own[1];
    maxX = own[0] + own[2];
    maxY = own[1] + own[3];
  }

  for (const child of node.children) {
    const childBox = synthesizeEnvelope(child, rectById, docBoxMap, false, detById);
    if (!childBox) continue;
    if (!own) {
      minX = Math.min(minX, childBox[0]);
      minY = Math.min(minY, childBox[1]);
      maxX = Math.max(maxX, childBox[0] + childBox[2]);
      maxY = Math.max(maxY, childBox[1] + childBox[3]);
    }
  }

  if (!Number.isFinite(minX)) return null;

  const width = Math.max(0, Math.round(maxX - minX));
  const height = Math.max(0, Math.round(maxY - minY));
  const box: [number, number, number, number] = [Math.round(minX), Math.round(minY), width, height];
  docBoxMap.set(node, box);

  // If synthetic grouping node (not in trace elements and not in det tree), mark as absolute container
  const isSynthetic = !isRoot && !rectById.has(node.id) && (!detById || !detById.has(node.id));
  if (isSynthetic) {
    node.layout = {
      ...node.layout,
      position: 'absolute',
      zIndex: node.layout?.zIndex ?? 10,
    };
    node.sizing = {
      ...node.sizing,
      width: box[2] > 0 ? `${box[2]}px` : (node.sizing?.width ?? '100%'),
      minHeight: box[3] > 0 ? `${box[3]}px` : (node.sizing?.minHeight ?? '0px'),
    };
  }

  return box;
}

export interface MergeSpecsOptions {
  /**
   * Node id yang kunci kinetika/AST-nya dibuka (target pelanggaran evaluator).
   * Untuk id ini LLM menang atas sensor pada field yang ia emisi; di luar itu
   * perilaku lama dipertahankan (sensor menang).
   */
  unlocked?: Set<string>;
}

/**
 * Kinetics: default tetap terkunci ke sensor (det.kinetics). Untuk node yang
 * kuncinya dibuka, timeline LLM menggantikan timeline deterministik dengan id
 * yang sama (atau ditambahkan bila belum ada).
 */
function mergeKinetics(
  det: STDIRSpec['kinetics'],
  llm: STDIRSpec['kinetics'] | undefined,
  unlocked: Set<string>,
): STDIRSpec['kinetics'] {
  if (!llm || llm.length === 0 || unlocked.size === 0) return det;
  const byId = new Map(det.map((timeline) => [timeline.id, timeline]));
  const order = det.map((timeline) => timeline.id);
  for (const timeline of llm) {
    const owner = timeline.triggerId?.replace(/__wrap$/, '');
    if (!owner || !unlocked.has(owner)) continue;
    if (!byId.has(timeline.id)) order.push(timeline.id);
    byId.set(timeline.id, timeline);
  }
  return order.map((id) => byId.get(id)!).filter(Boolean);
}

export function mergeSpecs(
  llm: STDIRSpec,
  det: STDIRSpec,
  trace?: ProbeOutput,
  options: MergeSpecsOptions = {},
): STDIRSpec {
  const detById = new Map<string, STDIRNode>();
  const detParent = new Map<string, string>();
  indexDetTree(det.root, detById, detParent);

  let documentHeight = trace?.metadata.totalScrollHeight ?? det.metadata?.totalScrollHeight ?? 0;
  if (trace && !documentHeight) {
    for (const element of trace.elements) {
      documentHeight = Math.max(documentHeight, element.rect[1] + element.rect[3]);
    }
  }

  const rectById = new Map<string, [number, number, number, number]>();
  if (trace) {
    for (const element of trace.elements) {
      const firstState = element.states[0];
      const m0 = firstState && firstState.s === 0 ? parseMatrix2D(firstState.t ?? null) : null;
      const layoutX = Math.round(element.rect[0] - (m0?.e ?? 0));
      const layoutYRaw = Math.round(element.rect[1] - (m0?.f ?? 0));
      const layoutY = documentHeight > 0
        ? Math.min(Math.max(0, layoutYRaw), Math.max(0, documentHeight - element.rect[3]))
        : Math.max(0, layoutYRaw);
      rectById.set(element.id, [layoutX, layoutY, element.rect[2], element.rect[3]]);
    }
  } else {
    // Robust fallback: reconstruct rect geometry from deterministic spec when trace is omitted
    const parsePx = (val?: string): number => {
      if (!val) return 0;
      const match = /(-?\d+(?:\.\d+)?)px/.exec(val);
      return match && match[1] !== undefined ? Math.round(Number.parseFloat(match[1])) : 0;
    };
    const extractDetGeom = (node: STDIRNode): void => {
      if (node.id !== det.root.id) {
        let x = 0;
        let y = 0;
        if (node.layout?.inset) {
          const topMatch = /top-\[(-?\d+)px\]/.exec(node.layout.inset);
          const leftMatch = /left-\[(-?\d+)px\]/.exec(node.layout.inset);
          if (topMatch && topMatch[1] !== undefined) y = Number.parseInt(topMatch[1], 10);
          if (leftMatch && leftMatch[1] !== undefined) x = Number.parseInt(leftMatch[1], 10);
        }
        const w = parsePx(node.sizing?.width);
        const h = parsePx(node.sizing?.minHeight);
        if (w > 0 || h > 0 || node.layout?.inset) {
          rectById.set(node.id, [x, y, w, h]);
        }
      }
      for (const child of node.children) extractDetGeom(child);
    };
    extractDetGeom(det.root);
  }

  const placed = new Set<string>();

  const enrich = (node: STDIRNode): STDIRNode => {
    placed.add(node.id);
    const source = detById.get(node.id);
    const unlockedNode = options.unlocked?.has(node.id) ?? false;
    const merged: STDIRNode = {
      ...node,
      ...(source
        ? {
            tag: source.tag ?? node.tag,
            content: source.content,
            // Kunci dibuka: field yang diemisikan LLM menang untuk simpul yang
            // terkena pelanggaran; di luar itu sensor tetap otoritatif.
            sizing: unlockedNode
              ? { ...source.sizing, ...node.sizing }
              : (source.sizing ?? node.sizing),
            visual: unlockedNode
              ? { ...source.visual, ...node.visual }
              : (source.visual ?? node.visual),
            // Fase 4.6: superset merge - the sensor wins on every field it
            // models, but LLM-authored typography fields the sensor does not
            // model (e.g. fontRole on text nodes) are preserved.
            typography: source.typography ? { ...node.typography, ...source.typography } : node.typography,
            ...(source.layout?.position
              ? {
                  layout: {
                    ...node.layout,
                    position: source.layout.position,
                    inset: source.layout.inset,
                    zIndex: source.layout.zIndex,
                    ...(unlockedNode
                      ? {
                          ...(node.layout?.display !== undefined ? { display: node.layout.display } : {}),
                          ...(node.layout?.direction !== undefined ? { direction: node.layout.direction } : {}),
                        }
                      : {}),
                  },
                }
              : {}),
          }
        : {}),
      children: node.children.map(enrich),
    };
    return merged;
  };

  const root = enrich(llm.root);

  const attachMissingChildren = (node: STDIRNode): void => {
    const source = detById.get(node.id);
    if (!source) return;
    const existing = new Set(node.children.map((child) => child.id));
    for (const detChild of source.children) {
      if (placed.has(detChild.id) || existing.has(detChild.id)) continue;
      node.children.push(detChild);
      collectIds(detChild, placed);
    }
    for (const child of node.children) attachMissingChildren(child);
  };
  attachMissingChildren(root);

  for (const [id, node] of detById) {
    if (placed.has(id) || id === det.root.id) continue;
    const parentId = detParent.get(id);
    if (parentId && placed.has(parentId)) continue;
    root.children.push(node);
    collectIds(node, placed);
  }

  // 1. Bottom-up pass: synthesize spatial envelopes and compute document-level bounding boxes
  // docBoxMap stores [docX, docY, width, height]
  const docBoxMap = new Map<STDIRNode, [number, number, number, number]>();

  synthesizeEnvelope(root, rectById, docBoxMap, true, detById);

  // 2. Top-down pass: apply local coordinate offsets for positioned elements
  const applyLocalOffsets = (
    node: STDIRNode,
    parentDocX: number,
    parentDocY: number,
    isDirectRootChild: boolean,
    parentId = det.root.id,
  ): void => {
    const box = docBoxMap.get(node);
    let currentDocX = parentDocX;
    let currentDocY = parentDocY;

    if (node !== root && box) {
      const pos = node.layout?.position;
      const detSource = detById.get(node.id);
      const originalParentId = detParent.get(node.id) ?? det.root.id;
      const keepDetInset = Boolean(detSource?.layout?.inset && parentId === originalParentId);
      if (pos === 'absolute') {
        currentDocX = box[0];
        currentDocY = box[1];

        let localX = box[0] < 0 ? box[0] - parentDocX : Math.max(0, box[0] - parentDocX);
        let localY = box[1] < 0 ? box[1] - parentDocY : Math.max(0, box[1] - parentDocY);

        if (isDirectRootChild && documentHeight > 0 && box[3] >= 0) {
          localY = Math.min(localY, Math.max(0, documentHeight - box[3]));
          currentDocY = localY;
        }

        node.layout = {
          ...node.layout,
          inset: keepDetInset ? detSource!.layout!.inset! : `top-[${localY}px] left-[${localX}px]`,
          zIndex: node.layout?.zIndex ?? 10,
        };

        if (box[2] > 0 && !node.sizing?.width) {
          node.sizing = {
            ...node.sizing,
            width: `${box[2]}px`,
          };
        }
        if (box[3] > 0 && !node.sizing?.minHeight && node.children.length === 0) {
          node.sizing = {
            ...node.sizing,
            minHeight: `${box[3]}px`,
          };
        }
      } else if (pos === 'relative' || pos === 'sticky') {
        // Relative and sticky establish a containing block for absolute descendants
        currentDocX = box[0];
        currentDocY = box[1];
      } else if (pos === 'fixed') {
        currentDocX = box[0];
        currentDocY = box[1];
      }
    }

    for (const child of node.children) {
      applyLocalOffsets(child, currentDocX, currentDocY, node === root, node.id);
    }
  };

  applyLocalOffsets(root, 0, 0, true, det.root.id);

  return {
    version: '2.0',
    theme: llm.theme ?? det.theme,
    root,
    kinetics: mergeKinetics(det.kinetics, llm.kinetics, options.unlocked ?? new Set()),
    ...(det.interactions ? { interactions: det.interactions } : {}),
    ...(det.timeTracks ? { timeTracks: det.timeTracks } : {}),
    metadata: { ...det.metadata, generatedBy: 'llm' },
  };
}

export async function generateSTDIR(trace: ProbeOutput, options: GenerateOptions): Promise<GenerateResult> {
  if (options.provider === 'deterministic') {
    const { spec } = buildSTDIR(trace);
    return { spec, generatedBy: 'deterministic', warnings: [] };
  }

  const env = loadEnvFile(options.envFile ?? 'model.env');
  let provider: ProviderId | null = null;

  if (options.provider === 'auto') {
    for (const candidate of PROVIDER_ORDER) {
      const probe = await healthProbe(candidate, env);
      if (probe.ok) {
        provider = candidate;
        break;
      }
    }
  } else {
    const apiKey = resolveApiKey(options.provider, env);
    if (apiKey) provider = options.provider;
  }

  if (!provider) {
    const { spec } = buildSTDIR(trace);
    return {
      spec,
      generatedBy: 'deterministic',
      warnings: ['no usable LLM provider key found; fell back to deterministic builder'],
    };
  }

  const preset = PROVIDERS[provider];
  const screenshots = (options.screenshotPaths ?? []).filter((file) => file.length > 0);
  const useVision = screenshots.length > 0;
  const model = options.model ?? (useVision ? preset.visionModel : preset.textModel);
  const apiKey = resolveApiKey(provider, env);
  if (!apiKey) throw new Error(`missing API key for provider ${provider}`);

  const schemaJson = readFileSync(new URL('../dsl/schema.json', import.meta.url), 'utf8');
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(schemaJson) },
    {
      role: 'user',
      content: [
        ...screenshots.slice(0, 5).map((file) => ({ type: 'image_url' as const, image_url: { url: imageDataUrl(file) } })),
        { type: 'text' as const, text: buildUserPrompt(trace, Math.min(5, screenshots.length)) },
      ],
    },
  ];

  // Pilar 4: ronde kritik multimodal. Bukti visual fase-kunci + pelanggaran
  // konkret dikirim sebagai pesan tersendiri; target pelanggaran membuka kunci.
  const unlocked = new Set(
    options.unlockedKinetics ?? violationTargetIds(options.feedback),
  );
  if (options.feedback) {
    messages.push({
      role: 'user',
      content: [
        ...(options.feedback.visualDiffImages ?? [])
          .slice(0, 6)
          .map((file) => ({ type: 'image_url' as const, image_url: { url: imageDataUrl(file) } })),
        { type: 'text' as const, text: buildDiagnosticPrompt(options.feedback) },
      ],
    });
  }

  const maxAttempts = 1 + (options.maxRepairAttempts ?? 2);
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const content = await chatCompletion({
      provider,
      model,
      apiKey,
      jsonMode: true,
      temperature: options.temperature ?? 0.2,
      messages,
    });

    let parsed: unknown;
    try {
      parsed = extractJson(content);
    } catch (error) {
      lastErrors = [error instanceof Error ? error.message : String(error)];
    }
    if (parsed !== undefined) {
      const validation = validateSTDIR(parsed);
      if (validation.valid) {
        const llmSpec = parsed as STDIRSpec;
        if (options.mode === 'raw') {
          return {
            spec: llmSpec,
            generatedBy: 'llm',
            warnings: validation.warnings,
            provider,
            model,
            attempts: attempt,
          };
        }
        const det = buildSTDIR(trace);
        const merged = mergeSpecs(llmSpec, det.spec, trace, { unlocked });
        const mergedValidation = validateSTDIR(merged);
        return {
          spec: merged,
          generatedBy: 'hybrid',
          warnings: mergedValidation.warnings,
          provider,
          model,
          attempts: attempt,
        };
      }
      lastErrors = validation.errors;
    }

    if (attempt < maxAttempts) {
      messages.push({ role: 'assistant', content });
      messages.push({ role: 'user', content: buildRepairPrompt(lastErrors) });
    }
  }

  const { spec } = buildSTDIR(trace);
  return {
    spec,
    generatedBy: 'deterministic',
    warnings: [`LLM generation failed after ${maxAttempts} attempts: ${lastErrors.join('; ').slice(0, 300)}`],
  };
}
