import type { Page } from 'playwright';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRSpec } from '../dsl/types.js';
import type { BehaviorValue, InteractionGate } from '../probe/behavior-types.js';
import { diffBehavior, sameBehavior } from '../probe/interactions.js';
import { computeArmParity, describeArmParity } from '../probe/arm-parity.js';

/**
 * Gate replay (R-A, `docs/STAGE76_R-A_REPLAY_CONTRACT.md`) — ambang beku
 * pra-registrasi, tidak disetel per kasus.
 */
const GATE_FRAC_TOL = 0.15;
const GATE_RATIO_TOL = 0.15;

/**
 * STAGE124 — Toleransi ujung dokumen untuk anchor stage absolut (px). Tinggi
 * kontainer Lenis vs `document.scrollHeight - innerHeight` bisa berselisih
 * beberapa puluh px pada halaman ~18k (0,16%); frame terakhir yang terekam
 * sedikit melewati maxScroll adalah POSISI YANG SAMA, bukan fase mustahil.
 * Batas ini hanya untuk pembulatan ujung dokumen, bukan relaksasi metrik
 * visual, dan tidak pernah menutupi fase yang salah (jarak tampak ≠ anchor).
 */
const STAGE_END_TOL_MIN_PX = 2;
const STAGE_END_TOL_MAX_PX = 64;
const stageEndTolerancePx = (maxScroll: number): number =>
  Math.max(STAGE_END_TOL_MIN_PX, Math.min(STAGE_END_TOL_MAX_PX, Math.round(maxScroll * 0.005)));

/**
 * `vacuous` = pemeriksaan berjalan, tetapi buktinya tidak sah untuk stop ini
 * (mis. frame referensi belum stabil). Bukan lulus, bukan gagal: ia keluar
 * dari denominator pass/fail dan memblokir klaim fidelitas terhadap situs.
 */
export interface DemoCheck {
  name: string;
  status: 'pass' | 'fail' | 'unverified' | 'not-applicable' | 'vacuous';
  detail: string;
}

