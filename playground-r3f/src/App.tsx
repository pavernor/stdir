/**
 * Fase 4.6 living proof (review item 4): an actual `.glb` captured by the probe
 * sniffer from an Awwwards page (creche-the-tank.com -> assets/models/octopus.glb)
 * rendered live with @react-three/fiber, rotated by GSAP ScrollTrigger progress.
 *
 * The probe-side capture is the claim under test: the ST pipeline sniffs 3D
 * assets off the wire, and the same React runtime the compiler targets can host
 * them. This page is deliberately a playground, not a generated page - it proves
 * the asset bridge, not the layout synthesis.
 */
import { Suspense, useEffect, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Center, useGLTF } from '@react-three/drei';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import type { Group } from 'three';

gsap.registerPlugin(ScrollTrigger);

const MODEL_URL = `${import.meta.env.BASE_URL}models/octopus.glb`.replace('//', '/');

/** STAGE78 (docs/STAGE78_SCENE_IR.md): fungsi keadaan panggung DEKLARATIF —
 *  eksekutor tidak mengarang gerak di luar IR. Anchor diinterpolasi linear
 *  per progres scroll s; τ dibawa penuh oleh IR (trek jam-driven menyusul). */
interface SceneIR {
  version: string;
  stage: { id: string; kind: string; model: string };
  drivers?: Record<string, string>;
  anchors: Array<{ s: number; tau: number; state: { rotationY: number; rotationX: number; posY: number } }>;
}

declare global {
  interface Window {
    __proof?: {
      loaded: boolean;
      rotationY: number;
      progress: number;
      triangles: number;
    };
    __SCENE_IR__?: SceneIR;
  }
}

function sampleState(anchors: SceneIR['anchors'], s: number): { rotationY: number; rotationX: number; posY: number } {
  if (anchors.length === 0) return { rotationY: 0, rotationX: 0, posY: 0 };
  if (s <= anchors[0]!.s) return anchors[0]!.state;
  const last = anchors[anchors.length - 1]!;
  if (s >= last.s) return last.state;
  for (let index = 0; index + 1 < anchors.length; index += 1) {
    const low = anchors[index]!;
    const high = anchors[index + 1]!;
    if (s >= low.s && s <= high.s) {
      const t = high.s === low.s ? 0 : (s - low.s) / (high.s - low.s);
      return {
        rotationY: low.state.rotationY + (high.state.rotationY - low.state.rotationY) * t,
        rotationX: low.state.rotationX + (high.state.rotationX - low.state.rotationX) * t,
        posY: low.state.posY + (high.state.posY - low.state.posY) * t,
      };
    }
  }
  return last.state;
}

function Octopus() {
  const { scene } = useGLTF(MODEL_URL);
  const group = useRef<Group>(null);
  const progress = useRef(0);
  const sceneIR = useRef<SceneIR | null>(null);

  useEffect(() => {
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
    // Kontrak pergi dengan halaman: IR di-fetch, bukan tertanam.
    fetch(`${import.meta.env.BASE_URL}scene-ir.json`.replace('//', '/'))
      .then((response) => response.json())
      .then((ir: SceneIR) => { sceneIR.current = ir; window.__SCENE_IR__ = ir; })
      .catch(() => { sceneIR.current = null; });
    let triangles = 0;
    scene.traverse((object) => {
      const geometry = (object as { geometry?: { index?: { count: number } | null; attributes?: { position?: { count: number } } } }).geometry;
      if (!geometry) return;
      triangles += geometry.index ? geometry.index.count / 3 : (geometry.attributes?.position?.count ?? 0) / 3;
    });
    window.__proof = { loaded: true, rotationY: 0, progress: 0, triangles: Math.round(triangles) };
    return () => {
      trigger.kill();
    };
  }, [scene]);

  useFrame(() => {
    if (!group.current) return;
    // Fungsi keadaan dari IR (interpolasi antar-anchor); tanpa IR = jadwal
    // bawaan yang setara (koreografi lama), tetap deklaratif per anchor.
    const ir = sceneIR.current;
    const anchors: SceneIR['anchors'] = ir?.anchors ?? [
      { s: 0, tau: 0, state: { rotationY: 0, rotationX: 0, posY: 0 } },
      { s: 0.5, tau: 0, state: { rotationY: Math.PI, rotationX: 0.25, posY: 0.35 } },
      { s: 1, tau: 0, state: { rotationY: Math.PI * 2, rotationX: 0, posY: 0 } },
    ];
    const s = progress.current;
    const state = sampleState(anchors, s);
    group.current.rotation.y = state.rotationY;
    group.current.rotation.x = state.rotationX;
    group.current.position.y = state.posY;
    if (window.__proof) window.__proof.rotationY = group.current.rotation.y;
  });

  return (
    <group ref={group}>
      <Center>
        <primitive object={scene} scale={2.1} />
      </Center>
    </group>
  );
}

export default function App() {
  return (
    <div className="page">
      <Canvas
        camera={{ position: [0, 0, 6.5], fov: 42 }}
        style={{ position: 'fixed', inset: 0, zIndex: 0 }}
        dpr={[1, 2]}
        gl={{ preserveDrawingBuffer: true }}
      >
        <color attach="background" args={['#05070c']} />
        <ambientLight intensity={0.9} />
        <directionalLight position={[4, 7, 5]} intensity={1.6} />
        <directionalLight position={[-5, -3, -4]} intensity={0.5} />
        <Suspense fallback={null}>
          <Octopus />
        </Suspense>
      </Canvas>

      <main style={{ position: 'relative', zIndex: 1 }}>
        <section className="panel">
          <p className="kicker">Probe asset sniffer · captured .glb</p>
          <h1>octopus.glb — live in React Three Fiber</h1>
          <p className="copy">
            Captured from creche-the-tank.com during the Fase 4.6 cohort re-probe
            (assets/models/octopus.glb, 1.8 MB) and rendered here with the same
            React runtime the ST-DIR compiler targets.
          </p>
          <p className="hint">Scroll ↓ — GSAP ScrollTrigger drives the rotation</p>
        </section>
        <section className="panel">
          <h2>Kinetics bridge</h2>
          <p className="copy">Rotation Y = scroll progress × 2π, updated per frame from the ScrollTrigger callback.</p>
        </section>
        <section className="panel">
          <h2>End of the track</h2>
          <p className="copy">If you can see the octopus turned, the probe→React 3D bridge is alive.</p>
        </section>
      </main>
    </div>
  );
}

useGLTF.preload(MODEL_URL);