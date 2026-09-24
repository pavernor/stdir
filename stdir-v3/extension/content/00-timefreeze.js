// Fase 4 — time-freezing jam V8 (docs/04 §1).
// MAIN world + document_start: harus terpasang SEBELUM skrip halaman pertama.
// Membajak requestAnimationFrame, performance.now, Date.now.
// Saat beku: rAF masuk antrean dan hanya berjalan saat pump(ms) — satu tick
// deterministik per frame sensor, sehingga snapshot antar Δy=25px konsisten.
(() => {
  if (window.__STDIR_TIME__) return; // idempoten

  const rafReal = window.requestAnimationFrame.bind(window);
  // bind() sekarang, bukan arrow: performance.now/Date.now di bawah akan
  // ditimpa — arrow akan memanggil dirinya sendiri (rekursi tak berujung).
  const perfNowReal = performance.now.bind(performance);
  const dateNowReal = Date.now.bind(Date);

  let frozen = false;
  let vNow = 0;      // jam virtual (monotonik, ala performance.now)
  let vEpoch = 0;    // epoch virtual (ala Date.now)
  let queue = [];

  const api = {
    get frozen() { return frozen; },
    now() { return frozen ? vNow : perfNowReal(); },
    epoch() { return frozen ? vEpoch : dateNowReal(); },
    freeze() {
      if (frozen) return;
      vNow = perfNowReal();
      vEpoch = dateNowReal();
      frozen = true;
    },
    // flush antrean rAF dengan satu langkah jam virtual (docs/04 §1)
    pump(ms = 0) {
      if (!frozen) return -1;
      vNow += ms;
      vEpoch += ms;
      const q = queue;
      queue = [];
      for (const cb of q) {
        try { cb(vNow); } catch (_) { /* animasi rusak tak boleh menghentikan sensor */ }
      }
      return q.length;
    },
    unfreeze() { frozen = false; queue = []; },
  };

  window.requestAnimationFrame = (cb) => {
    if (!frozen) return rafReal(cb);
    queue.push(cb);
    return queue.length; // handle palsu yang stabil
  };
  performance.now = () => api.now();
  Date.now = () => api.epoch();

  // Kendali dari world ISOLATED (01-sensor/02-scroller) via postMessage.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__stdir !== 'ctl') return;
    if (d.cmd === 'freeze') api.freeze();
    else if (d.cmd === 'pump') api.pump(d.ms || 0);
    else if (d.cmd === 'unfreeze') api.unfreeze();
  });

  window.__STDIR_TIME__ = api;
})();
