# STAGE88 — Sensor Builder Keluar dari Shadow-Mode (`cb`/`sc` di Playwright Probe + `cb`-Aware Anchoring)

**Status:** **TUTUP — SENSOR `cb`/`sc` AKTIF + `cb`-AWARE ANCHORING PASS ×2 DETERMINISTIK** (2026-11-22, lanjutan STAGE87 `a4dcd6f`; bukti: `runs/stage88-sensor-cb/proof.json`).

## 0. Masalah yang Ditutup
Audit `runs/cohort75/*/trace.json` menemukan bahwa Playwright probe (`src/probe/`) sudah merekam `style.pos` (`cuberto: 105`, `locomotive: 53`, `pudding-ew: 38`, `lume-land: 24`), **tetapi `cb` (containing-block efektif) = `0` di seluruh situs** karena perekaman `cb`/`sc` (Invarian I3, `docs/MEASUREMENT_CONTRACT.md` §2) sebelumnya baru ada di ekstensi Chrome lama (`01-sensor.js`). Akibatnya [build-stdir.ts](file:///home/alvn/Documents/Riset/OpenCode/src/dsl/build-stdir.ts) terpaksa menahan klasifikasi sensor-anchored sebagai opt-in shadow-mode dan jatuh ke heuristik `strict` (yang menolak elemen `fixed` ber-animasi transform dan bergantung pada `s.p === 1` yang rawan FP saat `fixed` berada di dalam leluhur ber-transform).

## 1. Kontrak STAGE88 (BEKU)
1. **Sensor Playwright (`src/probe/dom-pruner.ts`, `src/probe/extractor.ts`, `src/probe/types.ts`):**
   - Merekam `cb` (containing-block efektif sesuai spesifikasi CSS: leluhur `transform`/`perspective`/`filter`/`backdrop-filter`/`will-change`/`contain`/`translate`/`rotate`/`scale` untuk `fixed`; leluhur ber-`position !== 'static'` atau transform untuk `absolute`) dan `sc` (scrollport terdekat) pada seluruh simpul non-static.
   - Jika leluhur containing-block ter-prune, menulis penanda eksplisit `pruned:<tag>` agar builder tidak pernah mengira containing-block ter-prune sebagai viewport/ICB.
   - Mendeklarasikan kemampuan sensor secara eksplisit di `metadata.observability`: `containingBlock: 'explicit'`, `scrollport: 'explicit'`.
2. **Builder `cb`-aware (`src/dsl/build-stdir.ts`):**
   - **Nol delta trace lama:** bila `metadata.observability?.containingBlock !== 'explicit'` dan `options.fixedGuard` tidak di-set ke `'cb-aware'`, jalur lama berjalan identik 100%.
   - **Invarian I3 (anti-FP):** simpul `style.pos === 'fixed'` yang membawa `cb` non-kosong (menempel pada leluhur ber-transform, bukan viewport) **tidak pernah** dipromosi ke viewport-fixed (baik oleh `isFixedElement`, `evidenceFixedIds`, maupun `isPinnedFixed` / `s.p === 1`).
   - **Pemisahan anchoring vs animasi-visual (keluar dari shadow-mode):** pada trace dengan `containingBlock: 'explicit'` (dan tanpa opt-out `fixedGuard: 'strict'`), simpul `style.pos === 'fixed'` dengan `!el.cb` (terbukti viewport ICB), tanpa perpindahan `ps` keluar dari `'fixed'`, dan tanpa bukti kontradiktif `pfc`, diklasifikasikan sebagai viewport-`fixed` meskipun membawa animasi transform (`fixed + slide-in`), dengan inset pra-transform (`preY`) agar translasi tidak terpasang ganda.
3. **Bukti wajib ×2 (`scripts/stage88-sensor-cb-proof.mjs`):**
   - Probe Playwright langsung pada ground-truth `fixtures/vai/d-anchor-controls.html` (×2 fresh-load deterministik):
     1. `#ctl-fade` (`q0.1.0`, fixed + fade): `cb` absen → spec **`fixed`** ✓
     2. `#ctl-slide` (`q0.1.1`, fixed + transform slide `-90px→0px`): `cb` absen → spec **`fixed`** (naik dari `absolute` pada guard `strict`!) + inset pra-transform `top-[96px]` ✓
     3. `#ctl-parent-t-inner` (`q0.1.2.0`, fixed dalam leluhur `translateZ(0)`): sensor merekam **`cb === 'q0.1.2'`** → spec **`absolute`** (bukan viewport-fixed!) ✓
     4. `#ctl-parallax` (`q0.1.3`, non-fixed parallax): spec **`absolute`** (bukan fixed!) ✓
     5. `#flow` (`q0.1.5`, static flow): spec **`absolute`** (bukan fixed!) ✓
   - Verifikasi `npm run typecheck` & seluruh `npm test` (24/24 suite) PASS tanpa regresi.

## 2. Hasil Bukti Live Probe ×2 (`fixtures/vai/d-anchor-controls.html`, `runs/stage88-sensor-cb/proof.json`)

| Elemen Kontrol | `sensorPos` | `sensorCb` (STAGE88) | `pvc` / `pfc` | Klasifikasi Builder (`cb`-aware) | Inset Terukur |
|---|---|---|---|---|---|
| `q0.1.0` (`#ctl-fade`, fixed + fade) | `fixed` | `null` (viewport ICB) | 4 / 0 | **`fixed`** ✓ | `top-[0px] left-[0px] h-[58px] overflow-hidden` |
| `q0.1.1` (`#ctl-slide`, fixed + slide `-90→0px`) | `fixed` | `null` (viewport ICB) | 4 / 0 | **`fixed`** ✓ | **`top-[96px] left-[956px]`** (pra-transform eksak!) |
| `q0.1.2.0` (`#ctl-parent-t-inner`, fixed dlm `translateZ(0)`) | `fixed` | **`"q0.1.2"`** | 0 / 1 | **`absolute`** ✓ (Invarian I3, blokir viewport-fixed) | `left-[520px] top-[84px]` |
| `q0.1.3` (`#ctl-parallax`, non-fixed) | `null` | `null` | 0 / 1 | **`absolute`** ✓ | `left-[40px] top-[440px]` |
| `q0.1.5` (`#flow`, static) | `null` | `null` | 0 / 2 | **`absolute`** ✓ | `left-[40px] top-[2520px]` |

Determinisme 2× fresh-load: **identik penuh (`deterministic=true`, `allPass=true`)**. `observability.containingBlock === 'explicit'` & `scrollport === 'explicit'`. Trace lama tanpa `containingBlock: 'explicit'` terjaga nol delta (`build-stdir.test.ts` Test 5–38 + Test 39 seluruhnya lulus).

## Log
- 2026-11-22 — Kontrak STAGE88 dibekukan sebelum implementasi.
- 2026-11-22 — Implementasi perekaman `cb`/`sc` di `src/probe/dom-pruner.ts` & `src/probe/extractor.ts`, promosi klasifikasi `cb`-aware + Invarian I3 di `src/dsl/build-stdir.ts`, Test 39 di `src/dsl/build-stdir.test.ts`, dan bukti live Playwright ×2 di `scripts/stage88-sensor-cb-proof.ts` (`allPass=true`, `deterministic=true`). **STAGE88 TUTUP.**
