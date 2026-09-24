// Jembatan Native Messaging ⇄ content script (docs/05).
// MV3 service worker bisa tertidur → port dibuat ulang on-demand.
// Tab kerja dikunci dari REGISTER/SCAN pertama; BEGIN_EXTRACTION yang tiba
// sebelum content script siap DISIMPAN dan dikirim ulang saat REGISTER ulang
// (race injeksi content script: "Receiving end does not exist").
let port = null;
let targetTabId = null;
let pendingForTab = null; // BEGIN_EXTRACTION terakhir yang belum terkirim

async function resolveTab() {
  if (targetTabId != null) return targetTabId;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && tab.id != null) targetTabId = tab.id;
  } catch (_) { /* query gagal: biarkan null */ }
  return targetTabId;
}

async function routeToTab(msg) {
  if (await resolveTab() == null) return;
  try {
    await chrome.tabs.sendMessage(targetTabId, msg);
    if (msg?.type === 'BEGIN_EXTRACTION') pendingForTab = null; // terkirim ✓
  } catch (e) {
    if (msg?.type === 'BEGIN_EXTRACTION') pendingForTab = msg; // antre ulang
    try { port.postMessage({ type: 'ERROR', where: 'sw.routeToTab', message: String(e) }); } catch (_) {}
  }
}

function getPort() {
  if (!port) {
    port = chrome.runtime.connectNative('com.stdir.host');
    port.onDisconnect.addListener(() => {
      console.warn('[stdir] NM host terputus:', chrome.runtime.lastError?.message);
      port = null;
    });
    port.onMessage.addListener((msg) => { routeToTab(msg); });
  }
  return port;
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab || !msg) return;
  // Tab kerja = REGISTER pertama (jangan direbut popup/tab lain); SCAN dari
  // tab yang benar-benar menggulir menegaskannya.
  if (msg.type === 'REGISTER') {
    if (targetTabId == null) targetTabId = sender.tab.id;
  } else if (msg.type === 'SCAN') {
    targetTabId = sender.tab.id;
  }
  try {
    getPort().postMessage({ ...msg, _tabId: sender.tab.id });
  } catch (e) {
    console.warn('[stdir] postMessage gagal:', e);
    port = null;
  }
  // Antrean BEGIN_EXTRACTION: kirim ulang saat content script baru daftar
  if (msg.type === 'REGISTER' && pendingForTab) {
    const pending = pendingForTab;
    pendingForTab = null;
    routeToTab(pending);
  }
});

getPort(); // buka koneksi sesegera mungkin (host mengirim HELLO sendiri)