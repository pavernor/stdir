/**
 * STAGE78/79 living proof: an IR-driven WebGL executor. The Scene IR (fetched
 * per `?ir=` query, default `scene-ir.json`) DECLARES the stage model, drivers,
 * camera, background, lights and anchors — the executor invents no motion of
 * its own.
 *
 *   drivers.scroll != none → scroll-driven: STAGE78 rotation anchors (s, tau).
 *   drivers.scroll == none → clock-driven fixed stage: camera pose from IR
 *   (`camera.position/target/fov`), glb animation clips played as ambient
 *   motion when present, census compared against `ambientBand` by the harness.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Center, ScreenQuad, useGLTF } from '@react-three/drei';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import * as THREE from 'three';
import type { Group } from 'three';

gsap.registerPlugin(ScrollTrigger);

interface SceneIR {
  version: string;
  stage: { id: string; kind: string; model: string };
  drivers?: { scroll?: string; clock?: string; arming?: string };
  camera?: { position: [number, number, number]; target?: [number, number, number]; fov?: number };
  background?: string;
  lights?: { ambient?: number; key?: number; fill?: number };
  anchors: Array<{ s?: number; tau?: number; state?: { rotationY?: number; rotationX?: number; rotationZ?: number; posY?: number }; background?: string; frame?: string }>;
}

declare global {
  interface Window {
    __proof?: {
      loaded: boolean;
      rotationY: number;
      rotationX?: number;
      rotationZ?: number;
      progress: number;
      triangles: number;
      frameDriven?: boolean;
      activeFrame?: string;
    };
    __SCENE_IR__?: SceneIR;
    __R3F_DEBUG?: Record<string, unknown>;
  }
}

const irUrl = () => new URLSearchParams(window.location.search).get('ir') ?? 'scene-ir.json';
const assetUrl = (relative: string) => `${import.meta.env.BASE_URL}${relative}`.replace('//', '/');

function sampleState(anchors: SceneIR['anchors'], s: number): { rotationY: number; rotationX: number; rotationZ: number; posY: number; background?: string } {
  if (anchors.length === 0) return { rotationY: 0, rotationX: 0, rotationZ: 0, posY: 0 };
  if (s <= anchors[0]!.s!) return { rotationY: anchors[0]!.state?.rotationY ?? 0, rotationX: anchors[0]!.state?.rotationX ?? 0, rotationZ: anchors[0]!.state?.rotationZ ?? 0, posY: anchors[0]!.state?.posY ?? 0, background: anchors[0]!.background };
  const last = anchors[anchors.length - 1]!;
  if (s >= last.s!) return { rotationY: last.state?.rotationY ?? 0, rotationX: last.state?.rotationX ?? 0, rotationZ: last.state?.rotationZ ?? 0, posY: last.state?.posY ?? 0, background: last.background };
  for (let index = 0; index + 1 < anchors.length; index += 1) {
    const low = anchors[index]!;
    const high = anchors[index + 1]!;
    if (s >= low.s! && s <= high.s!) {
      const t = high.s! === low.s! ? 0 : (s - low.s!) / (high.s! - low.s!);
      const lerp = (a?: number, b?: number) => (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;
      // Background DISKRIT: nearest-anchor (semantik fase — situs menukar
      // panggung per fase, bukan blend). Rotasi/posY tetap interpolasi.
      const background = (s - low.s!) <= (high.s! - s) ? low.background : high.background;
      return {
        rotationY: lerp(low.state?.rotationY, high.state?.rotationY),
        rotationX: lerp(low.state?.rotationX, high.state?.rotationX),
        rotationZ: lerp(low.state?.rotationZ, high.state?.rotationZ),
        posY: lerp(low.state?.posY, high.state?.posY),
        background,
      };
    }
  }
  return { rotationY: last.state?.rotationY ?? 0, rotationX: last.state?.rotationX ?? 0, rotationZ: last.state?.rotationZ ?? 0, posY: last.state?.posY ?? 0, background: last.background };
}

function GLTFScene({ ir, modelOverride }: { ir: SceneIR; modelOverride: string | null }) {
  const modelUrl = assetUrl(modelOverride ?? ir.stage.model);
  const gltf = useGLTF(modelUrl);
  const group = useRef<Group>(null);
  const progress = useRef(0);
  const mixer = useMemo(() => {
    const animations = (gltf as unknown as { animations?: THREE.AnimationClip[] }).animations ?? [];
    return animations.length > 0 ? new THREE.AnimationMixer(gltf.scene) : null;
  }, [gltf]);
  const scrollDriven = (ir.drivers?.scroll ?? 'document') !== 'none';
  const { camera, scene } = useThree();

  useEffect(() => {
    if (!ir.camera) return;
    camera.position.set(...ir.camera.position);
    if (ir.camera.target) camera.lookAt(...ir.camera.target);
  }, [ir, camera]);

  useEffect(() => {
    if (!scrollDriven) return;
    const trigger = ScrollTrigger.create({
      trigger: document.documentElement,
      start: 'top top',
      end: 'bottom bottom',
      scrub: true,
      onUpdate: (self) => {
        progress.current = self.progress;
        if (window.__proof) window.__proof.progress = self.progress;
      },
    });
    return () => {
      trigger.kill();
    };
  }, [scrollDriven]);

  useEffect(() => {
    let triangles = 0;
    gltf.scene.traverse((object) => {
      const geometry = (object as { geometry?: { index?: { count: number } | null; attributes?: { position?: { count: number } } } }).geometry;
      if (!geometry) return;
      triangles += geometry.index ? geometry.index.count / 3 : (geometry.attributes?.position?.count ?? 0) / 3;
    });
    window.__proof = { loaded: true, rotationY: 0, progress: 0, triangles: Math.round(triangles) };
    return () => {
      mixer?.stopAllAction();
    };
  }, [gltf, mixer]);

  useFrame((_, delta) => {
    mixer?.update(delta);
    if (!group.current) return;
    const state = sampleState(ir.anchors, progress.current);
    if (scrollDriven) {
      group.current.rotation.y = state.rotationY;
      group.current.rotation.x = state.rotationX;
      group.current.rotation.z = state.rotationZ;
      group.current.position.y = state.posY;
    }
    // Latar per-anchor (bagian fungsi keadaan — panggung berubah per fase).
    if (state.background) {
      if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color(state.background);
      else scene.background.set(state.background);
    }
    if (window.__proof) {
      window.__proof.rotationY = group.current.rotation.y;
      window.__proof.rotationX = group.current.rotation.x;
      window.__proof.rotationZ = group.current.rotation.z;
    }
  });

  return (
    <group ref={group}>
      <Center>
        <primitive object={gltf.scene} scale={scrollDriven ? 2.1 : 1} />
      </Center>
    </group>
  );
}

const FRAME_SWAP_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAME_SWAP_FRAG = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
void main() {
  vec4 texel = texture2D(uMap, vUv);
  gl_FragColor = vec4(texel.rgb, 1.0);
  #include <colorspace_fragment>
}
`;

/** STAGE77/80 pattern (scene-ir/0.1 anchors.frame): fullscreen captured-frame
 *  hard-swap at the nearest anchor — the executor shows the CAPTURED scene
 *  frame declared by the IR, no invented motion. */
