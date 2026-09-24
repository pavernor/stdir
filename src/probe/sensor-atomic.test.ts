import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

console.log('[test] Starting sensor-atomic.test.ts...');

const here = path.dirname(fileURLToPath(import.meta.url));
const sensorPath = path.resolve(here, '../../stdir-v3/extension/content/01-sensor.js');

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(`
    <!doctype html><html><body>
      <mux-player id="hero">
        <img id="fallback" src="https://image.mux.com/abc123/thumbnail.webp?width=1200" width="640" height="360" />
      </mux-player>
      <div id="below" style="width:200px;height:40px">hello</div>
      <script>
        class MuxPlayer extends HTMLElement {
          connectedCallback() {
            if (this.shadowRoot) return;
            const root = this.attachShadow({ mode: 'open' });
            root.innerHTML = \`
              <media-controller>
                <video src="https://stream.mux.com/abc123.m3u8" poster="https://image.mux.com/abc123/thumbnail.webp" style="object-fit: contain; width: 640px; height: 360px"></video>
                <media-poster-image><img src="https://image.mux.com/abc123/thumbnail.webp?width=1200" /></media-poster-image>
                <track kind="captions" />
              </media-controller>\`;
          }
        }
        customElements.define('mux-player', MuxPlayer);
      </script>
    </body></html>
  `);
  // Beri waktu custom element ter-upgrade sebelum sensor memindai.
  await page.waitForFunction(() => Boolean(document.getElementById('hero')?.shadowRoot?.querySelector('video')));
  await page.addScriptTag({ path: sensorPath });

  const snapshot = await page.evaluate(() =>
    (window as unknown as { __STDIR_SENSOR__: { snapshot: () => { nodes: Array<Record<string, unknown>> } } })
      .__STDIR_SENSOR__.snapshot(),
  );
  const nodes = snapshot.nodes as Array<Record<string, unknown>>;
  const tags = nodes.map((node) => String(node.t));

  const player = nodes.find((node) => node.t === 'mux-player');
  assert.ok(player, 'atomic media host must be captured');
  assert.equal(player?.atomic, 1, 'atomic media host must carry the atomic boundary flag');
  assert.equal(player?.media, true, 'atomic media host must be media');
  assert.equal(player?.mediaType, 'video', 'atomic media host must be typed as video');
  assert.ok(String(player?.src).includes('stream.mux.com'), 'active shadow video src must be lifted to the host');
  assert.ok(String(player?.poster).includes('image.mux.com'), 'poster must be lifted to the host');
  assert.equal((player?.s as Record<string, unknown> | undefined)?.objectFit, 'contain', 'object-fit must survive as canonical media metadata');

  for (const shadowTag of ['media-controller', 'media-poster-image', 'video', 'track']) {
    assert.ok(!tags.includes(shadowTag), `shadow internals must be pruned (found ${shadowTag})`);
  }
  const fallbackNodes = nodes.filter((node) => String(node.i ?? '') === 'fallback');
  assert.equal(fallbackNodes.length, 0, 'light-DOM fallback <img> must not become its own node');

  // Path identity for siblings stays index-based after pruning the internals.
  const below = nodes.find((node) => String(node.i ?? '') === 'below');
  assert.ok(below, 'sibling after the media boundary must still be captured');
  assert.equal(String(below?.q), '0.1.1', 'sibling q path must keep its DOM index');

  console.log(`  ✓ Test 1: atomic media boundary captured 1 host (src+poster) and pruned ${4} shadow/fallback nodes`);
} finally {
  await browser.close();
}

console.log('[test] All sensor-atomic tests passed successfully!\n');