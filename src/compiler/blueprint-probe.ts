/**
 * Shared Playwright dynamic probe for compiled `design-intent/1.0` HTML pages.
 *
 * Emits a schema-exact `ProbeOutput`-compatible `trace.json` (matching `src/probe/types.ts`,
 * `src/eval/craft-verifier.ts`, and `experiments/verifier-05/extract_rich.py`) plus multi-stop
 * 1440×900 screenshots (`screenshots/step_0.0.png`, `step_0.5.png`, `step_0.75.png`, `step_1.0.png`)
 * for visual evaluation with `craft-verifier-v2-multimodal`.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import type { CompactElement, CompactScrollState, ProbeOutput, SemanticRole } from '../probe/types.js';

export async function probeCompiledHtmlPage(
  page: Page,
  htmlPath: string,
  outDir: string,
  metaInfo: { url: string; slug: string },
): Promise<Pick<ProbeOutput, 'metadata' | 'elements'>> {
  const shotsDir = path.join(outDir, 'screenshots');
  fs.mkdirSync(shotsDir, { recursive: true });

  await page.goto(`file://${path.resolve(htmlPath)}`, { waitUntil: 'load' });
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });

  const pageMeta = await page.evaluate(() => {
    const bodyCs = getComputedStyle(document.body);
    const loadedFaces = Array.from(document.fonts ?? []).filter((f) => f.status === 'loaded');
    const uniqueLoadedFaces = new Set(
      loadedFaces.map((f) => `${f.family.replace(/^['"]|['"]$/g, '').trim().toLowerCase()}|${f.weight}|${f.style}`),
    );
    const loadedFamilies = new Set(
      loadedFaces.map((f) => f.family.replace(/^['"]|['"]$/g, '').trim().toLowerCase()),
    );

    // Count verified local custom requested fonts (when offline/local without @font-face download)
    const dispReq = (document.body.getAttribute('data-display-font-requested') || '').trim();
    const bodyReq = (document.body.getAttribute('data-body-font-requested') || '').trim();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const sample = 'Architecture of Light 0123456789 WMmwilQ&';
    let verifiedLocalCustom = 0;
    const genericSet = new Set(['arial', 'helvetica', 'roboto', 'inter', 'sans-serif', 'serif', 'monospace', 'system-ui', 'georgia', 'times new roman']);
    const checked = new Set<string>();
    for (const req of [dispReq, bodyReq]) {
      const low = req.toLowerCase();
      if (!low || checked.has(low) || genericSet.has(low) || loadedFamilies.has(low)) continue;
      checked.add(low);
      if (ctx) {
        for (const base of ['sans-serif', 'serif', 'monospace']) {
          ctx.font = `48px ${base}`;
          const bw = ctx.measureText(sample).width;
          ctx.font = `48px "${req}", ${base}`;
          const tw = ctx.measureText(sample).width;
          if (Math.abs(tw - bw) > 0.5) {
            verifiedLocalCustom += 1;
            break;
          }
        }
      }
    }

    return {
      scrollHeight: Math.max(document.documentElement.scrollHeight, 900),
      dominantFontFamily: bodyCs.fontFamily || '',
      renderingParadigm: document.body.getAttribute('data-paradigm') || 'dom',
      capturedFonts: uniqueLoadedFaces.size + verifiedLocalCustom,
    };
  });
  const scrollHeight = pageMeta.scrollHeight;
  const maxScroll = Math.max(0, scrollHeight - 900);

  const baseEls = await page.evaluate(() => {
    const sel = 'header, nav, main, section, article, h1, h2, h3, p, a, span, div, svg, img, picture, video, canvas';
    const nodes = Array.from(document.querySelectorAll(sel));
    const out: Array<{
      id: string;
      tag: string;
      role: string;
      text: string;
      rect: [number, number, number, number];
      fs: number;
      fw: number;
      ff: string;
      ls: number | null;
      c: string;
      bg: string;
      pos: string;
    }> = [];
    let k = 0;
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const tag = el.tagName.toLowerCase();
      if (
        tag === 'div' &&
        el.children.length > 0 &&
        !el.className.toString().match(/media|card|box|hero|eyebrow|brand|icon|note|wrap|grid/i)
      ) {
        continue;
      }
      const id = `el_${k++}`;
      el.setAttribute('data-probe-id', id);
      const cs = getComputedStyle(el);
      const role =
        tag === 'h1' || tag === 'h2' || tag === 'h3'
          ? 'heading'
          : tag === 'p' || tag === 'span'
            ? 'typography'
            : tag === 'a'
              ? 'button'
              : tag === 'article'
                ? 'card'
                : tag === 'svg' || tag === 'img' || tag === 'canvas' || tag === 'video'
                  ? 'media'
                  : 'container';
      const fs = Number.parseFloat(cs.fontSize || '16') || 16;
      const fw = Number.parseFloat(cs.fontWeight || '400') || 400;
      const lsRaw = cs.letterSpacing;
      const ls = lsRaw && lsRaw !== 'normal' ? Number.parseFloat(lsRaw) : null;
      // Direct leaf text for headings/text elements; empty for structural containers
      const text =
        role === 'heading' || role === 'typography' || role === 'button'
          ? (el.textContent || '').trim().slice(0, 140)
          : '';
      out.push({
        id,
        tag,
        role,
        text,
        rect: [
          Math.round(r.left * 10) / 10,
          Math.round(r.top * 10) / 10,
          Math.round(r.width * 10) / 10,
          Math.round(r.height * 10) / 10,
        ],
        fs: Math.round(fs * 100) / 100,
        fw: Math.round(fw),
        ff: cs.fontFamily || '',
        ls: ls !== null && Number.isFinite(ls) ? Math.round(ls * 1000) / 1000 : null,
        c: cs.color || '',
        bg: cs.backgroundColor || '',
        pos: cs.position || 'static',
      });
    }
    return out;
  });

  const statesById: Record<string, CompactScrollState[]> = {};
  const initDocPos: Record<string, [number, number]> = {};
  for (const b of baseEls) {
    statesById[b.id] = [];
    initDocPos[b.id] = [b.rect[0], b.rect[1]];
  }

  let maxScrollErrorPx = 0;
  for (const s of [0.0, 0.25, 0.5, 0.75, 1.0]) {
    const targetY = Math.round(maxScroll * s);
    const actualY = await page.evaluate(async (y) => {
      window.scrollTo({ top: y, left: 0, behavior: 'instant' as ScrollBehavior });
      window.dispatchEvent(new Event('scroll'));
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      return Math.round(window.scrollY);
    }, targetY);
    maxScrollErrorPx = Math.max(maxScrollErrorPx, Math.abs(actualY - targetY));

    if (s === 0.0 || s === 0.5 || s === 0.75 || s === 1.0) {
      const fname = `step_${s === 0 ? '0.0' : s === 1 ? '1.0' : String(s)}.png`;
      await page.screenshot({ path: path.join(shotsDir, fname), fullPage: false });
    }

    const snap = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('[data-probe-id]')).map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const vis = r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < 900 && Number.parseFloat(cs.opacity || '1') > 0.01;
        return {
          id: el.getAttribute('data-probe-id')!,
          x: Math.round(r.left * 10) / 10,
          vy: Math.round(r.top * 10) / 10,
          o: Math.round(Number.parseFloat(cs.opacity || '1') * 1000) / 1000,
          t: cs.transform && cs.transform !== 'none' ? cs.transform : '',
          pos: cs.position || 'static',
          vis: vis ? 1 : 0,
        };
      });
    });

    for (const item of snap) {
      const [x0, y0] = initDocPos[item.id] ?? [item.x, item.vy + actualY];
      const docX = item.x;
      const docY = item.vy + actualY;
      const dx = Math.round((docX - x0) * 10) / 10;
      const dy = Math.round((docY - y0) * 10) / 10;

      const st: CompactScrollState = {
        s,
        y: item.vy,
        v: item.vis as 0 | 1,
        o: item.o,
      };
      if (item.t) st.t = item.t;
      if (item.pos === 'fixed' || (item.pos === 'sticky' && Math.abs(dy) >= 20)) {
        st.p = 1;
      }
      if (Math.abs(dx) >= 1.0 || Math.abs(dy) >= 1.0) {
        st.lm = [dx, dy];
      }
      statesById[item.id]?.push(st);
    }
  }

  const elements: CompactElement[] = baseEls.map((b) => {
    const style: Record<string, unknown> = {
      fs: b.fs,
      fw: b.fw,
      ff: b.ff,
      c: b.c,
      bg: b.bg,
    };
    if (b.ls !== null) style.ls = b.ls;
    if (b.pos !== 'static') style.pos = b.pos;
    return {
      id: b.id,
      tag: b.tag,
      role: b.role as SemanticRole,
      ...(b.text ? { text: b.text } : {}),
      rect: b.rect,
      style,
      states: statesById[b.id] ?? [],
    } as CompactElement;
  });

  const trace = {
    metadata: {
      url: metaInfo.url,
      slug: metaInfo.slug,
      viewport: [1440, 900] as [number, number],
      totalScrollHeight: scrollHeight,
      dominantFontFamily: pageMeta.dominantFontFamily,
      renderingParadigm: pageMeta.renderingParadigm,
      capturedAssets: { fonts: pageMeta.capturedFonts },
      maxScrollErrorPx,
      capturedAt: new Date().toISOString(),
    },
    elements,
  } as unknown as Pick<ProbeOutput, 'metadata' | 'elements'>;

  fs.writeFileSync(path.join(outDir, 'trace.json'), JSON.stringify(trace));
  return trace;
}
