#!/usr/bin/env node
/**
 * Stage 1 — media evidence packet builder (read-only).
 *
 * Merges three sources into one diagnostic packet:
 *   1. the frozen bridged trace  (canonical geometry, roles, per-state styles)
 *   2. the raw v3 sensor jsonl   (per-frame phase timeline: loading -> morph ->
 *                                 ready -> settled, with scrollY + virtual time)
 *   3. the live corroboration    (readyState/networkState/error, timestamps)
 *
 * It answers the Stage-1 question -- "what does the browser actually see for
 * every media, and why is there an 84px/-11px offset on COLLINS?" -- without
 * touching the probe, DSL, compiler, evaluator or any rendered visual.
 *
 * Usage:
 *   npx tsx scripts/media-evidence.ts \
 *     --trace runs/demo/wearecollins-v3/trace.json \
 *     --raw runs/site/wearecollins/trace-v3.jsonl \
 *     --live runs/demo/wearecollins-v3/media-evidence-live.json \
 *     --out runs/demo/wearecollins-v3/media-evidence.json
 */
import fs from 'fs-extra';
import path from 'node:path';
import readline from 'node:readline';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  coalesceMediaClusters,
  isMediaVisual,
  isShadowNodeId,
  settledBox,
} from '../src/dsl/media-coalesce.js';
import type { CompactElement, ProbeOutput } from '../src/probe/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
};

const TRACE_PATH = path.resolve(ROOT, option('trace', 'runs/demo/wearecollins-v3/trace.json'));
const RAW_PATH = path.resolve(ROOT, option('raw', 'runs/site/wearecollins/trace-v3.jsonl'));
const LIVE_PATH = path.resolve(ROOT, option('live', 'runs/demo/wearecollins-v3/media-evidence-live.json'));
const OUT_PATH = path.resolve(ROOT, option('out', 'runs/demo/wearecollins-v3/media-evidence.json'));
const FIXTURE_SUMMARY = path.resolve(ROOT, option('fixtures', 'runs/fixtures/summary.json'));
const BASELINE_MANIFEST = path.resolve(ROOT, option('baseline', 'runs/demo/wearecollins-v3/baseline/manifest.json'));

type Rect = [number, number, number, number];

interface TimelineEntry {
  frame: number;
  scrollY: number;
  virtualTime: number | null;
  tag: string;
  rect: Rect;
  transform?: string;
  opacity?: number;
  clipPath?: string;
  objectFit?: string;
  src?: string;
  poster?: string;
  shadow?: boolean;
  atomic?: boolean;
}

