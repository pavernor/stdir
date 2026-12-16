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
    'frame', 'frameset', 'object', 'embed', 'param', 'track', 'source',
    'br', 'hr', 'wbr', 'col', 'colgroup', 'map', 'area', 'datalist', 'option', 'optgroup',
  ]);

  const MEDIA_TAGS = new Set(['img', 'video', 'picture', 'canvas', 'svg', 'model-viewer', 'iframe']);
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
  // Tag emphasis yang boleh lolos dengan satu karakter (mis. "&" aksen).
  const EMPHASIS_TAGS = new Set(['em', 'strong', 'i', 'b', 'u', 's', 'sup', 'sub', 'mark']);
  // Phrasing/inline-only: anak-anak yang aman untuk tetap menganggap induk
  // ber-teks-langsung sebagai 'typography' (copy induk + anak inline disusun
  // ulang via posisi absolut). Anak block di luar set ini => induk 'container'.
  const PHRASING_TAGS = new Set([
    'span', 'em', 'strong', 'b', 'i', 'u', 's', 'small', 'mark', 'abbr', 'code',
    'time', 'sup', 'sub', 'a', 'br', 'q', 'cite', 'dfn', 'kbd', 'samp', 'var',
    'wbr', 'output', 'data', 'bdi', 'bdo', 'ruby', 'rt', 'rp',
    // Inline media di dalam blok teks adalah PHRASING: headline hero Mistral
    // adalah <p>text + <img> (bendera) + <br>; tanpa ini classify jatuh ke
    // CLASS_HINT "js-title" → container tanpa teks → headline hilang.
    'img', 'svg',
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
    const scramble = (el.getAttribute('data-scramble-text') ?? '').replace(/\s+/g, ' ').trim();
    if (scramble) return scramble;
    let out = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) out += node.nodeValue ?? '';
    }
    return out.replace(/\s+/g, ' ').trim();
  };

  const stripPrivateUse = (value: string): string =>
    value.replace(/[\uE000-\uF8FF]/g, ' ');

  // Teks "screen-reader-only" (u-sr-only / visually-hidden): tetap ada di
  // innerText (1×1 px, ter-clip) tetapi tidak terlihat — tanpa dibuang, teks
  // ganda muncul di elemen pembungkus ("Bekijk vacatures" dobel).
  const srOnlyTexts = (el: Element): string[] => {
    const out: string[] = [];
    let nodes: Element[] = [];
    try {
      nodes = Array.from(
        el.querySelectorAll('[class*="sr-only" i], [class*="visually-hidden" i], [class*="screen-reader" i]'),
      );
    } catch {
      return out;
    }
    for (const node of nodes) {
      try {
        const r = node.getBoundingClientRect();
        if (r.width > 2 || r.height > 2) continue; // kelas sr-only tapi tampak = konten asli
        const t = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (t) out.push(t);
      } catch {
        /* abaikan */
      }
    }
    return out;
  };

  // STAGE112A — subtree NON-VISUAL: isi <style>/<script>/<noscript>/<template>
  // tidak pernah dicat sebagai teks. `innerText` elemen yang DIRENDER memang
  // sudah melewatkannya, tetapi (a) `textOf` jatuh ke `textContent` ketika
  // innerText kosong, dan (b) innerText = textContent untuk elemen yang tidak
  // dirender (display:none lewat leluhur, content-visibility, dsb.) maupun
  // ketika CSS situs menampilkan `style`/`script`. Bukti: anchor ikon 60×60
  // polpharmabiologics (elem_31) membawa ".glow-btn {\ncursor: pointer;…"
  // dari <style> di dalam <svg>-nya → tingginya melar +994,63px.
  const NON_VISUAL_TAGS = new Set(['style', 'script', 'noscript', 'template']);
  const NON_VISUAL_SELECTOR = 'style, script, noscript, template';
  /** `textContent` dengan subtree non-visual dibuang; <br> → newline (parity innerText). */
  const textWithoutNonVisual = (el: Element): string => {
    let out = '';
    // Parity innerText: `text-transform` (diwarisi) diterapkan pada teks hasil
    // — tanpa ini tautan ber-transform merekam "Upper copy" padahal yang
    // dirender (dan dirender kandidat lewat typography.textTransform)
    // "UPPER COPY" → label kontrak layout tak cocok.
    const transformCache = new WeakMap<Element, string>();
    const textTransformOf = (node: Element): string => {
      let value = transformCache.get(node);
      if (value === undefined) {
        try {
          value = getComputedStyle(node).textTransform || 'none';
        } catch {
          value = 'none';
        }
        transformCache.set(node, value);
      }
      return value;
    };
    const applyTransform = (text: string, owner: Element): string => {
      const mode = textTransformOf(owner);
      if (mode === 'uppercase') return text.toUpperCase();
      if (mode === 'lowercase') return text.toLowerCase();
      if (mode === 'capitalize') {
        return text.replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_m, lead: string, letter: string) => lead + letter.toUpperCase());
      }
      return text;
    };
    const visit = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const owner = node.parentElement;
        out += owner ? applyTransform(node.nodeValue ?? '', owner) : (node.nodeValue ?? '');
        return;
      }
      if (!(node instanceof Element)) return;
      const tag = node.tagName.toLowerCase();
      if (NON_VISUAL_TAGS.has(tag)) return;
      if (tag === 'br') {
        out += '\n';
        return;
      }
      for (const child of Array.from(node.childNodes)) visit(child);
    };
    visit(el);
    return out;
  };
  /** Benar bila `rendered` (innerText) memuat isi teks subtree non-visual → bocor. */
  const nonVisualLeaksInto = (el: Element, rendered: string): boolean => {
    // Case-insensitive: `text-transform` mewarisi ke teks style/script yang
    // dirender (innerText mengembalikan bentuk ter-transformasi).
    const haystack = rendered.replace(/\s+/g, ' ').toLowerCase();
    if (!haystack.trim()) return false;
    try {
      // querySelector berhenti di temuan pertama — murah untuk subtree tanpa elemen non-visual.
      if (!el.querySelector(NON_VISUAL_SELECTOR)) return false;
      for (const node of Array.from(el.querySelectorAll(NON_VISUAL_SELECTOR))) {
        const needle = (node.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (needle.length < 8) continue; // terlalu pendek untuk dibedakan dari copy asli
        if (haystack.includes(needle.slice(0, 48))) return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  const textOf = (el: Element): string => {
    const ownScramble = (el.getAttribute('data-scramble-text') ?? '').replace(/\s+/g, ' ').trim();
    if (ownScramble && el.children.length === 0) return stripPrivateUse(ownScramble);
    const node = el as HTMLElement;
    // innerText dibaca SEKALI (memaksa layout) — nilai yang sama dipakai kedua jalur.
    const rendered = typeof node.innerText === 'string' ? node.innerText : '';
    let raw = rendered.length > 0 ? rendered : textWithoutNonVisual(el);
    // Jalur utama: hanya bila subtree memuat elemen non-visual DAN teksnya
    // sungguh terbawa innerText (CSS situs menampilkannya) — teks dirender
    // dari simpul teks biasa saja. Tanpa subtree non-visual: perilaku lama persis.
    if (rendered && el.childElementCount > 0 && nonVisualLeaksInto(el, rendered)) {
      raw = textWithoutNonVisual(el);
    }
    try {
      for (const sc of Array.from(el.querySelectorAll('[data-scramble-text]'))) {
        const targetText = (sc.getAttribute('data-scramble-text') ?? '').trim();
        const currText = (sc.textContent ?? '').trim();
        if (targetText && currText && currText !== targetText) {
          raw = raw.replace(currText, targetText);
        }
      }
    } catch {
      /* abaikan */
    }
    for (const hidden of srOnlyTexts(el)) {
      raw = raw.replace(hidden, '');
    }
    // Teks yang terpotong habis lewat leluhur overflow:hidden TIDAK terlihat
    // di referensi, tetapi innerText tetap membawanya — tombol "Login" dulu
    // ter-render "Login Studio Vibe" (dropdown translate-y-10 di klip 20px).
    if (node.childElementCount > 0 && raw.length <= 240) {
      for (const hidden of clippedTexts(el)) {
        if (!hidden) continue;
        const pattern = hidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').split(/\s+/).join('\\s+');
        raw = raw.replace(new RegExp(pattern, 'g'), ' ');
      }
      // STAGE108: clipper bisa juga DIRI SENDIRI — anak yang seluruh kotaknya di luar
      // kotak el yang meng-klip (mis. span judul 1x1 di tepi bawah anchor overflow:hidden,
      // dixonbaxi) tidak terlihat di referensi tetapi ikut di innerText → kurangi dari teks.
      // Guard konservatif: hanya anak kecil (sr-only/ikon, area <= 16px²) yang sepenuhnya
      // di luar kotak el pada sumbu yang benar-benar ter-klip.
      try {
        const ecs = getComputedStyle(el);
        const hard = hardClips(ecs);
        if ((hard.x || hard.y) && node.childElementCount > 0) {
          const er = el.getBoundingClientRect();
          for (const child of Array.from(el.querySelectorAll('*'))) {
            const cr = child.getBoundingClientRect();
            if (cr.width * cr.height > 16) continue;
            const text = (child.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!text) continue;
            const outsideX = cr.right <= er.left + 1 || cr.left >= er.right - 1;
            const outsideY = cr.bottom <= er.top + 1 || cr.top >= er.bottom - 1;
            if ((outsideX && hard.x) || (outsideY && hard.y)) {
              const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').split(/\s+/).join('\\s+');
              raw = raw.replace(new RegExp(pattern, 'g'), ' ');
            }
          }
        }
      } catch {
        /* abaikan */
      }
    }
    // Baris eksplisit (<br> → \n di innerText) DIPERTAHANKAN: meruntuhkannya
    // menghilangkan jeda baris yang disengaja ("Makers van <br>pallets" menjadi
    // satu baris yang membungkus salah). Spasi lain tetap dinormalisasi.
    const cleaned = stripPrivateUse(raw)
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v\u00a0]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/^\n+|\n+$/g, '');
    if (cleaned) return cleaned;
    return (el.getAttribute('data-scramble-text') ?? '').replace(/\s+/g, ' ').trim();
  };

  // Pecahan SplitText memakai kelas kustom (`charsClass: 'about-char'`,
  // `wordsClass: 'word'`): token yang BERAKHIR char/word/line tetap satu
  // keluarga. Deteksi lama hanya mengenali nama default persis, sehingga
  // paragraf about two26 lolos sebagai 157 anak per-karakter + grid 30 kolom
  // (teks terpecah satu huruf per sel) alih-alih satu simpul tipografi.
  const SPLIT_TOKEN_RE = /(?:^|[-_])(?:char|word|line)(?:[-_](?:mask|wrap|wrapper|inner|outer|clip))?$/i;

  const isVirtualScrollWrapper = (node: Element): boolean =>
    node.id === 'smooth-wrapper' ||
    node.id === 'smooth-content' ||
    node.classList.contains('ScrollSmoother-wrapper');

  const isRevealClipWrapper = (node: Element): boolean =>
    isVirtualScrollWrapper(node) ||
    Array.from(node.classList).some((token) => SPLIT_TOKEN_RE.test(token));

  // ── Klip per-sumbu yang MENGHORMATI scroll container ─────────────────────
  // `overflow: hidden` / `clip` benar-benar menghilangkan isi (dropdown yang
  // di-translate keluar klip). Tetapi `overflow: auto|scroll|overlay` adalah
  // VIEWPORT, bukan klip: isi di luar tepinya REACHABLE lewat scroll. Predikat
  // lama memperlakukan keduanya sama, sehingga scroll container halaman
  // (`div.page { overflow: hidden auto }` ala Lenis/Webflow) membuat SELURUH
  // isi bawah lipatan "terpotong" dan hilang dari trace — two26 kehilangan
  // paragraf "We believe creative work needs focus…" (189 karakter, 80px)
  // padahal frame referensi di stop 0.25 menampilkannya.
  const clipsAxis = (value: string): boolean => value === 'hidden' || value === 'clip';
  const scrollsAxis = (value: string): boolean =>
    value === 'auto' || value === 'scroll' || value === 'overlay';
  /** Sumbu mana yang benar-benar terpotong (tidak bisa dijangkau dengan scroll). */
  const hardClips = (cs: CSSStyleDeclaration): { x: boolean; y: boolean } => {
    const clipPath = Boolean(cs.clipPath && cs.clipPath !== 'none');
    return {
      x: (clipsAxis(cs.overflowX) || clipPath) && !scrollsAxis(cs.overflowX),
      y: (clipsAxis(cs.overflowY) || clipPath) && !scrollsAxis(cs.overflowY),
    };
  };

  /** Teks di dalam leluhur overflow:hidden yang kotaknya keluar total dari klip. */
  const clippedTexts = (el: Element): string[] => {
    const out: string[] = [];
    try {
      for (const clipper of Array.from(el.querySelectorAll('*'))) {
        if (isRevealClipWrapper(clipper)) continue;
        const cs = getComputedStyle(clipper);
        const hard = hardClips(cs);
        if (!hard.x && !hard.y) continue;
        const cr = clipper.getBoundingClientRect();
        for (const node of Array.from(clipper.querySelectorAll('*'))) {
          const r = node.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const outsideX = r.right <= cr.left + 1 || r.left >= cr.right - 1;
          const outsideY = r.bottom <= cr.top + 1 || r.top >= cr.bottom - 1;
          if (!((outsideX && hard.x) || (outsideY && hard.y))) continue;
          const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (text) out.push(text);
        }
      }
    } catch {
      /* abaikan */
    }
    return out;
  };

  /** Elemen yang seluruh kotaknya terpotong leluhur overflow:hidden → tidak dirender. */
  const isClippedAway = (el: Element): boolean => {
    try {
      const r = el.getBoundingClientRect();
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        if (isRevealClipWrapper(node)) continue;
        const cs = getComputedStyle(node);
        const hard = hardClips(cs);
        if (!hard.x && !hard.y) continue;
        const nr = node.getBoundingClientRect();
        const outsideX = r.right <= nr.left + 1 || r.left >= nr.right - 1;
        const outsideY = r.bottom <= nr.top + 1 || r.top >= nr.bottom - 1;
        if ((outsideX && hard.x) || (outsideY && hard.y)) return true;
      }
    } catch {
      /* abaikan */
    }
    return false;
  };

  const altOf = (el: Element): string => {
    const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? '';
    return alt.replace(/\s+/g, ' ').trim();
  };

  // STAGE112A — varian grafis <svg> yang DISEMBUNYIKAN CSS tidak ikut
  // diserialisasi. SVG data-URI hidup di dokumen terisolasi: stylesheet situs
  // tidak ada, sehingga `display:none` dari kelas (varian tema gelap/terang —
  // `.is-frost` vs `.is-plain` pada latar nav polpharmabiologics) hilang dan
  // KEDUA varian tergambar (path putih menimpa varian frost → label nav putih
  // tak terbaca di hero). Hanya elemen GRAFIS di luar wadah definisi yang
  // dibuang; <defs>/<symbol>/<mask>/<clipPath>/<pattern>/<filter>/… tetap utuh
  // (referensi <use>/url() tetap valid), dan tanpa elemen tersembunyi perilaku
  // lama identik byte-per-byte.
  const SVG_GRAPHICS_TAGS = new Set([
    'g', 'a', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'image', 'use', 'foreignobject', 'switch',
  ]);
  const SVG_DEFINITION_SELECTOR = 'defs, symbol, mask, clipPath, pattern, marker, linearGradient, radialGradient, filter, style, script';
  /** Mengembalikan jumlah elemen grafis tersembunyi yang dibuang dari klon. */
  const svgWithoutHiddenVariants = (live: Element, clone: Element): number => {
    const liveNodes = Array.from(live.querySelectorAll('*'));
    const clones = Array.from(clone.querySelectorAll('*'));
    let removed = 0;
    for (let index = 0; index < liveNodes.length && index < clones.length; index += 1) {
      const node = liveNodes[index]!;
      if (!SVG_GRAPHICS_TAGS.has(node.tagName.toLowerCase())) continue;
      if (node.closest(SVG_DEFINITION_SELECTOR)) continue;
      let hidden = false;
      try {
        hidden = getComputedStyle(node).display === 'none';
      } catch {
        hidden = false;
      }
      if (hidden) {
        clones[index]!.remove();
        removed += 1;
      }
    }
    return removed;
  };

  const normalizeColor = (value: string): string => {
    if (!value || value === 'transparent') return 'transparent';
    if (value === 'rgba(0, 0, 0, 0)') return 'transparent';
    return value.replace(/,\s+/g, ',');
  };

  const computeStyles = (cs: CSSStyleDeclaration, host?: Element): ComputedStyles => ({
    verticalAlign: cs.verticalAlign,
    fontKerning: cs.fontKerning,
    // Glyph alternat (Inter cv11/ss03 dsb.) mengubah lebar teks beberapa
    // persen (brittany elem_50 'Upstatement' 120.4→115.4px tanpa ini) —
    // sparse: hanya bila bukan 'normal'.
    ...(cs.fontFeatureSettings && cs.fontFeatureSettings !== 'normal' ? { fontFeatureSettings: cs.fontFeatureSettings } : {}),
    // Margin non-zero (ikon inline ml-1 panah nav brittany = 4px lebar host)
    // sparse: hanya non-zero, sisanya noise token.
    ...(cs.marginTop && cs.marginTop !== '0px' ? { marginTop: cs.marginTop } : {}),
    ...(cs.marginBottom && cs.marginBottom !== '0px' ? { marginBottom: cs.marginBottom } : {}),
    ...(cs.marginLeft && cs.marginLeft !== '0px' ? { marginLeft: cs.marginLeft } : {}),
    ...(cs.marginRight && cs.marginRight !== '0px' ? { marginRight: cs.marginRight } : {}),
    // Padding non-zero (chip kode px-2 dsb.) — lebar chip inline = teks +
    // padding; tanpa ini chip inline −12px (linear elem_93).
    ...(cs.paddingTop && cs.paddingTop !== '0px' ? { paddingTop: cs.paddingTop } : {}),
    ...(cs.paddingBottom && cs.paddingBottom !== '0px' ? { paddingBottom: cs.paddingBottom } : {}),
    ...(cs.paddingLeft && cs.paddingLeft !== '0px' ? { paddingLeft: cs.paddingLeft } : {}),
    ...(cs.paddingRight && cs.paddingRight !== '0px' ? { paddingRight: cs.paddingRight } : {}),
    lineHeight: cs.lineHeight,
    backgroundSize: cs.backgroundSize,
    backgroundPosition: cs.backgroundPosition,
    backgroundRepeat: cs.backgroundRepeat,
    borderRightWidth: cs.borderRightWidth,
    borderRightStyle: cs.borderRightStyle,
    borderRightColor: normalizeColor(cs.borderRightColor),
    borderBottomWidth: cs.borderBottomWidth,
    borderBottomStyle: cs.borderBottomStyle,
    borderBottomColor: normalizeColor(cs.borderBottomColor),
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    color: normalizeColor(cs.color),
    bg: normalizeColor(cs.backgroundColor),
    borderRadius: cs.borderRadius === '0px' ? '0px' : cs.borderRadius.replace(/\s+/g, ' '),
    fontFamily: cs.fontFamily.split(',')[0]?.replace(/["']/g, '').trim().slice(0, 40) ?? '',
    letterSpacing: cs.letterSpacing || 'normal',
    textTransform: cs.textTransform || 'none',
    textAlign: cs.textAlign || 'start',
    fontVariation: cs.fontVariationSettings || 'normal',
    wordSpacing: cs.wordSpacing || 'normal',
    whiteSpace: cs.whiteSpace || 'normal',
    overflowWrap: cs.overflowWrap || 'normal',
    hyphens: cs.hyphens || 'manual',
    textWrap: (cs as CSSStyleDeclaration & { textWrap?: string }).textWrap || 'wrap',
    textStrokeWidth: (cs as CSSStyleDeclaration & { webkitTextStrokeWidth?: string }).webkitTextStrokeWidth || '0px',
    textStrokeColor: normalizeColor((cs as CSSStyleDeclaration & { webkitTextStrokeColor?: string }).webkitTextStrokeColor || cs.color),
    textFillColor: (cs as CSSStyleDeclaration & { webkitTextFillColor?: string }).webkitTextFillColor || cs.color,
    borderLeftWidth: cs.borderLeftWidth || '0px',
    borderLeftStyle: cs.borderLeftStyle || 'none',
    borderLeftColor: normalizeColor(cs.borderLeftColor),
    borderTopWidth: cs.borderTopWidth || '0px',
    borderTopStyle: cs.borderTopStyle || 'none',
    borderTopColor: normalizeColor(cs.borderTopColor),
    backgroundImage: (() => {
      const ownBgi = cs.backgroundImage || 'none';
      if (ownBgi !== 'none') return ownBgi;
      // STAGE115: teks gradien SplitText (`h2` ber `-webkit-text-fill-color: transparent`
      // yang span anaknya di-collapse; gradien `linear-gradient` + `background-clip: text`
      // tinggal di `<span class="title-word">` anak). Angkat `backgroundImage` agar host
      // hasil collapse tidak merender teks 100% transparan tak terlihat.
      const tfc = ((cs as CSSStyleDeclaration & { webkitTextFillColor?: string }).webkitTextFillColor || cs.color || '').trim();
      if (!host || (!/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(tfc) && tfc !== 'transparent')) return ownBgi;
      const spans = Array.from(host.querySelectorAll('span')).slice(0, 12);
      for (const sp of spans) {
        const scs = getComputedStyle(sp);
        const bgc = scs.backgroundClip || (scs as CSSStyleDeclaration & { webkitBackgroundClip?: string }).webkitBackgroundClip || '';
        if (bgc.includes('text') && scs.backgroundImage && scs.backgroundImage !== 'none') {
          return scs.backgroundImage;
        }
      }
      return ownBgi;
    })(),
    overflow: `${cs.overflowX} ${cs.overflowY}`,
    position: cs.position || 'static',
    zIndex: cs.zIndex || 'auto',
    filter: cs.filter || 'none',
    ...(cs.clipPath && cs.clipPath !== 'none' ? { clipPath: cs.clipPath } : {}),
    backdropFilter:
      (cs as CSSStyleDeclaration & { backdropFilter?: string; webkitBackdropFilter?: string }).backdropFilter ||
      (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
      'none',
    mixBlendMode: cs.mixBlendMode || 'normal',
    pointerEvents: cs.pointerEvents || 'auto',
    perspective: cs.perspective || 'none',
    transformStyle: cs.transformStyle || 'flat',
    ...(cs.transformOrigin ? { transformOrigin: cs.transformOrigin } : {}),
    ...(cs.boxShadow && cs.boxShadow !== 'none' ? { boxShadow: cs.boxShadow } : {}),
    ...(cs.textShadow && cs.textShadow !== 'none' ? { textShadow: cs.textShadow } : {}),
    ...(cs.objectFit && cs.objectFit !== 'fill' ? { objectFit: cs.objectFit } : {}),
    ...(cs.objectPosition && cs.objectPosition !== '50% 50%' ? { objectPosition: cs.objectPosition } : {}),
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
    if (isVirtualScrollWrapper(el) && kids.length === 1) return true;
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
    const indTf = cs as CSSStyleDeclaration & { translate?: string; rotate?: string; scale?: string };
    if ((indTf.translate && indTf.translate !== 'none') || (indTf.rotate && indTf.rotate !== 'none') || (indTf.scale && indTf.scale !== 'none')) {
      return false;
    }
    if (cs.filter !== 'none') return false;
    if (cs.clipPath && cs.clipPath !== 'none') return false;
    const maskImg =
      (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage ||
      cs.maskImage ||
      'none';
    if (maskImg && maskImg !== 'none') return false;
    const bflt =
      (cs as CSSStyleDeclaration & { backdropFilter?: string; webkitBackdropFilter?: string }).backdropFilter ||
      (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
      'none';
    if (bflt !== 'none') return false;
    if (cs.perspective && cs.perspective !== 'none') return false;
    if (cs.transformStyle && cs.transformStyle === 'preserve-3d') return false;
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

  const hasWebglProxyAttr = (el: Element): boolean =>
    el.hasAttribute('data-ghost-image') ||
    el.hasAttribute('data-ghost-work-name') ||
    el.hasAttribute('data-webgl') ||
    el.hasAttribute('data-sampler') ||
    el.hasAttribute('data-curtains') ||
    el.hasAttribute('data-three') ||
    el.hasAttribute('data-shader');

  const isSplitTextFragment = (node: Element): boolean =>
    Array.from(node.classList).some((token) => SPLIT_TOKEN_RE.test(token)) ||
    node.hasAttribute('data-word') ||
    node.hasAttribute('data-char');

  // Induk kalimat yang dipecah GSAP SplitText / Webflow menjadi puluhan
  // <div class="word"> / <span class="char">: wajib diperlakukan sebagai satu
  // simpul tipografi atomik agar kuota 200 elemen tidak habis oleh pecahan kata
  // dan kata pendek ("I", "A", "OF", "IN") tidak terbuang sebagian.
  const isSplitTextHost = (el: Element, kids: Element[]): boolean => {
    if (kids.length === 0 || isSplitTextFragment(el) || el.hasAttribute('data-node')) return false;
    if (el.querySelector('[data-node], img, svg, video, canvas, picture, iframe, a, button, input')) return false;
    const descendants = Array.from(el.querySelectorAll('*'));
    if (!descendants.some(isSplitTextFragment)) return false;
    return descendants.every((d) => {
      const dTag = d.tagName.toLowerCase();
      if (isSplitTextFragment(d) || dTag === 'br' || dTag === 'wbr' || dTag === 'span' || EMPHASIS_TAGS.has(dTag)) {
        return true;
      }
      // STAGE128A + STAGE128C: pembungkus `<div>` transparan tak-tercat di atas
      // pecahan SplitText (mis. `<div class="undefined will-change-transform">`)
      // MAUPUN daun `<div>` polos di dalam `.line-mask`/`.word-mask` (GSAP
      // SplitText v3.13+ `mask: "lines"` menghasilkan `<div class="line-mask"><div>baris</div></div>`)
      // tidak mematahkan deteksi host SplitText — tanpa ini pecahan baris bocor
      // menjadi anak duplikat di bawah heading.
      if (dTag === 'div' && !hasPaintedBackground(d)) {
        try {
          const dcs = getComputedStyle(d);
          const hasBorder = [dcs.borderTopWidth, dcs.borderRightWidth, dcs.borderBottomWidth, dcs.borderLeftWidth]
            .some((w) => parseFloat(w) > 0);
          const hasBgImg = Boolean(dcs.backgroundImage) && dcs.backgroundImage !== 'none';
          const hasShadow = Boolean(dcs.boxShadow) && dcs.boxShadow !== 'none';
          if (!hasBorder && !hasBgImg && !hasShadow) {
            if (d.children.length > 0 && Array.from(d.querySelectorAll('*')).some(isSplitTextFragment)) {
              return true;
            }
            for (let anc = d.parentElement; anc && anc !== el; anc = anc.parentElement) {
              if (isSplitTextFragment(anc)) return true;
            }
          }
        } catch {
          return false;
        }
      }
      return false;
    });
  };

  // STAGE112A — tanda tangan tautan ikon murni: 1–4 media keturunannya semua
  // terlihat dan berukuran ikon (8..96px per sisi). Lihat classify().
  const ICON_MIN_PX = 8;
  const ICON_MAX_PX = 96;
  const isIconOnlyAction = (el: Element): boolean => {
    const media = Array.from(el.querySelectorAll('svg, img'));
    if (media.length === 0 || media.length > 4) return false;
    return media.every((node) => {
      const r = node.getBoundingClientRect();
      return r.width >= ICON_MIN_PX && r.height >= ICON_MIN_PX && r.width <= ICON_MAX_PX && r.height <= ICON_MAX_PX;
    });
  };

  const classify = (el: Element, tag: string): SemanticRole => {
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (el.getAttribute('role') === 'button') return 'button';
    if (tag === 'input' && /^(submit|button|reset)$/i.test(el.getAttribute('type') ?? '')) return 'button';
    // Tautan bergaya tombol ikon (mis. tombol email/telepon CTA tanpa teks):
    // kelas btn/button pada <a> adalah tombol — bukan container yang ambang
    // areanya (1% viewport) menggugurkannya.
    if (tag === 'a' && /(^|[-_ ])(btn|button)([-_ ]|$)/i.test(classOf(el))) return 'button';
    if (MEDIA_TAGS.has(tag)) return 'media';
    if (hasWebglProxyAttr(el) && !textOf(el).trim() && tag !== 'a') return 'media';
    // A linked card is still an action. Class hints such as `slider-item`
    // must not erase its label before the budget reservation runs.
    if (tag === 'a' && textOf(el).trim()) return 'button';
    // STAGE112A: tautan IKON murni — tanpa teks, tanpa kelas btn, seluruh media
    // keturunannya berukuran ikon (≤ 96px per sisi). Pola Webflow embed
    // (`<a class="home-hero_arrow"><div class="w-embed"><svg>…<style>…</style>
    // </svg></div></a>`, polpharmabiologics) sebelumnya HANYA lolos sebagai
    // tombol karena teks <style> yang bocor ke innerText; setelah kebocoran
    // ditutup ia gugur sebagai container ber-hint kelas. Ikon yang terlihat
    // adalah bukti aksi itu sendiri. Tautan ber-gambar besar (media > 96px)
    // TIDAK disentuh — klasifikasinya tetap seperti lama (kuota aman).
    if (tag === 'a' && isIconOnlyAction(el)) return 'button';

    const kids = elementChildren(el);
    if (isSplitTextHost(el, kids) && textOf(el).trim().length > 0) return 'typography';

    const cls = `${classOf(el)} ${el.getAttribute('data-section') ?? ''}`;
    if (CONTAINER_TAGS.has(tag)) return 'container';

    // Simpul dengan copy langsung sendiri lolos sebagai typography HANYA bila
    // semua anak elemennya inline/phrasing (<em>, <sup>, <span>...). Kalau
    // tidak, teks langsungnya ("52", "yang ") terbuang dan halaman generated
    // tampil buntung. Kontainer yang mencampur teks langsung dengan anak
    // BLOCK tetap 'container' — memaksanya jadi typography merusak layout
    // (regresi doc-height pada ~10 situs kohor saat aturan ini terlalu luas).
    // Pengecekan ini WAJIB sebelum CLASS_HINT dan CARD_HINT: hint kelas
    // ("menu", "nav", "work", "project") tidak boleh mengalahkan konten teks
    // nyata (tombol Menu 37×19px atau judul proyek CSS-Modules `Work_title`).
    // Ambang 1 karakter dilonggarkan untuk glyph besar (digit counter
    // "7","0" berukuran 100px+ — tanpanya angka "700.000+" hilang total)
    // serta kata tunggal SplitText (`.word` seperti "a" atau "i").
    const direct = directText(el);
    if (direct.length >= 2 || (direct.length === 1 && (bigGlyph(el) || el.classList.contains('word')))) {
      if (kids.every((kid) => PHRASING_TAGS.has(kid.tagName.toLowerCase()))) return 'typography';
    }
    if (CARD_HINT.test(cls)) return 'card';
    if (CLASS_HINT.test(cls)) return 'container';
    if (TEXT_TAGS.has(tag)) return 'typography';

    const text = textOf(el);
    if (text.length > 0 && elementChildren(el).length === 0) return 'typography';
    return 'container';
  };

  /** Glyph tunggal yang besar hampir pasti konten (digit counter, bukan dekorasi). */
  const bigGlyph = (el: Element): boolean => {
    try {
      return Number.parseFloat(getComputedStyle(el).fontSize) >= 20;
    } catch {
      return false;
    }
  };

  /** Latar terukur non-transparan (permukaan UI yang benar-benar dicat). */
  const hasPaintedBackground = (el: Element): boolean => {
    try {
      const bg = getComputedStyle(el).backgroundColor;
      return Boolean(bg) && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && !/\/\s*0(?:\.0+)?\s*\)/.test(bg);
    } catch {
      return false;
    }
  };

  // Strip odometer: span lebar-0 dengan teks digit bertumpuk + transform roll,
  // diklip leluhur overflow-hidden. Pembawa animasi nyata — filter lebar 0
  // membuangnya dan roll (699… → 700.000+) hilang dari rekonstruksi.
  const rollCarrier = (el: Element): boolean => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width > 2 || r.height < 100) return false;
      const cs = getComputedStyle(el);
      return cs.transform !== 'none';
    } catch {
      return false;
    }
  };

  const isKept = (role: SemanticRole, tag: string, r: DOMRect, text: string, el: Element): boolean => {
    const vp = window.innerWidth * window.innerHeight;
    const area = r.width * r.height;
    if (role === 'heading') return true;
    if (role === 'button') return area >= 100;
    // Ikon kecil (mail/telepon 14×14 = 196 px², lencana sertifikasi 11×11)
    // adalah konten visual nyata — ambang media 250 px² menggugurkannya.
    if (role === 'media') return area >= (tag === 'svg' ? 100 : 250);
    if (role === 'card') return area >= 600;
    // Tag emphasis boleh satu karakter: aksen "&" berwarna di wordmark footer
    // hilang total kalau ambang >=2 diterapkan seragam. Glyph tunggal besar
    // (digit counter) lolos dengan aturan yang sama seperti klasifikasinya.
    if (role === 'typography') {
      const minLength = EMPHASIS_TAGS.has(tag) || bigGlyph(el) || el.classList.contains('word') ? 1 : 2;
      if (text.length >= minLength && area >= 30) return true;
      // Strip roll odometer: kotak 0×tinggi — tetap konten yang dirender.
      return rollCarrier(el) && text.length >= 2;
    }
    if (CONTAINER_TAGS.has(tag)) {
      if (area >= vp * 0.01) return true;
      if (area >= 576 && CLASS_HINT.test(classOf(el)) && hasPaintedBackground(el)) return true;
      return false;
    }
    if (CLASS_HINT.test(classOf(el)) && area >= vp * 0.01) return true;
    // Permukaan kecil ber-hint (pill div "Menu" 89×42 latar #042a22): div TIDAK
    // ada di CONTAINER_TAGS, jadi jalur ini yang menangkapnya.
    if (area >= 576 && CLASS_HINT.test(classOf(el)) && hasPaintedBackground(el)) return true;
    return false;
  };

  const scoreOf = (role: SemanticRole, r: DOMRect, el: Element, cs?: CSSStyleDeclaration): number => {
    const vp = window.innerWidth * window.innerHeight;
    const areaRatio = (r.width * r.height) / vp;
    const hint = CLASS_HINT.test(classOf(el)) ? 10 : 0;
    // Teks antarmuka (navigasi/header) kalah skor dari kartu besar pada
    // halaman padat (2053 node, kuota 200) — tanpa bonus, tombol Menu dan
    // link nav terbuang walau sudah diklasifikasikan typography.
    let landmark = 0;
    try {
      if (el.closest('header, nav, [role="navigation"], [role="banner"], footer, [role="contentinfo"]')) {
        if (role === 'typography' || role === 'button') landmark = 25;
        // Permukaan UI kecil (pill "Menu" ber-latar) juga konten landmark —
        // tanpa bonus, skor container 40-an kalah potongan budget.
        else if (role === 'container' && hasPaintedBackground(el)) landmark = 25;
      }
    } catch {
      /* abaikan */
    }
    // Tipografi DISPLAY (headline/stat raksasa) adalah konten utama — tanpa
    // bonus, digit counter 178px kalah dari kartu dan angka "700.000+" hilang.
    let display = 0;
    if (role === 'typography' || role === 'heading') {
      try {
        const fontSize = Number.parseFloat((cs ?? getComputedStyle(el)).fontSize);
        if (Number.isFinite(fontSize) && fontSize >= 48) display = Math.min(25, fontSize / 8);
      } catch {
        /* abaikan */
      }
    }
    // Elemen sectioning (section/main/article/header/footer) membawa struktur
    // dan background band halaman — tanpa bonus, seluruh band (mis. seksi
    // statistik gelap) terbuang dari kuota oleh kartu-kartu kecil.
    const tag = el.tagName.toLowerCase();
    const structural =
      tag === 'section' || tag === 'main' || tag === 'article' || tag === 'header' || tag === 'footer' ? 30 : 0;
    // Active scrollports (overflow auto|scroll with overflow extent) are structural
    // mechanisms (sticky sidebars, horizontal shelves) and should outrank generic cards.
    let scrollportBonus = 0;
    try {
      const scs = cs ?? getComputedStyle(el);
      if (/\b(auto|scroll|overlay)\b/i.test(`${scs.overflowX} ${scs.overflowY}`) &&
        (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2)) {
        scrollportBonus = 25;
      }
    } catch { /* ignore */ }
    return ROLE_SCORE[role] + Math.min(30, areaRatio * 150) + hint + landmark + display + structural + scrollportBonus;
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
    const preserved = new Set<Element>((options.preserveSelectors ?? []).flatMap(selector => Array.from(document.querySelectorAll(selector))));
    // Teks yang pre-sweep lihat terbuka saat scroll, lalu tertutup lagi di
    // s=0. Tanpa ini panel akordeon tidak punya kotak dan tidak masuk trace.
    for (const el of Array.from(document.querySelectorAll('[data-stdir-reveal]'))) preserved.add(el);
    // Fase 4.7: kandidat terkunci posisi (fixed/sticky) — dijamin lolos
    // budget agar mekanisme halaman (nav fixed, menu sticky) tak hilang.
    const lockedEls = new WeakSet<Element>();
    const rotatedHostEls = new Set<Element>();
    const recordedByText = new Map<string, Element>();
    const envelopeMinX = -0.2 * options.viewport.width;
    const envelopeMaxX = 1.2 * options.viewport.width;
    // STAGE108: driver transform-scroll — konten yang baru terlihat SETELAH shelf bergerak
    // (di kanan/luar amplop saat diam) wajib ditangkap, jika tidak kandidat kosong di stop
    // 0.25+ (dixonbaxi: kartu x>=1400 tidak pernah masuk trace). Amplop diperluas searah
    // jelajah; klip panggung diabaikan HANYA untuk isi elemen penggerak dalam jangkauan.
    // Jangkauan: elemen dengan posisi diam x terlihat pada suatu progress p∈[0,1] bila
    // x + delta·p memotong amplop. delta<0 (bergeser kiri) → wilayah memanjang ke KANAN
    // sejauh |delta|; delta>0 → ke kiri. Rumus: [envMin − max(0,delta), envMax − min(0,delta)].
    const tEnvelope = options.transformEnvelope ?? null;
    const driverEl = tEnvelope ? document.querySelector(tEnvelope.selector) : null;
    const tDelta = tEnvelope?.delta ?? 0;
    const travelMinX = envelopeMinX - Math.max(0, tEnvelope?.axis === 'x' ? tDelta : 0);
    const travelMaxX = envelopeMaxX - Math.min(0, tEnvelope?.axis === 'x' ? tDelta : 0);
    const tVh = options.viewport.height;
    const travelMinY = tEnvelope?.axis === 'y' ? -0.2 * tVh - Math.max(0, tDelta) : Number.NEGATIVE_INFINITY;
    const travelMaxY = tEnvelope?.axis === 'y' ? tVh * 1.2 - Math.min(0, tDelta) : Number.POSITIVE_INFINITY;
    const inDriverTravel = (el: Element, r: DOMRect): boolean =>
      Boolean(driverEl && driverEl !== el && driverEl.contains(el) && r.bottom >= travelMinY && r.top <= travelMaxY);
    // maxTextLength <= 0 = tanpa pemotongan: copy utuh untuk rekonstruksi
    // fidelity penuh (menghindari teks ter-clip di halaman generated).
    const textCap = options.maxTextLength > 0 ? options.maxTextLength : Number.POSITIVE_INFINITY;

    const nestedDuplicate = (text: string, el: Element): boolean => {
      if (text.length < 2) return false;
      const previous = recordedByText.get(text);
      // The measured label owns its offset inside the action. Keeping only
      // the anchor's innerText would draw it under an absolutely placed icon.
      if (previous?.contains(el) && previous.closest('a, button')) return false;
      if (previous && (previous.contains(el) || el.contains(previous))) return true;
      recordedByText.set(text, el);
      return false;
    };

    const textFor = (el: Element, role: SemanticRole): string => {
      if (role === 'heading' || role === 'typography' || role === 'button') return textOf(el).slice(0, textCap);
      if (role === 'media') return altOf(el).slice(0, 80);
      // Paritas sensor: simpul dengan teks langsung membawa cuplikan teksnya
      // (field `x` sensor v3) apa pun perannya.
      return directText(el).length > 0 ? textOf(el).slice(0, textCap) : '';
    };

    // Rect teks LANGSUNG per text-node (di-trim): elemen campuran seperti
    // <p>Kiln <em>&</em> Co.</p> menyimpan posisi pasti setiap penggal teks,
    // sehingga builder bisa memisahkan prefix/anak/tail tanpa menebak spasi.
    const directRuns = (el: Element): Array<{ x: number; y: number; w: number; h: number; t: string }> => {
      const out: Array<{ x: number; y: number; w: number; h: number; t: string }> = [];
      if (el.children.length === 0) return out;
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType !== 3) continue;
        const raw = node.nodeValue ?? '';
        const trimmed = raw.trim();
        if (!trimmed) continue;
        try {
          const start = raw.indexOf(trimmed);
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + trimmed.length);
          const rr = range.getBoundingClientRect();
          if (rr.width < 1 || rr.height < 1) continue;
          out.push({ x: roundInt(rr.left), y: roundInt(rr.top), w: roundInt(rr.width), h: roundInt(rr.height), t: trimmed.slice(0, 60) });
          if (out.length >= 4) break;
        } catch {
          /* rentang gagal dihitung — lewati */
        }
      }
      return out;
    };

    // STAGE112B + STAGE128A: mask CSS mandiri — data-URI (`url("data:image/…")`),
    // referensi SVG lokal (`url("#mask-id")`), maupun gradien CSS (`linear-gradient(…)`).
    const readCssMask = (cs: CSSStyleDeclaration): NonNullable<BrowserPrunedElement['mask']> | undefined => {
      try {
        const webkit = (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage;
        const raw = (webkit && webkit !== 'none' ? webkit : cs.maskImage ?? '').trim();
        if (!raw || raw === 'none') return undefined;
        let image: string | undefined;
        // (1) Data-URI mandiri offline (ikon Webflow/Lucide).
        const dataMatch = /^url\(\s*(["']?)(data:image\/[a-z0-9.+-]+.*?)\1\s*\)$/.exec(raw);
        if (dataMatch?.[2] && dataMatch[2].length <= 12000) {
          image = dataMatch[2];
        }
        // (2) Referensi fragmen SVG dokumen (`url("#id")` atau URL halaman-sama + `#id`).
        if (!image) {
          const fragMatch = /^url\(\s*(["']?)([^"')]*#([^"')]+))\1\s*\)$/.exec(raw);
          if (fragMatch?.[2] && fragMatch[3]) {
            const fullUrl = fragMatch[2].trim();
            if (fullUrl.startsWith('#')) {
              image = `#${fragMatch[3]}`;
            } else {
              try {
                const resolved = new URL(fullUrl, location.href);
                if (resolved.origin === location.origin && resolved.pathname === location.pathname && resolved.hash) {
                  image = resolved.hash;
                }
              } catch {
                /* abaikan */
              }
            }
          }
        }
        // (3) Gradien CSS (`linear-gradient(...)`, `radial-gradient(...)`, `conic-gradient(...)`).
        if (!image && /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(raw) && raw.length <= 600) {
          image = raw.replace(/\s+/g, ' ');
        }
        if (!image) return undefined;
        return {
          image,
          ...(cs.maskSize && cs.maskSize !== 'auto' ? { size: cs.maskSize } : {}),
          ...(cs.maskPosition && cs.maskPosition !== '0% 0%' ? { position: cs.maskPosition } : {}),
          ...(cs.maskRepeat && cs.maskRepeat !== 'repeat' ? { repeat: cs.maskRepeat } : {}),
        };
      } catch {
        return undefined;
      }
    };

    const parseLinear2D = (cs: CSSStyleDeclaration): DOMMatrix | null => {
      try {
        const px = (s: string) => Number.parseFloat(s) || 0;
        let m = new DOMMatrix();
        const rotation = !cs.rotate || cs.rotate === 'none' ? '0deg' : cs.rotate.replace(/^z\s+/, '');
        if (!/^-?[\d.e+]+(deg|rad|turn|grad)$/.test(rotation)) return null;
        const angle = px(rotation) * (rotation.endsWith('turn') ? 360 : rotation.endsWith('grad') ? 0.9 : rotation.endsWith('rad') ? 180 / Math.PI : 1);
        if (angle !== 0) m = m.rotate(angle);
        if (cs.scale && cs.scale !== 'none') {
          const scales = cs.scale.split(/\s+/).map(Number);
          if (scales.length > 2 && Number.isFinite(scales[2]) && Math.abs(scales[2]! - 1) > 0.002) return null;
          m = m.scale(scales[0] ?? 1, scales[1] ?? scales[0] ?? 1);
        }
        if (cs.transform && cs.transform !== 'none') {
          const tm = new DOMMatrix(cs.transform);
          if (!tm.is2D) return null;
          m = m.multiply(tm);
        }
        if (!m.is2D) return null;
        m.e = 0;
        m.f = 0;
        return m;
      } catch {
        return null;
      }
    };

    const isNonIdentityLinear2D = (m: DOMMatrix | null): boolean =>
      Boolean(
        m &&
          (Math.abs(m.a - 1) > 0.002 ||
            Math.abs(m.d - 1) > 0.002 ||
            Math.abs(m.b) > 0.002 ||
            Math.abs(m.c) > 0.002),
      );

    const paintFrame = (el: Element, cs: CSSStyleDeclaration): BrowserPrunedElement['paint'] => {
      if (el.children.length && !['img', 'svg', 'video', 'canvas'].includes(el.tagName.toLowerCase())) return undefined;
      try {
        const px = (s: string) => Number.parseFloat(s) || 0;
        const width = px(cs.width) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth));
        const height = px(cs.height) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth));
        if (width <= 0 || height <= 0) return undefined;
        let m = new DOMMatrix();
        const lengths = (cs.translate === 'none' ? [] : cs.translate.split(/\s+/));
        const length = (s: string | undefined, size: number) => s?.endsWith('%') ? px(s) * size / 100 : px(s ?? '0');
        if (lengths.length > 2 && px(lengths[2]!) !== 0) return undefined;
        m = m.translate(length(lengths[0], width), length(lengths[1], height));
        const rotation = cs.rotate === 'none' ? '0deg' : cs.rotate.replace(/^z\s+/, '');
        if (!/^-?[\d.e+]+(deg|rad|turn|grad)$/.test(rotation)) return undefined;
        const angle = px(rotation) * (rotation.endsWith('turn') ? 360 : rotation.endsWith('grad') ? 0.9 : rotation.endsWith('rad') ? 180 / Math.PI : 1);
        m = m.rotate(angle);
        const scales = cs.scale === 'none' ? [1, 1] : cs.scale.split(/\s+/).map(Number);
        m = m.scale(scales[0] ?? 1, scales[1] ?? scales[0] ?? 1);
        m = m.multiply(new DOMMatrix(cs.transform === 'none' ? undefined : cs.transform));
        if (!m.is2D) return undefined;
        const [ox = 0, oy = 0] = cs.transformOrigin.split(/\s+/).map(px);
        const points = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => {
          const p = m.transformPoint({ x: x! - ox, y: y! - oy });
          return [p.x + ox, p.y + oy];
        });
        const round = (n: number) => Math.round(n * 10000) / 10000;
        return { size: [round(width), round(height)], offset: [round(Math.min(...points.map(p => p[0]!))), round(Math.min(...points.map(p => p[1]!)))], transform: m.toString(), origin: cs.transformOrigin };
      } catch { return undefined; }
    };

    const toData = (
      el: Element,
      role: SemanticRole,
      text: string,
      r: DOMRect,
      cs: CSSStyleDeclaration,
      depth: number,
      textIsRevealAggregate = false,
      cssMask?: NonNullable<BrowserPrunedElement['mask']>,
    ): BrowserPrunedElement => {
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
      // URL media ter-resolve: tanpa ini AST tidak bisa mereferensikan gambar
      // sama sekali (audit bench4: 0/798 elemen punya src padahal 131 <img>).
      const mediaSrc = el.tagName === 'VIDEO'
        ? (video.currentSrc || video.getAttribute('src') || '').trim()
        : el.tagName === 'IMG'
          ? (image.currentSrc || image.getAttribute('src') || '').trim()
          : el.tagName === 'IFRAME'
            ? (el.getAttribute('src') ?? '').trim()
            : (/url\(["']?([^"')]+)["']?\)/.exec(cs.backgroundImage)?.[1] ?? '');
      // Referensi internal SVG (`url(#a)` = gradient/clipPath ber-id) jangan
      // direkam sebagai media: browser me-resolve-nya terhadap base halaman
      // (linear elem_237/312 → 'https://linear.app/#a') dan rekonstruksi
      // meminta URL itu sebagai gambar → gagal offline + 404. Fragen-only
      // bukan sumber daya — bukan latar, bukan gambar.
      const mediaSrcIsInternalRef = (() => {
        if (!mediaSrc) return false;
        const raw = mediaSrc.trim();
        if (raw.startsWith('#') || raw === 'none') return true;
        try {
          const resolved = new URL(raw, location.href);
          // '%23' ter-encode oleh halaman sumber (linear elem_237:
          // literal 'https://linear.app/%23a') — decode sebelum cek.
          const path = decodeURIComponent(resolved.pathname);
          return path === '/' || path === '' || path.startsWith('/#');
        } catch {
          return false;
        }
      })();
      const posterSrc = el.tagName === 'VIDEO' ? (video.getAttribute('poster') ?? '').trim() : '';
      // Anchor tujuan nyata (rekonstruksi menautkan ke halaman asli; `javascript:`
      // dan kosong dibuang). href SPA di-copy sebagai string — tidak dieksekusi.
      const linkHref = (() => {
        if (el.tagName !== 'A') return '';
        const raw = (el.getAttribute('href') ?? '').trim();
        if (!raw || raw.startsWith('javascript:')) return '';
        try { return new URL(raw, location.href).href.slice(0, 600); } catch { return ''; }
      })();
      // Markup <svg> inline (ikon/wordmark): disimpan sebagai data-URI oleh
      // builder. `currentColor` dibekukan ke warna terukur — data-URI di
      // dalam <img> tidak mewarisi color halaman (ikon jadi hitam/kosong).
      let svgHiddenVariants = 0;
      const svgMarkup = (() => {
        if (el.tagName.toLowerCase() !== 'svg') return undefined;
        try {
          const clone = el.cloneNode(true) as Element;
          // STAGE119: inline-kan CSS custom properties (`var(--...)`) pada atribut
          // presentasi SVG (`fill`, `stroke`, `stop-color`, `color`) sebelum sub-pohon
          // varian dihapus. SVG di dalam `<img src="data:image/svg+xml,...">` adalah
          // dokumen terisolasi yang tidak mewarisi variabel `:root` halaman — tanpa
          // resolusi ini logo ber-design-token (mis. lume elem_9) merender transparan.
          const rawOuter = clone.outerHTML;
          if (rawOuter.includes('var(--')) {
            const origNodes: Element[] = [el, ...Array.from(el.querySelectorAll('*'))];
            const cloneNodes: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))];
            const attrs = ['fill', 'stroke', 'stop-color', 'color'] as const;
            const limit = Math.min(origNodes.length, cloneNodes.length);
            for (let idx = 0; idx < limit; idx += 1) {
              const origN = origNodes[idx]!;
              const cloneN = cloneNodes[idx]!;
              let nodeCs: CSSStyleDeclaration | null = null;
              for (const attr of attrs) {
                const rawVal = cloneN.getAttribute(attr);
                if (!rawVal || !rawVal.includes('var(--')) continue;
                nodeCs = nodeCs ?? getComputedStyle(origN);
                let resolved = nodeCs.getPropertyValue(attr).trim();
                if (!resolved || resolved.includes('var(')) {
                  const varMatch = /var\(\s*(--[^,)\s]+)/.exec(rawVal);
                  if (varMatch) resolved = nodeCs.getPropertyValue(varMatch[1]!).trim();
                }
                if (resolved && !resolved.includes('var(')) {
                  cloneN.setAttribute(attr, resolved);
                }
              }
            }
          }
          svgHiddenVariants = svgWithoutHiddenVariants(el, clone);
          // STAGE128A: bila `<svg>` pembawa `<defs>` sendiri bertanda `display:none`
          // (diselamatkan lewat referensi `url("#id")`), buang primitif grafis di luar
          // wadah definisi agar tidak tiba-tiba muncul visual saat dirender inline.
          if (cs.display === 'none') {
            for (const node of Array.from(clone.querySelectorAll('*'))) {
              if (!SVG_GRAPHICS_TAGS.has(node.tagName.toLowerCase())) continue;
              if (node.closest(SVG_DEFINITION_SELECTOR)) continue;
              node.remove();
            }
          }
          for (const node of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
            for (const attr of Array.from(node.attributes)) {
              if (attr.name.startsWith('data-stdir-')) node.removeAttribute(attr.name);
            }
          }
          const html = clone.outerHTML;
          if (html.length > 8192) return undefined; // terpotong = XML rusak
          const color = cs.color && cs.color !== 'rgba(0, 0, 0, 0)' ? cs.color : '';
          return color ? html.replace(/currentColor/g, color) : html;
        } catch {
          return undefined;
        }
      })();
      // Svg besar (chart d3 dsb.) tidak muat sebagai markup — ditandai untuk
      // snapshot raster multi-fase di extractor (bukti kehadiran kanal, bukan
      // ketidakhadiran pengukuran).
      const svgRaster = svgMarkup === undefined && el.tagName.toLowerCase() === 'svg';
      // Varian tema tersembunyi-CSS: markup hanya membawa keadaan s=0 →
      // extractor merekam frame per stop (lihat svgThemed di types.ts).
      const svgThemed = svgMarkup !== undefined && svgHiddenVariants > 0;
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
        styles: computeStyles(cs, el),
        paint: paintFrame(el, cs),
        ...(svgMarkup ? { svg: svgMarkup } : {}),
        ...(svgRaster ? { svgRaster: true } : {}),
        ...(svgThemed ? { svgThemed: true } : {}),
        // data-URI inline (ikon) dipotong longgar — memotongnya merusak URL;
        // URL http cukup 600 char.
        ...(mediaSrc && !mediaSrcIsInternalRef
          ? { src: mediaSrc.startsWith('data:') ? mediaSrc.slice(0, 12000) : mediaSrc.slice(0, 600) }
          : {}),
        ...(posterSrc ? { poster: posterSrc.slice(0, 600) } : {}),
        ...(linkHref ? { link: linkHref } : {}),
        parentRef: null,
        domDepth: depth,
        // STAGE112B: teks berasal dari `data-stdir-reveal-text` (textContent
        // gabungan sub-pohon, bukan teks milik elemen) — builder wajib tahu.
        ...(textIsRevealAggregate ? { textAgg: true as const } : {}),
        ...(cssMask ? { mask: cssMask } : {}),
        ...(() => {
          const runs = directRuns(el);
          return runs.length > 0 ? { runs } : {};
        })(),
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

    const effectiveOpacityOf = (node: Element): number => {
      let op = 1;
      for (let cur: Element | null = node; cur && cur !== document.documentElement; cur = cur.parentElement) {
        try {
          const v = parseFloat(getComputedStyle(cur).opacity);
          if (!Number.isFinite(v)) return 0;
          op *= v;
          if (op < 0.01) return 0;
        } catch {
          break;
        }
      }
      return op;
    };
    const preservedList = Array.from(preserved);
    const wasPreswept = document.documentElement.getAttribute('data-stdir-preswept') === '1';

    // ── Lintasan heuristik: halaman tak-terinstrumentasi / simpul tambahan ──
    const visit = (el: Element, depth: number, insidePreserved = false): void => {
      if (depth > 60) return;
      const tag = el.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag) || el.hasAttribute('hidden')) return;
      if (tag !== 'svg' && el.closest('svg')) return;
      if (tag === 'a' && TRACKING_HREF.test(el.getAttribute('href') ?? '')) return;
      // Varian hover Webflow (`.is-overlay`): duplikat layer dengan warna
      // hover (pill Menu hijau-terang, label tombol ungu-terang) yang TIDAK
      // terlihat saat istirahat — merender-nya menimpa keadaan normal.
      if (el.classList.contains('is-overlay')) return;

      const cs = getComputedStyle(el);
      const kids = elementChildren(el);
      const isExplicit = explicitSet.has(el);
      const nextInsidePreserved = insidePreserved || preserved.has(el);

      // STAGE128B: Subtree yang terbukti tetap `opacity < 0.01` sepanjang seluruh
      // pre-sweep scroll (`data-stdir-opacity-zero="1"` masih menempel, atau
      // tidak pernah bertanda `data-stdir-ever-visible` pasca pre-sweep) adalah
      // overlay/drawer/preloader/slide non-aktif yang tidak pernah muncul saat
      // scroll — pangkas seluruh sub-pohonnya agar tidak mencuri kuota elemen.
      // Jika mengandung keturunan terlindungi (`canvas`/WebGL-proxy/`preserved`),
      // tetap tembus ke anak agar keturunan tersebut terjangkau tanpa menyimpan
      // pembungkus tak-terlihat maupun saudara tak-terlindunginya.
      const isAlwaysOpacityZero =
        !nextInsidePreserved &&
        !isExplicit &&
        tag !== 'canvas' &&
        !hasWebglProxyAttr(el) &&
        (el.getAttribute('data-stdir-opacity-zero') === '1' ||
          (wasPreswept && !el.hasAttribute('data-stdir-ever-visible') && effectiveOpacityOf(el) < 0.01));
      if (isAlwaysOpacityZero) {
        const hasProtectedDescendant =
          el.querySelector('[data-node], canvas, [data-ghost-image], [data-webgl], [data-sampler], [data-three]') !== null ||
          preservedList.some((p) => el.contains(p));
        if (hasProtectedDescendant) {
          for (const kid of kids) visit(kid, depth + 1, false);
        }
        return;
      }

      if (cs.display === 'contents') {
        for (const kid of kids) visit(kid, depth + 1, nextInsidePreserved);
        return;
      }

      const r = el.getBoundingClientRect();
      // Elemen yang seluruhnya terpotong leluhur overflow:hidden tidak terlihat
      // di referensi (konten dropdown yang di-translate keluar klip): jangan
      // pernah menjadi simpul — anak-anaknya tetap ditelusuri (panel absolute
      // bisa hidup di luar klip). STAGE128D: kecualikan elemen yang terbukti
      // terbuka & tidak terklip di viewport selama pre-sweep (mis. isi footer
      // parallax yang tergeser keluar `overflow:clip` saat rewind ke s=0).
      if (
        !isExplicit &&
        !preserved.has(el) &&
        !inDriverTravel(el, r) &&
        !el.hasAttribute('data-stdir-ever-unclipped') &&
        isClippedAway(el)
      ) {
        for (const kid of kids) visit(kid, depth + 1, nextInsidePreserved);
        return;
      }
      // Target terpilih (plan/discovery) menembus `visibility:hidden`: panel
      // non-aktif harus ada di trace agar replay punya alamat. `display:none`
      // dan kotak 0×0 tetap keluar — tidak ada kotak untuk direkonstruksi.
      // Demikian pula elemen proxy WebGL pada situs tak-terinstrumentasi
      // (mis. `<img style="visibility:hidden">` setelah upload tekstur GPU,
      // portal `<canvas>`, atau jangkar `[data-ghost-image]`/`[data-webgl]`).
      const preservedHiddenSized = preserved.has(el) && cs.display !== 'none' && r.width > 0 && r.height > 0;
      const webglOrHiddenMedia =
        !isExplicit &&
        cs.display !== 'none' &&
        r.width >= 16 &&
        r.height >= 16 &&
        ((tag === 'img' && Boolean((el as HTMLImageElement).currentSrc || el.getAttribute('src'))) ||
          tag === 'canvas' ||
          hasWebglProxyAttr(el));
      const scrollRevealed = el.hasAttribute('data-stdir-reveal');
      // STAGE115: kontainer reveal yang tersembunyi di s=0 (`visibility:hidden`, mis.
      // footer fixed ber-clip-path `inset(900px 0 0 0)` + latar berwarna) tetapi
      // menyimpan media/keturunan `[data-stdir-reveal]` TIDAK boleh dibuang sambil
      // tetap menurunkan anak-anaknya — membuang induknya melepaskan klip & latar
      // sehingga anak-anaknya melayang menimpa stop lain sementara latarnya hilang.
      const hiddenRevealHost =
        !isExplicit &&
        cs.display !== 'none' &&
        cs.visibility === 'hidden' &&
        r.width >= 40 &&
        r.height >= 40 &&
        ((cs.clipPath && cs.clipPath !== 'none') ||
          hasPaintedBackground(el) ||
          cs.position === 'fixed' ||
          cs.position === 'sticky' ||
          tag === 'footer' ||
          tag === 'section') &&
        el.querySelector('img[src], canvas, [data-ghost-image], [data-webgl], [data-sampler], [data-three], [data-stdir-reveal]') !== null;
      if (!preservedHiddenSized && !scrollRevealed && !webglOrHiddenMedia && !hiddenRevealHost && !isRenderable(cs, r, options.minWidth, options.minHeight, travelMinX, travelMaxX) && !rollCarrier(el)) {
        // Wrapper animasi ber-data-node (mode measured) bisa 0×0 karena semua
        // anaknya out-of-flow absolute. Tetap turun: simpul yang dimodelkan di
        // dalamnya (media/tombol) adalah objek penilaian evaluator.
        // Fase 4.7: wrapper kolaps TANPA data-node juga wajib ditembus — anak
        // position:fixed keluar dari flow dan membuat induk 0×0 (terukur:
        // custom element <global-navigation> membungkus <header> fixed di
        // mistral.ai) → traversal lama berhenti dan SELURUH mekanisme nav
        // hilang dari trace.
        // STAGE90: single-axis collapsed wrappers (e.g. <header style="width:100%;height:0">
        // wrapping fixed/absolute top chrome) must also be traversed unless they hard-clip
        // along the collapsed axis.
        const collapsedBoth = r.width <= 1 && r.height <= 1;
        const collapsedSingleAxisUnclipped =
          (r.width <= 1 && !clipsAxis(cs.overflowX)) ||
          (r.height <= 1 && !clipsAxis(cs.overflowY));
        const collapsedWrapper =
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          cs.contentVisibility !== 'hidden' &&
          kids.length > 0 &&
          (collapsedBoth || collapsedSingleAxisUnclipped);
        const wrapsWebglOrMedia =
          !isExplicit &&
          cs.display !== 'none' &&
          kids.length > 0 &&
          el.querySelector('img[src], canvas, [data-ghost-image], [data-webgl], [data-sampler], [data-three]') !== null;
        if (
          ((isExplicit || collapsedWrapper) && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.contentVisibility !== 'hidden') ||
          wrapsWebglOrMedia ||
          // Pembungkus height:0 yang menyimpan teks scroll-reveal (akordeon).
          el.querySelector('[data-stdir-reveal]') !== null
        ) {
          for (const kid of kids) visit(kid, depth + 1, nextInsidePreserved);
        }
        return;
      }

      if (!isExplicit && !preserved.has(el) && !webglOrHiddenMedia && isFlattenable(el, tag, cs, kids)) {
        const only = kids[0];
        if (only) visit(only, depth + 1, nextInsidePreserved);
        return;
      }

      // Simpul eksplisit sudah ditangani lintasan eksplisit; di sini hanya
      // ditelusuri anak-anaknya.
      if (!isExplicit) {
        // STAGE112B: ikon ber-mask CSS (`mask-image: url(data:…)` +
        // `background-color: currentColor` — kit ikon Webflow/Lucide): bentuk =
        // alfa mask, warna = latar. Sebelumnya dibuang seluruhnya karena aturan
        // ikon hanya mengenal <img>/<svg>/background-image (chevron dropdown
        // "Company" polpharmabiologics hilang dari kandidat). Mask data-URI juga
        // direkam untuk elemen lain yang lolos lewat aturan lain (lebih setia).
        const maskCss = readCssMask(cs);
        const maskIcon =
          Boolean(maskCss && maskCss.image.startsWith('data:')) &&
          el.children.length === 0 &&
          !(tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas') &&
          r.width >= 8 && r.height >= 8 && r.width <= 96 && r.height <= 96;
        const role = maskIcon ? 'media' : classify(el, tag);
        const text =
          role === 'heading' || role === 'typography' || role === 'button'
            ? textOf(el).slice(0, textCap)
            : role === 'media'
              ? altOf(el).slice(0, 80)
              : '';
        // Fase 4.7: elemen terkunci posisi (nav fixed, menu sticky) adalah
        // MEKANISME halaman — jamin lolos meski isKept gagal (header
        // transparan = container tanpa painted background → skor rendah dan
        // terpotong budget → mekanisme sticky/fixed hilang dari trace).
        const positionLocked =
          (cs.position === 'fixed' || cs.position === 'sticky') &&
          r.width >= 80 &&
          r.height >= 20 &&
          r.width * r.height >= 2400;
        // Pembawa background-image via CLASS (mis. dekorasi hero `cat-media`
        // bg-[url(cat.gif)], diamond): tanpa backgroundColor, isKept selalu
        // menolaknya — padahal ia permukaan yang benar-benar dicat.
        const bgImageCarrier = (() => {
          try {
            const image = cs.backgroundImage;
            return Boolean(image) && image !== 'none' && /(?:url|gradient)\(/i.test(image) && r.width >= 24 && r.height >= 24;
          } catch {
            return false;
          }
        })();
        // Permukaan efek komposit (glassmorphism backdrop-filter, blur filter,
        // mix-blend-mode) sering ber-background transparan — wajib lolos prune.
        const bflt =
          (cs as CSSStyleDeclaration & { backdropFilter?: string; webkitBackdropFilter?: string }).backdropFilter ||
          (cs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
          'none';
        const maskImgSurface =
          (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage ||
          cs.maskImage ||
          'none';
        const compositeSurface =
          r.width >= 24 &&
          r.height >= 24 &&
          ((bflt && bflt !== 'none') ||
            (cs.filter && cs.filter !== 'none') ||
            (cs.clipPath && cs.clipPath !== 'none' && !isSplitTextFragment(el)) ||
            Boolean(maskCss) ||
            (maskImgSurface && maskImgSurface !== 'none') ||
            (cs.boxShadow && cs.boxShadow !== 'none') ||
            (cs.mixBlendMode && cs.mixBlendMode !== 'normal') ||
            (cs.perspective && cs.perspective !== 'none') ||
            cs.transformStyle === 'preserve-3d');
        // Permukaan tercat mini (mis. blok warna hero `js-square`, pill chip):
        // div kecil ber-background SOLID tanpa class-hint selalu gugur isKept —
        // padahal artwork hero (kotak/diamond GSAP) adalah objek yang dicat.
        const paintedSurface = r.width >= 24 && r.height >= 24 && hasPaintedBackground(el);
        // STAGE112A: garis tipis TERCAT — hairline pemisah daftar/tabel, rule
        // editorial (`<div aria-hidden="true" class="…_step-line">` 332×1):
        // satu sumbu ≤ 2px, sumbu lain ≥ 40px, latar opak. Ambang permukaan
        // 24×24 di atas menggugurkannya, sehingga pemisah hanya masuk trace
        // bila kebetulan di-preserve rencana discovery (bukti:
        // polpharmabiologics stop 0.50 — dua garis pemisah hilang ketika
        // rencana discovery live berubah, 4 dari 4 seharusnya terlihat).
        const hairlineRule =
          (r.width >= 40 && r.height <= 2 && hasPaintedBackground(el)) ||
          (r.height >= 40 && r.width <= 2 && hasPaintedBackground(el));
        const borderedSurface = r.width >= 24 && r.height >= 24 &&
          [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].some(w => parseFloat(w) > 0);
        // Ikon di dalam tautan (mail/telepon 24×24, sering svg atau div
        // ber-background): isKept menolaknya (area/peran), lalu kuota
        // membuang yang lolos. Tanpa ikon, tombol tersisa kotak warna solid
        // (APC elem_159/160).
        const actionIcon = (() => {
          if (r.width < 8 || r.height < 8 || r.width > 96 || r.height > 96) return false;
          const host = el.closest('a, button');
          if (!host || host === el) return false;
          if (tag === 'img' || tag === 'svg') return true;
          return Boolean(cs.backgroundImage && cs.backgroundImage !== 'none' && cs.backgroundImage.includes('url('));
        })();
        const revealBox = (() => {
          const raw = el.getAttribute('data-stdir-reveal');
          if (!raw) return r;
          const parts = raw.split(',').map(Number);
          if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || (parts[2] ?? 0) < 1 || (parts[3] ?? 0) < 1) return r;
          // STAGE128D: bila elemen sudah punya kotak nyata (≥ 8×8) pada saat prune
          // pasca-rewind, pertahankan `r` (satu kerangka koordinat dengan dense-scan
          // & settledGeometry) — hanya pakai kotak `data-stdir-reveal` bila kotak s=0
          // benar-benar kolaps (< 8px, mis. akordeon height:0 / svg celah width:0).
          if (r.width >= 8 && r.height >= 8) return r;
          return new DOMRect(parts[0], parts[1], parts[2], parts[3]);
        })();
        // STAGE112B: fallback agregat hanya dipakai bila teks sendiri kosong.
        const revealText = text ? '' : el.getAttribute('data-stdir-reveal-text') || '';
        const keptText = text || revealText;
        // STAGE128A: Pembungkus kontainer tak-tercat dengan transform linear 2D
        // (rotasi/skala/skew, mis. `<figure>` ber-rotasi -3° pembungkus hero)
        // tidak punya frame `paint`; bila dipertahankan, anak di dalamnya
        // diposisikan dari AABB layar lalu ikut terputar ulang dan meleset
        // puluhan piksel. Lewati pembungkus kosong ber-rotasi agar bagian
        // linear 2×2-nya dilipat presisi ke `paint` daun/media keturunannya —
        // KECUALI bila ia membungkus kontainer tercat non-daun (kartu dengan
        // anak teks yang sendiri tidak punya `paint`), agar kartu tidak kehilangan
        // rotasinya.
        const hasPaintedNonLeafDescendant = (rootEl: Element): boolean => {
          const stack = elementChildren(rootEl);
          let seen = 0;
          while (stack.length > 0 && seen < 64) {
            const node = stack.pop()!;
            seen += 1;
            const nTag = node.tagName.toLowerCase();
            if (nTag === 'svg' || nTag === 'img' || nTag === 'video' || nTag === 'canvas') continue;
            const nKids = elementChildren(node);
            if (nKids.length === 0) continue;
            try {
              const ncs = getComputedStyle(node);
              const nBordered = [ncs.borderTopWidth, ncs.borderRightWidth, ncs.borderBottomWidth, ncs.borderLeftWidth]
                .some((w) => parseFloat(w) > 0);
              const nBgImg = Boolean(ncs.backgroundImage) && ncs.backgroundImage !== 'none';
              const nShadow = Boolean(ncs.boxShadow) && ncs.boxShadow !== 'none';
              if (hasPaintedBackground(node) || nBordered || nBgImg || nShadow) return true;
            } catch {
              /* abaikan */
            }
            for (const nk of nKids) stack.push(nk);
          }
          return false;
        };
        const hasNonIdLinear = isNonIdentityLinear2D(parseLinear2D(cs));
        const wrapsPaintedNonLeaf = hasNonIdLinear && kids.length > 0 && hasPaintedNonLeafDescendant(el);
        const unpaintedRotatedWrapper =
          role === 'container' &&
          kids.length > 0 &&
          !preserved.has(el) &&
          !webglOrHiddenMedia &&
          !positionLocked &&
          !bgImageCarrier &&
          !compositeSurface &&
          !paintedSurface &&
          !borderedSurface &&
          !hairlineRule &&
          !actionIcon &&
          !maskIcon &&
          !hiddenRevealHost &&
          !hardClips(cs).x &&
          !hardClips(cs).y &&
          !keptText &&
          hasNonIdLinear &&
          !wrapsPaintedNonLeaf;
        // STAGE128A: Pembungkus `<div>` polos (tanpa `CLASS_HINT`, mis. `.css-4af9ja`)
        // yang membawa transform linear 2D non-identitas dan membungkus kontainer tercat
        // non-daun (kartu dengan latar/border + anak teks) wajib dipertahankan — tanpa ini
        // kartu non-daun tak punya `paint` dan kehilangan rotasinya sementara teks daunnya ikut miring.
        const rotatedNonLeafHost =
          role === 'container' &&
          wrapsPaintedNonLeaf &&
          !isRevealClipWrapper(el) &&
          r.width >= 24 &&
          r.height >= 24;
        if (
          !unpaintedRotatedWrapper &&
          (preserved.has(el) ||
            webglOrHiddenMedia ||
            rotatedNonLeafHost ||
            ((isKept(role, tag, r, text, el) || positionLocked || bgImageCarrier || compositeSurface || paintedSurface || borderedSurface || hairlineRule || actionIcon || maskIcon) && !nestedDuplicate(text, el)))
        ) {
          candidates.push({ el, depth, score: scoreOf(role, revealBox, el, cs) + (webglOrHiddenMedia || compositeSurface || rotatedNonLeafHost ? 25 : 0), data: toData(el, role, keptText, revealBox, cs, depth, revealText !== '', maskCss) });
          if (positionLocked) lockedEls.add(el);
          if (rotatedNonLeafHost) rotatedHostEls.add(el);
        }
        if (role === 'media' && tag === 'img' && el.closest('picture')) return;
        if ((role === 'heading' || role === 'typography') && text.length > 0 && isSplitTextHost(el, kids)) return;
      }

      for (const kid of kids) visit(kid, depth + 1, nextInsidePreserved);
    };

    const body = document.body;
    if (!body) return [];
    visit(body, 0);

    // STAGE128A: Pertahankan leluhur klip-overflow non-rotasi yang secara nyata
    // memotong keturunan yang lolos (mis. bingkai hero `overflow:hidden` 1440×900
    // memotong bentuk berputar 2231×2231). Tanpa bingkai klip ini, grafis besar
    // meluber keluar ke seksi tetangga. Hanya leluhur non-rotasi yang diangkat
    // agar koordinat `left/top` anak di ruang induk tidak terdistorsi rotasi.
    const clippingAncestorEls = new Set<Element>(rotatedHostEls);
    {
      const candElSet = new Set<Element>(candidates.map((c) => c.el));
      const addedClipAncestors: Candidate[] = [];
      const isPaintedBgFast = (bg: string | undefined): boolean =>
        Boolean(bg) && bg !== 'transparent' && bg !== 'rgba(0,0,0,0)' && bg !== 'rgba(0, 0, 0, 0)' && !/\/\s*0(?:\.0+)?\s*\)/.test(bg ?? '');
      const hasBorderFast = (styles: ComputedStyles): boolean =>
        [styles.borderTopWidth, styles.borderRightWidth, styles.borderBottomWidth, styles.borderLeftWidth]
          .some((w) => Number.parseFloat(w ?? '0') > 0);
      const docHeightForSticky = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
      for (const cand of candidates) {
        const cr = cand.data.rect;
        // STAGE128A: Pertahankan induk langsung (containing block) dari elemen
        // `position: sticky` bila induk tersebut membentuk trek sticky terbatas
        // (tinggi > elemen + 16px dan < 85% tinggi dokumen, non-rotasi). Tanpa
        // trek sticky ini, elemen sticky hero ter-reparent ke `<main>` penuh dan
        // tetap menempel menutupi seluruh halaman.
        if (cand.data.styles.position === 'sticky' && cr.height >= 20) {
          const sp = cand.el.parentElement;
          if (sp && sp !== document.body && sp !== document.documentElement && !explicitSet.has(sp)) {
            try {
              const pcs = getComputedStyle(sp);
              const pr = sp.getBoundingClientRect();
              if (
                pr.width >= 200 &&
                pr.height > cr.height + 16 &&
                pr.height < docHeightForSticky * 0.85 &&
                !isNonIdentityLinear2D(parseLinear2D(pcs))
              ) {
                clippingAncestorEls.add(sp);
                if (!candElSet.has(sp)) {
                  candElSet.add(sp);
                  const d = domDepthOf(sp);
                  addedClipAncestors.push({
                    el: sp,
                    depth: d,
                    score: scoreOf('container', pr, sp, pcs) + 25,
                    data: toData(sp, 'container', '', pr, pcs, d),
                  });
                }
              }
            } catch {
              /* abaikan */
            }
          }
        }
        if (cr.width < 16 || cr.height < 16) continue;
        const visuallyOverflowable =
          cr.width >= 24 &&
          cr.height >= 24 &&
          (cand.data.semanticRole === 'media' ||
            Boolean(cand.data.src) ||
            isPaintedBgFast(cand.data.styles.bg) ||
            (Boolean(cand.data.styles.backgroundImage) && cand.data.styles.backgroundImage !== 'none') ||
            hasBorderFast(cand.data.styles));
        let cur = cand.el.parentElement;
        let foundOverflowClip = false;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (!isRevealClipWrapper(cur) && !explicitSet.has(cur)) {
            try {
              const acs = getComputedStyle(cur);
              const ar = cur.getBoundingClientRect();
              const alm = parseLinear2D(acs);
              const nonRotated = !isNonIdentityLinear2D(alm);
              // STAGE128D: bingkai klip `overflow:hidden|clip` dengan skala murni
              // dekat-identitas tanpa rotasi/skew (mis. `scale(1.01)` pembungkus
              // spotlight 7272×7272 di footer iventions.com) aman dipertahankan
              // agar keturunan raksasa tidak meluber menutupi seluruh seksi.
              const pureNearUnitScale = Boolean(
                alm &&
                  Math.abs(alm.b) <= 0.002 &&
                  Math.abs(alm.c) <= 0.002 &&
                  alm.a > 0.9 &&
                  alm.a < 1.1 &&
                  alm.d > 0.9 &&
                  alm.d < 1.1,
              );
              const rescueAncestor = (): void => {
                clippingAncestorEls.add(cur!);
                if (!candElSet.has(cur!)) {
                  candElSet.add(cur!);
                  const d = domDepthOf(cur!);
                  addedClipAncestors.push({
                    el: cur!,
                    depth: d,
                    score: scoreOf('container', ar, cur!, acs) + 25,
                    data: toData(cur!, 'container', '', ar, acs, d),
                  });
                }
              };
              const intersects =
                cr.x + cr.width > ar.left + 1 &&
                cr.x < ar.right - 1 &&
                cr.y + cr.height > ar.top + 1 &&
                cr.y < ar.bottom - 1;
              // (a) Pembawa filter SVG (`filter: url(#goo)` dsb.) non-rotasi: wajib
              // dipertahankan sebagai induk bersama agar efek filter grup (mis.
              // penggabungan goo dua chevron atau teks ber-filter SVG) tidak pecah per-anak.
              const hasSvgFilter = Boolean(acs.filter && acs.filter !== 'none' && /url\(/i.test(acs.filter));
              if (nonRotated && hasSvgFilter && ar.width >= 24 && ar.height >= 24 && intersects) {
                rescueAncestor();
              }
              // (b) Pembawa `clip-path` atau `mask-image` non-rotasi dengan kotak berbeda
              // dari anak (> 8px): tidak bisa disalin 1:1 ke anak sehingga induknya wajib bertahan.
              const hasClipPath = Boolean(acs.clipPath && acs.clipPath !== 'none');
              const ancMaskRaw =
                (acs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage ||
                acs.maskImage ||
                'none';
              const hasAncMask = Boolean(ancMaskRaw && ancMaskRaw !== 'none');
              const differentBox =
                Math.abs(ar.left - cr.x) > 8 ||
                Math.abs(ar.top - cr.y) > 8 ||
                Math.abs(ar.width - cr.width) > 8 ||
                Math.abs(ar.height - cr.height) > 8;
              if (nonRotated && (hasClipPath || hasAncMask) && differentBox && ar.width >= 24 && ar.height >= 24 && intersects) {
                rescueAncestor();
              }
              // (c) Bingkai klip `overflow: hidden|clip` non-rotasi yang secara nyata
              // memotong keturunan visual yang meluber.
              if (visuallyOverflowable && !foundOverflowClip) {
                const clipsOvX = clipsAxis(acs.overflowX) && !scrollsAxis(acs.overflowX);
                const clipsOvY = clipsAxis(acs.overflowY) && !scrollsAxis(acs.overflowY);
                if ((clipsOvX || clipsOvY) && ar.width >= 200 && ar.height >= 120) {
                  const overflowsX = clipsOvX && (cr.x < ar.left - 16 || cr.x + cr.width > ar.right + 16);
                  const overflowsY = clipsOvY && (cr.y < ar.top - 16 || cr.y + cr.height > ar.bottom + 16);
                  if (intersects && (overflowsX || overflowsY) && (nonRotated || pureNearUnitScale)) {
                    rescueAncestor();
                    foundOverflowClip = true;
                  }
                }
              }
            } catch {
              /* abaikan */
            }
          }
          cur = cur.parentElement;
        }
      }
      if (addedClipAncestors.length > 0) {
        candidates.push(...addedClipAncestors);
        candidates.sort((a, b) =>
          a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        );
      }
    }

    // Kuota berlaku hanya untuk simpul heuristik; simpul eksplisit tak pernah
    // dipotong budget (instrumentasi = kontrak observasi, bukan kandidat).
    const required = candidates.filter(candidate => preserved.has(candidate.el));
    const optional = candidates.filter(candidate => !preserved.has(candidate.el));
    const heuristicBudget = Math.max(0, options.maxElements - explicit.length - required.length);
    let selected = optional;
    let keep: Set<number> | null = null;
    let replaceableOrder: Element[] = [];
    if (optional.length > heuristicBudget) {
      // A1: kuota stratified — pemotongan global peringkat-skornya membiarkan
      // kartu carousel menghabiskan seluruh kuota dan mengeliminasi paragraf
      // editorial utama (COLLINS F8). Reservasi: heading h1-h3 tak boleh
      // terbuang; copy editorial (p/blockquote panjang) minimal 15 slot.
      const wanted = heuristicBudget;
      const byIndex = optional.map((candidate, index) => ({ index, candidate }));
      const isHeading = (entry: (typeof byIndex)[number]): boolean =>
        /^h[1-3]$/.test(entry.candidate.el.tagName.toLowerCase());
      const isEditorial = (entry: (typeof byIndex)[number]): boolean => {
        const tag = entry.candidate.el.tagName.toLowerCase();
        return (tag === 'p' || tag === 'blockquote') && (entry.candidate.el.textContent ?? '').trim().length >= 120;
      };
      const byScoreDesc = (a: (typeof byIndex)[number], b: (typeof byIndex)[number]) =>
        b.candidate.score - a.candidate.score || a.index - b.index;

      const isOpaqueAtRest = (el: Element): number => (effectiveOpacityOf(el) >= 0.01 ? 0 : 1);
      const isInitialViewportEntry = (entry: (typeof byIndex)[number]): boolean => {
        const r = entry.candidate.data.rect;
        return r.y < window.innerHeight && r.y + r.height > 0 && r.x < window.innerWidth && r.x + r.width > 0;
      };
      const primaryHeadings = byIndex
        .filter((entry) => {
          const t = entry.candidate.el.tagName.toLowerCase();
          return t === 'h1' || t === 'h2' || (t === 'h3' && isInitialViewportEntry(entry));
        })
        .sort((a, b) => (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) || (a.index - b.index))
        .slice(0, Math.max(24, Math.floor(wanted * 0.35)));
      const secondaryHeadings = byIndex
        .filter((entry) => entry.candidate.el.tagName.toLowerCase() === 'h3' && !isInitialViewportEntry(entry))
        .sort((a, b) => (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) || (a.index - b.index))
        .slice(0, Math.max(12, Math.floor(wanted * 0.25)));
      const editorialFloor = byIndex.filter(isEditorial).sort(byScoreDesc).slice(0, 15);
      // Display-type reservation: teks terbesar halaman (headline hero,
      // sub-headline 40px+) tidak boleh kalah budget oleh ratusan kartu.
      // Kasus nyata: hero Mistral adalah <p> 96px (< 120 karakter) sehingga
      // lolos dari reservasi heading & editorial dan hilang dari trace.
      const fontSizeOf = (entry: (typeof byIndex)[number]): number =>
        Number.parseFloat(entry.candidate.data.styles.fontSize);
      const displayText = byIndex
        .filter((entry) => {
          const role = entry.candidate.data.semanticRole;
          return (role === 'heading' || role === 'typography') && fontSizeOf(entry) >= 40;
        })
        .sort((a, b) => fontSizeOf(b) - fontSizeOf(a))
        .slice(0, 8);
      // STAGE113: dokumen SANGAT panjang (> 36 viewport) — kuota editorial PER
      // BAND (12 viewport). Reservasi display lama (8 terbesar global) habis
      // untuk heading 193px yang sudah direservasi aturan h1–h3, sehingga
      // naratif 43,8px tiap seksi ("Validate store changes…", 850×74) kalah
      // anggaran oleh ratusan media/kartu (terukur: shopify-winter2026 — 54.129
      // px, 1.516 kandidat, hanya 16/392 tipografi bertahan; naratif di stop
      // 0.25/0.50 hilang dari kandidat). Tiap band mendapat 3 naratif display
      // (fs ≥ 40, ≥ 40 karakter) + 4 paragraf isi terpanjang — halaman ≤ 36
      // viewport tidak berubah sama sekali.
      const docHeightPx = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
      const bandEditorial = docHeightPx > window.innerHeight * 36 ? (() => {
        const bandHeight = window.innerHeight * 12;
        const textLength = (entry: (typeof byIndex)[number]): number => (entry.candidate.data.text ?? '').trim().length;
        const area = (entry: (typeof byIndex)[number]): number => entry.candidate.data.rect.width * entry.candidate.data.rect.height;
        const narratives = new Map<number, (typeof byIndex)>();
        const paragraphs = new Map<number, (typeof byIndex)>();
        for (const entry of byIndex) {
          if (isHeading(entry)) continue; // sudah direservasi
          if (entry.candidate.data.semanticRole !== 'typography') continue;
          const band = Math.floor(Math.max(0, entry.candidate.data.rect.y) / bandHeight);
          if (fontSizeOf(entry) >= 40 && textLength(entry) >= 40) {
            const list = narratives.get(band) ?? [];
            list.push(entry);
            narratives.set(band, list);
          } else if (entry.candidate.el.tagName.toLowerCase() === 'p' && textLength(entry) >= 60) {
            const list = paragraphs.get(band) ?? [];
            list.push(entry);
            paragraphs.set(band, list);
          }
        }
        const picked: (typeof byIndex) = [];
        for (const list of narratives.values()) {
          list.sort((a, b) => fontSizeOf(b) - fontSizeOf(a) || area(b) - area(a) || a.index - b.index);
          picked.push(...list.slice(0, 3));
        }
        for (const list of paragraphs.values()) {
          list.sort((a, b) => textLength(b) - textLength(a) || a.index - b.index);
          picked.push(...list.slice(0, 4));
        }
        return picked;
      })() : [];
      const inlineParts = byIndex.filter(({ candidate: c }) =>
        displayText.some(({ candidate: parent }) => parent.el.contains(c.el) &&
          PHRASING_TAGS.has(c.el.tagName.toLowerCase())));
      // Dekorasi/artwork pembawa background-image via class (cat, diamond,
      // blob hero): area kecil = skor rendah = terpotong budget. Reservasi
      // 8 terbesar agar artwork hero tidak hilang dari rekonstruksi.
      const isNonTransparentBg = (bg: string | undefined): boolean => {
        if (!bg) return false;
        const trimmed = bg.trim();
        if (!trimmed || trimmed === 'transparent' || /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/i.test(trimmed)) return false;
        if (/\/\s*0(?:\.0+)?\s*\)$/.test(trimmed)) return false;
        return /rgb|#|okl(?:ab|ch)|color\(/i.test(trimmed);
      };
      const bgCarriers = byIndex
        .filter((entry) => entry.candidate.data.semanticRole === 'container' &&
          (Boolean(entry.candidate.data.src) || isNonTransparentBg(entry.candidate.data.styles.bg)))
        .sort((a, b) =>
          (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) ||
          ((b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height)),
        )
        .slice(0, 16);
      const solidBgCarriers = byIndex
        .filter((entry) => entry.candidate.data.semanticRole === 'container' && isNonTransparentBg(entry.candidate.data.styles.bg))
        .sort((a, b) =>
          (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) ||
          ((b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height)),
        )
        .slice(0, 8);
      const heroMedia = byIndex
        .filter((entry) =>
          entry.candidate.data.semanticRole === 'media' &&
          effectiveOpacityOf(entry.candidate.el) >= 0.01 &&
          isInitialViewportEntry(entry))
        .sort((a, b) =>
          (b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height),
        )
        .slice(0, 8);
      const heroSolidBg = byIndex
        .filter((entry) =>
          entry.candidate.data.semanticRole === 'container' &&
          effectiveOpacityOf(entry.candidate.el) >= 0.01 &&
          isInitialViewportEntry(entry) &&
          (isNonTransparentBg(entry.candidate.data.styles.bg) || Boolean(entry.candidate.data.src)))
        .sort((a, b) =>
          (b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height),
        )
        .slice(0, 8);
      const clippingAncestors = byIndex
        .filter((entry) => clippingAncestorEls.has(entry.candidate.el) && effectiveOpacityOf(entry.candidate.el) >= 0.01)
        .sort((a, b) =>
          (a.candidate.data.rect.y - b.candidate.data.rect.y) ||
          (b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height),
        )
        .slice(0, 16);
      // Dekorasi tercat (artwork hero: sembilan kotak berwarna `js-square`,
      // kucing `cat-media` ber-bg-image): area kecil-menengah = skor rendah =
      // SELALU kalah potongan budget di halaman padat (terbukti: 0/9 kotak +
      // kucing tidak pernah masuk trace). Reservasi TERARAH: hanya permukaan
      // berwarna nyata (saturasi terukur) atau ber-bg-image, area <= 3%
      // viewport — seksi struktural besar (menang skor sendiri) dan permukaan
      // netral/putih (chip, hairline) tidak memakan slot.
      const paintedDecor = (() => {
        const saturationOf = (color: string): number => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            const ctx = canvas.getContext('2d');
            if (!ctx) return 0;
            ctx.fillStyle = 'rgb(1, 2, 3)';
            ctx.fillStyle = color;
            if (ctx.fillStyle === 'rgb(1, 2, 3)' && !/rgb\(1,2,3\)/.test(color)) return 0;
            ctx.fillRect(0, 0, 1, 1);
            const data = ctx.getImageData(0, 0, 1, 1).data;
            return Math.max(data[0]!, data[1]!, data[2]!) - Math.min(data[0]!, data[1]!, data[2]!);
          } catch {
            return 0;
          }
        };
        const viewportArea = window.innerWidth * window.innerHeight;
        return byIndex
          .filter((entry) => {
            const data = entry.candidate.data;
            const area = data.rect.width * data.rect.height;
            if (area < 576 || area > viewportArea * 0.03) return false;
            const role = data.semanticRole;
            if (role === 'media' || role === 'typography' || role === 'heading') return false;
            if (data.src) return true;
            return saturationOf(data.styles.bg ?? '') >= 24;
          })
          .sort((a, b) =>
            (b.candidate.data.rect.width * b.candidate.data.rect.height) - (a.candidate.data.rect.width * a.candidate.data.rect.height),
          )
          .slice(0, 16);
      })();
      // STAGE90: top-chrome landmark reservation (header/nav logo + links + CTA)
      // prioritized right after position-locked elements so heavy footers/cards
      // cannot evict primary navigation under tight element budgets.
      const headerLandmarks = byIndex
        .filter((entry) => {
          try {
            return entry.candidate.el.closest('header, nav, [role="banner"], [role="navigation"]') !== null;
          } catch {
            return false;
          }
        })
        .sort((a, b) =>
          (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) ||
          (a.candidate.data.rect.y - b.candidate.data.rect.y) ||
          (b.candidate.score - a.candidate.score),
        )
        .slice(0, 16);
      // Fase 4.7: reservasi posisi-terkunci lebih dulu — mekanisme dulu,
      // konten kemudian (paralel dengan reservasi heading/editorial).
      const lockedReserved = byIndex
        .filter((entry) => lockedEls.has(entry.candidate.el))
        .sort((a, b) => (isOpaqueAtRest(a.candidate.el) - isOpaqueAtRest(b.candidate.el)) || (a.index - b.index))
        .slice(0, 16);
      // Copy footer (alamat, hak cipta, tautan hukum) kalah skor dari kartu
      // besar, tapi heading-nya lolos reservasi — kolom "Afleveradres" jadi
      // judul tanpa isi. Ikon aksi (mail/telepon) sama: host-nya lolos, anak
      // ikonnya tidak.
      const footerCopy = byIndex.filter((entry) => {
        let inFooter = false;
        try { inFooter = entry.candidate.el.closest('footer, [role="contentinfo"]') !== null; } catch { inFooter = false; }
        return inFooter && (entry.candidate.data.text ?? '').trim().length >= 2;
      }).slice(0, 48);
      // Logo sertifikasi di footer (PEFC/FSC 18×22 = di bawah ambang nyaman,
      // kalah kuota oleh kartu): media apa pun di dalam footer ikut direservasi.
      const footerMedia = byIndex.filter(({ candidate: c }) => {
        const role = c.data.semanticRole;
        if (role !== 'media') return false;
        try { return c.el.closest('footer, [role="contentinfo"]') !== null; } catch { return false; }
      }).slice(0, 16);
      const actionIcons = byIndex.filter(({ candidate: c }) => {
        const host = c.el.closest('a, button');
        if (!host || host === c.el) return false;
        const w = c.data.rect.width;
        const h = c.data.rect.height;
        if (w < 8 || h < 8 || w > 96 || h > 96) return false;
        const tag = c.el.tagName.toLowerCase();
        return tag === 'img' || tag === 'svg' || Boolean(c.data.src);
      }).slice(0, 24);
      // Keep complete visible actions (label + icon + small painted frame),
      // rather than reserving an image while dropping the link around it.
      const actions = byIndex.filter(({ candidate: c }) =>
        ['a', 'button'].includes(c.el.tagName.toLowerCase()) && c.el.textContent?.trim() &&
        c.data.rect.y >= 0 && c.data.rect.y < window.innerHeight && c.data.rect.x < window.innerWidth &&
        c.data.rect.x + c.data.rect.width > 0).slice(0, 16);
      const actionParts = byIndex.filter(({ candidate: c }) => actions.some(({ candidate: a }) =>
        a.el === c.el || a.el.contains(c.el) ||
        (c.el.contains(a.el) && c.data.rect.width * c.data.rect.height <= window.innerWidth * window.innerHeight * 0.04)));
      const reserved: (typeof byIndex)[number][] = [];
      const reservedIdx = new Set<number>();
      for (const entry of [...lockedReserved, ...headerLandmarks, ...clippingAncestors, ...footerMedia, ...footerCopy, ...actionIcons, ...primaryHeadings, ...heroMedia, ...heroSolidBg, ...displayText, ...bandEditorial, ...inlineParts, ...actionParts, ...solidBgCarriers, ...bgCarriers, ...paintedDecor, ...secondaryHeadings, ...editorialFloor]) {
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
      replaceableOrder = [...rest.slice().reverse(), ...reserved.slice().reverse()].map((entry) => entry.candidate.el);
      const keepSet = new Set([...reserved, ...rest].map((entry) => entry.index));
      keep = keepSet;
      selected = optional.filter((_, index) => keepSet.has(index));
    }

    // STAGE97: budget-evicted dense showcase container — kontainer padat yang
    // kehilangan mayoritas leaf teksnya karena pemangkasan budget ditandai agar
    // extractor merekamnya sebagai SATU snapshot raster terukur (kanal `shot`),
    // bukan ratusan node parsial. Kriteria lengkap: kontrak beku
    // docs/STAGE97_DENSE_SHOWCASE_RASTER.md §2.1. Tanpa pemangkasan (keep null)
    // tidak ada eviction → tidak ada yang ditandai.
    if (keep) {
      const vw = options.viewport.width;
      const vh = options.viewport.height;
      const ROOTISH_TAGS = new Set(['html', 'body', 'main', 'header', 'nav', 'footer']);
      const isPaintedBg = (bg: string | undefined): boolean => {
        if (!bg) return false;
        const t = bg.trim();
        if (!t || t === 'transparent' || /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/i.test(t)) return false;
        return /rgb|#|okl(?:ab|ch)|color\(/i.test(t);
      };
      // Hitung per-leluhur jumlah leaf yang lolos/ter-evict lewat rantai
      // parentElement (O(kandidat × kedalaman), bukan O(n²) contains()).
      // Dua sinyal: (a) leaf teks kandidat (kontrak asli), (b) SEMUA leaf kandidat
      // (Amendment A — bukti linear.app: mockup 0.75 kehilangan mayoritas leaf
      // DOM mentahnya di gerbang kandidat/budget, candText hanya 1/172).
      const optIndexOf = new Map<Element, number>();
      for (let i = 0; i < optional.length; i += 1) optIndexOf.set(optional[i]!.el, i);
      const candSet = new Set(optIndexOf.keys());
      const candChildCount = new Map<Element, number>();
      for (const cand of optional) {
        let cur = cand.el.parentElement;
        while (cur) {
          if (candSet.has(cur)) {
            candChildCount.set(cur, (candChildCount.get(cur) ?? 0) + 1);
            break;
          }
          cur = cur.parentElement;
        }
      }
      const textStats = new Map<Element, { kept: number; evicted: number }>();
      const leafStats = new Map<Element, { kept: number; evicted: number }>();
      for (let i = 0; i < optional.length; i += 1) {
        const cand = optional[i]!;
        const keptLeaf = keep.has(i);
        const isCandLeaf = (candChildCount.get(cand.el) ?? 0) === 0;
        const isText = (cand.data.text ?? '').trim().length > 0;
        let cur = cand.el.parentElement;
        while (cur) {
          if (isText) {
            const s = textStats.get(cur) ?? { kept: 0, evicted: 0 };
            if (keptLeaf) s.kept += 1; else s.evicted += 1;
            textStats.set(cur, s);
          }
          if (isCandLeaf) {
            const s = leafStats.get(cur) ?? { kept: 0, evicted: 0 };
            if (keptLeaf) s.kept += 1; else s.evicted += 1;
            leafStats.set(cur, s);
          }
          cur = cur.parentElement;
        }
      }
      const qualifying: Array<{ cand: Candidate; lost: number }> = [];
      for (let i = 0; i < optional.length; i += 1) {
        const cand = optional[i]!;
        const tag = cand.el.tagName.toLowerCase();
        if (ROOTISH_TAGS.has(tag)) continue;
        const r = cand.data.rect;
        // Bounded showcase surface: cukup besar, tidak menutupi/ meluber banyak
        // dari viewport. STAGE97: di luar viewport awal (rect.y >= vh) agar tidak
        // mengganggu audit layout:* initial-viewport. STAGE105: initial-viewport
        // (y < vh) diperbolehkan HANYA untuk kontainer hero-scale — anak tetap
        // menjadi node (kotak tidak berubah → layout:* aman), paint-nya diganti raster.
        if (r.width < 200 || r.height < 120) continue;
        if (r.width > vw * 1.15 || r.height > vh * 1.2) continue;
        const heroScale = r.width >= vw * 0.6 && r.height >= vh * 0.5;
        if (r.y < vh && !heroScale) continue;
        const st = cand.data.styles;
        const bounded = /\b(hidden|clip)\b/.test(st.overflow ?? '');
        const framed =
          [st.borderTopWidth, st.borderRightWidth, st.borderBottomWidth, st.borderLeftWidth]
            .some((w) => parseFloat(w ?? '0') > 0) ||
          Boolean(st.boxShadow) ||
          isPaintedBg(st.bg);
        if (!bounded && !framed) continue;
        // Bebas node kontrak/media aktif: tidak mengandung data-node / <video> /
        // <canvas> (keduanya sudah punya kanal multi-phase sendiri).
        // Amendment B: pengecualian `preserved` DICABUT — bukti linear.app 0.75:
        // seluruh frame mockup (elem_420/421/480/485) gagal kutip ini karena SATU
        // elemen preserved di dalamnya, padahal node preserved tetap selalu lolos
        // (`required`) dan akan tertutup raster; di hilir subtree-nya di-suppress
        // dengan opacity 0 (node tetap ada untuk kontrak evaluator).
        if (cand.el.querySelector('[data-node], video, canvas')) continue;
        // (a) Kontrak asli: mayoritas leaf TEKS kandidat ter-evict.
        const t = textStats.get(cand.el);
        const textTotal = t ? t.kept + t.evicted : 0;
        const textRatio = textTotal > 0 && t ? t.evicted / textTotal : 0;
        const textEvicted = t?.evicted ?? 0;
        const textQualifies = (textTotal >= 25 && textRatio > 0.5) || (textEvicted >= 15 && textRatio > 0.5);
        // (b) Amendment A: mayoritas leaf DOM mentah di dalam kontainer tidak
        // terwakili di trace (tak lolos gerbang kandidat ATAU ter-evict budget)
        // — sinyal yang benar-benar menangkap mockup padat linear.app 0.75.
        const rawLeaves = Array.from(cand.el.querySelectorAll('*')).filter((d) => d.children.length === 0).length;
        const l = leafStats.get(cand.el);
        const keptCandLeaves = l?.kept ?? 0;
        const rawQualifies = rawLeaves >= 25 && keptCandLeaves <= rawLeaves * 0.5;
        if (!textQualifies && !rawQualifies) continue;
        const lost = Math.max(textEvicted, rawLeaves - keptCandLeaves);
        qualifying.push({ cand, lost });
      }
      // Urut berdasarkan jumlah leaf yang hilang terbesar; dedup terluar
      // (ancestor yang sudah ditandai menang); batas aman 6 per halaman
      // (pola sama dengan batas svgRaster < 6 di extractor).
      qualifying.sort((a, b) => b.lost - a.lost);
      const marked = new Set<Element>();
      for (const { cand } of qualifying) {
        if (marked.size >= 6) break;
        let cur = cand.el.parentElement;
        let ancestorMarked = false;
        while (cur) {
          if (marked.has(cur)) { ancestorMarked = true; break; }
          cur = cur.parentElement;
        }
        if (ancestorMarked) continue;
        cand.data.denseRaster = true;
        marked.add(cand.el);
      }
    }
    if (required.length) selected = [...required, ...selected].sort((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

    // STAGE128A: Tarik `<svg>` pembawa definisi dokumen (`<filter id="…">`,
    // `<clipPath id="…">`, `<mask id="…">`) yang direferensikan lewat `url("#id")`
    // oleh elemen yang lolos (atau leluhur ter-prune-nya), meski `<svg>` tersebut
    // terpotong `overflow:hidden` (`y=1242` di iventions.com), berukuran 0×0,
    // `visibility:hidden`, atau kalah kuota budget.
    {
      const keptEls = new Set<Element>([...explicit.map((c) => c.el), ...selected.map((c) => c.el)]);
      const refIds = new Set<string>();
      const collectFragmentRefs = (raw: string | undefined | null): void => {
        if (!raw || raw === 'none' || !raw.includes('url(')) return;
        const re = /url\(\s*["']?([^"')]*#([^"')]+))["']?\s*\)/gi;
        let match: RegExpExecArray | null;
        while ((match = re.exec(raw)) !== null) {
          const full = (match[1] ?? '').trim();
          const id = match[2];
          if (!id) continue;
          if (full.startsWith('#')) {
            refIds.add(id);
          } else {
            try {
              const resolved = new URL(full, location.href);
              if (resolved.origin === location.origin && resolved.pathname === location.pathname) {
                refIds.add(id);
              }
            } catch {
              /* abaikan */
            }
          }
        }
      };
      const refConsumerEls = new Set<Element>();
      for (const cand of [...explicit, ...selected]) {
        const beforeCount = refIds.size;
        collectFragmentRefs(cand.data.styles.filter);
        collectFragmentRefs(cand.data.styles.backdropFilter);
        collectFragmentRefs(cand.data.styles.clipPath);
        if (cand.data.mask?.image.startsWith('#')) refIds.add(cand.data.mask.image.slice(1));
        try {
          let cur: Element | null = cand.el;
          while (cur && cur !== document.body && cur !== document.documentElement) {
            const ccs = getComputedStyle(cur);
            collectFragmentRefs(ccs.filter);
            collectFragmentRefs(ccs.clipPath);
            collectFragmentRefs(ccs.maskImage);
            collectFragmentRefs((ccs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage);
            cur = cur.parentElement;
            if (cur && keptEls.has(cur)) break;
          }
        } catch {
          /* abaikan */
        }
        if (refIds.size > beforeCount) refConsumerEls.add(cand.el);
      }
      const addedSvgDefs: Candidate[] = [];
      for (const id of refIds) {
        try {
          const defTarget = document.getElementById(id);
          const svgHost = defTarget?.closest('svg');
          if (!svgHost || !document.body.contains(svgHost) || keptEls.has(svgHost)) continue;
          const scs = getComputedStyle(svgHost);
          // STAGE128A: Chromium tetap me-resolve `filter/clip-path/mask: url("#id")`
          // terhadap `<svg style="display:none"><defs>…` (terbukti di piksel live).
          // Tetap tarik masuk sebagai definisi 0×0 (toData membuang primitif grafis
          // non-defs ketika `display:none` agar tak ada bentuk tersembunyi yang bocor).
          keptEls.add(svgHost);
          const sr = scs.display === 'none' ? new DOMRect(0, 0, 0, 0) : svgHost.getBoundingClientRect();
          const sd = domDepthOf(svgHost);
          addedSvgDefs.push({
            el: svgHost,
            depth: sd,
            score: Number.POSITIVE_INFINITY,
            data: toData(svgHost, 'media', '', sr, scs, sd),
          });
        } catch {
          /* abaikan */
        }
      }
      if (addedSvgDefs.length > 0) {
        // Jaga agar penambahan `<svg>` pembawa `<defs>` tidak melampaui kuota
        // `maxElements` (termasuk kasus batas persis `optional.length === heuristicBudget`
        // di mana `keep === null`) dengan melepas simpul opsional berprioritas terendah.
        const overflow = Math.max(0, explicit.length + selected.length + addedSvgDefs.length - options.maxElements);
        const evictOrder =
          replaceableOrder.length > 0
            ? replaceableOrder
            : [...optional].sort((a, b) => a.score - b.score).map((c) => c.el);
        if (overflow > 0 && evictOrder.length > 0) {
          const toEvict = new Set<Element>();
          for (const el of evictOrder) {
            if (toEvict.size >= overflow) break;
            if (el === document.body || clippingAncestorEls.has(el) || refConsumerEls.has(el) || lockedEls.has(el)) continue;
            toEvict.add(el);
          }
          if (toEvict.size > 0) {
            selected = selected.filter((c) => !toEvict.has(c.el));
          }
        }
        selected = [...selected, ...addedSvgDefs].sort((a, b) =>
          a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        );
      }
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

    // STAGE88 (Kontrak A Invarian I3): deteksi containing-block efektif (`cb`)
    // dan scrollport terdekat (`sc`) sesuai spesifikasi CSS untuk simpul non-static.
    const createsFixedContainingBlock = (acs: CSSStyleDeclaration): boolean => {
      if (acs.transform && acs.transform !== 'none') return true;
      if (acs.perspective && acs.perspective !== 'none') return true;
      if (acs.filter && acs.filter !== 'none') return true;
      const bflt =
        (acs as CSSStyleDeclaration & { backdropFilter?: string; webkitBackdropFilter?: string }).backdropFilter ||
        (acs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
        'none';
      if (bflt && bflt !== 'none') return true;
      if (/\b(transform|perspective|filter|backdrop-filter)\b/i.test(acs.willChange ?? '')) return true;
      if (/\b(paint|layout|strict|content)\b/i.test(acs.contain ?? '')) return true;
      const ind = acs as CSSStyleDeclaration & { translate?: string; rotate?: string; scale?: string };
      if ((ind.translate && ind.translate !== 'none') || (ind.rotate && ind.rotate !== 'none') || (ind.scale && ind.scale !== 'none')) {
        return true;
      }
      return false;
    };

    const isScrollportElement = (node: Element, acs: CSSStyleDeclaration): boolean => {
      const ov = `${acs.overflowX} ${acs.overflowY}`;
      if (!/\b(auto|scroll|overlay)\b/i.test(ov)) return false;
      return node.scrollHeight > node.clientHeight + 2 || node.scrollWidth > node.clientWidth + 2;
    };

    const resolveContainingBlockAndScrollport = (
      el: Element,
      pos: string | undefined,
    ): { cb?: string; sc?: string } => {
      if (!pos || pos === 'static') return {};
      let cb: string | undefined;
      let sc: string | undefined;
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        if (cur === document.body) {
          // body hanya menjadi containing block fixed bila membawa transform/filter/contain
          if (!cb && pos === 'fixed') {
            try {
              const bcs = getComputedStyle(cur);
              if (createsFixedContainingBlock(bcs)) cb = idByElement.get(cur) ?? 'pruned:body';
            } catch { /* ignore */ }
          }
          break;
        }
        try {
          const acs = getComputedStyle(cur);
          if (!cb) {
            const isFixedCb = createsFixedContainingBlock(acs);
            if (pos === 'fixed' && isFixedCb) {
              cb = idByElement.get(cur) ?? `pruned:${cur.tagName.toLowerCase()}`;
            } else if (pos === 'absolute' && (acs.position !== 'static' || isFixedCb)) {
              cb = idByElement.get(cur) ?? `pruned:${cur.tagName.toLowerCase()}`;
            }
          }
          if (!sc && isScrollportElement(cur, acs)) {
            sc = idByElement.get(cur) ?? `pruned:${cur.tagName.toLowerCase()}`;
          }
        } catch { /* ignore */ }
        if (cb && sc) break;
        cur = cur.parentElement;
      }
      return { ...(cb ? { cb } : {}), ...(sc ? { sc } : {}) };
    };

    return merged.map((candidate, index) => {
      let ancestor = candidate.el.parentElement;
      let inheritedZIndex = candidate.data.styles.zIndex;
      let inheritedPosition = candidate.data.styles.position;
      let inheritedMixBlendMode = candidate.data.styles.mixBlendMode;
      let inheritedFilter = candidate.data.styles.filter;
      let inheritedBackdropFilter = candidate.data.styles.backdropFilter;
      let inheritedClipPath = candidate.data.styles.clipPath;
      let inheritedMask = candidate.data.mask;
      const prunedAncestors: Element[] = [];
      const candRect = candidate.data.rect;
      const isSameBox = (ar: DOMRect): boolean =>
        Math.abs(ar.left - candRect.x) <= 8 &&
        Math.abs(ar.top - candRect.y) <= 8 &&
        Math.abs(ar.width - candRect.width) <= 8 &&
        Math.abs(ar.height - candRect.height) <= 8;
      while (ancestor && !idByElement.has(ancestor)) {
        if (ancestor instanceof Element && ancestor !== document.body && ancestor !== document.documentElement) {
          prunedAncestors.push(ancestor);
        }
        if (ancestor instanceof Element) {
          try {
            const acs = getComputedStyle(ancestor);
            if ((!inheritedZIndex || inheritedZIndex === 'auto') && acs.zIndex && acs.zIndex !== 'auto' && acs.position !== 'static') {
              inheritedZIndex = acs.zIndex;
              if (!inheritedPosition || inheritedPosition === 'static') {
                inheritedPosition = 'relative';
              }
            }
            if (ancestor !== document.body && ancestor !== document.documentElement) {
              if ((!inheritedMixBlendMode || inheritedMixBlendMode === 'normal') && acs.mixBlendMode && acs.mixBlendMode !== 'normal') {
                inheritedMixBlendMode = acs.mixBlendMode;
              }
              if (acs.filter && acs.filter !== 'none') {
                if (!inheritedFilter || inheritedFilter === 'none') {
                  inheritedFilter = acs.filter;
                } else {
                  const candidateFlt = `${inheritedFilter} ${acs.filter}`;
                  if (candidateFlt.length <= 240) {
                    inheritedFilter = candidateFlt;
                  }
                }
              }
              const abflt =
                (acs as CSSStyleDeclaration & { backdropFilter?: string; webkitBackdropFilter?: string }).backdropFilter ||
                (acs as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
                'none';
              if ((!inheritedBackdropFilter || inheritedBackdropFilter === 'none') && abflt && abflt !== 'none') {
                const ar = ancestor.getBoundingClientRect();
                if (isSameBox(ar)) {
                  inheritedBackdropFilter = abflt;
                }
              }
              if ((!inheritedClipPath || inheritedClipPath === 'none') && acs.clipPath && acs.clipPath !== 'none') {
                const ar = ancestor.getBoundingClientRect();
                if (isSameBox(ar)) {
                  inheritedClipPath = acs.clipPath;
                }
              }
              if (!inheritedMask) {
                const amask = readCssMask(acs);
                if (amask && isSameBox(ancestor.getBoundingClientRect())) {
                  inheritedMask = amask;
                }
              }
            }
          } catch {
            /* abaikan */
          }
        }
        ancestor = ancestor.parentElement;
      }
      const parentRef = ancestor ? idByElement.get(ancestor) ?? null : null;
      // STAGE128A: Bila leluhur yang ter-prune membawa transform 2D non-identitas
      // (rotasi/skala/skew, mis. pembungkus chevron 40° dan <figure> -3° di hero),
      // lipat bagian linear 2×2-nya ke dalam `paint` daun/media dan hitung ulang
      // `offset` sudut AABB sehingga geometri lokal + ukuran CSS tetap presisi.
      // Lewati leluhur yang dipertahankan bila ia sendiri ber-linear identitas
      // (mis. `elem_28` ber-translate + `filter: url("#goo")` tanpa rotasi), dan
      // berhenti bila bertemu leluhur dipertahankan yang memang ber-rotasi.
      let effectivePaint = candidate.data.paint;
      if (effectivePaint) {
        const linearPrunedAncestors: Element[] = [];
        let walkAnc: Element | null = candidate.el.parentElement;
        const isIsotropicLinear2D = (m: DOMMatrix): boolean =>
          Math.abs(m.a - m.d) <= 0.01 && Math.abs(m.b + m.c) <= 0.01;
        while (walkAnc && walkAnc !== document.body && walkAnc !== document.documentElement) {
          if (idByElement.has(walkAnc)) {
            try {
              const kcs = getComputedStyle(walkAnc);
              const klm = parseLinear2D(kcs);
              // Hanya hentikan penelusuran bila leluhur ter-retensi membawa transform 3D
              // atau transform non-isotropik (skala non-seragam / skew) yang tidak komutatif
              // dengan rotasi/skala seragam di atasnya.
              if (!klm || (isNonIdentityLinear2D(klm) && !isIsotropicLinear2D(klm))) break;
            } catch {
              break;
            }
          } else {
            linearPrunedAncestors.push(walkAnc);
          }
          walkAnc = walkAnc.parentElement;
        }
        let ancLinear = new DOMMatrix();
        let valid2D = true;
        let hasAncLinear = false;
        for (let i = linearPrunedAncestors.length - 1; i >= 0; i -= 1) {
          try {
            const acs = getComputedStyle(linearPrunedAncestors[i]!);
            const hasAnyTf =
              (acs.transform && acs.transform !== 'none') ||
              (acs.rotate && acs.rotate !== 'none') ||
              (acs.scale && acs.scale !== 'none');
            if (!hasAnyTf) continue;
            const lm = parseLinear2D(acs);
            if (!lm) {
              valid2D = false;
              break;
            }
            if (isNonIdentityLinear2D(lm)) {
              ancLinear = ancLinear.multiply(lm);
              hasAncLinear = true;
            }
          } catch {
            valid2D = false;
            break;
          }
        }
        const det = ancLinear.a * ancLinear.d - ancLinear.b * ancLinear.c;
        if (valid2D && hasAncLinear && isNonIdentityLinear2D(ancLinear) && Math.abs(det) > 1e-4) {
          try {
            const ownM = new DOMMatrix(effectivePaint.transform);
            if (ownM.is2D) {
              const composed = ancLinear.multiply(ownM);
              const [width, height] = effectivePaint.size;
              const px = (s: string) => Number.parseFloat(s) || 0;
              const [ox = width / 2, oy = height / 2] = effectivePaint.origin.split(/\s+/).map(px);
              const points = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => {
                const p = composed.transformPoint({ x: x! - ox, y: y! - oy });
                return [p.x + ox, p.y + oy];
              });
              const round4 = (n: number) => Math.round(n * 10000) / 10000;
              effectivePaint = {
                size: effectivePaint.size,
                offset: [
                  round4(Math.min(...points.map((p) => p[0]!))),
                  round4(Math.min(...points.map((p) => p[1]!))),
                ],
                transform: composed.toString(),
                origin: effectivePaint.origin,
              };
            }
          } catch {
            /* pertahankan paint asal */
          }
        }
      }
      const el = candidate.el;
      const { cb, sc } = resolveContainingBlockAndScrollport(el, candidate.data.styles.position);
      const scrollOffset = (() => {
        try {
          const ecs = getComputedStyle(el);
          if (!isScrollportElement(el, ecs)) return undefined;
          const sl = Math.round(el.scrollLeft);
          const st = Math.round(el.scrollTop);
          return sl > 0 || st > 0 ? ([sl, st] as [number, number]) : undefined;
        } catch {
          return undefined;
        }
      })();
      const inline: NonNullable<BrowserPrunedElement['inline']> = [];
      if (directText(el) && elementChildren(el).length && elementChildren(el).every(k => PHRASING_TAGS.has(k.tagName.toLowerCase()))) {
        let complete = true;
        for (const child of Array.from(el.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) inline.push({ text: child.textContent ?? '' });
          else if (child instanceof Element && child.tagName === 'BR') inline.push({ br: true });
          else if (child instanceof Element) {
            const childId = idByElement.get(child);
            if (childId) inline.push({ childId }); else complete = false;
          }
        }
        if (!complete) inline.length = 0;
      }
      // STAGE95: if a kept container (e.g. <li>) has no direct text node of its
      // own and none of its descendants survived pruning, yet it carries the text
      // of a pruned inner child (e.g. <li><a style="font-size:26px">...</a></li>),
      // inherit computed typography from that visible text-owning descendant so the
      // rendered font size matches the live page instead of the unstyled wrapper.
      let effectiveStyles =
        inheritedZIndex !== candidate.data.styles.zIndex ||
        inheritedPosition !== candidate.data.styles.position ||
        inheritedMixBlendMode !== candidate.data.styles.mixBlendMode ||
        inheritedFilter !== candidate.data.styles.filter ||
        inheritedBackdropFilter !== candidate.data.styles.backdropFilter ||
        inheritedClipPath !== candidate.data.styles.clipPath
          ? {
              ...candidate.data.styles,
              zIndex: inheritedZIndex,
              position: inheritedPosition,
              mixBlendMode: inheritedMixBlendMode,
              filter: inheritedFilter,
              backdropFilter: inheritedBackdropFilter,
              ...(inheritedClipPath && inheritedClipPath !== 'none' ? { clipPath: inheritedClipPath } : {}),
            }
          : candidate.data.styles;
      if (candidate.data.text && !directText(el)) {
        let hasKeptTextDescendant = false;
        const descendants = Array.from(el.querySelectorAll('*'));
        for (const desc of descendants) {
          const descIdx = idByElement.get(desc);
          if (descIdx !== undefined) {
            const keptDesc = merged.find((k) => k.el === desc);
            if (keptDesc && keptDesc.data.text && keptDesc.data.text.trim().length > 0) {
              hasKeptTextDescendant = true;
              break;
            }
          }
        }
        if (!hasKeptTextDescendant) {
          const hostText = candidate.data.text.trim();
          const minLen = Math.max(2, Math.floor(hostText.length * 0.8));
          let ownerDesc: Element | null = null;
          for (const desc of descendants) {
            const dt = textOf(desc).trim();
            if (dt.length >= minLen && (dt === hostText || hostText.includes(dt))) {
              ownerDesc = desc;
              if (directText(desc)) break;
            }
          }
          if (ownerDesc) {
            try {
              const dcs = getComputedStyle(ownerDesc);
              const descFs = Number.parseFloat(dcs.fontSize);
              const hostFs = Number.parseFloat(effectiveStyles.fontSize);
              if (Number.isFinite(descFs) && Number.isFinite(hostFs) && Math.abs(descFs - hostFs) >= 1) {
                const ds = computeStyles(dcs);
                effectiveStyles = {
                  ...effectiveStyles,
                  fontSize: ds.fontSize,
                  fontWeight: ds.fontWeight,
                  lineHeight: ds.lineHeight,
                  letterSpacing: ds.letterSpacing,
                  fontFamily: ds.fontFamily,
                  color: ds.color,
                };
              }
            } catch { /* skip */ }
          }
        }
      }
      return {
        ...candidate.data,
        ...(effectivePaint ? { paint: effectivePaint } : {}),
        ...(inheritedMask ? { mask: inheritedMask } : {}),
        styles: effectiveStyles,
        id: ids[index] ?? `elem_${index}`,
        parentRef,
        ...(cb ? { cb } : {}),
        ...(sc ? { sc } : {}),
        ...(scrollOffset ? { scrollOffset } : {}),
        ...(inline.length ? { inline } : {}),
      };
    });
  };

  const bridge = (window.__PROBE__ ??= {} as ProbeBridge);
  bridge.elements = bridge.elements ?? [];
  bridge.elementIds = bridge.elementIds ?? [];
  bridge.pruneAudit = bridge.pruneAudit ?? null;
  bridge.prune = run;
}
