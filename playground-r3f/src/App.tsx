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

declare global {
  interface Window {
    __proof?: {
      loaded: boolean;
      rotationY: number;
      progress: number;
      triangles: number;
    };
  }
}

function Octopus() {
  const { scene } = useGLTF(MODEL_URL);
  const group = useRef<Group>(null);
  const progress = useRef(0);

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
    // Scroll-driven choreography: full turn + a gentle bob tied to progress.
    group.current.rotation.y = progress.current * Math.PI * 2;
    group.current.rotation.x = Math.sin(progress.current * Math.PI) * 0.25;
    group.current.position.y = Math.sin(progress.current * Math.PI) * 0.35;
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