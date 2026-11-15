import type { Page } from 'playwright';
import type { ProbeOutput } from '../probe/types.js';
import type { STDIRSpec } from '../dsl/types.js';
import type { BehaviorValue } from '../probe/behavior-types.js';
import { diffBehavior, sameBehavior } from '../probe/interactions.js';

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
    const initialActual = await readValues(graph.states[graph.initial]!);
    const initialOk = sameBehavior(initialActual, graph.states[graph.initial]!);
    add(
      `interaction:${graph.id}:initial`,
      initialOk,
      initialOk
        ? 'initial state matches recorded targets'
        : `mismatch: ${diffBehavior(initialActual, graph.states[graph.initial]!)}`,
    );
    const scopeSelector = `[data-node=${JSON.stringify(graph.scopeId)}]`;
    const readRuntimeState = () => page.locator(scopeSelector).getAttribute('data-behavior-state');
    const controlSelector = (id: string) => `[data-node=${JSON.stringify(id)}]`;
    const settleScroll = async (): Promise<number> => {
      let y = -1;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const value = await page.evaluate(() => window.scrollY);
        if (value === y) break;
        y = value;
        await page.waitForTimeout(80);
      }
      return y;
    };
    const clickControl = async (id: string): Promise<{ note: string; y0: number }> => {
      const selector = controlSelector(id);
      await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center', inline: 'nearest' }), selector);
      const y0 = await settleScroll();
      await page.locator(selector).click({ timeout: 3000 });
      return { note: ' (native hit-test; no DOM repair)', y0 };
    };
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
        let click: { note: string; y0: number };
        try { click = await clickControl(edge.controlId); }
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
          add(`interaction:${graph.id}:${index}`, true, `${edge.from} → ${edge.to}; state=${state}; scrollStable=${noJump}${note}`);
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
      for (const step of path) {
        const edge = graph.transitions.find(e => e.from === current && e.controlId === step.controlId);
        try { await clickControl(step.controlId); }
        catch (error) {
          checks.push({ name: `interaction:${graph.id}:nav:hit-test`, status: 'fail', detail: String(error).slice(0, 1500) });
          navigated = false;
          break;
        }
        await page.waitForTimeout((edge?.frames.at(-1)?.t ?? 0) + 80);
        const state = await readRuntimeState();
        if (state !== step.to) { navigated = false; break; }
        current = state;
      }
      if (!navigated) {
        checks.push({ name: `interaction:${graph.id}:nav`, status: 'fail', detail: `navigasi ke state edge tersisa gagal dari ${current}` });
        break;
      }
    }
    void failed;
  }
  const runtime = await page.evaluate(() => (window as unknown as { __stdirRuntime?: { timeTracks: Record<string, { installed: boolean; played: boolean; complete: boolean }> } }).__stdirRuntime ?? null);
  if (!spec.timeTracks?.length) checks.push(classifyTimeMotion(trace));
  for (const track of spec.timeTracks ?? []) {
    const key = `${track.targetId}/${track.property}`;
    const status = runtime?.timeTracks[key];
    add(`time:${key}`, Boolean(status?.installed && status.played && status.complete), status ? JSON.stringify(status) : 'missing runtime evidence');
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