export async function verifyBehavior(
  page: Page,
  spec: STDIRSpec,
  trace: ProbeOutput,
  interactionEvidence?: { graphs: number; edges: number; skipped: string[] } | null,
): Promise<DemoCheck[]> {  const checks: DemoCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, status: ok ? 'pass' : 'fail', detail });
  const readValues = (expected: Record<string, BehaviorValue>) => page.evaluate(expected => {
    const out: Record<string, BehaviorValue> = {};
    for (const [id, value] of Object.entries(expected)) {
      const el = Array.from(document.querySelectorAll<HTMLElement>('[data-node]')).find(el => el.dataset.node === id);
      if (!el) continue;
      const cs = getComputedStyle(el);
      out[id] = { style: Object.fromEntries(Object.keys(value.style).map(k => [k, cs[k as keyof CSSStyleDeclaration]])), attributes: Object.fromEntries(Object.keys(value.attributes).map(k => [k, el.getAttribute(k)])) };
    }
    return out;
  }, expected);
  const evidence = interactionEvidence ?? trace.interactionDiscovery ?? null;
  if (!spec.interactions?.length && !evidence) {
    checks.push({ name: 'interactions', status: 'unverified', detail: 'No explicit interaction graph recorded; zero detections is not evidence of no interactions.' });
  } else if (!spec.interactions?.length && evidence) {
    // Kanal interaksi SUDAH DIUKUR (discovery/plan selesai) dan hasilnya
    // nihil untuk halaman ini — status bukan unverified: bukti pengukuran
    // ada (jumlah graf/edge + kandidat yang dilewati), bukan sekadar absen.
    checks.push({
      name: 'interactions',
      status: 'not-applicable',
      detail:
        `interaction channel measured: ${evidence.graphs} in-page state machine(s), ${evidence.edges} edge(s)` +
        (evidence.skipped.length ? `; skipped (out of scope): ${evidence.skipped.slice(0, 3).join(' | ')}` : ''),
    });
  }
  for (const graph of spec.interactions ?? []) {
    const scopeSelector = `[data-node=${JSON.stringify(graph.scopeId)}]`;
    const readRuntimeState = () => page.locator(scopeSelector).getAttribute('data-behavior-state');
    const controlSelector = (id: string) => `[data-node=${JSON.stringify(id)}]`;
    // STAGE121: tunggu KEDUA scrollY DAN posisi kotak kontrol di viewport
    // (`getBoundingClientRect().top`) benar-benar diam (2 poll × 80ms <= 0.5px).
    // Pada driver transform-scroll / GSAP ScrollTrigger `scrub: 0.8`,
    // `window.scrollY` langsung berubah tetapi `translateY` kontainer butuh
    // ~800ms untuk konvergen — menunggu `rect.top` mencegah bacaan anchorFrac
    // mentah di tengah tween maupun Playwright `element is not stable`.
    const settleControlRect = async (sel?: string): Promise<number> => {
      let prevY = Number.NaN;
      let prevTop = Number.NaN;
      let stableStreak = 0;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const snap = await page.evaluate((selector) => {
          const el = selector ? document.querySelector(selector) : null;
          return {
            y: window.scrollY,
            top: el ? el.getBoundingClientRect().top : null,
          };
        }, sel ?? null);
        const yStable = snap.y === prevY;
        const topStable =
          snap.top === null || (Number.isFinite(prevTop) && Math.abs(snap.top - prevTop) <= 0.5);
        if (yStable && topStable) {
          stableStreak += 1;
          if (stableStreak >= 2) return snap.y;
        } else {
          stableStreak = 0;
        }
        prevY = snap.y;
        prevTop = snap.top ?? Number.NaN;
        await page.waitForTimeout(80);
      }
      return Number.isFinite(prevY) ? prevY : await page.evaluate(() => window.scrollY);
    };
    const clickControl = async (id: string, scroll = true): Promise<{ note: string; y0: number }> => {
      const selector = controlSelector(id);
      if (scroll) await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center', inline: 'nearest' }), selector);
      const y0 = await settleControlRect(selector);
      await page.locator(selector).click({ timeout: 3000 });
      return { note: scroll ? ' (native hit-test; no DOM repair)' : ' (native hit-test; gate-anchored)', y0 };
    };
    // Gate replay (R-A): bangun ulang konteks scroll+visibility TERUKUR
    // sebelum mengadili keadaan/edge. Gate gagal = abstain jujur, bukan
    // fail interaksi (aturan §4 kontrak; urutan keputusan mengikat).
    const establishGate = async (gate: InteractionGate, controlId: string): Promise<{ ok: boolean; why: string }> => {
      const controlSel = controlSelector(controlId);
      const readGateMetrics = () =>
        page.evaluate(({ sel, scopeSel }) => {
          const el = document.querySelector(sel);
          const scope = document.querySelector(scopeSel);
          if (!el) return null;
          const vh = window.innerHeight || 1;
          const rect = el.getBoundingClientRect();
          const visible = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
          const controlRatio = rect.height <= 0 ? 1 : visible / rect.height;
          let scopeRatio = 1;
          if (scope) {
            const srect = scope.getBoundingClientRect();
            scopeRatio = srect.height <= 0 ? 1 : Math.max(0, Math.min(srect.bottom, window.innerHeight) - Math.max(srect.top, 0)) / srect.height;
          }
          return {
            frac: (rect.top + rect.height / 2) / vh,
            controlRatio,
            scopeRatio,
            vh,
            scrollY: window.scrollY,
            maxScroll: Math.max(0, document.documentElement.scrollHeight - vh),
          };
        }, { sel: controlSel, scopeSel: scopeSelector });

      const scrollTowardGate = () =>
        page.evaluate(({ sel, anchorFrac }) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const vh = window.innerHeight || 1;
          const rect = el.getBoundingClientRect();
          const frac = (rect.top + rect.height / 2) / vh;
          const max = Math.max(0, document.documentElement.scrollHeight - vh);
          const prevY = window.scrollY;
          const target = Math.max(0, Math.min(max, Math.round(prevY + (frac - anchorFrac) * vh)));
          window.scrollTo({ top: target, behavior: 'instant' });
          return { frac, prevY, target };
        }, { sel: controlSel, anchorFrac: gate.anchorFrac });

      const probe = await scrollTowardGate();
      if (!probe) return { ok: false, why: 'kontrol tidak ada di halaman kandidat' };
      await settleControlRect(controlSel);
      let final = await readGateMetrics();
      if (!final) return { ok: false, why: 'kontrol hilang setelah gulir gate' };

      // Closed-loop refinement (maks 2 iterasi) untuk driver transform-scroll
      // non-1:1 / parallax atau scrub: bila selisih frac > 0.05 dan masih ada
      // ruang gulir, koreksi target scrollY lalu tunggu rect.top stabil lagi.
      for (let refine = 0; refine < 2 && Math.abs(final.frac - gate.anchorFrac) > 0.05; refine += 1) {
        const nextTarget = Math.max(
          0,
          Math.min(final.maxScroll, Math.round(final.scrollY + (final.frac - gate.anchorFrac) * final.vh)),
        );
        if (Math.abs(nextTarget - final.scrollY) < 2) break;
        await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), nextTarget);
        await settleControlRect(controlSel);
        const updated = await readGateMetrics();
        if (!updated) return { ok: false, why: 'kontrol hilang setelah gulir gate' };
        final = updated;
      }

      const why: string[] = [];
      if (Math.abs(final.frac - gate.anchorFrac) > GATE_FRAC_TOL) {
        why.push(`anchorFrac=${final.frac.toFixed(2)} tak tercapai (rekam ${gate.anchorFrac.toFixed(2)} ±${GATE_FRAC_TOL}; dokumen terlalu pendek atau di tepi)`);
      }
      if (final.controlRatio < Math.max(0, gate.controlRatio - GATE_RATIO_TOL)) {
        why.push(`controlRatio=${final.controlRatio.toFixed(2)} < ${gate.controlRatio.toFixed(2)}−${GATE_RATIO_TOL}`);
      }
      if (final.scopeRatio < Math.max(0, gate.scopeRatio - GATE_RATIO_TOL)) {
        why.push(`scopeRatio=${final.scopeRatio.toFixed(2)} < ${gate.scopeRatio.toFixed(2)}−${GATE_RATIO_TOL}`);
      }
      if (why.length) return { ok: false, why: why.join('; ') };
      return { ok: true, why: `gate ok (y=${Math.round(final.scrollY)}, frac=${final.frac.toFixed(2)}, cr=${final.controlRatio.toFixed(2)})` };
    };
    // Keadaan awal: gate initial wajib terpenuhi dulu; tak terpenuhi =
    // UNVERIFIED (bukan fail) — konteks pengadilan tidak bisa dibangun.
    const initialGate = graph.initialGate;
    if (initialGate) {
      // STAGE124 — jangkar gate = kontrol yang diukur saat rekam (`anchorId`).
      // Rekaman lama tanpa anchorId memakai kontrol transisi pertama seperti
      // sebelumnya (fallback dipertahankan agar trace lama tetap replay).
      const anchorId = initialGate.anchorId ?? graph.transitions[0]?.controlId ?? graph.scopeId;
      const gateResult = await establishGate(initialGate, anchorId);
      if (!gateResult.ok) {
        checks.push({ name: `interaction:${graph.id}:initial`, status: 'unverified', detail: `gate initial tidak terpenuhi: ${gateResult.why}; keadaan awal tidak diadili (R-A)` });
      } else {
        const initialActual = await readValues(graph.states[graph.initial]!);
        const initialOk = sameBehavior(initialActual, graph.states[graph.initial]!);
        add(
          `interaction:${graph.id}:initial`,
          initialOk,
          initialOk
            ? `initial state matches recorded targets; ${gateResult.why}`
            : `mismatch: ${diffBehavior(initialActual, graph.states[graph.initial]!)}`,
        );
      }
    } else {
      const initialActual = await readValues(graph.states[graph.initial]!);
      const initialOk = sameBehavior(initialActual, graph.states[graph.initial]!);
      add(
        `interaction:${graph.id}:initial`,
        initialOk,
        initialOk
          ? 'initial state matches recorded targets'
          : `mismatch: ${diffBehavior(initialActual, graph.states[graph.initial]!)}`,
      );
    }
    // Graf bisa berbentuk rantai (plan) atau graf penuh (discovery): telusuri
    // edge yang from-nya sama dengan state runtime saat ini; bila buntu,
    // NAVIGASI lewat edge yang sudah terekam (BFS), bukan menuntut urutan.
    const unverified = [...graph.transitions];
    const failed = new Set<number>();
    const edgeIndex = (edge: (typeof graph.transitions)[number]): number => graph.transitions.indexOf(edge);
    let current = (await readRuntimeState()) ?? graph.initial;
    let guard = 0;
    while (unverified.length > 0 && guard < 200) {
      guard += 1;
      const direct = unverified.findIndex(edge => edge.from === current);
      if (direct >= 0) {
        const edge = unverified.splice(direct, 1)[0]!;
        const index = edgeIndex(edge);
        // Gate replay (R-A): konteks tercatat dibangun ulang dulu; tak
        // terpenuhi = UNVERIFIED dengan alasan terukur, edge tidak diadili.
        if (edge.gate) {
          const gateResult = await establishGate(edge.gate, edge.controlId);
          if (!gateResult.ok) {
            checks.push({ name: `interaction:${graph.id}:${index}`, status: 'unverified', detail: `${edge.from} → ${edge.to}; gate tidak terpenuhi: ${gateResult.why}; edge tidak diadili (R-A)` });
            continue;
          }
        }
        let click: { note: string; y0: number };
        try { click = await clickControl(edge.controlId, !edge.gate); }
        catch (error) {
          checks.push({ name: `interaction:${graph.id}:${index}:hit-test`, status: 'fail', detail: String(error).slice(0, 1500) });
          break;
        }
        const { note, y0 } = click;
        await page.waitForTimeout((edge.frames.at(-1)?.t ?? 0) + 80);
        const state = await readRuntimeState();
        const actual = await readValues(graph.states[edge.to]!);
        const noJump = Math.abs(await page.evaluate(() => window.scrollY) - y0) <= 3;
        if (state !== edge.to || !sameBehavior(actual, graph.states[edge.to]!) || !noJump) {
          failed.add(index);
          const why: string[] = [];
          if (state !== edge.to) why.push(`state runtime=${state ?? 'null'} ≠ ${edge.to}`);
          if (!noJump) why.push('scroll melompat saat klik');
          if (!sameBehavior(actual, graph.states[edge.to]!)) why.push(diffBehavior(actual, graph.states[edge.to]!));
          checks.push({ name: `interaction:${graph.id}:${index}`, status: 'fail', detail: `${edge.from} → ${edge.to}; ${why.join('; ')}`.slice(0, 1500) });
        } else {
          const gateNote = edge.gate ? `; gate anchored` : '';
          add(`interaction:${graph.id}:${index}`, true, `${edge.from} → ${edge.to}; state=${state}; scrollStable=${noJump}${gateNote}${note}`);
        }
        current = state ?? current;
        continue;
      }
      // Buntu: cari state dari edge yang belum diverifikasi, navigasi ke sana
      // lewat edge-edge terekam (BFS).
      const wanted = new Set(unverified.map(edge => edge.from));
      const path: Array<{ controlId: string; to: string }> = [];
      const seen = new Set([current]);
      const walk = (state: string): boolean => {
        if (state !== current && wanted.has(state)) return true;
        for (const edge of graph.transitions) {
          if (edge.from !== state || seen.has(edge.to)) continue;
          seen.add(edge.to);
          path.push({ controlId: edge.controlId, to: edge.to });
          if (walk(edge.to)) return true;
          path.pop();
        }
        return false;
      };
      if (!walk(current)) {
        for (const edge of unverified) {
          checks.push({ name: `interaction:${graph.id}:${edgeIndex(edge)}`, status: 'unverified', detail: `${edge.from} → ${edge.to}; tidak ada jalur terekam dari ${current}` });
        }
        break;
      }
      let navigated = true;
      let gateAbstained = false;
      for (const step of path) {
        const edge = graph.transitions.find(e => e.from === current && e.controlId === step.controlId);
        // Edge navigasi ber-gate: bangun ulang konteksnya juga; tak
        // terpenuhi → edge tujuan UNVERIFIED (abstain jujur), bukan nav fail.
        if (edge?.gate) {
          const gateResult = await establishGate(edge.gate, step.controlId);
          if (!gateResult.ok) {
            const remaining = unverified.filter(e => e.from === step.to);
            for (const target of remaining) {
              checks.push({ name: `interaction:${graph.id}:${edgeIndex(target)}`, status: 'unverified', detail: `${target.from} → ${target.to}; gate edge navigasi (${edge.from} → ${edge.to}) tidak terpenuhi: ${gateResult.why} (R-A)` });
              unverified.splice(unverified.indexOf(target), 1);
            }
            gateAbstained = true;
            navigated = false;
            break;
          }
          try { await clickControl(step.controlId, false); }
          catch (error) {
            checks.push({ name: `interaction:${graph.id}:nav:hit-test`, status: 'fail', detail: String(error).slice(0, 1500) });
            navigated = false;
            break;
          }
        } else {
          try { await clickControl(step.controlId); }
          catch (error) {
            checks.push({ name: `interaction:${graph.id}:nav:hit-test`, status: 'fail', detail: String(error).slice(0, 1500) });
            navigated = false;
            break;
          }
        }
        await page.waitForTimeout((edge?.frames.at(-1)?.t ?? 0) + 80);
        const state = await readRuntimeState();
        if (state !== step.to) { navigated = false; break; }
        current = state;
      }
      if (!navigated) {
        if (gateAbstained) {
          for (const leftover of unverified.splice(0)) {
            checks.push({ name: `interaction:${graph.id}:${edgeIndex(leftover)}`, status: 'unverified', detail: `${leftover.from} → ${leftover.to}; jalur navigasi terhalang gate yang tidak terpenuhi (R-A)` });
          }
          break;
        }
        checks.push({ name: `interaction:${graph.id}:nav`, status: 'fail', detail: `navigasi ke state edge tersisa gagal dari ${current}` });
        break;
      }
    }
    void failed;
  }
  const runtime = await page.evaluate(() => (window as unknown as { __stdirRuntime?: { timeTracks: Record<string, { installed: boolean; played: boolean; complete: boolean }> } }).__stdirRuntime ?? null);
  if (!spec.timeTracks?.length) checks.push(classifyTimeMotion(trace));
  // R-C (docs/STAGE76_R-C_TIME_ARM.md): time-arm replay deterministik.
  // Rumus startPx SATU SUMBER dengan runtime (progress × maxScroll). Konteks
  // dibangun ulang dulu; konteks mustahil = unverified (bukan fail kanal);
  // konteks terbangun tapi track tetap mati = fail nyata.
  const TIME_ARM_ABOVE = 200;
  const TIME_ARM_THROUGH = 120;
  const TIME_ARM_GRACE_MS = 500;
  for (const track of spec.timeTracks ?? []) {
    const key = `${track.targetId}/${track.property}`;
    const status = runtime?.timeTracks[key];
    if (status?.installed && status.played && status.complete) {
      add(`time:${key}`, true, JSON.stringify(status));
      continue;
    }
    const target = await page.evaluate((id) => {
      const el = document.querySelector(`[data-node=${JSON.stringify(id)}]`);
      if (!el) return { missing: true as const };
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const rect = el.getBoundingClientRect();
      return { missing: false as const, max, docTop: Math.round(rect.top + window.scrollY), vh: window.innerHeight };
    }, track.targetId);
    if (target.missing) {
      checks.push({ name: `time:${key}`, status: 'unverified', detail: `target tidak ada di halaman kandidat; track tidak diadili (R-C)` });
      continue;
    }
    if (track.trigger?.kind === 'load') {
      checks.push({ name: `time:${key}`, status: 'unverified', detail: `track load belum dimainkan — konteks muat tidak dapat diulang dalam sesi yang sama; dilaporkan jujur (R-C): ${JSON.stringify(status)}` });
      continue;
    }
    // Rumus pemicu SATU SUMBER dengan runtime (behavior-builder): progress ≥ 1
    // = rentang nol di startPx (progress × maxScroll); progress < 1 = 'top 92%'
    // (top elemen menyentuh 92% viewport).
    const zeroRange = (track.trigger?.progress ?? 0) >= 1;
    const startPx = Math.round((track.trigger?.progress ?? 0) * target.max);
    const triggerY = zeroRange ? startPx : Math.round(target.docTop - target.vh * 0.92);
    if (triggerY < 0 || triggerY > target.max) {
      checks.push({ name: `time:${key}`, status: 'unverified', detail: `posisi pemicu ${triggerY}px di luar [0, maxScroll=${target.max}]; konteks mustahil, track tidak diadili (R-C)` });
      continue;
    }
    // Replay deterministik: dari atas pemicu, tembus ke bawahnya, tunggu
    // durasi + tenggang — rumus pemicu yang sama dengan runtime.
    await page.evaluate(({ y, above }) => window.scrollTo({ top: Math.max(0, y - above), behavior: 'instant' }), { y: triggerY, above: TIME_ARM_ABOVE });
    await page.waitForTimeout(150);
    await page.evaluate(({ y, through, max }) => window.scrollTo({ top: Math.min(max, y + through), behavior: 'instant' }), { y: triggerY, through: TIME_ARM_THROUGH, max: target.max });
    await page.waitForTimeout(track.durationMs + track.delayMs + TIME_ARM_GRACE_MS);
    const after = await page.evaluate((k) => (window as unknown as { __stdirRuntime?: { timeTracks: Record<string, { installed: boolean; played: boolean; complete: boolean }> } }).__stdirRuntime?.timeTracks[k] ?? null, key);
    add(
      `time:${key}`,
      Boolean(after?.installed && after.played && after.complete),
      `replayed@${triggerY}px (${zeroRange ? `zero-range ${startPx}px` : 'top 92%'}); ${JSON.stringify(after)}${after && !after.played ? ' — trigger mati meski konteks terbangun (defek nyata)' : after && !after.complete ? ' — dimainkan tapi belum selesai dalam tenggang' : ''}`,
    );
  }
  // ── STAGE77 (docs/STAGE77_FIXED_STAGE.md): panggung tetap + phase-parity ──
  // Inventaris dari spec (tanpa heuristik DOM): node dengan visual.canvasFrames.
  // Tiap anchor = stop px pada jadwal node; replay deterministik (gulir, settle,
  // baca fase tampak), rumus konversi stop SATU SUMBER dengan runtime
  // (raw ≤ 1 → fraksi × maxScroll; lainnya px). Konteks mustahil = unverified;
  // konteks terbangun + fase salah = fail nyata.
  {
    const stageNodes: Array<{ id: string; frames: Array<{ progress: number }> }> = [];
    const walk = (node: unknown): void => {
      const n = node as { id?: string; visual?: { canvasFrames?: Array<{ progress: number }> }; children?: unknown[] };
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n.visual?.canvasFrames) && n.visual!.canvasFrames!.length >= 2 && n.id) {
        stageNodes.push({ id: n.id, frames: n.visual!.canvasFrames! });
      }
      for (const child of n.children ?? []) walk(child);
    };
    walk(spec.root);
    if (stageNodes.length === 0) {
      checks.push({ name: 'stage: inventory', status: 'not-applicable', detail: 'no multiphase stage bound (visual.canvasFrames absent — static/scroll-only page)' });
    }
    for (const stage of stageNodes) {
      let fail = 0, unverified = 0, pass = 0;
      const notes: string[] = [];
      const stageEndTol = stageEndTolerancePx(
        await page.evaluate(() => Math.max(1, document.documentElement.scrollHeight - window.innerHeight)),
      );
      for (const frame of stage.frames) {
        const result = await page.evaluate(({ id, raw, tol }) => {
          const host = document.querySelector(`[data-node="${id}"]`);
          if (!host) return { ctx: 'missing' as const };
          const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          const anchor = raw > 0 && raw <= 1 ? Math.round(raw * max) : raw;
          if (anchor < 0) return { ctx: 'unreachable' as const, stop: anchor, max };
          // Rounding at the very end of the document: a recorded anchor within
          // the end tolerance is the same scroll position (clamped to max).
          const stop = anchor > max && anchor - max <= tol ? max : anchor;
          if (stop > max) return { ctx: 'unreachable' as const, stop: anchor, max };
          window.scrollTo({ top: stop, behavior: 'instant' });
          return { ctx: 'ok' as const, stop };
        }, { id: stage.id, raw: frame.progress, tol: stageEndTol });
        if (result.ctx === 'missing') { unverified += 1; notes.push(`stop ${frame.progress}: host hilang`); continue; }
        if (result.ctx === 'unreachable') { unverified += 1; notes.push(`stop ${frame.progress}: di luar maxScroll=${result.max}`); continue; }
        await page.waitForTimeout(150);
        const visible = await page.evaluate(({ id, stop, tol }) => {
          const host = document.querySelector(`[data-node="${id}"]`);
          const imgs = Array.from(host?.querySelectorAll<HTMLImageElement>('img[data-canvas-frame]') ?? []);
          const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
          let shown: number | null = null;
          for (const img of imgs) {
            const opacity = parseFloat(img.style.opacity || getComputedStyle(img).opacity || '0');
            if (opacity < 0.5) continue;
            const v = Number.parseFloat(img.dataset.canvasFrame ?? '');
            shown = v > 0 && v <= 1 ? Math.round(v * max) : v;
          }
          return { shown, stop, ok: shown !== null && Math.abs(shown - stop) <= tol };
        }, { id: stage.id, stop: result.stop, tol: stageEndTol });
        if (visible.ok) { pass += 1; }
        else { fail += 1; notes.push(`stop ${result.stop}: tampak=${visible.shown} ≠ anchor`); }
      }
      const status = fail > 0 ? 'fail' : unverified > 0 ? 'unverified' : 'pass';
      checks.push({
        name: `stage:${stage.id}:phase-parity`,
        status,
        detail: `anchor ${pass}/${stage.frames.length} sesuai${fail ? `; ${notes.join(' | ')}` : ''}${unverified && !fail ? `; konteks mustahil: ${notes.join(' | ')}` : ''}`,
      });
    }
  }
  return checks;
}

