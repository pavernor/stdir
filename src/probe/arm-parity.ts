/**
 * STAGE126 — Paritas lengan: geometri s=0 halaman utama (rect prune, dibaca
 * SETELAH pre-sweep) vs kotak elemen yang sama pada lengan referensi (muatan
 * segar, s=0, setelah stabil — saat frame referensi s=0 dipotret).
 *
 * Mengapa: kandidat dibangun dari geometri halaman utama, tetapi diadili
 * terhadap screenshot lengan referensi. Bila kedua lengan mengukur dunia yang
 * berbeda (situs yang keadaan scroll-nya riwayat-dependent: pinned hero
 * switchblade tertinggal di x=636 setelah lompatan pre-sweep, padahal muatan
 * segar x=290), kandidat setia merekonstruksi dunia basi dan pemeriksaan layout
 * tetap lolos — karena membandingkan kandidat dengan trace dari dunia basi itu
 * sendiri. Paritas lengan mendeteksi ini langsung dari bukti trace.
 *
 * Elemen dijodohkan lewat selector path DOM (`nodeBindings`), bukan id prune:
 * id prune lengan referensi diurutkan dari DOM-nya sendiri (dipangkas lebih
 * awal, sebelum konten lazy), sehingga `elem_N` bisa bergeser antar lengan.
 *
 * Murni (tanpa dependensi) — dipakai probe (log + metadata) dan evaluator.
 */
export interface ArmBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArmParityReport {
  /** Elemen halaman utama yang kotak lengan-referensinya ditemukan. */
  compared: number;
  /** Elemen halaman utama tanpa pasangan di lengan (belum dirender / selector tak stabil). */
  unmatched: number;
  /** Elemen dengan selisih > toleransi pada sumbu mana pun. */
  differ: number;
  /** Jumlah elemen berselisih per sumbu (> toleransi). */
  byAxis: { x: number; y: number; w: number; h: number };
  maxAbs: { x: number; y: number; w: number; h: number };
  /** Toleransi px yang dipakai. */
  tolerancePx: number;
  /** 8 elemen berselisih terbesar (bukti untuk laporan). */
  top: Array<{ id: string; tag?: string; delta: [number, number, number, number]; arm: ArmBox; main: [number, number, number, number] }>;
}

export const ARM_PARITY_TOLERANCE_PX = 2;
const TOP_LIMIT = 8;

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function computeArmParity(
  main: Array<{ id: string; tag?: string; rect: [number, number, number, number] }>,
  armBoxes: Record<string, ArmBox> | undefined | null,
  tolerancePx = ARM_PARITY_TOLERANCE_PX,
): ArmParityReport {
  const report: ArmParityReport = {
    compared: 0,
    unmatched: 0,
    differ: 0,
    byAxis: { x: 0, y: 0, w: 0, h: 0 },
    maxAbs: { x: 0, y: 0, w: 0, h: 0 },
    tolerancePx,
    top: [],
  };
  const differing: ArmParityReport['top'] = [];
  for (const element of main) {
    const arm = armBoxes?.[element.id];
    if (!arm || !element.rect) {
      report.unmatched += 1;
      continue;
    }
    report.compared += 1;
    const delta: [number, number, number, number] = [
      round1(arm.x - element.rect[0]),
      round1(arm.y - element.rect[1]),
      round1(arm.w - element.rect[2]),
      round1(arm.h - element.rect[3]),
    ];
    let differs = false;
    (['x', 'y', 'w', 'h'] as const).forEach((axis, index) => {
      const magnitude = Math.abs(delta[index]!);
      report.maxAbs[axis] = Math.max(report.maxAbs[axis], round1(magnitude));
      if (magnitude > tolerancePx) {
        report.byAxis[axis] += 1;
        differs = true;
      }
    });
    if (!differs) continue;
    report.differ += 1;
    differing.push({ id: element.id, ...(element.tag ? { tag: element.tag } : {}), delta, arm, main: element.rect });
  }
  differing.sort((a, b) => Math.max(...b.delta.map(Math.abs)) - Math.max(...a.delta.map(Math.abs)));
  report.top = differing.slice(0, TOP_LIMIT);
  return report;
}

/** Ringkasan satu baris untuk log probe dan detail check evaluator. */
export function describeArmParity(report: ArmParityReport): string {
  const axes = `x=${report.byAxis.x} y=${report.byAxis.y} w=${report.byAxis.w} h=${report.byAxis.h}`;
  const worst = report.top
    .slice(0, 4)
    .map((entry) => `${entry.id}<${entry.tag ?? '?'}> Δ[${entry.delta.join(',')}]`)
    .join('; ');
  return (
    `${report.differ}/${report.compared} elemen berselisih >${report.tolerancePx}px dengan lengan referensi di s=0 ` +
    `(${report.unmatched} tanpa pasangan; per sumbu ${axes}; maks |Δ| x=${report.maxAbs.x} y=${report.maxAbs.y} w=${report.maxAbs.w} h=${report.maxAbs.h})` +
    (worst ? ` — ${worst}` : '')
  );
}
