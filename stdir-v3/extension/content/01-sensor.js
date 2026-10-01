// Fase 4 — sensor DOM v3 (docs/04 §2).
// Menutup 4 titik buta COLLINS: text-align, clip-path, overflow-x/scrollLeft,
// matrix3d mentah — plus media shadow-DOM (F7) dan cuplikan teks editorial (F8).
(() => {
  console.log('[stdir-sensor] init', location.href.slice(0, 60));
  if (window.__STDIR_SENSOR__) return;

  // Jembatan jam virtual: 00-timefreeze.js hidup di MAIN world (tak terlihat
  // dari isolated world), jadi di sini dipasang proksi yang meneruskan
  // freeze/pump/unfreeze lewat postMessage dan mencerminkan vNow lokal.
  if (!window.__STDIR_TIME__) {
    let frozen = false;
    let vNow = 0;
    let vEpoch = 0;
    const ctl = (cmd, extra = {}) =>
      window.postMessage({ __stdir: 'ctl', cmd, ...extra }, window.location.origin);
    window.__STDIR_TIME__ = {
      get frozen() { return frozen; },
      now: () => (frozen ? vNow : performance.now()),
      epoch: () => (frozen ? vEpoch : Date.now()),
      freeze() {
        if (frozen) return;
        vNow = performance.now();
        vEpoch = Date.now();
        frozen = true;
        ctl('freeze');
      },
      pump(ms = 0) {
        if (!frozen) return -1;
        vNow += ms;
        vEpoch += ms;
        ctl('pump', { ms });
        return 0;
      },
      unfreeze() { frozen = false; ctl('unfreeze'); },
    };
  }

  const STYLE_KEYS = [
    'textAlign', 'clipPath', 'transform', 'transition',
    'opacity', 'position', 'zIndex', 'color', 'backgroundColor',
    'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'textTransform',
    'lineHeight', 'borderRadius', 'boxShadow', 'objectFit',
  ];
  const NOISE = new Set([
    '', 'none', 'normal', 'auto', '0px', 'static', 'rgba(0, 0, 0, 0)', '1',
    'medium', '0s ease 0s', 'none 0s ease 0s normal none 1',
    'start',  // default LTR: bukan sinyal (F1 hanya butuh center/right/justify)
    'all',    // transition tanpa durasi: tak ada timing tersimpan
    'fill',   // object-fit default: bukan sinyal
  ]);
  const MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'SVG', 'PICTURE']);
  const MEDIA_CUSTOM = /player|viewer|model|video|carousel|slider/i;
  const R = (v) => Math.round(v * 100) / 100;

  function shadowHasMedia(root) {
    if (!root) return false;
    for (const el of root.querySelectorAll('*')) {
      if (MEDIA_TAGS.has(el.tagName)) return true;
    }
    return false;
  }

  // Atomic Compound Media Boundary (F7): pemutar media ber-shadow video adalah
  // SATU entitas visual. Anak-anak internal (media-theme/controller/track/
  // poster-image/fallback <img>) tidak pernah masuk pohon node umum — kalau
  // ikut terekam, builder merendernya bertumpuk (poster 90px di atas <video>).
  function atomicMediaHost(el) {
    if (el.tagName === 'VIDEO') return true;
    if (!el.tagName.includes('-') || !el.shadowRoot) return false;
    return Boolean(el.shadowRoot.querySelector('video'));
  }

  // Metadata tunggal pemutar: stream aktif + poster, menggantikan seluruh
  // sub-pohon yang di-prune.
  function mediaMeta(el) {
    const shadow = el.shadowRoot;
    const video = el.tagName === 'VIDEO' ? el : (shadow ? shadow.querySelector('video') : null);
    let src = '';
    if (video) {
      src = video.currentSrc || video.getAttribute('src') || video.getAttribute('data-src') || '';
    }
    if (!src) {
      src = el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src') || '';
    }
    if (src.startsWith('data:')) src = '';
    let poster = el.getAttribute('poster') || el.getAttribute('data-poster') || '';
    if (!poster && shadow) {
      // <media-poster-image> adalah pembungkus; ambil <img> di dalamnya
      // (document-order membuat pembungkus selalu menang pada querySelector).
      const holder = shadow.querySelector('media-poster-image');
      const image = shadow.querySelector('media-poster-image img, img') ?? holder;
      const candidate = image ?? holder;
      poster = candidate?.currentSrc || candidate?.getAttribute('src')
        || holder?.getAttribute('poster') || holder?.getAttribute('data-poster') || '';
    }
    if (poster.startsWith('data:')) poster = '';
    const objectFit = video ? getComputedStyle(video).objectFit : getComputedStyle(el).objectFit;
    // Tahap 7.4: readiness per-media (bukan agregat global) — video dari
    // readyState/networkState, gambar dari complete.
    const readyState = video ? video.readyState : undefined;
    const networkState = video ? video.networkState : undefined;
    const image = shadow ? shadow.querySelector('media-poster-image img, img') : null;
    const complete = image ? image.complete : undefined;
    return { src, poster, hasVideo: Boolean(video), objectFit, readyState, networkState, complete };
  }

  function compactEl(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;

    const o = {
      t: el.tagName.toLowerCase(),
      r: [R(r.left), R(r.top + window.scrollY), R(r.width), R(r.height)],
      s: {},
    };
    if (el.id) o.i = el.id.slice(0, 120);
    const cls = (el.getAttribute('class') || '').trim();
    if (cls) o.c = cls.slice(0, 160);

    for (const k of STYLE_KEYS) {
      const v = cs[k];
      if (v && !NOISE.has(v) && cs[k] !== cs.getPropertyValue('')) o.s[k] = v;
    }
    if (o.s.transform === 'matrix(1, 0, 0, 1, 0, 0)') delete o.s.transform;

    // F6: kontainer horizontal eksplisit
    if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') &&
        el.scrollWidth > el.clientWidth + 1) {
      o.hscroll = { sw: el.scrollWidth, cw: el.clientWidth, sl: el.scrollLeft };
    } else if (el === document.scrollingElement) {
      o.doc = { sh: el.scrollHeight, ch: el.clientHeight };
    }

    // Celah visual terakhir: URL sumber media, agar aset asli bisa dipetakan
    // (probe menangkap berkasnya; bridge mengganti placeholder dengan file lokal).
    const atomic = atomicMediaHost(el);
    if (atomic) {
      const meta = mediaMeta(el);
      if (meta.src) o.src = meta.src.slice(0, 300);
      if (meta.poster) o.poster = meta.poster.slice(0, 300);
      // object-fit kanonik datang dari <video> aktif di shadow, bukan host
      // (host custom element selalu 'fill').
      if (meta.objectFit && meta.objectFit !== 'fill') o.s.objectFit = meta.objectFit;
      else delete o.s.objectFit;
      o.media = true;
      o.mediaType = 'video';
      o.atomic = 1;
      if (meta.readyState !== undefined) o.vr = meta.readyState;
      if (meta.networkState !== undefined) o.vn = meta.networkState;
      if (el.shadowRoot) o.shadow = true;
    } else {
      let src = el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src') || '';
      if (src.startsWith('data:')) src = ''; // placeholder inline: bukan aset asli
      if (src && (MEDIA_TAGS.has(el.tagName) || el.tagName.includes('-'))) {
        o.src = src.slice(0, 300);
        if (el.tagName === 'VIDEO' || el.tagName === 'MUX-VIDEO') {
          o.mediaType = 'video';
        } else {
          o.mediaType = 'image';
        }
      }
      // Readiness per-media untuk video/gambar non-atomik.
      if (el.tagName === 'VIDEO') {
        o.vr = el.readyState;
        o.vn = el.networkState;
      } else if (el.tagName === 'IMG') {
        o.ic = el.complete ? 1 : 0;
      }
      // F7: media native ATAU custom-element ber-shadow-DOM media
      if (MEDIA_TAGS.has(el.tagName)) o.media = true;
      else if (el.tagName.includes('-') && el.shadowRoot &&
               shadowHasMedia(el.shadowRoot)) {
        o.media = true;
        o.shadow = true;
      } else if (MEDIA_CUSTOM.test(el.tagName) && el.shadowRoot) {
        o.shadow = true;
      }
    }

    // F2/F3: aset vektor inline (wordmark, laurel awards, ikon) —
    // tanpa ini node svg dirender sebagai placeholder abu-abu karena
    // src-nya kosong. Markup dibatasi 4KB.
    if (el.tagName === 'svg') {
      const markup = el.outerHTML;
      if (markup && markup.length <= 4096) o.svg = markup;
    }

    // F8: cuplikan teks editorial langsung milik node ini
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (hasText) o.x = el.textContent.trim().slice(0, 120);

    return o;
  }

  // DFS ber-path — identitas antar-frame untuk bridge v2 (docs/07 §3.2).
  // `q` = indeks anak berjenjang ("0.3.2"); root bayangan ditandai 's'
  // ("0s.1" = anak ke-1 di shadow root milik elemen "0"). `d` = kedalaman.
  // `chain` = tumpukan leluhur [{el, q}] (kontrak pengukuran A).
  function* walk(root, prefix = '', stack = []) {
    let i = 0;
    for (const el of root.children) {
      const q = prefix ? `${prefix}.${i}` : `${i}`;
      const chain = stack.concat([{ el, q }]);
      yield [el, q, chain];
      // Batas atomik: pemutar media tidak ditembus (shadow root maupun
      // light-DOM fallback) — mencegah puluhan node internal bertumpuk.
      if (!atomicMediaHost(el)) {
        if (el.shadowRoot) yield* walk(el.shadowRoot, `${q}s`, chain);
        yield* walk(el, q, chain);           // turun ke anak elemen biasa
      }
      i++;
    }
  }

  // Kontrak pengukuran A (docs/MEASUREMENT_CONTRACT.md): untuk simpul
  // ber-position non-static, rekam identitas leluhur yang menentukan
  // geometrinya — cb = containing block efektif (fixed: leluhur ber-transform;
  // absolute/relative: leluhur ber-position atau ber-transform; null = viewport
  // /ICB), sc = scrollport terdekat (konteks sticky & absolute-dalam-scroller;
  // null = scrollport dokumen). Hanya untuk simpul non-static agar payload kecil.
  const TRANSFORMISH = (cs) =>
    (cs.transform && cs.transform !== 'none') ||
    (cs.perspective && cs.perspective !== 'none') ||
    (cs.filter && cs.filter !== 'none') ||
    (cs.backdropFilter && cs.backdropFilter !== 'none') ||
    /transform|perspective|filter/.test(cs.willChange || '') ||
    /paint|layout/.test(cs.contain || '');

  function anchorContext(el, chain, out) {
    const own = getComputedStyle(el).position || 'static';
    if (own === 'static') return;
    let cb = null;
    let sc = null;
    // PERBAIKAN STAGE74: mulai dari chain.length - 2 (LELUHUR TERDEKAT),
    // BUKAN chain.length - 1 (elemen diri sendiri). Bug lama: cb/sc menunjuk
    // diri sendiri pada 492/492 elemen non-static kohor S1-S7.
    for (let i = chain.length - 2; i >= 0; i--) {
      const cs = getComputedStyle(chain[i].el);
      if (sc === null && /(auto|scroll|hidden)/.test(`${cs.overflowY} ${cs.overflowX}`)) sc = chain[i].q;
      if (cb === null && (TRANSFORMISH(cs) ||
          (own !== 'fixed' && cs.position && cs.position !== 'static'))) cb = chain[i].q;
    }
    if (cb) out.cb = cb;
    if (sc) out.sc = sc;
  }

  function snapshot(cap = 2500) {
    const nodes = [];
    let total = 0;
    for (const [el, q, chain] of walk(document)) {
      total++;
      if (nodes.length >= cap) return { nodes, truncated: true, total };
      const c = compactEl(el);
      if (c) {
        c.q = q;                                  // path stabil antar-frame
        c.d = q.split('.').length;                // kedalaman (1 = root)
        anchorContext(el, chain, c);
        nodes.push(c);
      }
    }
    return { nodes, truncated: false, total };
  }

  function hScrollers() {
    const out = [];
    for (const [el] of walk(document)) {
      const cs = getComputedStyle(el);
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') &&
          el.scrollWidth > el.clientWidth + 1) {
        out.push(el);
      }
    }
    return out;
  }

  // P0: predikat media bersama — cermin browserMediaState() di
  // src/probe/protocol.ts (arm kandidat). Ubah keduanya bersamaan.
  function mediaState() {
    const videos = [];
    const visit = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.tagName === 'VIDEO') videos.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(document);
    const withSource = videos.filter((v) => Boolean(v.currentSrc || v.getAttribute('src') || v.querySelector('source')));
    const videosReady = withSource.filter((v) => v.readyState >= 2).length;
    const images = Array.from(document.images).filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    });
    const imagesComplete = images.filter((img) => img.complete).length;
    return {
      videos: withSource.length, videosReady, images: images.length, imagesComplete,
      settled: videosReady === withSource.length && imagesComplete === images.length,
    };
  }

  // P0: kondisi pengukuran teramati (bukan konfigurasi) — dibandingkan
  // field-per-field dengan arm kandidat oleh src/eval/protocol.ts.
  function environment() {
    return {
      viewport: [window.innerWidth, window.innerHeight],
      layoutWidth: document.documentElement.clientWidth,
      deviceScaleFactor: window.devicePixelRatio,
      userAgent: navigator.userAgent,
      locale: navigator.language,
      colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
    };
  }

  function viewport() {
    return {
      screenX: window.screenX,
      // offset Chrome UI (outer − inner) diukur, tak diaspumsikan (docs/01 §2)
      screenY: window.screenY + (window.outerHeight - window.innerHeight),
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      scrollY: window.scrollY,
    };
  }

  window.__STDIR_SENSOR__ = { snapshot, hScrollers, viewport, mediaState, environment };
})();