/**
 * Kanal waktu tanpa track terderivasi: bedakan NIHIL TERUKUR (sampling
 * berjalan, 0 ramp settled pada N run — bukti negatif, paritas dengan
 * interactionDiscovery) dari KETIADAAN PENGUKURAN (trace lama tanpa
 * timeObservations — tetap unverified, tidak boleh diklaim).
 */
export function classifyTimeMotion(trace: ProbeOutput): DemoCheck {
  if (!trace.timeObservations) {
    return { name: 'time-motion', status: 'unverified', detail: 'No early-load temporal observations.' };
  }
  const sampling = trace.metadata.timeSampling;
  const runs = sampling?.earlyExit?.completedLoadRuns ?? sampling?.completedLoadRuns ?? sampling?.runs ?? 0;
  return {
    name: 'time-motion',
    status: 'not-applicable',
    detail:
      `time channel measured: ${runs} completed load run(s), no settled entrance ramp within the ${sampling?.windowMs ?? 1500}ms window` +
      (runs === 0 ? ' (run evidence missing — treat as unverified in claims)' : ''),
  };
}

/**
 * Toleransi paritas posisi-viewport pin antar stop (px) — sama dengan kontrak
 * layout ketat (`layout-contract.ts`: 3px per sisi untuk elemen ketat).
 */
