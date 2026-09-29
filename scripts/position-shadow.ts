/**
 * Kontrak pengukuran A — mode bayangan (docs/MEASUREMENT_CONTRACT.md §4).
 *
 * Membandingkan fakta anchoring milik SENSOR (computed `position` per-frame,
 * dibaca langsung dari trace-v3.jsonl mentah — data yang selama ini dibuang
 * bridge) dengan klasifikasi mekanisme BUILDER (layout.position pada stdir
 * yang dibangun ulang dengan default saat ini) untuk kohort dev/regresi.
 *
 * Tidak mengubah builder/evaluator sama sekali. Ini bukti perbandingan untuk
 * keputusan STAGE73: kapan klasifikasi boleh beralih dari inferensi
 * trajektori ke fakta sensor, dan kasus mana yang harus dijaga guard.
 *
 * Pemakaian:
 *   npx tsx scripts/position-shadow.ts [--sites a,b] \
 *     [--out runs/stage73/position-shadow.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildSTDIR } from '../src/dsl/build-stdir.js';

const SITES: Record<string, { raw: string; bridged: string }> = {
  'mux-home': {
    raw: 'runs/site-vai-hold/mux-home/trace-v3.jsonl',
    bridged: 'runs/demo-vai-hold/mux-home/trace.json',
  },
  'written-in-the-stars': {
    raw: 'runs/site-vai-hold/written-in-the-stars/trace-v3.jsonl',
    bridged: 'runs/demo-vai-hold/written-in-the-stars/trace.json',
  },
  'moremedia-r': {
    raw: 'runs/site-vai-c/moremedia-r/trace-v3.jsonl',
    bridged: 'runs/demo-vai-c/moremedia-r/trace.json',
  },
  wearecollins: {
    raw: 'runs/site-vai-c/wearecollins/trace-v3.jsonl',
    bridged: 'runs/demo-vai-c/wearecollins/trace.json',
  },
  foodnia: {
    raw: 'runs/site-vai-c/foodnia/trace-v3.jsonl',
    bridged: 'runs/demo-vai-c/foodnia/trace.json',
  },
};

interface SensorRecord {
  first: string;
  values: Set<string>;
  switches: Array<{ fid: number; from: string; to: string }>;
}

async function scanSensor(rawPath: string): Promise<Map<string, SensorRecord>> {
  const byPath = new Map<string, SensorRecord>();
  const lastSeen = new Map<string, string | null>();
  const seen = new Set<string>();
  // CATATAN KONTRAK: sensor memancarkan U+2028/U+2029 mentah di dalam string
  // teks (valid JSON, tapi readline Node memecah baris di sana — mux-home
  // "Staff Software Engineer + ␨…"). Split manual di \n saja, seperti bridge
  // Python yang selama ini satu-satunya konsumen yang benar.
  const processLine = (raw: string) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.trim()) return;
    let rec: any;
    try { rec = JSON.parse(line); } catch { return; }
    if (rec.type !== 'FRAME') return;
    const fid = rec.fid ?? 0;
    for (const node of rec.nodes ?? []) {
      const q = node.q;
      if (q === undefined) continue;
      const pos: string | null = node.s?.position ?? null; // null = static
      if (!seen.has(q)) {
        // Observasi pertama = kondisi awal, bukan switch. Elemen yang
        // non-static sejak frame 0 tidak punya peristiwa aktivasi teramati.
        seen.add(q);
        lastSeen.set(q, pos);
        if (pos) byPath.set(q, { first: pos, values: new Set([pos]), switches: [] });
        continue;
      }
      const prev = lastSeen.get(q) ?? null;
      if (prev === pos) continue;
      // Perubahan SETELAH observasi pertama: aktivasi (static→non-static,
      // hanya bila sempat teramati statik dulu), pergantian nilai, dan
      // kembali ke static.
      const rec2 = byPath.get(q) ?? { first: pos!, values: new Set<string>(), switches: [] };
      if (pos) rec2.values.add(pos);
      rec2.switches.push({ fid, from: prev ?? 'static', to: pos ?? 'static' });
      lastSeen.set(q, pos);
      byPath.set(q, rec2);
    }
  };
  let buf = '';
  for await (const chunk of fs.createReadStream(rawPath, 'utf8')) {
    buf += chunk as string;
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      processLine(buf.slice(0, idx));
      buf = buf.slice(idx + 1);
    }
  }
  if (buf.trim()) processLine(buf);
  return byPath;
}

function specPositions(spec: any): Map<string, string> {
  const out = new Map<string, string>();
  const rec = (n: any) => {
    if (n && typeof n === 'object') {
      const pos = n.layout?.position;
      const id = String(n.id ?? '').replace(/#.*$/, '');
      if (id && pos) out.set(id, pos);
      for (const c of n.children ?? []) rec(c);
    }
  };
  rec(spec.root);
  return out;
}

/** Leluhur non-static terdekat menurut sensor (path q). */
function sensorAncestor(q: string, sensor: Map<string, SensorRecord>): string | null {
  let p = q.includes('.') ? q.slice(0, q.lastIndexOf('.')) : null;
  while (p) {
    if (sensor.has(p)) return p;
    p = p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : null;
  }
  return null;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const sitesFlag = argv.indexOf('--sites');
  const wanted = sitesFlag >= 0 ? argv[sitesFlag + 1]!.split(',') : Object.keys(SITES);
  const outFlag = argv.indexOf('--out');
  const outPath = outFlag >= 0 ? argv[outFlag + 1]! : 'runs/stage73/position-shadow.json';

  // Merge dengan hasil yang ada (pola vai-heldout): run per-situs tidak
  // boleh menghapus situs lain.
  const results: Record<string, any> = fs.existsSync(outPath)
    ? JSON.parse(fs.readFileSync(outPath, 'utf8'))
    : { generatedAt: new Date().toISOString(), stage: 'contract-A-shadow', sites: {} };
  results.generatedAt = new Date().toISOString();
  results.stage = 'contract-A-shadow';
  results.sites = results.sites ?? {};

  for (const slug of wanted) {
    const cfg = SITES[slug];
    if (!cfg) { console.error(`[shadow] situs tak dikenal: ${slug}`); continue; }
    console.log(`[shadow] ${slug}: memindai sensor mentah ...`);
    const sensor = await scanSensor(cfg.raw);
    console.log(`[shadow] ${slug}: ${sensor.size} simpul non-static menurut sensor`);

    console.log(`[shadow] ${slug}: membangun ulang spec (default saat ini) ...`);
    const trace = JSON.parse(fs.readFileSync(cfg.bridged, 'utf8'));
    const { spec } = buildSTDIR(structuredClone(trace), { slugDir: path.dirname(cfg.bridged) });
    const specPos = specPositions(spec);
    console.log(`[shadow] ${slug}: ${specPos.size} simpul ber-layout.position di spec`);

    // Cross-tab pada id bersama (id spec = 'q<path>').
    const cross: Record<string, number> = {};
    const disagreements: any[] = [];
    const switches: any[] = [];
    for (const [q, srec] of sensor) {
      const id = `q${q}`;
      const sp = specPos.get(id) ?? 'static';
      const key = `sensor=${srec.first}|spec=${sp}`;
      cross[key] = (cross[key] ?? 0) + 1;
      // Keturunan fixed/sticky yang diemisikan absolute = by design (root-only);
      // yang perlu diperiksa adalah AKAR sensor-fixed/sticky yang TIDAK
      // menjadi fixed/sticky di spec.
      const anc = sensorAncestor(q, sensor);
      const ancFixed = anc !== null && (sensor.get(anc)!.values.has('fixed') || sensor.get(anc)!.values.has('sticky'));
      const isAnchoredRoot = !ancFixed;
      if (isAnchoredRoot && (srec.values.has('fixed') || srec.values.has('sticky')) && sp !== srec.first && sp !== 'fixed' && sp !== 'sticky') {
        disagreements.push({ id, tag: q, sensorFirst: srec.first, sensorValues: [...srec.values], spec: sp });
      }
      if (srec.switches.length > 0) {
        switches.push({ id, sensorFirst: srec.first, spec: sp, switches: srec.switches });
      }
    }
    // Sebaliknya: spec fixed/sticky yang TIDAK didukung sensor (inferensi
    // mengklaim anchoring tanpa bukti position — kelas risiko FP).
    const unsupported: string[] = [];
    for (const [id, sp] of specPos) {
      if (sp !== 'fixed' && sp !== 'sticky') continue;
      const q = id.slice(1);
      const srec = sensor.get(q);
      if (!srec || (!srec.values.has('fixed') && !srec.values.has('sticky'))) unsupported.push(id);
    }

    const siteRes = {
      sensorNonStatic: sensor.size,
      specPositioned: specPos.size,
      crossTab: cross,
      anchoredRootDisagreements: disagreements.slice(0, 40),
      anchoredRootDisagreementCount: disagreements.length,
      specAnchoredWithoutSensorSupport: unsupported.slice(0, 40),
      specAnchoredWithoutSensorSupportCount: unsupported.length,
      sensorPositionSwitches: switches.slice(0, 40),
      sensorPositionSwitchCount: switches.length,
    };
    (results.sites as Record<string, any>)[slug] = siteRes;
    console.log(`[shadow] ${slug}: akar-anchored disagree=${siteRes.anchoredRootDisagreementCount}, spec-tanpa-dukung-sensor=${siteRes.specAnchoredWithoutSensorSupportCount}, switch-position=${siteRes.sensorPositionSwitchCount}`);
    if (slug === 'written-in-the-stars') {
      const q14 = sensor.get('0.1.14');
      console.log(`[shadow]   q0.1.14 (TP residu anchorFlow): sensor=${q14 ? JSON.stringify({ first: q14.first, values: [...q14.values], switches: q14.switches.length }) : 'tidak ada di sensor map'}; spec=${specPos.get('q0.1.14') ?? 'static'}`);
    }
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(`[shadow] hasil → ${outPath}`);
  const sha = (o: any): string => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
  console.log(`[shadow] sidik jari hasil: ${sha(results)}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
