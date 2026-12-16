/**
 * STAGE126 — Paritas lengan: pose diam s=0 halaman utama (settledGeometry,
 * bukan rect prune) vs kotak elemen yang sama pada lengan referensi (muatan
 * segar, s=0 — geometri di balik screenshot hakim visual).
 *
 * Mengapa: kandidat dibangun dari geometri halaman utama, tetapi diadili
 * terhadap screenshot lengan referensi. Bila kedua lengan mengukur dunia yang
 * berbeda (keadaan scroll riwayat-dependent: pinned hero switchblade tertinggal
 * di x=636 setelah lompatan, padahal muatan segar x=290), kandidat merekonstruksi
 * dunia basi dan pemeriksaan layout tetap lolos — ia membandingkan kandidat
 * dengan trace dari dunia basi itu sendiri. Paritas lengan mendeteksi ini dari
 * bukti trace, bukan dari render kandidat: selisih kandidat vs lengan saat
 * kedua lengan sudah sepakat adalah drift kompilator (tugas layout/visual),
 * bukan dunia basi.
 *
 * Elemen dijodohkan lewat selector path DOM (`nodeBindings`), bukan id prune.
 *
 * Yang diadili: elemen TERLIHAT di viewport s=0 lengan, terlayar di kedua sisi,
 * dan merupakan kontrak pose (lihat `classifyArmParityExclusions`). Selisih di
 * luar viewport s=0 hanya informasi (pill switchblade bertukar setelah dilewati).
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

export interface LazyHeightParityInfo {
  /** Rentang scroll lengan referensi di s=0 sebelum hidrasi lazy (muatan segar). */
  scrollRangeBefore: number;
  /** Rentang scroll lengan referensi setelah hydration pass pasca-screenshot. */
  scrollRangeAfter: number;
  /** Rentang scroll acuan dari halaman utama (pasca pre-sweep). */
  expectRange: number;
  /** Jumlah elemen halaman utama berpasangan di s=0 sebelum hidrasi. */
  cleanMatched: number;
  /** Jumlah elemen halaman utama berpasangan setelah sinkronisasi lazy-mount. */
  hydratedMatched: number;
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
  /** Elemen yang dikecualikan pemanggil (bukan kontrak pose — lihat classifyArmParityExclusions). */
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
  /** STAGE128G: bukti sinkronisasi lazy-mount pasca-screenshot di lengan s=0 (bila aktif). */
  lazyHeightParity?: LazyHeightParityInfo;
  /** 8 elemen TERLIHAT berselisih terbesar (bukti untuk laporan). */
  top: ArmParityEntry[];
  /** 4 elemen di luar viewport berselisih terbesar (informasi). */
  topOffScreen: ArmParityEntry[];
}

export const ARM_PARITY_TOLERANCE_PX = 2;
const TOP_LIMIT = 8;
const TOP_OFF_SCREEN_LIMIT = 4;
/** Gerak di jendela load di atas ini = tidak ada pose diam untuk diadili. */
const RESTLESS_MIN_PX = 8;
/** Skala ambien: kedua sumbu tumbuh bersama, lebih besar dari salah-layout beberapa px. */
const SCALE_MIN_DELTA_PX = 8;
const SCALE_MIN_RATIO = 1.5;
const SCALE_ISOTROPY = 0.2;
/** Cangkang dokumen: lebih tinggi dari 1.5 viewport, bukan seksi lipatan. */
const SHELL_HEIGHT_FACTOR = 1.5;
/** Dekorasi penunjuk: kecil, tidak menerima tetikus, melompat lintas halaman. */
const POINTER_MAX_SIDE_PX = 96;
/** Pengikut kursor fixed (`position: fixed` + `pointer-events: none`): lingkaran/pill hingga 180px. */
const FIXED_POINTER_MAX_SIDE_PX = 180;
const POINTER_MIN_JUMP_PX = 400;

const round1 = (value: number): number => Math.round(value * 10) / 10;
const largest = (entry: ArmParityEntry): number => Math.max(...entry.delta.map(Math.abs));