export const PIN_PARITY_TOLERANCE_PX = 3;

/** Keadaan satu simpul kandidat pada scroll akhir (demo-run `metrics`). */
export interface PinCandidateNode {
  height: number;
  position: string;
  /** Id leluhur `[data-node]` terdekat yang `position: fixed|sticky` (null = tidak ada). */
  lockedAncestor: string | null;
}

/** Kotak viewport simpul kandidat pada satu stop referensi (px). */
export interface PinStopBoxes {
  progress: number;
  boxes: Record<string, [number, number, number, number] | null>;
}

/**
 * STAGE113 — kontrak pin: setiap elemen trace yang `p:1` pada SEMUA state harus
 * terkunci-viewport di kandidat DAN mempertahankan tinggi terukurnya.
 *
 * Tiga bukti, tiga gagal yang berbeda:
 *  1. TERKUNCI. `position: fixed|sticky` sendiri, ATAU berada di dalam subtree
 *     simpul yang fixed/sticky. Turunan `absolute` di dalam induk `fixed` adalah
 *     padanan layout yang setara (svg `position:fixed` di dalam kartu fixed —
 *     shopify-winter2026 `elem_26`): sebelumnya ia dianggap mismatch hanya karena
 *     bukan `fixed` sendiri, padahal bukti pin di halaman ada (lewat induknya).
 *     Elemen yang dirender IN-FLOW (tanpa kunci sendiri maupun leluhur) tetap
 *     GAGAL — guard pin sejati tidak dilonggarkan.
 *  2. TINGGI. Tinggi render ≠ rect trace (±max(8, 20%)) → gagal (fixed men-stretch).
 *  3. PARITAS POSISI ANTAR STOP (bukti perilaku, bukan sekadar klaim CSS). Kotak
 *     viewport kandidat pada tiap stop dibandingkan dengan kotak `rendered` lengan
 *     settle referensi pada stop itu. `position: fixed` di dalam leluhur ber-transform
 *     tetap `fixed` menurut computed style tetapi IKUT TERGULIR (terukur:
 *     shopify-winter2026 nav/kanvas `y = −scrollY`) — hanya bukti perilaku yang
 *     menangkapnya. Absen (trace tanpa `settledGeometry`) → bagian ini tidak diukur.
 */
