// Fase 3b — driver ekstraksi: scrolling presisi matematis 25px (docs/03).
// PyAutoGUI TIDAK boleh menggulir; semua gulir = window.scrollTo instant.
// Urutan per frame (docs/04 §1): scrollTo → settle → pump(jam virtual) → snapshot.
(() => {
  const T = window.__STDIR_TIME__;
  const S = window.__STDIR_SENSOR__;
  if (!T || !S) {
    console.error('[stdir] timefreeze/sensor belum terpasang — cek manifest');
    return;
  }

  const CHUNK = 400; // <1MB limit NM per pesan (docs/05 §4)
  const send = (m) => chrome.runtime.sendMessage(m).catch(() => {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Kunci tab kerja sejak awal: conductor mengirim BEGIN_EXTRACTION sebelum
  // SCAN pertama (docs/03 §2), jadi SW harus tahu tab ini lebih dulu.
  send({ type: 'REGISTER', url: location.href });

  function emitFrame(fid, type, pos, nodes, truncated, total) {
    const parts = Math.max(1, Math.ceil(nodes.length / CHUNK));
    const head = { type, fid, pos, tv: T.now(), parts, viewport: S.viewport(),
                   truncated, total };
    if (parts === 1) {  // muat semua node di head (docs/05 §4)
      send({ ...head, nodes });
      return;
    }
    send({ ...head, nodes: [] });
    for (let i = 0; i < parts; i++) {
      send({ type: `${type}_PART`, fid, seq: i, nodes: nodes.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
  }

  async function scrubV(cfg) {
    const docEl = document.scrollingElement || document.documentElement;
    const docH = docEl.scrollHeight;
    const step = cfg.step || 25;
    let fid = 0;
    for (let y = 0; y <= docH; y += step) {
      window.scrollTo({ top: y, behavior: 'instant' }); // dilarang 'smooth'
      await sleep(cfg.settleMs ?? 60);                  // listener scroll bekerja
      T.pump(cfg.pumpMs ?? 16);                         // 1 tick deterministik (cermin → MAIN)
      await sleep(10);                                  // layout & style settle
      const snap = S.snapshot(cfg.nodeCap || 2500);
      emitFrame(fid, 'FRAME', { y }, snap.nodes, snap.truncated, snap.total);
      fid++;
      if (cfg.maxFrames && fid >= cfg.maxFrames) break;
    }
    return fid;
  }

  async function scrubH(cfg, base = 0) {
    const scrollers = S.hScrollers();
    let fid = base;  // lanjutkan penomoran: fid unik lintas FRAME/HFRAME
    for (let i = 0; i < scrollers.length; i++) {
      const sc = scrollers[i];
      // Neutralkan scroll-behavior:smooth selama sweep. Di bawah time-freeze,
      // animasi smooth menggantung renderer -> tab mati pada HFRAME#2
      // (terdiagnosis: scroller situs ber-behavior 'smooth', snap 'none';
      // di luar freeze scrollLeft=25 settle normal).
      const prevBehavior = sc.style.scrollBehavior;
      sc.style.scrollBehavior = 'auto';
      sc.scrollLeft = 0;
      for (let x = 0; x <= sc.scrollWidth; x += (cfg.step || 25)) {
        sc.scrollLeft = x;
        // P3: catat scrollLeft AKTUAL (ter-clamp), bukan yang diminta — di
        // atas rentang maks, frame lanjutan hanya merekam gerak berbasis waktu.
        const actual = sc.scrollLeft;
        await sleep(cfg.settleMs ?? 60);
        T.pump(cfg.pumpMs ?? 16);
        await sleep(10);
        const snap = S.snapshot(cfg.nodeCap || 2500);
        emitFrame(fid, 'HFRAME', { index: i, scrollLeft: actual, requested: x }, snap.nodes, snap.truncated, snap.total);
        fid++;
        if (actual < x - 0.5) break;  // rentang habis (satu frame ter-clamp dicatat)
      }
      sc.scrollLeft = 0;
      sc.style.scrollBehavior = prevBehavior;
    }
    return fid;
  }

  // P0: protokol font/media yang sama dengan arm kandidat
  // (src/probe/protocol.ts: waitForMeasurementProtocol), sebelum jam dibekukan.
  async function measurementProtocol(cfg) {
    await Promise.race([document.fonts.ready, sleep(cfg.fontTimeoutMs ?? 10000)]);
    const deadline = Date.now() + (cfg.mediaTimeoutMs ?? 8000);
    let media = S.mediaState();
    while (!media.settled && Date.now() < deadline) {
      await sleep(250);
      media = S.mediaState();
    }
    const loaded = [...document.fonts].filter((face) => face.status === 'loaded');
    return {
      fonts: {
        waited: true,
        status: document.fonts.status,
        loaded: loaded.length,
        families: [...new Set(loaded.map((face) => face.family.replace(/["']/g, '').trim()))].sort(),
      },
      media: {
        waited: true, timedOut: !media.settled, videos: media.videos, videosReady: media.videosReady,
        images: media.images, imagesComplete: media.imagesComplete,
      },
    };
  }

  async function run(cfg) {
    const protocol = await measurementProtocol(cfg);
    T.freeze(); // bekukan jam sebelum sampel pertama (docs/04 §1)
    const hs = S.hScrollers();
    const docEl = document.scrollingElement || document.documentElement;
    send({
      type: 'SCAN',
      url: location.href,
      docHeight: docEl.scrollHeight,
      docWidth: docEl.scrollWidth,
      hScrollers: hs.length,
      viewport: S.viewport(),
      env: { ...S.environment(), ...protocol },
      step: cfg.step || 25,
    });
    const nV = await scrubV(cfg);
    const frames = nV + (await scrubH(cfg, nV));
    T.unfreeze();
    send({ type: 'DONE', url: location.href, frames });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'BEGIN_EXTRACTION') return;
    run(msg).catch((e) => {
      T.unfreeze();
      send({ type: 'ERROR', where: 'scroller.run', message: String((e && e.message) || e) });
    });
  });
})();
