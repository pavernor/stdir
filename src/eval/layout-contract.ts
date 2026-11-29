import type { Page } from 'playwright';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRNode, STDIRSpec } from '../dsl/types.js';
import type { DemoCheck } from './demo-contract.js';

function collectCoalescedLayerIds(root: STDIRNode): Set<string> {
  const dropped = new Set<string>();
  const walk = (node: STDIRNode) => {
    if (node.visual?.mediaLayerIds?.poster && node.visual.mediaLayerIds.poster !== node.id) {
      dropped.add(node.visual.mediaLayerIds.poster);
    }
    if (node.visual?.mediaLayerIds?.content && node.visual.mediaLayerIds.content !== node.id) {
      dropped.add(node.visual.mediaLayerIds.content);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return dropped;
}

/**
 * Verify CSS paint-order occlusion in the live browser.
 * `getBoundingClientRect()` alone is blind to z-index inversions (e.g. a fixed
 * full-viewport `<canvas>` or backdrop sitting at z-30/z-50 above `<main>` z-0,
 * even with `pointer-events: none`). By temporarily forcing `pointer-events: auto`
 * inside a synchronous read-only probe, `document.elementsFromPoint(cx, cy)`
 * reveals the exact front-to-back compositor paint stack.
 */
export async function verifyForegroundOcclusion(
  page: Page,
  trace: ProbeOutput,
  label = '0.00',
): Promise<DemoCheck> {
  const candidateIds = trace.elements
    .filter(
      (e) =>
        Boolean(e.paint && e.text?.trim()) &&
        !e.link &&
        e.role !== 'media' &&
        !['img', 'video', 'canvas', 'svg', 'picture'].includes((e.tag ?? '').toLowerCase()),
    )
    .map((e) => e.id);

  if (candidateIds.length === 0) {
    return {
      name: `occlusion:${label}`,
      status: 'not-applicable',
      detail: 'No painted leaf typography nodes in trace.',
    };
  }

  // STAGE104: z-index "konteks stacking tertinggi menuju root" per elemen trace —
  // dipakai untuk membedakan occlusion faithful (blocker memang di atas menurut trace)
  // vs bug kandidat (sesuatu menutupi teks yang harusnya di atas).
  const traceById = new Map(trace.elements.map((e) => [e.id, e]));
  const ctxZById: Record<string, number> = {};
  for (const el of trace.elements) {
    let cur: (typeof trace.elements)[number] | undefined = el;
    let topZ = 0;
    while (cur) {
      const st = cur.style;
      if (st && st.pos && (st.pos as string) !== 'static' && st.zi !== undefined) topZ = Number(st.zi) || 0;
      cur = cur.p ? traceById.get(cur.p) : undefined;
    }
    ctxZById[el.id] = topZ;
  }

  await page.evaluate('globalThis.__name ||= (f) => f');
  const report = await page.evaluate((arg: { ids: string[]; ctxZ: Record<string, number> }) => {
    const ids = arg.ids;
    const ctxZ = arg.ctxZ;
    const parseAlpha = (bg: string): number => {
      if (!bg || bg === 'transparent') return 0;
      const rgba = bg.match(/rgba?\(([^)]+)\)/i);
      if (rgba) {
        const parts = rgba[1]!.split(/[\s,/]+/).filter(Boolean);
        if (parts.length >= 4) return Number.parseFloat(parts[3]!) || 0;
        return 1;
      }
      if (bg.includes('/')) {
        const alphaPart = bg.split('/').pop()?.replace(')', '').trim() ?? '1';
        const val = Number.parseFloat(alphaPart);
        return alphaPart.endsWith('%') ? val / 100 : (Number.isFinite(val) ? val : 1);
      }
      return 1;
    };

    const hasOpaqueBgImage = (bgi: string): boolean => {
      if (!bgi || bgi === 'none') return false;
      if (bgi.includes('url(')) return true;
      const colorTokens = bgi.match(/(?:rgba?|okl(?:ab|ch)|hsla?)\([^)]+\)/gi) ?? [];
      if (colorTokens.length === 0) return false;
      const alphas = colorTokens.map((tok) => parseAlpha(tok));
      return Math.max(...alphas) > 0.65 && Math.min(...alphas) > 0.35;
    };

    const sampleImgAlpha = (img: HTMLImageElement, u: number, v: number): number => {
      if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return 0;
      try {
        const sx = Math.min(img.naturalWidth - 1, Math.max(0, Math.floor(u * img.naturalWidth)));
        const sy = Math.min(img.naturalHeight - 1, Math.max(0, Math.floor(v * img.naturalHeight)));
        const c = document.createElement('canvas');
        c.width = 1;
        c.height = 1;
        const ctx = c.getContext('2d');
        if (!ctx) return 255;
        ctx.drawImage(img, sx, sy, 1, 1, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3] ?? 255;
      } catch {
        return 255;
      }
    };

    const isImgOpaqueAtPoint = (img: HTMLImageElement, clientX: number, clientY: number): boolean => {
      const r = img.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const u = (clientX - r.left) / r.width;
      const v = (clientY - r.top) / r.height;
      if (u < 0 || u > 1 || v < 0 || v > 1) return false;
      return sampleImgAlpha(img, u, v) > 165;
    };

    const isCutoutImage = (img: HTMLImageElement): boolean => {
      return sampleImgAlpha(img, 0.08, 0.2) < 32 && sampleImgAlpha(img, 0.92, 0.2) < 32;
    };

    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const styleProbe = document.createElement('style');
    styleProbe.setAttribute('data-stdir-occlusion-probe', 'true');
    styleProbe.textContent = '* { pointer-events: auto !important; }';
    document.head.appendChild(styleProbe);

    const sampled: string[] = [];
    const occluded: Array<{ id: string; text: string; blocker: string; fullBleed: boolean }> = [];

    try {
      for (const id of ids) {
        if (sampled.length >= 24) break;
        const node = document.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
        if (!node) continue;
        const cs = getComputedStyle(node);
        let effNodeOpacity = Number.parseFloat(cs.opacity || '1');
        let nodeAnc: HTMLElement | null = node.parentElement;
        while (nodeAnc && nodeAnc !== document.body && effNodeOpacity >= 0.5) {
          const acs = getComputedStyle(nodeAnc);
          if (acs.display === 'none' || acs.visibility === 'hidden') {
            effNodeOpacity = 0;
            break;
          }
          const aop = Number.parseFloat(acs.opacity || '1');
          if (Number.isFinite(aop) && aop < 1) effNodeOpacity *= aop;
          nodeAnc = nodeAnc.parentElement;
        }
        if (cs.display === 'none' || cs.visibility === 'hidden' || effNodeOpacity < 0.5) {
          continue;
        }
        if ((node.innerText || node.textContent || '').trim().length === 0) continue;
        const r = node.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        // Sample inside central viewport band to avoid legitimate fixed top/bottom bars.
        if (cx < 8 || cx > vw - 8 || cy < 72 || cy > vh - 40) continue;

        const stack = document.elementsFromPoint(cx, cy);
        const targetIdx = stack.findIndex((el) => el === node || node.contains(el));
        // STAGE122: di bawah `* { pointer-events: auto !important; }`, elemen
        // terlihat yang benar-benar tertutup dinding buram TETAP hadir dalam
        // `elementsFromPoint` pada indeks > 0 (`targetIdx > 0`). Satu-satunya
        // alasan `targetIdx === -1` saat `(cx, cy)` berada di dalam rect node
        // adalah node/leluhurnya terklip keluar secara geometris oleh
        // `clip-path` atau `overflow: hidden/clip` (mis. label hover duplikat
        // di dalam tombol ber-`clip-path: inset(...)` pada sybiosme).
        // Memakai seluruh `stack` saat `targetIdx < 0` akan menyalahkan kanvas
        // latar `z-index: -1` di belakang halaman.
        if (targetIdx < 0) continue;
        sampled.push(id);
        const frontSlice = stack.slice(0, targetIdx);

        for (const front of frontSlice) {
          if (!(front instanceof HTMLElement)) continue;
          if (front.contains(node) || node.contains(front)) continue;
          const fcs = getComputedStyle(front);
          let fOpacity = Number.parseFloat(fcs.opacity || '1');
          let anc: HTMLElement | null = front.parentElement;
          while (anc && anc !== document.body) {
            const aop = Number.parseFloat(getComputedStyle(anc).opacity || '1');
            if (Number.isFinite(aop) && aop < 1) fOpacity *= aop;
            anc = anc.parentElement;
          }
          if (fOpacity <= 0.45 || fcs.visibility === 'hidden') continue;
          // Intentional blend tint/grain layers (screen/overlay/multiply) are post-FX, not opaque walls.
          if (fcs.mixBlendMode && fcs.mixBlendMode !== 'normal') continue;

          const tag = front.tagName.toLowerCase();
          const isMediaOrCanvas =
            tag === 'canvas' ||
            tag === 'img' ||
            tag === 'video' ||
            front.hasAttribute('data-canvas-frames');
          const hasOpaqueBg =
            parseAlpha(fcs.backgroundColor) > 0.65 ||
            hasOpaqueBgImage(fcs.backgroundImage);

          if (!isMediaOrCanvas && !hasOpaqueBg) continue;
          if (front instanceof HTMLImageElement && !hasOpaqueBg && !isImgOpaqueAtPoint(front, cx, cy)) {
            continue;
          }

          const fr = front.getBoundingClientRect();
          const isCutout = front instanceof HTMLImageElement && !hasOpaqueBg && isCutoutImage(front);
          const fullBleed = !isCutout && fr.width >= vw * 0.7 && fr.height >= vh * 0.7;
          const blockerId =
            front.getAttribute('data-node') ??
            front.closest('[data-node]')?.getAttribute('data-node') ??
            `<${tag}>`;
          // STAGE104: occlusion faithful — bila menurut z-order trace sendiri blocker
          // memang di atas node (konteks stacking tertinggi ke root), kandidat sekadar
          // mereproduksi situs live (terbukti: ottoobjects elem_110 "CHOOSE YOURS"
          // tertutup footer elem_160 di halaman live juga pada scroll=1.0) → bukan
          // bug kandidat, jangan dihitung sebagai occluded.
          if (!blockerId.startsWith('<') && (ctxZ[blockerId] ?? 0) > (ctxZ[id] ?? 0)) continue;
          occluded.push({
            id,
            text: (node.innerText || node.textContent || '').trim().slice(0, 24),
            blocker: `${blockerId}(<${tag}> ${Math.round(fr.width)}x${Math.round(fr.height)})`,
            fullBleed,
          });
          break;
        }
      }
    } finally {
      styleProbe.remove();
    }

    return { sampledCount: sampled.length, occluded };
  }, { ids: candidateIds, ctxZ: ctxZById });

  if (report.sampledCount === 0) {
    return {
      name: `occlusion:${label}`,
      status: 'not-applicable',
      detail: 'No visible viewport text leaves in central band at this scroll stop.',
    };
  }

  const fullBleedHits = report.occluded.filter((item) => item.fullBleed);
  const ratio = report.occluded.length / report.sampledCount;
  const failed = fullBleedHits.length > 0 || (report.occluded.length >= 2 && ratio >= 0.4);

  return {
    name: `occlusion:${label}`,
    status: failed ? 'fail' : 'pass',
    detail:
      report.occluded.length === 0
        ? `${report.sampledCount} visible text node(s) unoccluded in paint stack`
        : `occluded=${report.occluded.length}/${report.sampledCount} (${report.occluded
            .slice(0, 3)
            .map((o) => `${o.id}["${o.text}"] by ${o.blocker}`)
            .join('; ')})`,
  };
}

