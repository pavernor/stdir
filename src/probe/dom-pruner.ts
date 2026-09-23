import type {
  BrowserPrunedElement,
  ComputedStyles,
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

    const visit = (el: Element, depth: number): void => {
      if (depth > 60) return;
      const tag = el.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag) || el.hasAttribute('hidden')) return;
      if (tag !== 'svg' && el.closest('svg')) return;
      if (tag === 'a' && TRACKING_HREF.test(el.getAttribute('href') ?? '')) return;

      const cs = getComputedStyle(el);
      const kids = elementChildren(el);

      if (cs.display === 'contents') {
        for (const kid of kids) visit(kid, depth + 1);
        return;
      }

      const r = el.getBoundingClientRect();
      if (!isRenderable(cs, r, options.minWidth, options.minHeight, envelopeMinX, envelopeMaxX)) return;

      if (isFlattenable(el, tag, cs, kids)) {
        const only = kids[0];
        if (only) visit(only, depth + 1);
        return;
      }

      const role = classify(el, tag);
      const text =
        role === 'heading' || role === 'typography' || role === 'button'
          ? textOf(el).slice(0, options.maxTextLength)
          : role === 'media'
            ? altOf(el).slice(0, 80)
            : '';

      if (isKept(role, tag, r, text, el) && !nestedDuplicate(text, el)) {
        candidates.push({
          el,
          depth,
          score: scoreOf(role, r, el),
          data: {
            id: '',
            tagName: tag,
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
          },
        });
      }

      if (role === 'media' && tag === 'img' && el.closest('picture')) return;

      for (const kid of kids) visit(kid, depth + 1);
    };

    const body = document.body;
    if (!body) return [];
    visit(body, 0);

    let selected = candidates;
    if (candidates.length > options.maxElements) {
      const ranked = candidates
        .map((candidate, index) => ({ index, score: candidate.score }))
        .sort((a, b) => b.score - a.score || a.index - b.index);
      const keep = new Set(ranked.slice(0, options.maxElements).map((entry) => entry.index));
      selected = candidates.filter((_, index) => keep.has(index));
    }

    bridge.elements = selected.map((candidate) => candidate.el as HTMLElement);

    const usedIds = new Set<string>();
    const explicitIds = selected.map((candidate, index) => {
      const explicit = candidate.el.getAttribute('data-node');
      let id = explicit && /^[a-zA-Z0-9_-]+$/.test(explicit) ? explicit : `elem_${index}`;
      if (usedIds.has(id)) id = `elem_${index}`;
      usedIds.add(id);
      return id;
    });
    bridge.elementIds = explicitIds;

    const idByElement = new Map<Element, string>();
    selected.forEach((candidate, index) => idByElement.set(candidate.el, explicitIds[index] ?? `elem_${index}`));

    return selected.map((candidate, index) => {
      let ancestor = candidate.el.parentElement;
      while (ancestor && !idByElement.has(ancestor)) ancestor = ancestor.parentElement;
      const parentRef = ancestor ? idByElement.get(ancestor) ?? null : null;
      return {
        ...candidate.data,
        id: explicitIds[index] ?? `elem_${index}`,
        parentRef,
      };
    });
  };

  const bridge = (window.__PROBE__ ??= {} as ProbeBridge);
  bridge.elements = bridge.elements ?? [];
  bridge.elementIds = bridge.elementIds ?? [];
  bridge.prune = run;
}