function FrameSwapLayer({ ir }: { ir: SceneIR }) {
  const frames = useMemo(
    () => ir.anchors.filter((a) => a.frame).map((a) => ({ s: a.s ?? a.tau ?? 0, url: assetUrl(a.frame!) })),
    [ir],
  );
  const scrollDriven = (ir.drivers?.scroll ?? 'document') !== 'none';
  const textures = useRef(new Map<string, THREE.Texture>());
  const material = useRef<THREE.ShaderMaterial>(null);
  const uniforms = useMemo(() => ({ uMap: { value: null as THREE.Texture | null } }), []);
  const [ready, setReady] = useState(frames.length === 0);
  const { gl } = useThree();

  useEffect(() => {
    if (frames.length === 0) return;
    const loader = new THREE.TextureLoader();
    let pending = frames.length;
    for (const frame of frames) {
      loader.load(frame.url, (texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        textures.current.set(frame.url, texture);
        pending -= 1;
        if (pending === 0) {
          const initial = textures.current.get(frames[0]!.url) ?? null;
          uniforms.uMap.value = initial;
          setReady(true);
          window.__proof = window.__proof ?? { loaded: false, rotationY: 0, progress: 0, triangles: 0 };
          window.__proof.loaded = true;
          window.__proof.frameDriven = true;
          window.__proof.activeFrame = frames[0]?.url;
        }
      }, undefined, () => { pending -= 1; });
    }
  }, [frames, uniforms]);

  // __R3F_DEBUG: dump state renderer + tekstur untuk diagnosa render STAGE81.
  useEffect(() => {
    if (!ready) return;
    const first = frames.length ? textures.current.get(frames[0]!.url) : null;
    window.__R3F_DEBUG = {
      outputColorSpace: gl.outputColorSpace,
      toneMapping: gl.toneMapping,
      colorManagementEnabled: THREE.ColorManagement.enabled,
      framesLoaded: textures.current.size,
      firstTexture: first ? { colorSpace: first.colorSpace, flipY: first.flipY, format: first.format, mipmaps: first.generateMipmaps } : null,
    };
  }, [ready, gl, frames]);

  useFrame(() => {
    if (!material.current || !ready || frames.length === 0) return;
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const s = scrollDriven ? Math.min(1, Math.max(0, window.scrollY / max)) : (window.__proof?.progress ?? 0);
    if (window.__proof) window.__proof.progress = s;
    let nearest = frames[0]!;
    let best = Infinity;
    for (const frame of frames) {
      const d = Math.abs(frame.s - s);
      if (d < best) { best = d; nearest = frame; }
    }
    const texture = textures.current.get(nearest.url);
    if (texture && material.current.uniforms.uMap!.value !== texture) {
      material.current.uniforms.uMap!.value = texture;
      if (window.__proof) window.__proof.activeFrame = nearest.url;
    }
  });

  if (!ready) return null;
  return (
    <ScreenQuad>
      {/* Clip-space ShaderMaterial: ScreenQuad hanya memiliki atribut position NDC tanpa UV;
          shader membangun UV penuh [0,1] bebas kamera dan output langsung ke outputColorSpace tanpa tone mapping. */}
      <shaderMaterial
        ref={material}
        vertexShader={FRAME_SWAP_VERT}
        fragmentShader={FRAME_SWAP_FRAG}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
        toneMapped={false}
      />
    </ScreenQuad>
  );
}

