import type { STDIRNode, STDIRSpec } from '../dsl/types.js';
import { relativeLuminance } from '../dsl/build-stdir.js';
import { isVoidTag, mapLayout, mapSizing, mapTypography, mapVisual, resolveTag, rootClasses } from './tailwind-mapper.js';
import { buildKineticsModule } from './gsap-builder.js';
import { buildBehaviorModule } from './behavior-builder.js';
import { buildSceneStageModule } from './scene-builder.js';
import {
  buildResponsiveStylesheet,
  classifyResponsiveContainer,
  collectScrollRevealHiddenIds,
  computeDesktopBreakpointPx,
  computeMobileFontPx,
  computeMobileOrderMap,
  isLargeDisplayTypography,
  measuredAspectRatio,
  MOBILE_BREAKPOINT_PX,
  parsePx,
} from './responsive-builder.js';
import { validateSTDIR } from '../dsl/validate.js';

export interface CompileOptions {
  /** Emit scoped mobile reflow (< 768px) + gsap.matchMedia() (default: true). */
  responsive?: boolean;
}

export interface CompileResult {
  source: string;
  kineticsJson: string;
  sceneStageSource?: string;
  nodeCount: number;
  wrapperCount: number;
  timelineCount: number;
  trackCount: number;
}

function escapeContent(content: string): string {
  return JSON.stringify(content);
}

/** JSX attribute value: alt={"a \"b\""} — raw alt="a \"b\"" is invalid JSX. */
function jsxAttr(content: string): string {
  return `{${JSON.stringify(content)}}`;
}

/**
 * Render node text with explicit line breaks: a `\n` in content (from a
 * measured <br>) becomes a real <br/> element. JSX would collapse a raw
 * newline to a space and destroy intentional breaks ("Makers van <br>pallets").
 */
