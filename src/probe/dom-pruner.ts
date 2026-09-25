import type {
  BrowserPrunedElement,
  ComputedStyles,
  DataNodeAudit,
  DataNodeRejection,
  PruneOptions,
  ProbeBridge,
  SemanticRole,
} from './types.js';

export function installDomPruner(): void {
  const SKIP_TAGS = new Set([
    'script', 'style', 'noscript', 'template', 'link', 'meta', 'head', 'title', 'base',
    'iframe', 'frame', 'frameset', 'object', 'embed', 'param', 'track', 'source',
    'br', 'hr', 'wbr', 'col', 'colgroup', 'map', 'area', 'datalist', 'option', 'optgroup',
  ]);

  const MEDIA_TAGS = new Set(['img', 'video', 'picture', 'canvas', 'svg', 'model-viewer']);
  const FLATTENABLE_TAGS = new Set(['div', 'span', 'li', 'a']);
  const CONTAINER_TAGS = new Set([
    'section', 'header', 'footer', 'nav', 'main', 'article', 'aside', 'form',
    'ul', 'ol', 'dl', 'figure', 'details',
  ]);
  const TEXT_TAGS = new Set([
    'p', 'a', 'span', 'li', 'blockquote', 'label', 'small', 'strong', 'em', 'code',
    'time', 'figcaption', 'q', 'cite', 'address', 'dd', 'dt', 'pre', 'b', 'i', 'u',
    's', 'mark', 'abbr',
  ]);

  const CLASS_HINT =
    /(hero|card|item|slider|grid|marquee|gallery|banner|panel|tile|nav|menu|logo|cta|btn|button|title|heading|footer|header|section)/i;
  const CARD_HINT = /(card|tile|item|project|work|post|product|testimonial|award|feature)/i;
  const TRACKING_HREF =
    /(google-analytics|googletagmanager|doubleclick|hotjar|segment\.(io|com)|mixpanel|plausible\.io|matomo|umami|clarity\.ms|facebook\.com\/tr|linkedin\.com\/px|bat\.bing\.com)/i;

  const ROLE_SCORE: Record<SemanticRole, number> = {
    heading: 130,
    button: 105,
    media: 85,
    card: 72,
    typography: 58,
    container: 40,
  };

  interface Candidate {
    el: Element;
    depth: number;
    data: BrowserPrunedElement;
    score: number;
  }

  const roundInt = (n: number): number => Math.round(n);

  const classOf = (el: Element): string => {
    const value = el.getAttribute('class');
    return value ? value : '';
  };

  const elementChildren = (el: Element): Element[] => Array.from(el.children);

  const directText = (el: Element): string => {
    let out = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) out += node.nodeValue ?? '';
    }
    return out.replace(/\s+/g, ' ').trim();
  };

  const stripPrivateUse = (value: string): string =>
    value.replace(/[\uE000-\uF8FF]/g, ' ');

  const textOf = (el: Element): string => {
    const node = el as HTMLElement;
    const raw = typeof node.innerText === 'string' && node.innerText.length > 0
      ? node.innerText
      : el.textContent ?? '';
    return stripPrivateUse(raw).replace(/\s+/g, ' ').trim();
  };

  const altOf = (el: Element): string => {
    const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? '';
    return alt.replace(/\s+/g, ' ').trim();
  };

  const normalizeColor = (value: string): string => {
    if (!value || value === 'transparent') return 'transparent';
    if (value === 'rgba(0, 0, 0, 0)') return 'transparent';
    return value.replace(/,\s+/g, ',');
  };

  const computeStyles = (cs: CSSStyleDeclaration): ComputedStyles => ({
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    color: normalizeColor(cs.color),
    bg: normalizeColor(cs.backgroundColor),
    borderRadius: cs.borderRadius === '0px' ? '0px' : cs.borderRadius.replace(/\s+/g, ' '),
    fontFamily: cs.fontFamily.split(',')[0]?.replace(/["']/g, '').trim().slice(0, 40) ?? '',
    letterSpacing: cs.letterSpacing || 'normal',
    textTransform: cs.textTransform || 'none',
    textAlign: cs.textAlign || 'start',
  });

  const isRenderable = (
    cs: CSSStyleDeclaration,
    r: DOMRect,
    minW: number,
    minH: number,
    envelopeMinX: number,
    envelopeMaxX: number,
  ): boolean => {
    if (cs.display === 'none') return false;
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (cs.contentVisibility === 'hidden') return false;
    if (r.width < minW || r.height < minH) return false;
    if (r.right < envelopeMinX || r.left > envelopeMaxX) return false;
    return true;
  };

  const isFlattenable = (el: Element, tag: string, cs: CSSStyleDeclaration, kids: Element[]): boolean => {
    if (!FLATTENABLE_TAGS.has(tag)) return false;
    if (el.id) return false;
    if (el.hasAttribute('style')) return false;
    if (CLASS_HINT.test(classOf(el))) return false;
    if (kids.length !== 1) return false;
    if (directText(el).length > 0) return false;
    if (cs.position !== 'static') return false;
    if (cs.overflow !== 'visible') return false;
    if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return false;
    if (cs.backgroundImage !== 'none') return false;
    if (cs.boxShadow !== 'none') return false;
    if (cs.transform !== 'none') return false;
    if (cs.filter !== 'none') return false;
    if (cs.mixBlendMode !== 'normal') return false;
    if (parseFloat(cs.opacity) < 1) return false;
    if (
      cs.borderTopWidth !== '0px' ||
      cs.borderRightWidth !== '0px' ||
      cs.borderBottomWidth !== '0px' ||
      cs.borderLeftWidth !== '0px'
    ) {
      return false;
    }
    return true;
  };

  const classify = (el: Element, tag: string): SemanticRole => {
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (el.getAttribute('role') === 'button') return 'button';
    if (tag === 'input' && /^(submit|button|reset)$/i.test(el.getAttribute('type') ?? '')) return 'button';
    if (MEDIA_TAGS.has(tag)) return 'media';

    const cls = `${classOf(el)} ${el.getAttribute('data-section') ?? ''}`;
    if (CARD_HINT.test(cls)) return 'card';
    if (CONTAINER_TAGS.has(tag)) return 'container';
    if (CLASS_HINT.test(cls)) return 'container';
    if (TEXT_TAGS.has(tag)) return 'typography';

    const text = textOf(el);
    if (text.length > 0 && elementChildren(el).length === 0) return 'typography';
    return 'container';
  };

  const isKept = (role: SemanticRole, tag: string, r: DOMRect, text: string, el: Element): boolean => {
    const vp = window.innerWidth * window.innerHeight;
    const area = r.width * r.height;
    if (role === 'heading') return true;
    if (role === 'button') return area >= 100;
    if (role === 'media') return area >= 250;
    if (role === 'card') return area >= 600;
    if (role === 'typography') return text.length >= 2 && area >= 30;
    if (CONTAINER_TAGS.has(tag)) return area >= vp * 0.01;
    return CLASS_HINT.test(classOf(el)) && area >= vp * 0.01;
  };

  const scoreOf = (role: SemanticRole, r: DOMRect, el: Element): number => {
    const vp = window.innerWidth * window.innerHeight;
    const areaRatio = (r.width * r.height) / vp;
    const hint = CLASS_HINT.test(classOf(el)) ? 10 : 0;
    return ROLE_SCORE[role] + Math.min(30, areaRatio * 150) + hint;
  };

  // Kontrak id v3 adalah q-path ("q0.1.0.0.1.0.1.0", sufiks tabrakan "#1",
  // wrapper "__wrap") — titik dan '#' harus lolos, kalau tidak trace kandidat
  // jatuh ke elem_N dan tak pernah match dengan referensi.
  const VALID_NODE_ID = /^[a-zA-Z0-9_.#-]+$/;

  /**
   * Aturan observasi simpul eksplisit = aturan sensor v3 (`compactEl`):
   * simpul ditolak HANYA bila display:none, visibility:hidden, atau kotaknya
   * 0×0. Heuristik peran/ukuran/amplop/kuota berlaku untuk menemukan struktur
   * di halaman tak-terinstrumentasi, bukan untuk menggugurkan simpul yang
   * dimodelkan: kartu shelf di x=2601 (di luar amplop 1,2×viewport),
   * paragraf tinggi-0, dan span ber-teks-sama di dalam <a> semuanya ada di
   * referensi — tanpa paritas ini evaluator melaporkan MISSING palsu.
   */
  const sensorRejection = (el: Element): string | null => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return 'display-none';
    if (cs.visibility === 'hidden') return 'visibility-hidden';
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return 'zero-box';
    return null;
  };

  const run = (options: PruneOptions): BrowserPrunedElement[] => {
    const bridge = (window.__PROBE__ ??= {} as ProbeBridge);
    const candidates: Candidate[] = [];
    const recordedByText = new Map<string, Element>();
    const envelopeMinX = -0.2 * options.viewport.width;
    const envelopeMaxX = 1.2 * options.viewport.width;

    const nestedDuplicate = (text: string, el: Element): boolean => {
      if (text.length < 2) return false;
      const previous = recordedByText.get(text);
      if (previous && (previous.contains(el) || el.contains(previous))) return true;
      recordedByText.set(text, el);
      return false;
    };

    const textFor = (el: Element, role: SemanticRole): string => {
      if (role === 'heading' || role === 'typography' || role === 'button') return textOf(el).slice(0, options.maxTextLength);
      if (role === 'media') return altOf(el).slice(0, 80);
      // Paritas sensor: simpul dengan teks langsung membawa cuplikan teksnya
      // (field `x` sensor v3) apa pun perannya.
      return directText(el).length > 0 ? textOf(el).slice(0, options.maxTextLength) : '';
    };

    const toData = (el: Element, role: SemanticRole, text: string, r: DOMRect, cs: CSSStyleDeclaration, depth: number): BrowserPrunedElement => {
      const host = el.hasAttribute('data-media-host');
      const poster = el.hasAttribute('data-media-poster');
      const content = el.hasAttribute('data-media-content');
      const fallback = el.hasAttribute('data-media-fallback');
      const video = el as HTMLVideoElement;
      const image = el as HTMLImageElement;
      const mediaReady = el.tagName === 'VIDEO'
        ? { readyState: video.readyState, networkState: video.networkState }
        : el.tagName === 'IMG'
          ? { complete: image.complete }
          : undefined;
      return {
        id: '',
        tagName: el.tagName.toLowerCase(),
        semanticRole: role,
        text,
        rect: {
          x: roundInt(r.left),
          y: roundInt(r.top),
          width: roundInt(r.width),
          height: roundInt(r.height),
        },
        styles: computeStyles(cs),
        parentRef: null,
        domDepth: depth,
        ...(host || poster || content || fallback
          ? {
              mediaFlags: {
                ...(host ? { host: true } : {}),
                ...(poster ? { poster: true } : {}),
                ...(content ? { content: true } : {}),
                ...(fallback ? { fallback: true } : {}),
              },
            }
          : {}),
        ...(mediaReady ? { mediaReady } : {}),
      };
    };

    const domDepthOf = (el: Element): number => {
      let depth = 0;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) depth += 1;
      return el === document.body ? 0 : depth + 1;
    };

    // ── Lintasan eksplisit: setiap id data-node unik → satu simpul kanonik ──
    const explicitEls = Array.from(document.querySelectorAll('[data-node]'));
    const groups = new Map<string, Element[]>();
    const rejected: DataNodeRejection[] = [];
    const duplicates: string[] = [];
    for (const el of explicitEls) {
      const id = el.getAttribute('data-node') ?? '';
      if (!VALID_NODE_ID.test(id)) {
        rejected.push({ id, reason: 'invalid-id' });
        continue;
      }
      const group = groups.get(id);
      if (group) group.push(el);
      else groups.set(id, [el]);
    }
    const explicit: Array<Candidate & { explicitId: string }> = [];
    const explicitSet = new Set<Element>(explicitEls);
    for (const [id, group] of groups) {
      if (group.length > 1) duplicates.push(id);
      // Kanonik = elemen pertama (urutan dokumen) yang lolos aturan sensor;
      // varian tersembunyi (mis. versi mobile) tidak boleh merebut id.
      let chosen: Element | null = null;
      let firstReason: string | null = null;
      for (const el of group) {
        const reason = sensorRejection(el);
        if (!reason) {
          chosen = el;
          break;
        }
        firstReason ??= reason;
      }
      if (!chosen) {
        rejected.push({ id, reason: firstReason ?? 'unknown' });
        continue;
      }
      const tag = chosen.tagName.toLowerCase();
      const role = classify(chosen, tag);
      const text = textFor(chosen, role);
      const r = chosen.getBoundingClientRect();
      const depth = domDepthOf(chosen);
      if (text.length >= 2 && !recordedByText.has(text)) recordedByText.set(text, chosen);
      explicit.push({
        el: chosen,
        depth,
        score: Number.POSITIVE_INFINITY,
        data: toData(chosen, role, text, r, getComputedStyle(chosen), depth),
        explicitId: id,
      });
    }

    // ── Lintasan heuristik: halaman tak-terinstrumentasi / simpul tambahan ──
    const visit = (el: Element, depth: number): void => {
      if (depth > 60) return;
      const tag = el.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag) || el.hasAttribute('hidden')) return;
      if (tag !== 'svg' && el.closest('svg')) return;
      if (tag === 'a' && TRACKING_HREF.test(el.getAttribute('href') ?? '')) return;

      const cs = getComputedStyle(el);
      const kids = elementChildren(el);
      const isExplicit = explicitSet.has(el);

      if (cs.display === 'contents') {
        for (const kid of kids) visit(kid, depth + 1);
        return;
      }

      const r = el.getBoundingClientRect();
      if (!isRenderable(cs, r, options.minWidth, options.minHeight, envelopeMinX, envelopeMaxX)) {
        // Wrapper animasi ber-data-node (mode measured) bisa 0×0 karena semua
        // anaknya out-of-flow absolute. Tetap turun: simpul yang dimodelkan di
        // dalamnya (media/tombol) adalah objek penilaian evaluator.
        if (isExplicit && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.contentVisibility !== 'hidden') {
          for (const kid of kids) visit(kid, depth + 1);
        }
        return;
      }

      if (!isExplicit && isFlattenable(el, tag, cs, kids)) {
        const only = kids[0];
        if (only) visit(only, depth + 1);
        return;
      }

      // Simpul eksplisit sudah ditangani lintasan eksplisit; di sini hanya
      // ditelusuri anak-anaknya.
      if (!isExplicit) {
        const role = classify(el, tag);
        const text =
          role === 'heading' || role === 'typography' || role === 'button'
            ? textOf(el).slice(0, options.maxTextLength)
            : role === 'media'
              ? altOf(el).slice(0, 80)
              : '';
        if (isKept(role, tag, r, text, el) && !nestedDuplicate(text, el)) {
          candidates.push({ el, depth, score: scoreOf(role, r, el), data: toData(el, role, text, r, cs, depth) });
        }
        if (role === 'media' && tag === 'img' && el.closest('picture')) return;
      }

      for (const kid of kids) visit(kid, depth + 1);
    };

    const body = document.body;
    if (!body) return [];
    visit(body, 0);

    // Kuota berlaku hanya untuk simpul heuristik; simpul eksplisit tak pernah
    // dipotong budget (instrumentasi = kontrak observasi, bukan kandidat).
    const heuristicBudget = Math.max(0, options.maxElements - explicit.length);
    let selected = candidates;
    if (candidates.length > heuristicBudget) {
      // A1: kuota stratified — pemotongan global peringkat-skornya membiarkan
      // kartu carousel menghabiskan seluruh kuota dan mengeliminasi paragraf
      // editorial utama (COLLINS F8). Reservasi: heading h1-h3 tak boleh
      // terbuang; copy editorial (p/blockquote panjang) minimal 15 slot.
      const wanted = heuristicBudget;
      const byIndex = candidates.map((candidate, index) => ({ index, candidate }));
      const isHeading = (entry: (typeof byIndex)[number]): boolean =>
        /^h[1-3]$/.test(entry.candidate.el.tagName.toLowerCase());
      const isEditorial = (entry: (typeof byIndex)[number]): boolean => {
        const tag = entry.candidate.el.tagName.toLowerCase();
        return (tag === 'p' || tag === 'blockquote') && (entry.candidate.el.textContent ?? '').trim().length >= 120;
      };
      const byScoreDesc = (a: (typeof byIndex)[number], b: (typeof byIndex)[number]) =>
        b.candidate.score - a.candidate.score || a.index - b.index;

      const headings = byIndex.filter(isHeading);
      const editorialFloor = byIndex.filter(isEditorial).sort(byScoreDesc).slice(0, 15);
      const reserved: (typeof byIndex)[number][] = [];
      const reservedIdx = new Set<number>();
      for (const entry of [...headings, ...editorialFloor]) {
        if (reserved.length >= wanted) break;
        if (!reservedIdx.has(entry.index)) {
          reservedIdx.add(entry.index);
          reserved.push(entry);
        }
      }
      const rest = byIndex
        .slice()
        .sort(byScoreDesc)
        .filter((entry) => !reservedIdx.has(entry.index))
        .slice(0, Math.max(0, wanted - reserved.length));
      const keep = new Set([...reserved, ...rest].map((entry) => entry.index));
      selected = candidates.filter((_, index) => keep.has(index));
    }

    // Gabungan eksplisit + heuristik dalam urutan dokumen (halaman tanpa
    // data-node: identik dengan urutan heuristik lama → id elem_N stabil).
    const merged: Array<Candidate & { explicitId?: string }> = explicit.length === 0
      ? selected
      : [...explicit, ...selected].sort((a, b) =>
          a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

    bridge.elements = merged.map((candidate) => candidate.el as HTMLElement);
    const ids = merged.map((candidate, index) => candidate.explicitId ?? `elem_${index}`);
    bridge.elementIds = ids;

    const audit: DataNodeAudit | null = explicitEls.length === 0
      ? null
      : {
          domCount: explicitEls.length,
          domIds: [...groups.keys()],
          traced: explicit.length,
          duplicates,
          rejected,
        };
    bridge.pruneAudit = audit;

    const idByElement = new Map<Element, string>();
    merged.forEach((candidate, index) => idByElement.set(candidate.el, ids[index] ?? `elem_${index}`));

    return merged.map((candidate, index) => {
      let ancestor = candidate.el.parentElement;
      while (ancestor && !idByElement.has(ancestor)) ancestor = ancestor.parentElement;
      const parentRef = ancestor ? idByElement.get(ancestor) ?? null : null;
      return {
        ...candidate.data,
        id: ids[index] ?? `elem_${index}`,
        parentRef,
      };
    });
  };

  const bridge = (window.__PROBE__ ??= {} as ProbeBridge);
  bridge.elements = bridge.elements ?? [];
  bridge.elementIds = bridge.elementIds ?? [];
  bridge.pruneAudit = bridge.pruneAudit ?? null;
  bridge.prune = run;
}