/** Initial-view geometry is a separate contract from animation completion.
 * The browser is only read here: failing layouts are never repaired by tests. */
export async function verifyLayout(page: Page, spec: STDIRSpec, trace: ProbeOutput): Promise<DemoCheck[]> {
  const checks: DemoCheck[] = [];
  const viewport = trace.metadata.viewport;
  const coalescedIds = collectCoalescedLayerIds(spec.root);

  const inInitialViewport = (rect: [number, number, number, number]) =>
    rect[0] >= 0 &&
    rect[0] + rect[2] <= viewport[0] + 2 &&
    rect[1] >= 0 &&
    rect[1] + rect[3] <= viewport[1];

  const strictCandidates = trace.elements.filter(
    (e) =>
      !coalescedIds.has(e.id) &&
      inInitialViewport(e.rect) &&
      (e.inline ||
        e.link ||
        (e.paint && (e.src || e.shot || e.style?.bg) && e.rect[2] >= 24 && e.rect[3] >= 24)),
  );

  const strictIdSet = new Set(strictCandidates.map((e) => e.id));
  const textCandidates = trace.elements
    .filter(
      (e) =>
        !coalescedIds.has(e.id) &&
        !strictIdSet.has(e.id) &&
        inInitialViewport(e.rect) &&
        Boolean(e.paint && e.text?.trim()) &&
        (e.states[0]?.v ?? 1) === 1 &&
        (e.states[0]?.o ?? 1) >= 0.5 &&
        e.rect[2] >= 12 &&
        e.rect[3] >= 8,
    )
    .slice(0, 20);

  const expected = [...strictCandidates, ...textCandidates];
  const actual = await page.evaluate(
    (ids) =>
      Object.fromEntries(
        ids.map((id) => {
          const node = document.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
          if (!node) return [id, null];
          const r = node.getBoundingClientRect();
          return [
            id,
            {
              rect: [r.x, r.y, r.width, r.height],
              text:
                node.innerText ||
                node.textContent ||
                node.getAttribute('alt') ||
                node.getAttribute('aria-label') ||
                '',
              href: node.getAttribute('href'),
            },
          ];
        }),
      ),
    expected.map((e) => e.id),
  );

  const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();
  for (const element of expected) {
    const found = actual[element.id];
    const isStrict = strictIdSet.has(element.id);
    // Inline/text hosts and painted leaves are measured independently; links
    // additionally require the source label and destination to survive pruning.
    const delta = found?.rect.map((value, i) => Math.round((value - element.rect[i]!) * 100) / 100);
    const geometry = delta
      ? isStrict
        ? delta.every((value) => Math.abs(value) <= 3)
        : Math.abs(delta[0]!) <= 6 &&
          Math.abs(delta[1]!) <= 6 &&
          found!.rect[2]! > 0 &&
          found!.rect[3]! > 0 &&
          Math.abs(delta[2]!) <= Math.max(12, element.rect[2] * 0.3) &&
          Math.abs(delta[3]!) <= Math.max(6, element.rect[3] * 0.3)
      : false;
    const label = isStrict
      ? !element.link ||
        (Boolean(found) &&
          normalized(found!.text) === normalized(element.text ?? '') &&
          found!.href === element.link)
      : Boolean(found) && normalized(found!.text) === normalized(element.text ?? '');
    checks.push({
      name: `layout:${element.id}`,
      status: geometry && label ? 'pass' : 'fail',
      detail: found
        ? `delta[x,y,w,h]=${JSON.stringify(delta)}; label/link=${Boolean(label)}`
        : 'missing rendered node',
    });
  }

  if (!expected.length) {
    checks.push({
      name: 'layout',
      status: 'unverified',
      detail: 'No initial-view paint/inline/link/text observations in this trace.',
    });
  }

  const occlusionCheck = await verifyForegroundOcclusion(page, trace, '0.00');
  if (occlusionCheck.status !== 'not-applicable') {
    checks.push(occlusionCheck);
  }

  return checks;
}
