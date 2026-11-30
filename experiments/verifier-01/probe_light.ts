/**
 * verifier-04 — probe resep ringan: identik dengan resep kampanye KECUALI tanpa screenshot
 * (dan tanpa frame referensi yang bergantung padanya), tanpa lengan waktu, tanpa discovery interaksi.
 * Geometri settle s=0 tetap diukur pada halaman utama (captureSettledGeometry tidak bergantung pada ketiganya).
 * Dipakai hanya setelah lolos validasi terhadap resep ketat (PROTOCOL-04.md, amandemen resep).
 *
 *   npx tsx probe_light.ts <url> <outDir>
 */
import { closeAllBrowsers, createConfig, runProbe } from '/home/alvn/Documents/Riset/OpenCode/src/probe/extractor.js';

async function main(): Promise<void> {
  const [url, outDir] = process.argv.slice(2);
  if (!url || !outDir) {
    console.error('pemakaian: npx tsx probe_light.ts <url> <outDir>');
    process.exit(2);
  }
  const result = await runProbe(createConfig({
    url,
    outDir,
    steps: [0, 0.25, 0.5, 0.75, 1],
    viewport: { width: 1440, height: 900 },
    maxElements: 600,
    maxTextLength: 0,
    timeoutMs: 45000,
    settleMs: 300,
    warmupMs: 1000,
    mediaTimeoutMs: 8000,
    denseScan: true,
    denseStepPx: 25,
    denseSettleMs: 50,
    denseAdaptive: true,
    timeWindowMs: 0,
    timeRuns: 1,
    interactionDiscovery: false,
    maxKeyframes: 80,
    headless: true,
    channel: 'chrome',
    gpuAngle: 'gl-egl',
    dismissCookies: true,
    exportDense: false,
    captureScreenshots: false,
  }));
  console.log(`[probe-ringan] elements=${result.metadata.elementCount} scrollHeight=${result.metadata.totalScrollHeight}px screenshots=${result.screenshots.length}`);
  await closeAllBrowsers();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