export function evaluatePinContract(
  trace: ProbeOutput,
  nodes: Record<string, PinCandidateNode | undefined>,
  stops: PinStopBoxes[] = [],
): DemoCheck {
  const name = 'pin: identity and measured height';
  const pinned = trace.elements.filter((el) => el.states.length > 1 && el.states.every((s) => s.p === 1));
  if (pinned.length === 0) {
    return { name, status: 'not-applicable', detail: 'no element is pinned in every sampled state' };
  }
  const isLockedPosition = (position: string): boolean => position === 'fixed' || position === 'sticky';
  const referenceBoxes = new Map<string, Map<number, [number, number, number, number]>>();
  for (const sample of trace.metadata.settledGeometry ?? []) {
    for (const el of pinned) {
      const rendered = sample.boxes?.[el.id]?.rendered;
      if (!rendered) continue;
      let byStop = referenceBoxes.get(el.id);
      if (!byStop) referenceBoxes.set(el.id, (byStop = new Map()));
      byStop.set(sample.progress, rendered as [number, number, number, number]);
    }
  }
  let lockedViaAncestor = 0;
  let parityCompared = 0;
  let parityMaxDrift = 0;
  const failures: string[] = [];
  for (const el of pinned) {
    const node = nodes[el.id];
    if (!node) {
      failures.push(`${el.id}: missing rendered node`);
      continue;
    }
    const lockedSelf = isLockedPosition(node.position);
    if (!lockedSelf && !node.lockedAncestor) {
      failures.push(`${el.id}: rendered in flow (${node.position}, no fixed/sticky ancestor)`);
      continue;
    }
    if (!lockedSelf) lockedViaAncestor += 1;
    const heightTolerance = Math.max(8, el.rect[3] * 0.2);
    if (Math.abs(node.height - el.rect[3]) > heightTolerance) {
      failures.push(`${el.id}: height ${Math.round(node.height)}px vs measured ${Math.round(el.rect[3])}px`);
      continue;
    }
    for (const stop of stops) {
      const reference = referenceBoxes.get(el.id)?.get(stop.progress);
      const candidate = stop.boxes[el.id];
      if (!reference || !candidate) continue;
      parityCompared += 1;
      const drift = Math.max(
        Math.abs(candidate[0] - reference[0]),
        Math.abs(candidate[1] - reference[1]),
        Math.abs(candidate[2] - reference[2]),
        Math.abs(candidate[3] - reference[3]),
      );
      parityMaxDrift = Math.max(parityMaxDrift, drift);
      if (drift > PIN_PARITY_TOLERANCE_PX) {
        failures.push(`${el.id}@${stop.progress}: viewport box [${candidate.map((v) => Math.round(v)).join(',')}] vs reference [${reference.map((v) => Math.round(v)).join(',')}]`);
      }
    }
  }
  const detail =
    `expected=${pinned.length}; locked-via-fixed-ancestor=${lockedViaAncestor}; ` +
    `viewport parity ${parityCompared} box(es) across ${stops.length} stop(s), max drift ${Math.round(parityMaxDrift * 10) / 10}px (tol ${PIN_PARITY_TOLERANCE_PX}); ` +
    `mismatched=${failures.length === 0 ? 'none' : failures.join(' | ')}`;
  return { name, status: failures.length === 0 ? 'pass' : 'fail', detail };
}

