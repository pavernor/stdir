# R3F Living Proof — probe-captured `.glb` rendered in React Three Fiber

Fase 4.6, review item 4. The probe's network sniffer already recorded 3D assets
during the Fase 4.6 cohort re-probe; this document records the *living* proof
that those bytes can be hosted by the same React runtime the ST-DIR compiler
targets, with scroll-driven kinetics.

## Captured assets (probe sniffer, `runs/bench2/*/assets/models/`)

| site | models | examples |
|---|---|---|
| creche-the-tank | 11 | `octopus.glb` 1.8 MB, `axolotl.glb` 2.2 MB, `red.glb` 1.8 MB |
| honda-wing-mark-history | 8 | `8cda6c4a_a.glb` 719 KB, `5a3b386f_a.glb` 321 KB |
| emotion-agency-1 | 10 | `office.glb` 3.1 MB, `chair.glb` 280 KB, `awwwards.glb` 13 KB |
| charmling | 1 | `drishti.glb` 439 KB |
| cartier-le-choeur-des-pierres | 4 | — |
| ascension-pegassi-r, door-dennis | 1 each | — |

The proof uses `creche-the-tank` → `octopus.glb` (captured from
`https://www.crechetank.com/`, 1.8 MB, 18,560 triangles).

## Proof app (`playground-r3f/`)

- Vite + React 19 + `@react-three/fiber` 9 + `@react-three/drei` 10 + GSAP 3.
- A fixed `<Canvas>` hosts the GLTF scene; `GSAP ScrollTrigger` progress drives
  `group.rotation.y = progress · 2π` (plus a sine bob) inside `useFrame`.
- The page scrolls through three full-viewport panels so the track is visible.
- `gl={{ preserveDrawingBuffer: true }}` allows the harness to read back canvas
  pixels for verification.

## Verification (`npm run r3f:proof`)

`scripts/r3f-proof.mjs` builds the app, serves it, then uses Playwright to:

1. wait for `window.__proof.loaded` (GLTF mounted);
2. drive scroll to 0 / 0.5 / 1, capturing a PNG and an in-page WebGL pixel census
   (fraction of non-background pixels, mean luminance) at each position;
3. assert `rotationFollowsScroll` (Δ rotation > π), `modelVisible` (non-background
   pixels present), `trianglesRendered` (> 0) and that the canvas recomposes.

Measured evidence (`runs/r3f-proof/proof.json`, captured 2026-09-23):

| scroll | rotation Y (rad) | non-background px ratio | mean luminance |
|---|---|---|---|
| 0 | 0.000 | 0.0724 | 14.33 |
| 0.5 | 3.142 | 0.0753 | 14.34 |
| 1 | 6.283 | 0.0724 | 14.33 |

All four checks PASS. `runs/r3f-proof/scroll_*.png` holds the screenshots.