const r1 = (v: number): number => Math.round(v * 10) / 10;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const rectOf = (r: number[]): Rect => [r1(r[0]!), r1(r[1]!), r1(r[2]!), r1(r[3]!)];
const qpathOf = (id: string): string => id.replace(/^q/, '').replace(/#\d+$/, '');
const short = (value: string | undefined, max = 90): string =>
  value ? (value.length > max ? `${value.slice(0, max)}…` : value) : '';

function rectDelta(from: Rect, to: Rect): Rect {
  return [r2(to[0] - from[0]), r2(to[1] - from[1]), r2(to[2] - from[2]), r2(to[3] - from[3])];
}

function playbackIdOf(...urls: Array<string | undefined>): string | undefined {
  for (const url of urls) {
    const match = url ? /(?:stream|image)\.mux\.com\/([A-Za-z0-9]+)/.exec(url) : null;
    if (match) return match[1];
  }
  return undefined;
}

/** Stream the raw jsonl and keep only keyframes for the requested q-paths. */
async function collectTimelines(qpaths: Set<string>): Promise<Map<string, TimelineEntry[]>> {
  const map = new Map<string, TimelineEntry[]>();
  const stream = fs.createReadStream(RAW_PATH, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let frameIndex = 0;
  for await (const line of rl) {
    if (!line.includes('"FRAME"') || !line.includes('"nodes"')) continue;
    let record: { type?: string; pos?: { y?: number }; tv?: number; nodes?: any[] };
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record.type !== 'FRAME') continue;
    const scrollY = r1(record.pos?.y ?? 0);
    const virtualTime = typeof record.tv === 'number' ? record.tv : null;
    frameIndex += 1;
    for (const node of record.nodes ?? []) {
      const q = node.q as string | undefined;
      if (!q || !qpaths.has(q)) continue;
      const style = node.s ?? {};
      const entry: TimelineEntry = {
        frame: frameIndex - 1,
        scrollY,
        virtualTime,
        tag: node.t,
        rect: rectOf(node.r),
      };
      if (style.transform) entry.transform = style.transform;
      if (style.opacity) entry.opacity = Number(style.opacity);
      if (style.clipPath) entry.clipPath = style.clipPath;
      if (style.objectFit) entry.objectFit = style.objectFit;
      if (node.src) entry.src = node.src;
      if (node.poster) entry.poster = node.poster;
      if (node.shadow) entry.shadow = true;
      if (node.atomic) entry.atomic = true;
      const list = map.get(q) ?? [];
      const prev = list[list.length - 1];
      const same = prev
        && prev.tag === entry.tag
        && JSON.stringify(prev.rect) === JSON.stringify(entry.rect)
        && prev.transform === entry.transform
        && prev.opacity === entry.opacity
        && prev.clipPath === entry.clipPath
        && prev.objectFit === entry.objectFit
        && prev.src === entry.src;
      if (!same) list.push(entry);
      map.set(q, list);
    }
  }
  return map;
}

function mediaRole(el: CompactElement, videoClusters: ReturnType<typeof coalesceMediaClusters>): string {
  for (const cluster of videoClusters.clusters) {
    const member = cluster.members.find((m) => m.id === el.id);
    if (!member) continue;
    if (cluster.representative.id === el.id) return 'host';
    if (el.tag === 'img' && /image\.mux\.com|thumbnail/.test(el.src ?? '')) return 'poster';
    if (el.tag === 'video' || el.tag === 'mux-video') return 'content';
    if (isShadowNodeId(el.id)) return 'shadow-internal';
    return 'layer';
  }
  if (videoClusters.droppedIds.has(el.id)) return 'dropped-layer';
  if (el.tag === 'img' || el.tag === 'picture') return 'image';
  return 'media';
}

async function main(): Promise<void> {
  const trace = (await fs.readJson(TRACE_PATH)) as ProbeOutput;
  const live = (await fs.pathExists(LIVE_PATH)) ? await fs.readJson(LIVE_PATH) : null;
  const manifest = (await fs.pathExists(BASELINE_MANIFEST)) ? await fs.readJson(BASELINE_MANIFEST) : null;

  // ── inventory + clusters from the frozen trace ────────────────────────────
  const mediaElements = trace.elements.filter(isMediaVisual);
  const clusters = coalesceMediaClusters(trace.elements);
  const qpaths = new Set(mediaElements.map((el) => qpathOf(el.id)));
  for (const cluster of clusters.clusters) {
    for (const member of cluster.members) qpaths.add(qpathOf(member.id));
  }
  const timelines = await collectTimelines(qpaths);

  // ── logical media: video clusters get full lifecycle ──────────────────────
  const logicalMedia: any[] = [];
  const clusterMemberIds = new Set<string>();
  for (const cluster of clusters.clusters) {
    const rep = cluster.representative;
    for (const member of cluster.members) clusterMemberIds.add(member.id);
    const slotQ = qpathOf(rep.id);
    const slot = timelines.get(slotQ) ?? [];
    const loading = slot[0];
    const hydrated = slot.find((entry) => loading && entry.tag !== loading.tag);
    const settled = slot[slot.length - 1];
    const posterMember = cluster.members.find(
      (m) => m.tag === 'img' && /image\.mux\.com|thumbnail/.test(m.src ?? m.poster ?? ''),
    );
    const contentMember = cluster.members.find(
      (m) => (m.tag === 'video' || m.tag === 'mux-video') && /stream\.mux\.com|\.m3u8|\.mp4/.test(m.src ?? ''),
    );
    const shadowIds = cluster.members.filter((m) => isShadowNodeId(m.id)).map((m) => m.id);
    const playbackId = playbackIdOf(rep.src, posterMember?.src, contentMember?.src);
    const liveMatches = live && playbackId
      ? Object.entries(live.phases as Record<string, any>).flatMap(([phase, value]: [string, any]) =>
          (value.nodes as any[])
            .filter((node: any) => node?.media === 'video' && String(node.currentSrc).includes(playbackId))
            .map((node: any) => ({
              phase,
              readyState: node.readyState,
              networkState: node.networkState,
              errorCode: node.errorCode,
              rect: node.rect,
              currentSrc: short(node.currentSrc, 120),
            })),
        )
      : [];

    const loadingToReady = loading && hydrated ? rectDelta(loading.rect, hydrated.rect) : null;
    const readyToSettled = hydrated && settled ? rectDelta(hydrated.rect, settled.rect) : null;

    logicalMedia.push({
      logicalMediaId: `lm-${logicalMedia.filter((m) => m.kind === 'video').length + 1}`,
      kind: 'video',
      host: {
        nodeId: rep.id,
        tag: rep.tag,
        rect: rectOf(rep.rect),
        settledBox: rectOf(settledBox(rep)),
        atomic: rep.atomic === 1,
        shadowRootHost: rep.shadow === 1,
      },
      poster: posterMember
        ? { nodeId: posterMember.id, tag: posterMember.tag, src: short(posterMember.src, 140), rect: rectOf(posterMember.rect) }
        : null,
      content: contentMember
        ? { nodeId: contentMember.id, tag: contentMember.tag, src: short(contentMember.src, 140), rect: rectOf(contentMember.rect), objectFit: contentMember.style?.of ?? null }
        : null,
      shadowInternals: shadowIds.map((id) => {
        const member = cluster.members.find((m) => m.id === id)!;
        const timeline = timelines.get(qpathOf(id)) ?? [];
        return {
          nodeId: id,
          tag: member.tag,
          rect: rectOf(member.rect),
          firstSeenFrame: timeline[0]?.frame ?? null,
          firstSeenScrollY: timeline[0]?.scrollY ?? null,
        };
      }),
      playbackId: playbackId ?? null,
      phases: {
        loading: loading
          ? { tag: loading.tag, rect: loading.rect, frame: loading.frame, scrollY: loading.scrollY, virtualTime: loading.virtualTime, transform: loading.transform ?? 'none', opacity: loading.opacity ?? 1, clipPath: loading.clipPath ?? 'none', objectFit: loading.objectFit ?? null }
          : null,
        ready: hydrated
          ? { tag: hydrated.tag, rect: hydrated.rect, frame: hydrated.frame, scrollY: hydrated.scrollY, virtualTime: hydrated.virtualTime, transform: hydrated.transform ?? 'none', opacity: hydrated.opacity ?? 1, clipPath: hydrated.clipPath ?? 'none', objectFit: hydrated.objectFit ?? null }
          : null,
        settled: settled
          ? { tag: settled.tag, rect: settled.rect, frame: settled.frame, scrollY: settled.scrollY, virtualTime: settled.virtualTime }
          : null,
      },
      offsets: {
        loadingToReady,
        readyToSettled,
        posterOffsetFromReadyHost: posterMember && hydrated ? rectDelta(hydrated.rect, rectOf(posterMember.rect)) : null,
        note: hydrated && loading && hydrated.tag !== loading.tag
          ? `slot morph ${loading.tag} -> ${hydrated.tag} at frame ${hydrated.frame} (scrollY ${hydrated.scrollY})`
          : 'no element morph observed',
      },
      live: liveMatches.length > 0 ? { matches: liveMatches } : null,
      provenance: {
        geometry: path.relative(ROOT, TRACE_PATH),
        timeline: path.relative(ROOT, RAW_PATH),
        live: live ? path.relative(ROOT, LIVE_PATH) : null,
      },
    });
  }

  // ── image-only media (identity host, no lifecycle) ────────────────────────
  const imageMedia: any[] = [];
  for (const el of mediaElements) {
    if (clusterMemberIds.has(el.id) || clusters.droppedIds.has(el.id)) continue;
    imageMedia.push({
      logicalMediaId: `lm-img-${imageMedia.length + 1}`,
      kind: el.tag === 'svg' ? 'svg' : 'image',
      host: { nodeId: el.id, tag: el.tag, rect: rectOf(el.rect) },
      src: short(el.src, 140),
      poster: short(el.poster, 140),
      objectFit: el.style?.of ?? null,
      shadow: el.shadow === 1,
      atomic: el.atomic === 1,
    });
  }

  // ── media inventory (flat, every node classified) ─────────────────────────
  const inventory = mediaElements.map((el) => ({
    nodeId: el.id,
    tag: el.tag,
    role: mediaRole(el, clusters),
    rect: rectOf(el.rect),
    mediaType: el.mediaType ?? null,
    src: short(el.src, 120),
    poster: short(el.poster, 120),
    shadow: el.shadow === 1,
    atomic: el.atomic === 1,
    states: el.states?.length ?? 0,
  }));

  // ── live phase summary ────────────────────────────────────────────────────
  const liveSummary = live
    ? {
        url: live.url,
        generatedAt: live.generatedAt,
        readiness: live.readiness,
        phases: Object.fromEntries(
          Object.entries(live.phases as Record<string, any>).map(([name, phase]: [string, any]) => [
            name,
            {
              scrollY: phase.scrollY,
              capturedAtMs: phase.capturedAtMs,
              videos: (phase.nodes as any[])
                .filter((n) => n.media === 'video')
                .map((n) => ({
                  path: n.path,
                  inShadow: n.inShadow,
                  readyState: n.readyState,
                  networkState: n.networkState,
                  errorCode: n.errorCode,
                  rect: n.rect,
                  currentSrc: short(n.currentSrc, 90),
                })),
              muxHosts: (phase.nodes as any[])
                .filter((n) => n.tag === 'mux-player' || n.tag === 'mux-video')
                .map((n) => ({ tag: n.tag, inShadow: n.inShadow, rect: n.rect })),
            },
          ]),
        ),
      }
    : null;

  // ── gate before Stage 3 ───────────────────────────────────────────────────
  const videoClusters = logicalMedia.filter((m) => m.kind === 'video');
  const hero = videoClusters[0];
  const heroOffset = hero?.offsets?.loadingToReady as Rect | null;
  const fixtureReplication = (await fs.pathExists(FIXTURE_REPLICATION())) ? await fs.readJson(FIXTURE_REPLICATION()) : null;
  const fixtureSummary = (await fs.pathExists(FIXTURE_SUMMARY)) ? await fs.readJson(FIXTURE_SUMMARY) : null;
  const fixturesAllPass = Boolean(
    fixtureSummary &&
      Object.values(fixtureSummary.pass1 as Record<string, any>).every((observation: any) => observation.verdict?.allPass),
  );
  const baselineCommit = manifest?.git?.baseline_commit ?? 'bb75acb';
  let pipelineUntouched = false;
  try {
    const diff = execSync(
      `git diff --name-only ${baselineCommit} -- src/probe src/dsl src/compiler src/eval`,
      { cwd: ROOT, encoding: 'utf8' },
    ).trim();
    pipelineUntouched = diff.length === 0;
  } catch {
    pipelineUntouched = false;
  }
  const baselineReport = await fs.pathExists(path.join(ROOT, 'runs/demo/wearecollins-v3/baseline/report-v3-run1.json'))
    ? await fs.readJson(path.join(ROOT, 'runs/demo/wearecollins-v3/baseline/report-v3-run1.json'))
    : null;

  const gate = {
    generatedAt: new Date().toISOString(),
    checks: [
      {
        id: 'hosts-identified',
        requirement: 'setiap media pada COLLINS memiliki host yang teridentifikasi',
        pass: logicalMedia.every((m) => Boolean(m.host?.nodeId)) && imageMedia.every((m) => Boolean(m.host?.nodeId)),
        detail: `${logicalMedia.length} logical (video) + ${imageMedia.length} image media; inventory ${inventory.length} node`,
      },
      {
        id: 'roles-distinguishable',
        requirement: 'poster, ready video, dan shadow internals dapat dibedakan',
        pass: videoClusters.every((m) => m.poster && m.content && m.shadowInternals.length > 0),
        detail: videoClusters.map((m) => `${m.logicalMediaId}: poster=${Boolean(m.poster)} content=${Boolean(m.content)} shadow=${m.shadowInternals.length}`).join('; '),
      },
      {
        id: 'loading-ready-geometry',
        requirement: 'loading dan ready geometry tersedia',
        pass: videoClusters.every((m) => m.phases.loading && m.phases.ready && m.phases.settled),
        detail: videoClusters.map((m) => `${m.logicalMediaId}: loading=${m.phases.loading?.frame} ready=${m.phases.ready?.frame} settled=${m.phases.settled?.frame}`).join('; '),
      },
      {
        id: 'fixtures-deterministic',
        requirement: 'fixture berhasil mereproduksi masalah secara deterministik',
        pass: fixturesAllPass && Boolean(fixtureReplication?.__allEqual),
        detail: `fixtures pass1 allPass=${fixturesAllPass}; replication allEqual=${fixtureReplication?.__allEqual ?? 'n/a'}`,
      },
      {
        id: 'offset-cause-demonstrated',
        requirement: 'penyebab offset 84px/-11px dapat ditunjukkan dari evidence packet',
        pass: Boolean(
          heroOffset &&
            Math.abs(heroOffset[0]) >= 9 && Math.abs(heroOffset[0]) <= 14 &&
            Math.abs(heroOffset[1]) >= 82 && Math.abs(heroOffset[1]) <= 87 &&
            hero.phases.loading?.tag === 'img' &&
            String(hero.phases.ready?.tag).includes('mux-player'),
        ),
        detail: hero
          ? `hero offset dx=${heroOffset?.[0]} dy=${heroOffset?.[1]} (loading ${hero.phases.loading?.tag} frame ${hero.phases.loading?.frame} -> ready ${hero.phases.ready?.tag} frame ${hero.phases.ready?.frame})`
          : 'hero cluster missing',
      },
      {
        id: 'baseline-pass-unchanged',
        requirement: 'baseline PASS tetap tidak berubah',
        pass: baselineReport?.verdict === 'PASS' && pipelineUntouched,
        detail: `baseline verdict=${baselineReport?.verdict ?? 'missing'}; pipeline diff since ${baselineCommit}: ${pipelineUntouched ? 'none' : 'CHANGED'}`,
      },
    ],
  };
  gate.allPass = gate.checks.every((check) => check.pass);

  // ── packet + summary ──────────────────────────────────────────────────────
  const packet = {
    generatedAt: new Date().toISOString(),
    scope: 'Stage 1 media evidence packet — COLLINS (read-only diagnostics)',
    sources: {
      trace: path.relative(ROOT, TRACE_PATH),
      raw: path.relative(ROOT, RAW_PATH),
      live: live ? path.relative(ROOT, LIVE_PATH) : null,
    },
    environment: trace.metadata.environment ?? null,
    counts: {
      traceElements: trace.elements.length,
      mediaNodes: mediaElements.length,
      videoClusters: videoClusters.length,
      imageMedia: imageMedia.length,
      shadowInternals: inventory.filter((n) => n.shadow).length,
    },
    mediaInventory: inventory,
    logicalMedia,
    imageMedia,
    live: liveSummary,
    gate,
  };
  await fs.ensureDir(path.dirname(OUT_PATH));
  await fs.writeJson(OUT_PATH, packet, { spaces: 2 });

  // ── markdown summary ──────────────────────────────────────────────────────
  const lines: string[] = [];
  lines.push('# Media evidence packet — COLLINS');
  lines.push('');
  lines.push(`Generated: ${packet.generatedAt} · sources: trace + raw frames + live corroboration`);
  lines.push('');
  lines.push('## Logical media (video)');
  lines.push('');
  lines.push('| id | host | playback | loading (frame @ scrollY) | ready (frame @ scrollY) | offset loading→ready [dx,dy,dw,dh] | shadow internals | live readyState |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const media of videoClusters) {
    lines.push(
      `| ${media.logicalMediaId} | ${media.host.tag} \`${short(media.host.nodeId, 44)}\` | ${media.playbackId ?? '—'} | ` +
        `${media.phases.loading?.tag} f${media.phases.loading?.frame} @ ${media.phases.loading?.scrollY} | ` +
        `${media.phases.ready?.tag} f${media.phases.ready?.frame} @ ${media.phases.ready?.scrollY} | ` +
        `${JSON.stringify(media.offsets.loadingToReady)} | ${media.shadowInternals.length} | ` +
        `${media.live ? media.live.matches.map((match: any) => `${match.phase}:${match.readyState}/${match.networkState}`).slice(-2).join(' ') : '—'} |`,
    );
  }
  lines.push('');
  lines.push('## Hero causal timeline (keyframes, raw FRAME records)');
  lines.push('');
  lines.push('| frame | scrollY | tag | rect [x, yDoc, w, h] | transform | opacity | clipPath |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const entry of (timelines.get(qpathOf(hero?.host.nodeId ?? '')) ?? []).slice(0, 14)) {
    lines.push(`| ${entry.frame} | ${entry.scrollY} | ${entry.tag} | ${JSON.stringify(entry.rect)} | ${short(entry.transform, 40) || '—'} | ${entry.opacity ?? 1} | ${short(entry.clipPath, 30) || '—'} |`);
  }
  lines.push('');
  lines.push('## Image media');
  lines.push('');
  lines.push('| id | tag | rect | src |');
  lines.push('|---|---|---|---|');
  for (const media of imageMedia.slice(0, 24)) {
    lines.push(`| ${media.logicalMediaId} | ${media.host.tag} | ${JSON.stringify(media.host.rect)} | ${short(media.src, 70) || '—'} |`);
  }
  lines.push('');
  lines.push('## Live corroboration (wearecollins.com, same environment)');
  lines.push('');
  if (liveSummary) {
    lines.push(`Readiness: ${JSON.stringify(liveSummary.readiness)}`);
    lines.push('');
    for (const [phase, value] of Object.entries(liveSummary.phases as Record<string, any>)) {
      const ready = (value.videos as any[]).map((v) => `${v.readyState}/${v.networkState}`).join(', ') || 'no video mounted';
      lines.push(`- **${phase}** — scrollY ${value.scrollY}, t=${value.capturedAtMs} ms: ${value.videos.length} video (${ready})`);
    }
    lines.push('');
    lines.push('Note: the live site has drifted from the frozen record (live player width 1244 vs trace 1229); the frozen trace remains the geometry authority. The live pass contributes readyState/networkState and the pre-hydration observation only.');
  } else {
    lines.push('_No live evidence file found._');
  }
  lines.push('');
  lines.push('## Stage-1 gate (before Stage 3)');
  lines.push('');
  lines.push('| check | requirement | verdict | detail |');
  lines.push('|---|---|---|---|');
  for (const check of gate.checks) {
    lines.push(`| ${check.id} | ${check.requirement} | ${check.pass ? 'PASS' : 'FAIL'} | ${check.detail} |`);
  }
  lines.push('');
  lines.push(`**Gate: ${gate.allPass ? 'OPEN — Stage 3 may start' : 'CLOSED'}**`);
  lines.push('');

  const summaryPath = OUT_PATH.replace(/media-evidence\.json$/, 'media-evidence-summary.md');
  await fs.writeFile(summaryPath, lines.join('\n'));
  console.log(`[evidence] wrote ${path.relative(ROOT, OUT_PATH)}`);
  console.log(`[evidence] wrote ${path.relative(ROOT, summaryPath)}`);
  console.log(`[evidence] gate: ${gate.allPass ? 'OPEN' : 'CLOSED'} (${gate.checks.filter((c) => c.pass).length}/${gate.checks.length} checks)`);
}

function FIXTURE_REPLICATION(): string {
  return path.resolve(ROOT, 'runs/fixtures/replication.json');
}

void main().catch((error) => {
  console.error(`[evidence] fatal: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