/**
 * STAGE126 — paritas lengan, diukur pada KANDIDAT: kotak s=0 elemen yang
 * terlihat di viewport (kandidat dalam keadaan diam, scroll 0) harus sama dengan
 * kotak elemen yang sama di lengan referensi (muatan segar, s=0 — geometri di
 * balik screenshot yang menjadi hakim visual). Selisih = pandangan pertama
 * kandidat berbeda dari referensi; inilah yang sebelumnya lolos diam-diam
 * (hero switchblade 346px ke kanan). Diukur pada kandidat, bukan pada rect probe:
 * pipeline memodelkan sebagian perbedaan (animasi masuk, scrub yang "terpasang"
 * setelah kembali ke atas — huruf hero sybiosme 597 di halaman utama pasca-sweep
 * tetapi 321 di kandidat dan di lengan), sehingga perbandingan rect probe vs
 * lengan menghasilkan positif palsu. Trace tanpa bukti = not-applicable.
 */
export async function evaluateCandidateArmParity(page: Page, trace: ProbeOutput): Promise<DemoCheck> {
  const name = 'candidate: arm-parity';
  const armBoxes = trace.metadata?.expandedLayout?.find((sample) => sample.progress === 0)?.parityBoxes;
  if (!armBoxes || Object.keys(armBoxes).length === 0) {
    return { name, status: 'not-applicable', detail: 'trace tanpa kotak paritas lengan (probe < STAGE126) — paritas kandidat tidak dapat diukur' };
  }
  const readBoxes = (): Promise<Record<string, [number, number, number, number]>> =>
    page
      .evaluate((ids: string[]) => {
        const out: Record<string, [number, number, number, number]> = {};
        for (const id of ids) {
          const el = document.querySelector<HTMLElement>(`[data-node=${JSON.stringify(id)}]`);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          out[id] = [r.left + window.scrollX, r.top + window.scrollY, r.width, r.height];
        }
        return out;
      }, Object.keys(armBoxes))
      .catch(() => ({}) as Record<string, [number, number, number, number]>);
  const candidate = await readBoxes();
  // Elemen yang SEDANG BERGERAK saat diam (loop ambien: gelembung, marquee) tidak
  // diadili — posisinya pada satu instan bukan kontrak geometri; dua bacaan
  // berjeda memisahkannya dari elemen statis yang salah tempat.
  await page.waitForTimeout(350);
  const later = await readBoxes();
  const inMotion = new Set<string>();
  for (const [id, rect] of Object.entries(candidate)) {
    const next = later[id];
    if (next && next.some((value, axis) => Math.abs(value - rect[axis]!) > 0.5)) inMotion.add(id);
  }
  const tags = new Map((trace.elements ?? []).map((element) => [element.id, element.tag]));
  const main = Object.entries(candidate).map(([id, rect]) => ({ id, ...(tags.get(id) ? { tag: tags.get(id)! } : {}), rect }));
  const viewport = trace.metadata?.viewport;
  const report = computeArmParity(main, armBoxes, undefined, viewport ? { width: viewport[0], height: viewport[1] } : undefined, inMotion);
  if (report.compared === 0) {
    return { name, status: 'unverified', detail: `tidak ada elemen kandidat yang berpasangan dengan lengan referensi (${report.unmatched} tanpa pasangan) — paritas tidak dapat diadili` };
  }
  const summary = describeArmParity(report);
  return report.differ === 0
    ? { name, status: 'pass', detail: summary }
    : { name, status: 'fail', detail: `pandangan pertama kandidat ≠ lengan referensi di s=0 — ${summary}` };
}
