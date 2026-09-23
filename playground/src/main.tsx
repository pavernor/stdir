import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import GeneratedPage, * as GeneratedModule from './GeneratedPage.tsx';
import './index.css';
import './fonts.css';

// Fase 4.6: the direct-to-JSX baseline never exports KINETICS (it is not an
// ST-DIR page); the harness must not require instrumentation from it.
const KINETICS =
  (GeneratedModule as unknown as { KINETICS?: unknown }).KINETICS ?? [];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GeneratedPage />
  </StrictMode>,
);

(window as unknown as { __probeHooks: unknown }).__probeHooks = { gsap, ScrollTrigger, KINETICS };