export default function App() {
  const [ir, setIr] = useState<SceneIR | null>(null);
  const [irError, setIrError] = useState(false);

  useEffect(() => {
    fetch(assetUrl(irUrl()))
      .then((response) => {
        if (!response.ok) throw new Error(`IR ${response.status}`);
        return response.json();
      })
      .then((loaded: SceneIR) => {
        setIr(loaded);
        window.__SCENE_IR__ = loaded;
      })
      .catch(() => setIrError(true));
  }, []);

  if (!ir) {
    return (
      <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', fontFamily: 'monospace', color: '#555' }}>
        {irError ? 'scene IR unavailable — executor abstains (STAGE77/78)' : 'loading scene IR…'}
      </div>
    );
  }

  const scrollDriven = (ir.drivers?.scroll ?? 'document') !== 'none';
  const lights = ir.lights ?? { ambient: 0.9, key: 1.6, fill: 0.5 };

  return (
    <div className="page">
      <Canvas
        camera={{ position: ir.camera?.position ?? [0, 0, 6.5], fov: ir.camera?.fov ?? 42 }}
        style={{ position: 'fixed', inset: 0, zIndex: 0 }}
        dpr={[1, 2]}
        gl={{ preserveDrawingBuffer: true }}
      >
        <color attach="background" args={[ir.background ?? '#05070c']} />
        <ambientLight intensity={lights.ambient} />
        <directionalLight position={[4, 7, 5]} intensity={lights.key} />
        <directionalLight position={[-5, -3, -4]} intensity={lights.fill} />
        {ir.anchors.some((a) => a.frame) ? (
          <FrameSwapLayer ir={ir} />
        ) : (
          <Suspense fallback={null}>
            <GLTFScene ir={ir} modelOverride={new URLSearchParams(window.location.search).get('model')} />
          </Suspense>
        )}
      </Canvas>

      {scrollDriven && (
        <main style={{ position: 'relative', zIndex: 1 }}>
          <section className="panel">
            <p className="kicker">Probe asset sniffer · captured .glb</p>
            <h1>{ir.stage.model} — live in React Three Fiber</h1>
            <p className="copy">
              Captured during the cohort re-probe and rendered here with the same
              React runtime the ST-DIR compiler targets, driven by the scene IR.
            </p>
            <p className="hint">Scroll ↓ — GSAP ScrollTrigger drives the rotation</p>
          </section>
          <section className="panel">
            <h2>Kinetics bridge</h2>
            <p className="copy">Rotation = scroll progress, from the scene IR anchors (STAGE78).</p>
          </section>
        </main>
      )}
    </div>
  );
}