/**
 * STAGE128G: Gabungkan kotak paritas lengan s=0 dari muatan segar (`clean`) dan
 * hasil sinkronisasi lazy-mount pasca-screenshot (`hydrated`):
 *  - Seluruh elemen yang SUDAH terlihat di viewport s=0 pada muatan segar WAJIB
 *    mempertahankan kotak `clean` agar deteksi dunia basi di atas lipatan
 *    (STAGE126, mis. hero switchblade x=636 vs 290) tetap 100% tajam;
 *  - Elemen lazy-mounted (belum ada di `clean`), belum terlayar (`w/h < 0.5`),
 *    atau berada di luar viewport s=0 yang bergeser akibat pertumbuhan tinggi
 *    dokumen (`+1.649px`) disinkronkan dari `hydrated` (selama kotak `hydrated`
 *    untuk elemen off-screen tidak tiba-tiba masuk viewport akibat gagal balik).
 */
export function mergeLazyZeroParityBoxes<T extends ArmBox>(
  clean: Record<string, T>,
  hydrated: Record<string, T>,
  viewport: { width: number; height: number },
): Record<string, T> {
  const isLaidOut = (b: ArmBox): boolean => b.w >= 0.5 && b.h >= 0.5;
  const isOnScreen = (b: ArmBox): boolean =>
    isLaidOut(b) &&
    b.y < viewport.height &&
    b.y + b.h > 0 &&
    b.x < viewport.width &&
    b.x + b.w > 0;

  const out: Record<string, T> = { ...clean };
  for (const [id, hBox] of Object.entries(hydrated)) {
    const cBox = clean[id];
    if (cBox && isOnScreen(cBox)) {
      // Otoritas muatan segar di atas lipatan tidak pernah ditimpa.
      continue;
    }
    if (!cBox || !isLaidOut(cBox)) {
      if (isLaidOut(hBox)) out[id] = hBox;
      continue;
    }
    // Elemen off-screen pada clean load: terima kotak pasca-hidrasi bila tetap
    // off-screen dan terlayar (menghilangkan drift -1649px akibat lazy-mount).
    if (isLaidOut(hBox) && !isOnScreen(hBox)) {
      out[id] = hBox;
    }
  }
  return out;
}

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
      // maks |Δ| melaporkan yang DIADILI (terlihat). Selisih di luar viewport
      // boleh ribuan px (pill, klon di bawah lipatan) dan bukan sinyal kontrak.
      if (visible) report.maxAbs[axis] = Math.max(report.maxAbs[axis], round1(magnitude));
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
  const lazySync = report.lazyHeightParity
    ? ` [lazy-sync: range ${report.lazyHeightParity.scrollRangeBefore}→${report.lazyHeightParity.scrollRangeAfter}px, matched ${report.lazyHeightParity.cleanMatched}→${report.lazyHeightParity.hydratedMatched}]`
    : '';
  return (
    `${report.differ}/${report.visibleCompared} elemen terlihat di s=0 berselisih >${report.tolerancePx}px dengan lengan referensi ` +
    `(${report.compared} dibandingkan; ${report.unmatched} tanpa pasangan${report.notLaidOut ? `, ${report.notLaidOut} belum terlayar di lengan` : ''}${report.excluded ? `, ${report.excluded} dikecualikan (bukan kontrak pose)` : ''}; per sumbu ${axes}; maks |Δ| x=${report.maxAbs.x} y=${report.maxAbs.y} w=${report.maxAbs.w} h=${report.maxAbs.h})` +
    offScreen +
    lazySync +
    (worst ? ` — ${worst}` : '')
  );
}

export interface ArmParityExclusionCounts {
  restless: number;
  scale: number;
  shell: number;
  pointer: number;
}

export interface ArmParityExclusionInput {
  /** `pe`/`pos` = gaya padat di trace; `pointerEvents`/`position` = gaya terhitung pruner, sebelum dipadatkan. */
  elements: Array<{ id: string; style?: { pe?: 'none' | 'auto'; pointerEvents?: string; pos?: string; position?: string } }>;
  main: Array<{ id: string; rect: [number, number, number, number] }>;
  armBoxes: Record<string, ArmBox> | undefined | null;
  /** Jendela waktu load: x/y relatif terhadap awal jendela. Rentang = amplitudo gerak. */
  observations?: Array<{ targetId: string; trigger: { kind: string }; samples: Array<{ x: number; y: number }> }>;
  viewport?: { width: number; height: number };
  tolerancePx?: number;
}

const finiteRange = (values: number[]): number => {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length < 2) return 0;
  return Math.max(...finite) - Math.min(...finite);
};