function jsxText(content: string): string {
  const parts = content.split('\n');
  if (parts.length === 1) return `{${escapeContent(content)}}`;
  const kept = parts.map((part) => part);
  while (kept.length > 0 && kept[0] === '') kept.shift();
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  if (kept.length === 0) return '{""}';
  return kept.map((part) => `{${escapeContent(part)}}`).join('<br/>');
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

function mediaClasses(tag: string, role: string, spec: STDIRSpec, objectFit?: string, source?: string): string[] {
  const isDarkGround = spec.theme.colors.ground ? relativeLuminance(spec.theme.colors.ground) < 0.5 : true;
  const fit = objectFit ? `object-${objectFit}` : 'object-cover';
  // Empty/icon SVG hosts are structural media, not photographic surfaces. The
  // old neutral gradient made every transparent 1×1 fallback look like a gray
  // pill/dot (especially the awards marks), even when the reference painted no
  // background there.
  if (tag === 'img' && (!source || source.startsWith('data:image/svg+xml'))) return [];
  // Gambar raster beralamat nyata: hiasan placeholder (gradient/border/rounded/
  // shadow) bukan bagian dari referensi — snapshot kanvas pun jadi kartu abu.
  // Hanya object-fit terukur yang dipertahankan.
  if (tag === 'img') return objectFit ? [fit] : [];
  if (tag === 'video') {
    if (role === 'media' && !isDarkGround) {
      return ['bg-gradient-to-br', 'from-slate-900', 'via-neutral-900', 'to-indigo-950', 'border', 'border-white/10', 'rounded-3xl', 'shadow-2xl', fit];
    }
    return isDarkGround
      ? ['bg-gradient-to-br', 'from-neutral-800', 'to-neutral-900', 'border', 'border-white/15', 'rounded-2xl', 'shadow-xl', fit]
      : ['bg-gradient-to-br', 'from-slate-100', 'to-slate-200', 'border', 'border-slate-300/60', 'rounded-2xl', 'shadow-md', fit];
  }
  if (isVoidTag(tag)) {
    return isDarkGround
      ? ['bg-gradient-to-br', 'from-neutral-800', 'to-neutral-900', 'border', 'border-white/10', 'rounded-2xl', 'shadow-lg', fit]
      : ['bg-gradient-to-br', 'from-neutral-100', 'to-neutral-200', 'border', 'border-neutral-200', 'rounded-2xl', 'shadow-sm', fit];
  }
  return [];
}

// Kolaps internal shadow-root pemutar media (mux-player) pada level spec —
// id bershadow-segment ("q0…0s.1.0s.1.0") adalah anak shadow root yang
// ditangkap sensor demi src video (docs/07 §9k). Chrome internalnya
// (media-theme/controller/track/media-poster-image) tidak boleh dirender:
// poster-image ber-gradient z-10 menutupi <video> asli (bukti:
// proof/wave1-gen-showreel.png). Poster resmi disintesis ulang dari muxId.
const isShadowNodeId = (id: string): boolean =>
  id.replace(/^q/, '').split('.').some((seg) => /^\d+s$/.test(seg));

export const nodeCarriesVideo = (node: STDIRNode): boolean =>
  node.tag === 'video' || node.tag === 'mux-video' || node.tag === 'mux-player' ||
  node.visual?.mediaType === 'video' ||
  (node.visual?.src ?? '').match(/stream\.mux\.com|\.m3u8|\.mp4$/) !== null ||
  node.children.some(nodeCarriesVideo);

/** The bridge gives the light-DOM mux-player a synthetic `#1` id. */
function isMuxPlayerNode(node: STDIRNode): boolean {
  return node.tag === 'mux-player' || node.tag === 'mux-video' || node.id.endsWith('#1');
}

function muxPosterFromSource(source: string): string | undefined {
  const muxId = /(?:image|stream)\.mux\.com\/([A-Za-z0-9]+)/.exec(source)?.[1];
  return muxId ? `https://image.mux.com/${muxId}/thumbnail.webp?width=1200` : undefined;
}

/** Find the first usable poster in a media subtree for a failed/late video. */
function videoPoster(node: STDIRNode): string | undefined {
  if (node.visual?.poster) return node.visual.poster;
  const source = node.visual?.src;
  if (source && (node.visual?.mediaType === 'video' || node.tag === 'video' || node.tag === 'mux-player' || node.tag === 'mux-video')) {
    return muxPosterFromSource(source);
  }
  for (const child of node.children) {
    const poster = videoPoster(child);
    if (poster) return poster;
  }
  return undefined;
}

export function collapsePlayerShadow(node: STDIRNode): STDIRNode {
  // Selalu rekonstruksi: mengembalikan `node` asli saat tak ada yang difilter
  // akan membuang hasil .map() rekursif — kolaps level dalam hilang diam-diam.
  const kept = node.children
    .filter((child) => !isShadowNodeId(child.id) || nodeCarriesVideo(child))
    .map(collapsePlayerShadow);
  return { ...node, children: kept };
}

function nodeHasVisibleText(node: STDIRNode): boolean {
  if ((node.content ?? '').trim().length > 0) return true;
  return node.children.some(nodeHasVisibleText);
}

/**
 * STAGE123 — Derive a concise WAI-ARIA AccName Step 2I fallback `title` for
 * icon-only `<a>` or `<button>` nodes that carry no visible text anywhere in
 * their subtree (preserves strict `verifyLayout` source `aria-label` parity).
 */
function inferControlAccessibleTitle(node: STDIRNode, tag: string): string | null {
  if (tag !== 'a' && tag !== 'button') return null;
  if (nodeHasVisibleText(node)) return null;
  const href = tag === 'a' ? (node.visual?.link ?? '').trim() : '';
  if (href) {
    if (href === '/' || href === '#') return 'Home';
    try {
      const parsed = new URL(href, 'https://stdir.local');
      const segs = parsed.pathname.split('/').filter(Boolean);
      const last = segs[segs.length - 1];
      if (last && !/^(?:index\.\w+|en|id|fr|de)$/i.test(last)) {
        const clean = decodeURIComponent(last).replace(/[-_]+/g, ' ').replace(/\.[a-z0-9]+$/i, '').trim();
        if (clean.length >= 2 && clean.length <= 48) {
          return clean.charAt(0).toUpperCase() + clean.slice(1);
        }
      }
      if (parsed.hostname && parsed.hostname !== 'stdir.local') {
        return parsed.hostname.replace(/^www\./i, '');
      }
      return 'Home';
    } catch {
      return 'Link';
    }
  }
  return tag === 'button' ? 'Action' : null;
}

const isExternalHttpUrl = (href?: string): boolean => Boolean(href && /^https?:\/\//i.test(href.trim()));

export function compileReact(spec: STDIRSpec, options: CompileOptions = {}): CompileResult {
  const responsive = options.responsive ?? true;
  const validation = validateSTDIR(spec);
  if (!validation.valid) throw new Error(`Invalid ST-DIR: ${validation.errors.join('; ')}`);
  const kinetics = buildKineticsModule(spec);
  // Mode measured: posisi sudah absolut parent-relative. Wrapper animasi WAJIB
  // pass-through ber-posisi (absolute left-0 top-0), kalau tidak ia jadi
  // containing block pada posisi flow-nya sendiri → offset ganda (F1: +1911 px).
  const measured = spec.metadata?.layoutMode === 'measured';
  const root = measured ? collapsePlayerShadow(spec.root) : coalesceTextStacks(collapsePlayerShadow(spec.root));
  const wrapIds = kinetics.wrapIds;
  const scrollRevealHiddenIds = responsive ? collectScrollRevealHiddenIds(spec) : new Set<string>();
  let wrapperCount = 0;

  // STAGE113: turunan terkunci-viewport (`position: fixed`/`sticky`) hanya terkunci
  // bila TIDAK ada leluhur yang menjadi containing block bagi mereka. Kelas
  // `transform-gpu` (translateZ(0)) dan `will-change: transform` menciptakannya —
  // CSS: transform pada leluhur mengubah `fixed` menjadi relatif terhadap leluhur
  // itu. Terukur (shopify-winter2026): body hanya punya track `backgroundColor`,
  // tetapi kelas promosi layer membuat nav, kanvas WebGL fullscreen, dan daftar
  // samping ikut tergulir (`y = −scrollY`) → hilang di stop 0.25/0.50/0.75 dan
  // kontrak pin gagal. Leluhur mana pun dari simpul terkunci-viewport tidak boleh
  // dipromosikan jadi lapisan transform oleh generator.
  const hasViewportLockedDescendant = (node: STDIRNode): boolean =>
    node.children.some(
      (child) => child.layout?.position === 'fixed' || child.layout?.position === 'sticky' || hasViewportLockedDescendant(child),
    );
  const renderNode = (node: STDIRNode, depth: number, mobileOrder?: number): string => {
    const pad = '  '.repeat(depth + 2);
    const innerPad = '  '.repeat(depth + 3);
    const tag = resolveTag(node, wrapIds);
    const animated = spec.kinetics.some((timeline) =>
      timeline.tracks.some((track) => track.targetId === node.id),
    );
    const promoteLayer = animated && !hasViewportLockedDescendant(node);
    // Rail #3: jalur canonical hanya aktif bila spec membawa lifecycle kanonik;
    // tanpa itu jalur legacy (P0) yang berlaku — aturan lama tidak menimpa
    // geometri graf kanonik.
    const canonicalLifecycle = node.visual?.mediaHost ? node.visual?.mediaLifecycle : undefined;
    const canonicalPhases = node.visual?.mediaHost ? node.visual?.mediaPhases : undefined;
    const rawTag = (node.tag ?? 'div').toLowerCase();
    const isCanonicalMedia = Boolean(canonicalLifecycle && canonicalPhases);
    // Tahap 6.1: SEMUA host kanonik memakai jalur host/layer. Elemen media
    // yang digantikan (video/img/picture/canvas/svg/iframe) tidak bisa punya
    // child → host-nya menjadi wrapper <div>; custom element boleh
    // mempertahankan tag referensinya.
    const isLayeredCanonicalHost = isCanonicalMedia;
    const hostTag = isLayeredCanonicalHost
      ? (rawTag.includes('-')
          ? rawTag
          : ['video', 'img', 'picture', 'canvas', 'svg', 'iframe'].includes(rawTag)
            ? 'div'
            : rawTag)
      : rawTag;
    const classes = joinClasses([
      ...mapVisual(node.visual, spec.theme),
      ...mapLayout(node.layout),
      ...mapSizing(node.sizing),
      ...mapTypography(node.typography),
      ...(isLayeredCanonicalHost
        ? ['overflow-hidden', ...(node.layout?.position ? [] : ['relative'])]
        : mediaClasses(tag, node.role, spec, node.visual?.objectFit, node.visual?.src)),
      ...(!measured && node.role === 'button' && node.children.length === 0 ? ['rounded-full', 'flex', 'items-center', 'justify-center'] : []),
      ...(promoteLayer ? ['transform-gpu', 'will-change-transform'] : []),
      // Mode measured: lebar terukur otoritatif — preflight Tailwind
      // (img{max-width:100%}) akan mengempiskan media di dalam wrapper 0-lebar.
      ...(measured && node.sizing?.width ? ['max-w-none'] : []),
    ]);
    const classAttr = classes.length > 0 ? ` className="${classes}"` : '';
    const isWrapped = wrapIds.has(node.id);
    const hasCanvasFrames = Boolean(node.visual?.canvasFrames && node.visual.canvasFrames.length >= 2);
    const nonInlineChildren = node.children.filter((child) => !child.visual?.inlineEmbed);
    const isResponsiveContainer =
      nonInlineChildren.length > 0 && !isLayeredCanonicalHost && !hasCanvasFrames && !node.visual?.inlineEmbed;
    const responsiveLayoutHint =
      responsive && isResponsiveContainer ? classifyResponsiveContainer(node, nonInlineChildren) : null;
    const measuredW = parsePx(node.sizing?.width);
    const isSmallMediaIcon = (tag === 'img' || Boolean(node.visual?.svgInline)) && measuredW !== null && measuredW <= 120;
    const isFluidMedia = !node.visual?.inlineEmbed && (tag === 'img' || tag === 'video') && (measuredW === null || measuredW > 120);
    const mobileFontPx = responsive && !['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)
      ? computeMobileFontPx(node)
      : null;
    const responsiveAttrs = responsive
      ? [
          node.visual?.inlineEmbed ? ' data-inline-embed="true"' : '',
          isResponsiveContainer ? ' data-stdir-container="true"' : '',
          responsiveLayoutHint ? ` data-stdir-layout="${responsiveLayoutHint.mode}"` : '',
          isSmallMediaIcon ? ' data-stdir-icon="true"' : '',
          isFluidMedia ? ' data-stdir-media-fluid="true"' : '',
          !['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag) && isLargeDisplayTypography(node)
            ? ' data-stdir-display="true"'
            : '',
          mobileFontPx !== null ? ' data-stdir-m-fs="true"' : '',
          scrollRevealHiddenIds.has(node.id) ? ' data-stdir-scroll-hidden="true"' : '',
        ].join('')
      : '';
    const dataAttr = ` data-node="${node.id}"${responsiveAttrs}`;
    // Anchor terukur: rekonstruksi menautkan ke halaman asli (href dari trace,
    // bukan placeholder). Hanya untuk tag yang benar-benar <a>.
    const linkAttr = (node.tag ?? '').toLowerCase() === 'a' && node.visual?.link
      ? ` href=${jsxAttr(node.visual.link)}${isExternalHttpUrl(node.visual.link) ? ' rel="noopener noreferrer"' : ''}`
      : '';
    const inferredTitle = inferControlAccessibleTitle(node, tag);
    const controlTitleAttr = inferredTitle ? ` title=${jsxAttr(inferredTitle)}` : '';
    // F4 progress 0: transform awal sebagai inline style (kelas kalah oleh
    // `transform-gpu`; inline menang dan GSAP tetap bisa menimpanya).
    const inlineStyle: string[] = [];
    if (node.visual?.transform) inlineStyle.push(`transform: '${node.visual.transform.replace(/'/g, "\\'")}'`);
    if (node.visual?.opacity !== undefined) inlineStyle.push(`opacity: ${node.visual.opacity}`);
    // STAGE112B: sub-pohon tersembunyi-gaya — node ada (kontrak layout), tidak digambar.
    if (node.visual?.visibility === 'hidden') inlineStyle.push('visibility: "hidden"');
    // STAGE112B: ikon ber-mask CSS — alfa `mask-image` + warna latar (prefiks
    // WebKit untuk paritas Chrome/Safari; Tailwind tak menyediakan utilitasnya).
    if (node.visual?.maskImage) {
      const rawMask = node.visual.maskImage.trim();
      const maskCssValue = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|url)\(/i.test(rawMask)
        ? rawMask
        : `url(${JSON.stringify(rawMask)})`;
      inlineStyle.push(`maskImage: ${JSON.stringify(maskCssValue)}`, `WebkitMaskImage: ${JSON.stringify(maskCssValue)}`);
      if (node.visual.maskSize) {
        inlineStyle.push(`maskSize: ${JSON.stringify(node.visual.maskSize)}`, `WebkitMaskSize: ${JSON.stringify(node.visual.maskSize)}`);
      }
      if (node.visual.maskPosition) {
        inlineStyle.push(`maskPosition: ${JSON.stringify(node.visual.maskPosition)}`, `WebkitMaskPosition: ${JSON.stringify(node.visual.maskPosition)}`);
      }
      if (node.visual.maskRepeat) {
        inlineStyle.push(`maskRepeat: ${JSON.stringify(node.visual.maskRepeat)}`, `WebkitMaskRepeat: ${JSON.stringify(node.visual.maskRepeat)}`);
      }
    }
    // Inline embed di tengah kalimat. `inline-block` HANYA untuk media / node
    // ber-transform sendiri: preflight Tailwind (`img { display: block }`)
    // memecah baris "Mistral ⚑ is #1" (kasus hero flag), dan transform CSS
    // tidak berlaku pada inline non-replaced. Anchor/span teks murni HARUS
    // tetap `display: inline` — inline-block mengambil kotak line-height
    // (16×1.625 = 26px) alih-alih kotak glyph (20px): Δh +6, baseline melorot
    // Δy −3, dan teks sebelum anchor bergeser Δx −20 (Brittany Klaviyo/
    // Composer, layout:elem_24/25). Inline sumber memang plain inline.
    if (node.visual?.inlineEmbed) {
      const isMediaEmbed = ['img', 'video', 'canvas', 'svg', 'picture'].includes((node.tag ?? '').toLowerCase());
      const hasOwnTransform = Boolean(
        node.visual.transform && !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(node.visual.transform),
      );
      // Padding vertikal terukur pada anak inline: hanya inline-block yang
      // memasukkannya ke kotak rect (linear: rect = glyph box saja → tinggi
      // chip −5,62px; inline-block: lh + pad + border = tinggi live).
      const hasVerticalPad = Boolean(node.sizing?.paddingTop || node.sizing?.paddingBottom);
      if (isMediaEmbed || hasOwnTransform || hasVerticalPad) {
        inlineStyle.push('display: "inline-block"');
      } else {
        // Eksplisit `inline` (bukan mengandalkan default): elemen teks inline
        // bisa di-emit sebagai <div> oleh resolusi tag → preflight membuatnya
        // block → baris patah di tengah anchor (Brittany elem_46/47, Δh +20).
        inlineStyle.push('display: "inline"');
      }
    }
    for (const key of ['transformOrigin', 'verticalAlign', 'borderRightWidth', 'borderRightColor', 'borderBottomWidth', 'borderBottomColor'] as const) {
      if (node.visual?.[key]) inlineStyle.push(`${key}: ${JSON.stringify(node.visual[key])}`);
    }
    // Gradient dekoratif (background-image) — inline agar nilai arbitrary yang
    // panjang tidak perlu di-escape ke kelas Tailwind. url() tetap lewat src.
    if (node.visual?.backgroundImage && !node.visual.src) {
      inlineStyle.push(`backgroundImage: ${JSON.stringify(node.visual.backgroundImage)}`);
    }
    // Radius elips/persen (vessel): inline agar nilai multi-bagian dengan '/'
    // dan '%' tidak perlu di-escape ke kelas Tailwind.
    if (node.visual?.borderRadius) {
      inlineStyle.push(`borderRadius: ${JSON.stringify(node.visual.borderRadius)}`);
    }
    // Preflight Tailwind memaksa border-style:solid. Garis putus-putus
    // (footer APC) harus menimpa itu secara inline, per sisi.
    for (const [key, css] of [
      ['borderLeftStyle', 'borderLeftStyle'],
      ['borderTopStyle', 'borderTopStyle'],
      ['borderRightStyle', 'borderRightStyle'],
      ['borderBottomStyle', 'borderBottomStyle'],
    ] as const) {
      const value = node.visual?.[key];
      if (value) inlineStyle.push(`${css}: ${JSON.stringify(value)}`);
    }
    // `mux-player` is observed in two states by the shadow-DOM probe: its
    // loading placeholder has the measured inner offset, while the ready
    // light-DOM player snaps to the preview-player surface. The reconstruction
    // emits a real <video>, so keep the ready state aligned with that surface
    // instead of leaving the captured shadow offset (hero: top 84px, left
    // -11px) visible after HLS starts.
    if (isLayeredCanonicalHost) {
      // Phase consistency (rail #1): host yang muncul lewat swap saat hidrasi
      // tidak boleh mewarisi offset transien loading; geometri `ready` adalah
      // frame layout.
      if (canonicalPhases?.readiness.swap) {
        inlineStyle.push('top: "0px"');
        inlineStyle.push('left: "0px"');
      }
    } else if (isMuxPlayerNode(node)) {
      inlineStyle.push('top: "0px"');
      inlineStyle.push('left: "0px"');
    }
    // Fase 4.5: display runs must use the authentic display family, not the body
    // stack (condensed/display faces are up to 2x narrower - see GBP ablation).
    const displayFamily = spec.theme.typography.displayFamily;
    const measuredFamily = node.typography?.fontFamily?.replace(/["']/g, '').trim();
    if (measuredFamily) {
      inlineStyle.push(`fontFamily: ${JSON.stringify(`'${measuredFamily}', system-ui, sans-serif`)}`);
    } else if (node.typography?.fontRole === 'display' && displayFamily) {
      inlineStyle.push(`fontFamily: "'${displayFamily.replace(/'/g, '')}', system-ui, sans-serif"`);
    } else if (node.typography?.fontRole === 'mono') {
      inlineStyle.push('fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"');
    }
    // Properti wrap/teks terukur: menentukan titik putus baris & lebar glyph
    // (variable-font opsz/SOFT/WONK, word-spacing, balance). Inline agar nilai
    // arbitrary tidak perlu di-escape ke kelas Tailwind.
    const typo = node.typography;
    if (typo?.fontKerning) inlineStyle.push(`fontKerning: ${JSON.stringify(typo.fontKerning)}`);
    if (typo?.fontFeatureSettings) inlineStyle.push(`fontFeatureSettings: ${JSON.stringify(typo.fontFeatureSettings)}`);
    if (typo?.fontVariationSettings) {
      inlineStyle.push(`fontVariationSettings: ${JSON.stringify(typo.fontVariationSettings)}`);
    }
    if (typo?.wordSpacing !== undefined && Number.isFinite(typo.wordSpacing)) {
      inlineStyle.push(`wordSpacing: ${JSON.stringify(`${typo.wordSpacing}px`)}`);
    }
    if (typo?.whiteSpace) inlineStyle.push(`whiteSpace: ${JSON.stringify(typo.whiteSpace)}`);
    if (typo?.overflowWrap) inlineStyle.push(`overflowWrap: ${JSON.stringify(typo.overflowWrap)}`);
    if (typo?.hyphens) inlineStyle.push(`hyphens: ${JSON.stringify(typo.hyphens)}`);
    if (typo?.textWrap) inlineStyle.push(`textWrap: ${JSON.stringify(typo.textWrap)}`);
    // Teks outline terukur: stroke + fill transparan (marquee moremedia).
    if (node.visual?.textStroke) {
      inlineStyle.push(`WebkitTextStroke: ${JSON.stringify(node.visual.textStroke)}`);
    }
    if (node.visual?.textFill === 'transparent') {
      inlineStyle.push('WebkitTextFillColor: "transparent"');
      if (node.visual?.backgroundImage && !node.visual?.textStroke) {
        inlineStyle.push('WebkitBackgroundClip: "text"');
        inlineStyle.push('backgroundClip: "text"');
      }
    }
    // Kotak media terukur: rasio terkunci (anti-melar rasio intrinsik).
    if (node.visual?.aspectRatio) {
      inlineStyle.push(`aspectRatio: ${JSON.stringify(node.visual.aspectRatio)}`);
    }
    // Efek komposit CSS terukur (glassmorphism backdrop-filter, blur filter, blend-mode, 3D, clip-path):
    if (node.visual?.clipPath) {
      inlineStyle.push(`clipPath: ${JSON.stringify(node.visual.clipPath)}`);
      inlineStyle.push(`WebkitClipPath: ${JSON.stringify(node.visual.clipPath)}`);
    }
    if (node.visual?.filter) {
      inlineStyle.push(`filter: ${JSON.stringify(node.visual.filter)}`);
    }
    if (node.visual?.backdropFilter) {
      inlineStyle.push(`backdropFilter: ${JSON.stringify(node.visual.backdropFilter)}`);
      inlineStyle.push(`WebkitBackdropFilter: ${JSON.stringify(node.visual.backdropFilter)}`);
    }
    if (node.visual?.boxShadow) {
      inlineStyle.push(`boxShadow: ${JSON.stringify(node.visual.boxShadow)}`);
    }
    if (node.visual?.textShadow) {
      inlineStyle.push(`textShadow: ${JSON.stringify(node.visual.textShadow)}`);
    }
    if (node.visual?.objectPosition && (tag === 'img' || tag === 'video')) {
      inlineStyle.push(`objectPosition: ${JSON.stringify(node.visual.objectPosition)}`);
    }
    if (node.visual?.mixBlendMode) {
      inlineStyle.push(`mixBlendMode: ${JSON.stringify(node.visual.mixBlendMode)} as any`);
    }
    if (node.visual?.pointerEvents === 'none') {
      inlineStyle.push('pointerEvents: "none"');
    }
    if (node.visual?.perspective) {
      inlineStyle.push(`perspective: ${JSON.stringify(node.visual.perspective)}`);
    }
    if (node.visual?.transformStyle === 'preserve-3d') {
      inlineStyle.push('transformStyle: "preserve-3d"');
    }
    // Kontainer non-void ber-media (mis. div penampung video + poster blur-up):
    // resolveTag mengubah img ber-anak menjadi div, jadi visual.src tak pernah
    // ter-emit — poster hilang dan bg kontainer (rgb 204) tersingkap sebagai
    // sliver abu-abu 89px di lipang bawah hero. Emisi sebagai background-image.
    if (
      !isVoidTag(tag) &&
      tag !== 'video' &&
      node.visual?.src &&
      node.visual.mediaType !== 'video' &&
      !(node.visual.canvasFrames && node.visual.canvasFrames.length >= 2)
    ) {
      const bgSrc = node.visual.src.trim().split(/\s+/)[0]!;
      inlineStyle.push(`backgroundImage: "url('${bgSrc.replace(/'/g, '')}')"`);
      inlineStyle.push(`backgroundSize: ${JSON.stringify(node.visual.backgroundSize ?? 'cover')}`);
      inlineStyle.push(`backgroundPosition: ${JSON.stringify(node.visual.backgroundPosition ?? 'center')}`);
      if (node.visual.backgroundRepeat) inlineStyle.push(`backgroundRepeat: ${JSON.stringify(node.visual.backgroundRepeat)}`);
    }
    // A mux-player's poster is a real painted layer in the reference. Keep it
    // visible while HLS warms up (and as an offline fallback) instead of
    // exposing the measured rgb(204) media-host background. The video keeps
    // its measured size and object-cover sizing; this is only a paint
    // fallback, so it cannot alter scroll/kinetic metrics.
    const poster = videoPoster(node);
    const isDistinctMediaSurface = Boolean(
      node.visual?.background && node.visual.background !== spec.theme.colors.ground,
    );
    // Poster hanya boleh dicat pada PERMUKAAN media itu sendiri: node yang
    // membawa video sebagai anak langsung (atau pemilik poster terukur).
    // `nodeCarriesVideo` menelusuri seluruh subtree, sehingga panggung halaman
    // (`body`, `main`) ikut memenuhi syarat dan poster hero tercetak permanen
    // sebagai background panggung — pada two26 ilustrasi hero tidak pernah
    // hilang dan menutupi bagian "about" di stop 0.25.
    const directMediaChild = node.children.some((child) =>
      child.tag === 'video' ||
      child.tag === 'mux-video' ||
      child.tag === 'mux-player' ||
      child.visual?.mediaType === 'video' ||
      Boolean((child.visual?.src ?? '').match(/stream\.mux\.com|\.m3u8|\.mp4$/)),
    );
    const posterSurface = poster && (
      tag === 'video' ||
      (tag !== 'video' && isDistinctMediaSurface && (Boolean(node.visual?.poster) || directMediaChild))
    ) ? poster : undefined;
    if (posterSurface && !isLayeredCanonicalHost) {
      const safePoster = posterSurface.replace(/'/g, '');
      // The poster is a paint *layer*, not a repaint of the host. Keep the
      // measured host background: the reference itself shows its loading tone
      // (rgb 204 host / transparent video) until the remote thumbnail arrives.
      // Overriding it with a dark tone is a HIGH paint deviation the appearance
      // channel correctly flags (COLLINS baseline: 3 x APPEARANCE_MISMATCH).
      inlineStyle.push(`backgroundImage: "url('${safePoster}')"`);
      inlineStyle.push('backgroundSize: "cover"');
      inlineStyle.push('backgroundPosition: "center"');
      inlineStyle.push('backgroundRepeat: "no-repeat"');
    }
    // F2 track: placeholder-src <img> (replaced element tanpa intrinsic ratio
    // asli — fallback data-URI 1×1) harus mempertahankan rasio aspek terukur,
    // kalau tidak browser merendernya 1:1 (kotak persegi) dan menghancurkan
    // proporsi referensi (mis. wordmark 325.81×28 menjadi 326×326). Hanya
    // untuk placeholder (src asli membawa ratio-nya sendiri) dan hanya bila
    // rasionya jelas bukan persegi (ambang 0.02 menghindari noise pembulatan
    // pada ikon).
    if (tag === 'img' && !node.visual?.src && !node.visual?.aspectRatio) {
      const px = (value?: string): number | null => {
        const match = /^([\d.]+)px$/.exec(value ?? '');
        const parsed = match ? Number.parseFloat(match[1]!) : NaN;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      };
      const measuredWidth = px(node.sizing?.width);
      const measuredHeight = px(node.sizing?.minHeight);
      if (measuredWidth !== null && measuredHeight !== null) {
        const ratio = measuredWidth / measuredHeight;
        if (Math.abs(ratio - 1) > 0.02) {
          inlineStyle.push(`aspectRatio: '${measuredWidth} / ${measuredHeight}'`);
        }
      }
    }
    if (responsive && (isLayeredCanonicalHost || hasCanvasFrames)) {
      const ar = measuredAspectRatio(node);
      if (ar) inlineStyle.push(`["--stdir-ar" as any]: ${JSON.stringify(ar)}`);
    }
    if (responsive && mobileFontPx !== null) {
      inlineStyle.push(`["--stdir-m-fs" as any]: "${mobileFontPx}px"`);
    }
    if (responsive && mobileOrder !== undefined && !isWrapped) {
      inlineStyle.push(`["--stdir-m-order" as any]: ${mobileOrder}`);
    }
    if (responsive && responsiveLayoutHint?.mode === 'grid' && responsiveLayoutHint.tabletCols) {
      inlineStyle.push(`["--stdir-tablet-cols" as any]: ${responsiveLayoutHint.tabletCols}`);
    }
    const styleAttr = inlineStyle.length > 0 ? ` style={{ ${inlineStyle.join(', ')} }}` : '';

    const openTag = (extra: string): string =>
      `${pad}<${tag}${dataAttr}${styleAttr}${classAttr}${linkAttr}${controlTitleAttr}${tag === 'button' ? ' type="button"' : ''}${extra}`;
    const scrollSpacer = node.sizing?.scrollExtent
      ? `${innerPad}<div aria-hidden="true"${responsive ? ' data-stdir-spacer="true"' : ''} className="absolute left-0 top-0 pointer-events-none" style={{ width: ${JSON.stringify(node.sizing.scrollExtent)}, height: "1px", visibility: "hidden" }}></div>`
      : '';
    const childOrderMap = responsive ? computeMobileOrderMap(nonInlineChildren) : new Map<string, number>();
    const childrenJsx = [
      nonInlineChildren.map((child) => renderNode(child, depth + 1, childOrderMap.get(child.id))).join('\n'),
      scrollSpacer,
    ].filter(Boolean).join('\n');
    const altAttr = ` alt=${jsxAttr(node.content ?? '')}`;
    // Label media non-img (video): referensi memakai aria-label; tanpanya
    // teks label hilang dari kandidat (3 "… – Website Referenz" di moremedia).
    const videoLabelAttr = node.content ? ` aria-label=${jsxAttr(node.content)}` : '';
    // Kontainer yang punya copy sendiri harus meng-emisi ekspresi JSX
    // ({...}), bukan string JSON mentah — kalau tidak tanda kutip ikut
    // ter-render sebagai teks ("52" alih-alih 52).
    // Segmen terukur: teks/{<br/>}/<img> inline pada urutan referensi.
    const contentLine = (() => {
      const segments = node.contentSegments;
      if (segments && segments.length > 0) {
        const byId = new Map(node.children.map((child) => [child.id, child]));
        const jsx = segments
          .map((segment) => {
            if (segment.br) return '<br/>';
            if (segment.childId ?? segment.imgId) {
              const child = byId.get((segment.childId ?? segment.imgId)!);
              return child ? renderNode(child, depth + 1).trim() : '';
            }
            return segment.text ? jsxText(segment.text) : '';
          })
          .join('');
        return jsx ? `${innerPad}${jsx}` : '';
      }
      return node.content ? `${innerPad}${jsxText(node.content)}` : '';
    })();

    // URL media bersih tanpa descriptor srcset ("... 525w") — cegah 404
    const cleanSrc = (raw: string): string => raw.trim().split(/\s+/)[0] ?? raw;

    let element: string;
    if (node.visual?.svgInline) {
      // SVG ber-subresource (<image href="...">): dirender INLINE — <img
      // src="data:image/svg+xml"> terisolasi dan menolak semua subresource,
      // termasuk same-origin (mask kartu two26: 6 hover jpeg tak ter-load →
      // decode gagal). Atribut class/style mentah dibuang (digantikan atribut
      // node terukur); markup dalamnya disuntik apa adanya.
      const rawAttrs = /<svg([^>]*)>/i.exec(node.visual.svgInline)?.[1] ?? '';
      const inner = node.visual.svgInline.replace(/^<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
      const isZeroBoxDefs = node.sizing?.width === '0px' && node.sizing?.minHeight === '0px';
      const cleanedRawAttrs = rawAttrs
        .replace(/\s(?:class|style)="[^"]*"/gi, '')
        .replace(/\sxmlns(?::[a-z0-9_-]+)?="[^"]*"/gi, '')
        .replace(/\sxml:[a-z0-9_-]+="[^"]*"/gi, '')
        .replace(/\sdata-stdir-[a-z0-9_-]+="[^"]*"/gi, '')
        .replace(/\s([a-zA-Z][a-zA-Z0-9:-]*)=("[^"]*")/g, (_m, rawName: string, val: string) => {
          const lower = rawName.toLowerCase();
          if (isZeroBoxDefs && (lower === 'width' || lower === 'height')) return '';
          if (lower === 'viewbox') return ` viewBox=${val}`;
          if (lower === 'preserveaspectratio') return ` preserveAspectRatio=${val}`;
          if (lower.startsWith('data-') || lower.startsWith('aria-')) return ` ${rawName}=${val}`;
          if (rawName.includes(':')) return '';
          if (rawName.includes('-')) {
            const camel = rawName.replace(/-([a-z])/gi, (_, ch: string) => ch.toUpperCase());
            return ` ${camel}=${val}`;
          }
          return ` ${rawName}=${val}`;
        }) + (isZeroBoxDefs ? ' width="0" height="0"' : '');
      element = `${pad}<svg${cleanedRawAttrs}${dataAttr}${classAttr}${styleAttr} dangerouslySetInnerHTML={{ __html: ${JSON.stringify(inner)} }} />`;
    } else if (isLayeredCanonicalHost) {
      // Rail #4: struktur layer eksplisit —
      //   <host data-media-host style={measuredHostBackground}>
      //     <div data-media-fallback />   (hanya bila fallbackColor terukur)
      //     <img data-media-poster />     (menutupi fallback)
      //     <video data-media-content />  (menutupi poster setelah ready)
      // Host tidak pernah dicat ulang; layer memakai id referensi yang sudah
      // diklasifikasi `atomic-internal` oleh evaluator (non-primary).
      const layerIds = node.visual?.mediaLayerIds;
      const measuredInset = canonicalLifecycle!.readyRule === 'preserve-measured-inset';
      const [dx, dy, dw, dh] = canonicalPhases!.readiness.contentInset;
      const layerClass = measuredInset ? 'absolute' : 'absolute inset-0 w-full h-full';
      const layerStyleEntries: string[] = [];
      if (measuredInset && (dx !== 0 || dy !== 0 || dw !== 0 || dh !== 0)) {
        layerStyleEntries.push(`left: "${dx}px", top: "${dy}px", width: "calc(100% + ${dw}px)", height: "calc(100% + ${dh}px)"`);
      }
      if (node.visual?.objectPosition) {
        layerStyleEntries.push(`objectPosition: ${JSON.stringify(node.visual.objectPosition)}`);
      }
      const layerStyle = layerStyleEntries.length > 0 ? ` style={{ ${layerStyleEntries.join(', ')} }}` : '';
      const fitClass = node.visual?.objectFit ? ` object-${node.visual.objectFit}` : ' object-cover';
      const fallbackLayer = canonicalLifecycle!.fallbackColor
        ? `${innerPad}<div data-media-fallback="true" className="absolute inset-0 pointer-events-none" style={{ backgroundColor: ${JSON.stringify(canonicalLifecycle!.fallbackColor)} }}></div>`
        : '';
      const posterSrc = node.visual?.poster || muxPosterFromSource(node.visual?.src ?? '');
      // Native/replaced host: poster sebagai ATRIBUT pada elemen video (perilaku
      // native) + marker data-media-poster — bukan layer <img> terpisah. Layer
      // poster terpisah di situs native membuat dua simpul media bertumpuk yang
      // memicu COMPOUND_MEDIA_COLLISION palsu (kontrak: satu simpul media).
      const replacedNative = ['video', 'img', 'picture', 'canvas', 'svg', 'iframe'].includes(rawTag);
      const posterLayer = posterSrc && !replacedNative
        ? `${innerPad}<img data-media-poster="true"${layerIds?.poster ? ` data-node="${layerIds.poster}"` : ''} src=${jsxAttr(posterSrc)} alt="" className="${layerClass}${fitClass} pointer-events-none"${layerStyle} />`
        : '';
      const contentLayer = (() => {
        const src = node.visual?.src ? cleanSrc(node.visual.src) : '';
        const muxId = /(?:image|stream)\.mux\.com\/([A-Za-z0-9]+)/.exec(src)?.[1];
        const isHls = src.includes('.m3u8') || src.includes('stream.mux.com');
        const hlsStreamUrl = muxId
          ? (src.includes('.m3u8') ? src : `https://stream.mux.com/${muxId}.m3u8?redundant_streams=true`)
          : src;
        const hlsAttr = isHls ? ` data-hls=${jsxAttr(hlsStreamUrl)}` : '';
        const mp4Fallback = muxId ? `https://stream.mux.com/${muxId}/high.mp4` : (src.endsWith('.mp4') ? src : undefined);
        const mp4MediumFallback = muxId ? `https://stream.mux.com/${muxId}/medium.mp4` : undefined;
        const sources: string[] = [];
        if (mp4Fallback) sources.push(`${innerPad}  <source src=${jsxAttr(mp4Fallback)} type="video/mp4" />`);
        if (mp4MediumFallback) sources.push(`${innerPad}  <source src=${jsxAttr(mp4MediumFallback)} type="video/mp4" />`);
        // Hanya stream HLS sungguhan yang boleh jadi <source type=x-mpegURL>;
        // src plain (webm/mp4 lokal) memakai atribut src agar error media
        // terlihat oleh elemen <video> (kontrak lifecycle error/timeout).
        if (isHls && hlsStreamUrl && !hlsStreamUrl.endsWith('.mp4')) {
          sources.push(`${innerPad}  <source src=${jsxAttr(hlsStreamUrl)} type="application/x-mpegURL" />`);
        }
        const nodeAttr = layerIds?.content ? ` data-node="${layerIds.content}"` : '';
        const posterMarker = replacedNative && posterSrc ? ' data-media-poster="true"' : '';
        const posterAttr = replacedNative && posterSrc ? ` poster=${jsxAttr(posterSrc)}` : '';
        // R-B: deklarasi decode eksplisit — sumber tidak decodable offline
        // (HLS tanpa remux) ditandai; evaluator mengeluarkannya dari
        // denominator decode dan melaporkan abstain ini.
        const decodeAttr = node.visual?.mediaDecode === 'unsupported' ? ' data-media-decode="unsupported"' : '';
        const open = `${innerPad}<video data-media-content="true"${decodeAttr}${posterMarker}${nodeAttr} className="${layerClass}${fitClass}"${layerStyle} autoPlay loop muted playsInline${posterAttr}${hlsAttr}${videoLabelAttr}`;
        if (sources.length > 0) return `${open}>\n${sources.join('\n')}\n${innerPad}</video>`;
        const srcAttr = src ? ` src=${jsxAttr(src)}` : '';
        return `${open}${srcAttr} />`;
      })();
      const hostChildren = [fallbackLayer, posterLayer, contentLayer, childrenJsx].filter(Boolean).join('\n');
      element = `${pad}<${hostTag}${dataAttr}${styleAttr}${classAttr} data-media-host="true">\n${hostChildren}\n${pad}</${hostTag}>`;
    } else if (node.visual?.canvasFrames && node.visual.canvasFrames.length >= 2) {
      const frameLayers = node.visual.canvasFrames
        .map(
          (frame, idx) => {
            // STAGE114 (B4): frame yang dipotong viewport (crop) dirender pada koordinat
            // potongan relatif kotak elemen — object-position, bukan diregangkan (w-full
            // h-full) ke seluruh kotak.
            const cropStyle = frame.crop
              ? ` style={{ opacity: ${idx === 0 ? 1 : 0}, objectFit: 'none', objectPosition: '${(-frame.crop.x).toFixed(1)}px ${(-frame.crop.y).toFixed(1)}px', width: '${frame.crop.width}px', height: '${frame.crop.height}px', left: '${frame.crop.x.toFixed(1)}px', top: '${frame.crop.y.toFixed(1)}px' }}`
              : ` style={{ opacity: ${idx === 0 ? 1 : 0} }}`;
            return `${innerPad}<img data-canvas-frame=${JSON.stringify(String(frame.progress))} src=${jsxAttr(cleanSrc(frame.src))} alt="" className="absolute${frame.crop ? '' : ' inset-0 w-full h-full'} object-cover pointer-events-none"${cropStyle} />`;
          },
        )
        .join('\n');
      element = `${openTag(' data-canvas-frames="true"')}>\n${frameLayers}\n${pad}</${tag}>`;
    } else if (isVoidTag(tag)) {
      const crop = node.visual?.shotCrop;
      const srcAttr = node.visual?.src
        ? ` src=${jsxAttr(cleanSrc(node.visual.src))}`
        : ` src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E"`;
      // STAGE114 (B4): snapshot yang dipotong viewport dirender pada koordinat potongan
      // (object-position negatif + ukuran potongan), bukan diregangkan ke kotak penuh.
      const cropStyle = crop
        ? ` style={{ objectFit: 'none', objectPosition: '${(-crop.x).toFixed(1)}px ${(-crop.y).toFixed(1)}px', width: '${crop.width}px', height: '${crop.height}px' }}`
        : '';
      element = `${openTag(srcAttr + altAttr + cropStyle)} />`;
    } else if (tag === 'video') {
      const src = node.visual?.src ? cleanSrc(node.visual.src) : '';
      const isMux = src.includes('stream.mux.com') || src.includes('image.mux.com');
      const muxId = isMux ? /(?:image|stream)\.mux\.com\/([A-Za-z0-9]+)/.exec(src)?.[1] : null;
      const isHls = src.includes('.m3u8') || isMux;
      const poster = node.visual?.poster || (muxId ? `https://image.mux.com/${muxId}/thumbnail.webp?width=1200` : undefined);
      const posterAttr = poster ? ` poster=${jsxAttr(poster)}` : '';
      const hlsStreamUrl = muxId ? (src.includes('.m3u8') ? src : `https://stream.mux.com/${muxId}.m3u8?redundant_streams=true`) : src;
      const hlsAttr = isHls ? ` data-hls=${jsxAttr(hlsStreamUrl)}` : '';
      const mp4Fallback = muxId ? `https://stream.mux.com/${muxId}/high.mp4` : (src.endsWith('.mp4') ? src : undefined);
      const mp4MediumFallback = muxId ? `https://stream.mux.com/${muxId}/medium.mp4` : undefined;

      const sources: string[] = [];
      if (mp4Fallback) {
        sources.push(`${innerPad}<source src=${jsxAttr(mp4Fallback)} type="video/mp4" />`);
      }
      if (mp4MediumFallback) {
        sources.push(`${innerPad}<source src=${jsxAttr(mp4MediumFallback)} type="video/mp4" />`);
      }
      if (hlsStreamUrl && !hlsStreamUrl.endsWith('.mp4')) {
        sources.push(`${innerPad}<source src=${jsxAttr(hlsStreamUrl)} type="application/x-mpegURL" />`);
      }

      // R-B: deklarasi decode eksplisit pada cabang video polos.
      const decodeAttr = node.visual?.mediaDecode === 'unsupported' ? ' data-media-decode="unsupported"' : '';

      if (sources.length > 0) {
        element = `${openTag(` autoPlay loop muted playsInline${decodeAttr}${posterAttr}${hlsAttr}${videoLabelAttr}`)}>\n${sources.join('\n')}\n${pad}</video>`;
      } else {
        const srcAttr = src ? ` src=${jsxAttr(src)}` : '';
        element = `${openTag(` autoPlay loop muted playsInline${decodeAttr}${posterAttr}${srcAttr}${videoLabelAttr}`)} />`;
      }
    } else if (childrenJsx.length > 0 && contentLine) {
      // STAGE103: contentAfterChildren = content adalah ekor setelah teks anak
      // (anak = prefix) → render children DAHULU supaya urutan teks DOM identik
      // dengan teks hasil probe ("CHAIR U, COMING SOON").
      element = node.contentAfterChildren
        ? `${openTag('')}>\n${childrenJsx}\n${contentLine}\n${pad}</${tag}>`
        : `${openTag('')}>\n${contentLine}\n${childrenJsx}\n${pad}</${tag}>`;
    } else if (childrenJsx.length > 0) {
      element = `${openTag('')}>\n${childrenJsx}\n${pad}</${tag}>`;
    } else if (contentLine) {
      // Termasuk konten ber-SEGMEN (teks + <img> inline + <br/>) — cabang
      // `node.content` polos dulu menelan segmen dan bendera hero menghilang.
      element = `${openTag('')}>\n${contentLine}\n${pad}</${tag}>`;
    } else {
      element = `${openTag('')}></${tag}>`;
    }

    if (wrapIds.has(node.id)) {
      wrapperCount += 1;
      // C2: transform-gpu/will-change pada wrapper menciptakan stacking context
      // baru — zIndex dan mix-blend-mode di elemen anak terkurung di dalamnya
      // sehingga urutan visual jatuh ke urutan DOM dan blend mode (multiply
      // grain overlay) gagal membaur dengan layer di bawahnya. Pindahkan
      // z-[N], mixBlendMode, dan pointerEvents ke wrapper terluar.
      const zMatch = / z-\[(-?\d+)\]/.exec(element);
      const zClass = zMatch ? ` z-[${zMatch[1]}]` : '';
      if (zMatch) element = element.replace(` z-[${zMatch[1]}]`, '');
      const wrapClass = (measured
        ? 'absolute left-0 top-0 transform-gpu will-change-transform'
        : 'transform-gpu will-change-transform') + zClass;
      const mediaLayerAttr = node.children.some(isMuxPlayerNode)
        ? ' data-media-layer="true"'
        : '';
      const wrapStyles: string[] = [];
      if (node.visual?.mixBlendMode) {
        wrapStyles.push(`mixBlendMode: ${JSON.stringify(node.visual.mixBlendMode)}`);
      }
      if (node.visual?.pointerEvents) {
        wrapStyles.push(`pointerEvents: ${JSON.stringify(node.visual.pointerEvents)}`);
      }
      if (responsive && mobileOrder !== undefined) {
        wrapStyles.push(`["--stdir-m-order" as any]: ${mobileOrder}`);
      }
      const wrapStyleAttr = wrapStyles.length > 0 ? ` style={{ ${wrapStyles.join(', ')} }}` : '';
      const wrapResponsiveAttr = responsive ? ' data-stdir-wrap="true"' : '';
      return `${pad}<div data-node="${node.id}__wrap"${wrapResponsiveAttr}${mediaLayerAttr} className="${wrapClass}"${wrapStyleAttr}>\n${element}\n${pad}</div>`;
    }
    return element;
  };

  const rootOrderMap = responsive ? computeMobileOrderMap(root.children) : new Map<string, number>();
  const rootChildren = root.children.map((child) => renderNode(child, 1, rootOrderMap.get(child.id))).join('\n');

  const docHeight = spec.metadata?.totalScrollHeight;
  const bodyFamily = spec.theme.typography.bodyFamily;
  const scopeStyle = [
    docHeight ? `minHeight: ${docHeight}` : '',
    bodyFamily ? `fontFamily: "'${bodyFamily.replace(/'/g, '')}', system-ui, sans-serif"` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const scopeStyleAttr = scopeStyle.length > 0 ? ` style={{ ${scopeStyle} }}` : '';

  const sceneStage = spec.scene ? buildSceneStageModule(spec.scene) : null;
  const scopeClasses = sceneStage
    ? joinClasses(rootClasses(spec.theme).map((c) => (c.startsWith('bg-[') ? 'bg-transparent' : c)).concat('z-[1]'))
    : joinClasses(rootClasses(spec.theme));

  const desktopBreakpointPx = computeDesktopBreakpointPx(spec.metadata?.viewport?.[0]);
  const responsiveCssBlock = responsive
    ? `const RESPONSIVE_CSS = ${JSON.stringify(buildResponsiveStylesheet(MOBILE_BREAKPOINT_PX, desktopBreakpointPx))};`
    : '';
  const scopeRootAttr = responsive ? ' data-stdir-root="true"' : '';
  const styleTagLine = responsive ? '      <style data-stdir-responsive="true">{RESPONSIVE_CSS}</style>' : '';

  const source = [
    '/* Generated by the OpenCode ST-DIR lowering compiler. Do not edit by hand. */',
    'import { useEffect, useLayoutEffect, useRef } from "react";',
    ...(sceneStage ? [sceneStage.importLine] : []),
    ...kinetics.source.split('\n'),
    buildBehaviorModule(spec),
    '',
    'export default function GeneratedPage() {',
    '  const scopeRef = useRef<HTMLDivElement | null>(null);',
    '',
    '  useLayoutEffect(() => {',
    '    let disposeBehavior = () => {};',
    '    let disposeCanvasFrames = () => {};',
    ...(responsive
      ? [
        '    const mm = gsap.matchMedia();',
        `    mm.add("(min-width: ${desktopBreakpointPx}px)", () => {`,
        '      applyKinetics(scopeRef.current, KINETICS);',
        '    });',
        '    const motionContext = gsap.context(() => {',
        '      disposeBehavior = applyRecordedBehavior(scopeRef.current);',
        '    }, scopeRef);',
      ]
      : [
        '    const motionContext = gsap.context(() => {',
        '      applyKinetics(scopeRef.current, KINETICS);',
        '      disposeBehavior = applyRecordedBehavior(scopeRef.current);',
        '    }, scopeRef);',
      ]),
    '',
    '    // Multi-phase canvas crossfade across document scroll',
    '    const canvasHosts = scopeRef.current?.querySelectorAll<HTMLElement>("[data-canvas-frames=\\"true\\"]");',
    '    if (canvasHosts && canvasHosts.length > 0) {',
    '      const syncCanvasFrames = () => {',
    '        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);',
    '        const y = window.scrollY;',
    '        canvasHosts.forEach((host) => {',
    '          const imgs = Array.from(host.querySelectorAll<HTMLImageElement>("img[data-canvas-frame]"));',
    '          if (imgs.length < 2) return;',
    '          // Stop kanonik §12 = piksel scroll aktual. Nilai ≤ 1 adalah',
    '          // fraksi (fixture lama) — dikonversi; > 1 dipakai sebagai px.',
    '          const stops = imgs.map((img) => {',
    '            const raw = Number.parseFloat(img.dataset.canvasFrame ?? "0");',
    '            return raw > 0 && raw <= 1 ? raw * maxScroll : raw;',
    '          });',
    '          // NEAREST-FRAME (hard swap): scrollytelling chapter bersifat',
    '          // diskrit — blend linear mencampur dua chapter teks menjadi',
    '          // ghost (pudding 0,50: chips dua bab bertumpuk). Frame terdekat',
    '          // = satu chapter tajam, sesuai semantik bab.',
    '          let nearest = 0;',
    '          let bestDist = Infinity;',
    '          for (let i = 0; i < stops.length; i += 1) {',
    '            const d = Math.abs(y - stops[i]!);',
    '            if (d < bestDist) {',
    '              bestDist = d;',
    '              nearest = i;',
    '            }',
    '          }',
    '          imgs.forEach((img, idx) => {',
    '            img.style.opacity = idx === nearest ? "1" : "0";',
    '          });',
    '        });',
    '      };',
    '      syncCanvasFrames();',
    '      window.addEventListener("scroll", syncCanvasFrames, { passive: true });',
    '      disposeCanvasFrames = () => window.removeEventListener("scroll", syncCanvasFrames);',
    '    }',
    '',
    '    // Autoplay compliance: ensure muted and start playback',
    '    const allVideos = scopeRef.current?.querySelectorAll<HTMLVideoElement>("video");',
    '    allVideos?.forEach((video) => {',
    '      video.muted = true;',
    '      (video as any).defaultMuted = true;',
    '      video.play().catch(() => {});',
    '    });',
    '',
    '    // HLS video player initialization for live stream playback',
    '    const hlsVideos = scopeRef.current?.querySelectorAll<HTMLVideoElement>("video[data-hls]");',
    '    const hlsInstances: any[] = [];',
    '    if (hlsVideos && hlsVideos.length > 0) {',
    '      const attachVideo = (video: HTMLVideoElement, HlsClass: any) => {',
    '        const hlsUrl = video.getAttribute("data-hls");',
    '        if (!hlsUrl) return;',
    '        video.muted = true;',
    '        (video as any).defaultMuted = true;',
    '        if (HlsClass && HlsClass.isSupported()) {',
    '          const hls = new HlsClass({ enableWorker: false });',
    '          hlsInstances.push(hls);',
    '          hls.loadSource(hlsUrl);',
    '          hls.attachMedia(video);',
    '          hls.on(HlsClass.Events.MANIFEST_PARSED, () => {',
    '            video.muted = true;',
    '            video.play().catch(() => {});',
    '          });',
    '          hls.on(HlsClass.Events.ERROR, (_event: any, data: any) => {',
    '            if (data?.fatal) {',
    '              try { hls.destroy(); } catch {}',
    '              const mp4 = video.querySelector<HTMLSourceElement>(\'source[type="video/mp4"]\')?.src;',
    '              if (mp4) {',
    '                video.src = mp4;',
    '                video.load();',
    '                video.play().catch(() => {});',
    '              }',
    '            }',
    '          });',
    '        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {',
    '          video.src = hlsUrl;',
    '          video.play().catch(() => {});',
    '        }',
    '      };',
    '',
    '      const HlsClass = (window as any).Hls;',
    '      if (HlsClass) {',
    '        hlsVideos.forEach((v) => attachVideo(v, HlsClass));',
    '      } else {',
    '        const existingScript = document.querySelector(\'script[src*="hls.js"]\');',
    '        if (existingScript) {',
    '          existingScript.addEventListener("load", () => {',
    '            const LoadedHls = (window as any).Hls;',
    '            hlsVideos.forEach((v) => attachVideo(v, LoadedHls));',
    '          });',
    '        } else {',
    '          const s = document.createElement("script");',
    '          s.src = "https://cdn.jsdelivr.net/npm/hls.js@1";',
    '          s.async = true;',
    '          s.onload = () => {',
    '            const LoadedHls = (window as any).Hls;',
    '            hlsVideos.forEach((v) => attachVideo(v, LoadedHls));',
    '          };',
    '          s.onerror = () => {',
    '            hlsVideos.forEach((v) => {',
    '              const mp4 = v.querySelector<HTMLSourceElement>(\'source[type="video/mp4"]\')?.src;',
    '              if (mp4 && !v.src) {',
    '                v.src = mp4;',
    '                v.load();',
    '                v.play().catch(() => {});',
    '              }',
    '            });',
    '          };',
    '          document.head.appendChild(s);',
    '        }',
    '      }',
    '    }',
    '    return () => {',
    '      disposeCanvasFrames();',
    '      disposeBehavior();',
    ...(responsive ? ['      mm.revert();'] : []),
    '      motionContext.revert();',
    '      hlsInstances.forEach((hls) => {',
    '        try { hls.destroy(); } catch {}',
    '      });',
    '    };',
    '  }, []);',
    '',
    '  // Scale-to-fit: kanvas measured dirancang untuk lebar viewport trace',
    '  // (mis. 1911px). Pada jendela lebih sempit elemen absolut tergeser keluar',
    '  // layar (logo x=-41 pada 1536px) — skalakan kanvas proporsional dan jaga',
    '  // tinggi dokumen agar scrub ScrollTrigger tetap proporsional.',
    ...(responsive
      ? [`  // Di bawah ${MOBILE_BREAKPOINT_PX}px, reflow CSS mobile aktif pada skala 1:1 (tanpa scale(0.2x)).`]
      : []),
    '  useEffect(() => {',
    '    const DESIGN_W = ' + JSON.stringify(spec.metadata?.viewport?.[0] ?? 1911) + ';',
    '    const fit = () => {',
    '      const scope = scopeRef.current;',
    '      if (!scope) return;',
    ...(responsive
      ? [
        `      if (window.innerWidth < ${MOBILE_BREAKPOINT_PX}) {`,
        '        scope.style.transform = "";',
        '        scope.style.transformOrigin = "";',
        '        scope.style.width = "";',
        '        document.body.style.height = "";',
        '        scope.dataset.stdirViewportMode = "mobile";',
        '        return;',
        '      }',
        ...(desktopBreakpointPx > MOBILE_BREAKPOINT_PX
          ? [
            `      if (window.innerWidth < ${desktopBreakpointPx}) {`,
            '        scope.style.transform = "";',
            '        scope.style.transformOrigin = "";',
            '        scope.style.width = "";',
            '        document.body.style.height = "";',
            '        scope.dataset.stdirViewportMode = "tablet";',
            '        return;',
            '      }',
          ]
          : []),
        '      scope.dataset.stdirViewportMode = "desktop";',
      ]
      : []),
    '      const s = Math.min(1, window.innerWidth / DESIGN_W);',
    '      if (s < 1) {',
    '        scope.style.transform = `scale(${s})`;',
    '        scope.style.transformOrigin = "top left";',
    '        scope.style.width = `${DESIGN_W}px`;',
    '        document.body.style.height = `${Math.ceil(scope.offsetHeight * s)}px`;',
    '      } else {',
    '        scope.style.transform = "";',
    '        scope.style.width = "";',
    '        document.body.style.height = "";',
    '      }',
    '      const ST = (window as any).ScrollTrigger;',
    '      if (ST?.refresh) ST.refresh();',
    '    };',
    '    fit();',
    '    window.addEventListener("resize", fit);',
    '    return () => window.removeEventListener("resize", fit);',
    '  }, []);',
    '',
    '  return (',
    ...(sceneStage
      ? [
        '    <>',
        sceneStage.jsxTag,
        `      <div ref={scopeRef}${scopeRootAttr} className=${JSON.stringify(scopeClasses)}${scopeStyleAttr}>`,
        ...(styleTagLine ? [`  ${styleTagLine}`] : []),
        rootChildren,
        '      </div>',
        '    </>',
      ]
      : [
        `    <div ref={scopeRef}${scopeRootAttr} className=${JSON.stringify(scopeClasses)}${scopeStyleAttr}>`,
        ...(styleTagLine ? [styleTagLine] : []),
        rootChildren,
        '    </div>',
      ]),
    '  );',
    '}',
    ...(responsive ? ['', responsiveCssBlock] : []),
    '',
  ].join('\n');

  return {
    source,
    kineticsJson: kinetics.kineticsJson,
    ...(sceneStage ? { sceneStageSource: sceneStage.componentSource } : {}),
    nodeCount: countNodes(root),
    wrapperCount,
    timelineCount: kinetics.timelineCount,
    trackCount: kinetics.trackCount,
  };
}
