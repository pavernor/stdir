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
 * Yang diadili: elemen TERLIHAT di viewport s=0 lengan dan terlayar di kedua
 * sisi. Kotak halaman utama = pose diam s=0 (settledGeometry), karena rect prune
 * bisa menangkap keadaan pra-animasi-masuk (huruf hero sybiosme 597 → 321) yang
 * direkam sebagai timeTrack dan dirender kandidat dengan benar. Selisih elemen di
 * luar viewport s=0 hanya informasi: keadaan di bawah lipatan boleh
 * riwayat-dependent di situs (pill switchblade) dan diadili per stop lain.
 *
 * Murni (tanpa dependensi) — dipakai probe (log + metadata) dan evaluator.
 */
export interface ArmBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArmParityEntry {
  id: string;
  tag?: string;
  delta: [number, number, number, number];
  arm: ArmBox;
  main: [number, number, number, number];
}

export interface ArmParityReport {
  /** Elemen halaman utama yang kotak lengan-referensinya ditemukan dan terlayar di kedua sisi. */
  compared: number;
  /** Dari itu, elemen yang terlihat di viewport s=0 lengan (denumerator pengadilan). */
  visibleCompared: number;
  /** Elemen halaman utama tanpa pasangan di lengan (belum dirender / selector tak stabil). */
  unmatched: number;
  /**
   * Elemen berpasangan yang belum terlayar di lengan (lebar/tinggi 0 pada muatan
   * segar — SVG lazy nesilnoble) — tidak dapat dibandingkan, bukan selisih.
   */
  notLaidOut: number;
  /** Elemen yang dikecualikan pemanggil (mis. sedang bergerak saat diam — animasi ambien): posisinya bukan kontrak geometri. */
  excluded: number;
  /**
   * Elemen TERLIHAT di viewport s=0 lengan yang berselisih > toleransi — inilah
   * yang diadili: hanya kotak di dalam viewport yang dirujuk oleh screenshot
   * referensi s=0.
   */
  differ: number;
  /**
   * Elemen berselisih di luar viewport s=0 — informasi, bukan kegagalan: keadaan
   * elemen di bawah lipatan boleh riwayat-dependent di situs (pill section
   * switchblade bertukar posisi setelah dilewati) dan diadili per stop lain.
   */
  differOffScreen: number;
  /** Jumlah elemen terlihat berselisih per sumbu (> toleransi). */
  byAxis: { x: number; y: number; w: number; h: number };
  maxAbs: { x: number; y: number; w: number; h: number };
  /** Toleransi px yang dipakai. */
  tolerancePx: number;
  /** Viewport s=0 yang dipakai memilah terlihat / di luar lipatan (tanpa ini semua elemen dianggap terlihat). */
  viewport?: { width: number; height: number };
  /** 8 elemen TERLIHAT berselisih terbesar (bukti untuk laporan). */
  top: ArmParityEntry[];
  /** 4 elemen di luar viewport berselisih terbesar (informasi). */
  topOffScreen: ArmParityEntry[];
}

export const ARM_PARITY_TOLERANCE_PX = 2;
const TOP_LIMIT = 8;
const TOP_OFF_SCREEN_LIMIT = 4;

const round1 = (value: number): number => Math.round(value * 10) / 10;
const largest = (entry: ArmParityEntry): number => Math.max(...entry.delta.map(Math.abs));

export function computeArmParity(
  main: Array<{ id: string; tag?: string; rect: [number, number, number, number] }>,
  armBoxes: Record<string, ArmBox> | undefined | null,
  tolerancePx = ARM_PARITY_TOLERANCE_PX,
  viewport?: { width: number; height: number },
  exclude?: Set<string>,
): ArmParityReport {
  const report: ArmParityReport = {
    compared: 0,
    visibleCompared: 0,
    unmatched: 0,
    notLaidOut: 0,
    excluded: 0,
    differ: 0,
    differOffScreen: 0,
    byAxis: { x: 0, y: 0, w: 0, h: 0 },
    maxAbs: { x: 0, y: 0, w: 0, h: 0 },
    tolerancePx,
    ...(viewport ? { viewport } : {}),
    top: [],
    topOffScreen: [],
  };
  const onScreen: ArmParityEntry[] = [];
  const offScreen: ArmParityEntry[] = [];
  for (const element of main) {
    const arm = armBoxes?.[element.id];
    if (!arm || !element.rect) {
      report.unmatched += 1;
      continue;
    }
    if (exclude?.has(element.id)) {
      report.excluded += 1;
      continue;
    }
    if (arm.w < 0.5 || arm.h < 0.5 || element.rect[2] < 0.5 || element.rect[3] < 0.5) {
      report.notLaidOut += 1;
      continue;
    }
    report.compared += 1;
    const visible = !viewport || (arm.y < viewport.height && arm.y + arm.h > 0 && arm.x < viewport.width && arm.x + arm.w > 0);
    if (visible) report.visibleCompared += 1;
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
      if (magnitude > tolerancePx) differs = true;
    });
    if (!differs) continue;
    const entry: ArmParityEntry = { id: element.id, ...(element.tag ? { tag: element.tag } : {}), delta, arm, main: element.rect };
    if (!visible) {
      offScreen.push(entry);
      continue;
    }
    onScreen.push(entry);
    (['x', 'y', 'w', 'h'] as const).forEach((axis, index) => {
      if (Math.abs(delta[index]!) > tolerancePx) report.byAxis[axis] += 1;
    });
  }
  onScreen.sort((a, b) => largest(b) - largest(a));
  offScreen.sort((a, b) => largest(b) - largest(a));
  report.differ = onScreen.length;
  report.differOffScreen = offScreen.length;
  report.top = onScreen.slice(0, TOP_LIMIT);
  report.topOffScreen = offScreen.slice(0, TOP_OFF_SCREEN_LIMIT);
  return report;
}

/** Ringkasan satu baris untuk log probe dan detail check evaluator. */
export function describeArmParity(report: ArmParityReport): string {
  const axes = `x=${report.byAxis.x} y=${report.byAxis.y} w=${report.byAxis.w} h=${report.byAxis.h}`;
  const worst = report.top
    .slice(0, 4)
    .map((entry) => `${entry.id}<${entry.tag ?? '?'}> Δ[${entry.delta.join(',')}]`)
    .join('; ');
  const offScreen = report.differOffScreen
    ? `; ${report.differOffScreen} elemen lain berselisih di luar viewport s=0 (riwayat-dependent di bawah lipatan — tidak diadili di sini)`
    : '';
  return (
    `${report.differ}/${report.visibleCompared} elemen terlihat di s=0 berselisih >${report.tolerancePx}px dengan lengan referensi ` +
    `(${report.compared} dibandingkan; ${report.unmatched} tanpa pasangan${report.notLaidOut ? `, ${report.notLaidOut} belum terlayar di lengan` : ''}${report.excluded ? `, ${report.excluded} sedang bergerak (tidak diadili)` : ''}; per sumbu ${axes}; maks |Δ| x=${report.maxAbs.x} y=${report.maxAbs.y} w=${report.maxAbs.w} h=${report.maxAbs.h})` +
    offScreen +
    (worst ? ` — ${worst}` : '')
  );
}