/**
 * STAGE126 — elemen yang bukan kontrak pose scroll, jadi selisih dua snapshot
 * bukan bukti dunia basi.
 *
 * Diukur, bukan ditebak per situs: gelembung lume-land tumbuh isotropik
 * (19px vs 156px) di dua muatan; `body` hanya beda tinggi 14px; label kursor
 * nesilnoble (`pointer-events: none`, 22×24) mendarat 3430px dari posisi
 * tetikus muatan lain; overlay noise-nya bergerak 700px di jendela load.
 * Hero switchblade (400×220, geser 346px, diam saat load) tidak masuk satu
 * pun kelas ini — itulah yang diadili.
 */
export function classifyArmParityExclusions(input: ArmParityExclusionInput): { ids: Set<string>; counts: ArmParityExclusionCounts } {
  const tolerancePx = input.tolerancePx ?? ARM_PARITY_TOLERANCE_PX;
  const ids = new Set<string>();
  const counts: ArmParityExclusionCounts = { restless: 0, scale: 0, shell: 0, pointer: 0 };
  const styleOf = new Map(input.elements.map((element) => [element.id, element.style]));
  const motionOf = new Map<string, number>();
  for (const observation of input.observations ?? []) {
    if (observation.trigger.kind !== 'load') continue;
    const id = observation.targetId.replace(/__wrap$/, '');
    const amplitude = Math.max(
      finiteRange(observation.samples.map((sample) => sample.x)),
      finiteRange(observation.samples.map((sample) => sample.y)),
    );
    motionOf.set(id, Math.max(motionOf.get(id) ?? 0, amplitude));
  }
  const viewport = input.viewport;
  for (const element of input.main) {
    const arm = input.armBoxes?.[element.id];
    if (!arm || !element.rect) continue;
    const [x, y, w, h] = element.rect;
    const dx = Math.abs(arm.x - x);
    const dy = Math.abs(arm.y - y);
    const dw = Math.abs(arm.w - w);
    const dh = Math.abs(arm.h - h);
    if ((motionOf.get(element.id) ?? 0) > RESTLESS_MIN_PX) {
      ids.add(element.id);
      counts.restless += 1;
      continue;
    }
    const minW = Math.min(arm.w, w);
    const minH = Math.min(arm.h, h);
    if (minW >= 0.5 && minH >= 0.5 && dw > SCALE_MIN_DELTA_PX && dh > SCALE_MIN_DELTA_PX) {
      const ratioW = Math.max(arm.w, w) / minW;
      const ratioH = Math.max(arm.h, h) / minH;
      const isotropic = Math.abs(dw - dh) / Math.max(dw, dh) <= SCALE_ISOTROPY;
      if (ratioW >= SCALE_MIN_RATIO && ratioH >= SCALE_MIN_RATIO && isotropic) {
        ids.add(element.id);
        counts.scale += 1;
        continue;
      }
    }
    if (
      viewport &&
      Math.abs(x) <= 2 &&
      Math.abs(arm.x) <= 2 &&
      w >= viewport.width - 2 &&
      arm.w >= viewport.width - 2 &&
      h > viewport.height * SHELL_HEIGHT_FACTOR &&
      arm.h > viewport.height * SHELL_HEIGHT_FACTOR &&
      dx <= tolerancePx &&
      dy <= tolerancePx &&
      dw <= tolerancePx &&
      dh > tolerancePx
    ) {
      ids.add(element.id);
      counts.shell += 1;
      continue;
    }
    const style = styleOf.get(element.id);
    const pointerNone = style?.pe === 'none' || style?.pointerEvents === 'none';
    const isFixed = style?.pos === 'fixed' || style?.position === 'fixed';
    const maxSide = isFixed ? FIXED_POINTER_MAX_SIDE_PX : POINTER_MAX_SIDE_PX;
    const small = arm.w <= maxSide && arm.h <= maxSide && w <= maxSide && h <= maxSide;
    if (pointerNone && small && dw <= tolerancePx && dh <= tolerancePx && Math.hypot(dx, dy) > POINTER_MIN_JUMP_PX) {
      ids.add(element.id);
      counts.pointer += 1;
    }
  }
  return { ids, counts };
}

/** Rincian pengecualian untuk detail check — kosong bila tidak ada. */
export function describeArmParityExclusions(counts: ArmParityExclusionCounts): string {
  const parts = [
    counts.restless ? `${counts.restless} gelisah saat diam` : '',
    counts.scale ? `${counts.scale} skala ambien` : '',
    counts.shell ? `${counts.shell} tinggi dokumen` : '',
    counts.pointer ? `${counts.pointer} dekorasi penunjuk` : '',
  ].filter((part) => part.length > 0);
  return parts.join(', ');
}
