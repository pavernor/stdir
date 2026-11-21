import type { SceneIR } from '../scene/types.js';
import { isBandModeSceneIR } from '../scene/validate.js';

export interface SceneStageLowering {
  mode: '3d-mesh' | 'band';
  helperSource: string;
  effectLines: string[];
  disposeLine: string;
  jsxBlock: string;
}

/**
 * Menurunkan `spec.scene` (`scene-ir/0.1`) menjadi panggung deklaratif di
 * `GeneratedPage.tsx` (STAGE83). Tidak dipanggil bila `spec.scene` absen —
 * menjamin nol delta pada seluruh halaman v1 DOM.
 */
export function buildSceneStageModule(scene: SceneIR, assetPrefix = './assets/scene'): SceneStageLowering {
  const band = isBandModeSceneIR(scene);
  const mode: '3d-mesh' | 'band' = band ? 'band' : '3d-mesh';
  const irJson = JSON.stringify(scene);

  const helperSource = [
    '',
    `const SCENE_IR = ${irJson} as const;`,
    'function sampleSceneState(s: number) {',
    '  const anchors = SCENE_IR.anchors as ReadonlyArray<{ s?: number; state?: { rotationY?: number; rotationX?: number; rotationZ?: number; posY?: number }; background?: string; frame?: string }>;',
    '  if (anchors.length === 0) return { rotationX: 0, rotationY: 0, rotationZ: 0, posY: 0, frame: undefined as string | undefined, background: undefined as string | undefined };',
    '  const first = anchors[0]!;',
    '  const last = anchors[anchors.length - 1]!;',
    '  if (s <= (first.s ?? 0)) return { rotationX: first.state?.rotationX ?? 0, rotationY: first.state?.rotationY ?? 0, rotationZ: first.state?.rotationZ ?? 0, posY: first.state?.posY ?? 0, frame: first.frame, background: first.background };',
    '  if (s >= (last.s ?? 1)) return { rotationX: last.state?.rotationX ?? 0, rotationY: last.state?.rotationY ?? 0, rotationZ: last.state?.rotationZ ?? 0, posY: last.state?.posY ?? 0, frame: last.frame, background: last.background };',
    '  for (let i = 0; i + 1 < anchors.length; i += 1) {',
    '    const low = anchors[i]!;',
    '    const high = anchors[i + 1]!;',
    '    const ls = low.s ?? 0;',
    '    const hs = high.s ?? 1;',
    '    if (s >= ls && s <= hs) {',
    '      const t = hs === ls ? 0 : (s - ls) / (hs - ls);',
    '      const lerp = (a?: number, b?: number) => (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;',
    '      const nearest = (s - ls) <= (hs - s) ? low : high;',
    '      return {',
    '        rotationX: lerp(low.state?.rotationX, high.state?.rotationX),',
    '        rotationY: lerp(low.state?.rotationY, high.state?.rotationY),',
    '        rotationZ: lerp(low.state?.rotationZ, high.state?.rotationZ),',
    '        posY: lerp(low.state?.posY, high.state?.posY),',
    '        frame: nearest.frame,',
    '        background: nearest.background,',
    '      };',
    '    }',
    '  }',
    '  return { rotationX: last.state?.rotationX ?? 0, rotationY: last.state?.rotationY ?? 0, rotationZ: last.state?.rotationZ ?? 0, posY: last.state?.posY ?? 0, frame: last.frame, background: last.background };',
    '}',
  ].join('\n');

  const effectLines = [
    '    let disposeSceneStage = () => {};',
    '    {',
    '      (window as any).__SCENE_IR__ = SCENE_IR;',
    '      const stageHost = scopeRef.current?.querySelector<HTMLElement>("[data-scene-stage=\\"true\\"]");',
    '      const syncSceneStage = () => {',
    '        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);',
    '        const s = Math.min(1, Math.max(0, window.scrollY / maxScroll));',
    '        const st = sampleSceneState(s);',
    '        (window as any).__proof = { ...((window as any).__proof ?? {}), loaded: true, progress: s, rotationX: st.rotationX, rotationY: st.rotationY, rotationZ: st.rotationZ, activeFrame: st.frame, sceneMode: ' + JSON.stringify(mode) + ' };',
    '        if (stageHost) {',
    '          stageHost.dataset.sceneProgress = s.toFixed(4);',
    '          stageHost.dataset.sceneRotation = `${st.rotationX.toFixed(4)},${st.rotationY.toFixed(4)},${st.rotationZ.toFixed(4)}`;',
    '          const imgs = Array.from(stageHost.querySelectorAll<HTMLImageElement>("img[data-scene-frame]"));',
    '          if (imgs.length > 0 && st.frame) {',
    '            imgs.forEach((img) => { img.style.opacity = img.dataset.sceneFrame === st.frame ? "1" : "0"; });',
    '          }',
    '        }',
    '      };',
    '      syncSceneStage();',
    '      window.addEventListener("scroll", syncSceneStage, { passive: true });',
    '      disposeSceneStage = () => window.removeEventListener("scroll", syncSceneStage);',
    '    }',
  ];

  const bg = scene.background ?? '#000000';
  const modelHref = `${assetPrefix}/${scene.stage.model}`.replace(/\/+/g, '/');
  const irHref = `${assetPrefix}/scene-ir.json`.replace(/\/+/g, '/');

  let innerJsx = '';
  if (band) {
    const frames = scene.anchors
      .filter((a) => typeof a.frame === 'string')
      .map((a, idx) => {
        const src = `${assetPrefix}/${a.frame!}`.replace(/\/+/g, '/');
        return `        <img data-scene-frame=${JSON.stringify(a.frame!)} src=${JSON.stringify(src)} alt="" className="absolute inset-0 w-full h-full object-contain pointer-events-none" style={{ opacity: ${idx === 0 ? 1 : 0} }} />`;
      })
      .join('\n');
    innerJsx = `\n${frames}\n      `;
  }

  const jsxBlock = `      <div data-scene-stage="true" data-scene-mode=${JSON.stringify(mode)} data-scene-ir=${JSON.stringify(irHref)} data-scene-model=${JSON.stringify(modelHref)} className="fixed inset-0 z-0 pointer-events-none" style={{ backgroundColor: ${JSON.stringify(bg)} }}>${innerJsx}</div>`;

  return {
    mode,
    helperSource,
    effectLines,
    disposeLine: '      disposeSceneStage();',
    jsxBlock,
  };
}
