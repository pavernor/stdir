export interface Mat2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Mat2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export const SINGULAR_EPSILON = 1e-6;

const NUMBER_RE = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;

export function parseMatrix2D(value: string | null): Mat2D | null {
  if (!value) return null;
  const open = value.indexOf('(');
  const close = value.lastIndexOf(')');
  if (open === -1 || close <= open) return null;
  const numbers = value.slice(open + 1, close).match(NUMBER_RE)?.map(Number) ?? [];
  if (numbers.length === 6) {
    return {
      a: numbers[0] ?? 0,
      b: numbers[1] ?? 0,
      c: numbers[2] ?? 0,
      d: numbers[3] ?? 0,
      e: numbers[4] ?? 0,
      f: numbers[5] ?? 0,
    };
  }
  if (numbers.length === 16) {
    return {
      a: numbers[0] ?? 0,
      b: numbers[1] ?? 0,
      c: numbers[4] ?? 0,
      d: numbers[5] ?? 0,
      e: numbers[12] ?? 0,
      f: numbers[13] ?? 0,
    };
  }
  return null;
}

export function multiply(m: Mat2D, n: Mat2D): Mat2D {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

export function determinant(m: Mat2D): number {
  return m.a * m.d - m.b * m.c;
}

export function inverse(m: Mat2D): Mat2D | null {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < SINGULAR_EPSILON) return null;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

export function withOrigin(m: Mat2D, originX: number, originY: number): Mat2D {
  return multiply(
    multiply({ a: 1, b: 0, c: 0, d: 1, e: originX, f: originY }, m),
    { a: 1, b: 0, c: 0, d: 1, e: -originX, f: -originY },
  );
}

export function translation(x: number, y: number): Mat2D {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

export function isPureTranslation(m: Mat2D): boolean {
  return (
    Math.abs(m.a - 1) < 1e-9 &&
    Math.abs(m.b) < 1e-9 &&
    Math.abs(m.c) < 1e-9 &&
    Math.abs(m.d - 1) < 1e-9
  );
}

export interface DecomposedMatrix3D {
  t?: [number, number, number];
  s?: [number, number, number];
  r?: [number, number, number];
  k?: [number, number, number];
  p?: 1;
}

/** Parse CSS `matrix(a..f)` or `matrix3d(a1..a16)` into 16 column-major numbers. */
export function parseMatrix16(value: string | null): number[] | null {
  if (!value || !value.includes('matrix')) return null;
  const open = value.indexOf('(');
  const close = value.lastIndexOf(')');
  if (open === -1 || close <= open) return null;
  const nums = value.slice(open + 1, close).match(NUMBER_RE)?.map(Number) ?? [];
  if (nums.length === 6) {
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = nums;
    return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
  }
  return nums.length === 16 ? nums : null;
}

/** True when a transform string carries 3D components or anisotropic 2D scale/skew requiring `ax`. */
export function requiresAxisDecomposition(value: string | null): boolean {
  if (!value || value === 'none') return false;
  if (value.trim().startsWith('matrix3d(')) return true;
  const m = parseMatrix2D(value);
  if (!m) return false;
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  const dot = m.a * m.c + m.b * m.d;
  return Math.abs(sx - sy) > 0.005 || Math.abs(dot) > 0.005;
}

/**
 * W3C CSS `unmatrix` 3D decomposition (parity with `stdir-v3/pipeline/legacy_bridge.py`).
 * Preserves independent 3-axis translation, anisotropic scale, skew, and XYZ Euler angles.
 */
export function decomposeMatrix3D(value: string | null): DecomposedMatrix3D | null {
  const m = parseMatrix16(value);
  if (!m) return null;

  const R: number[][] = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r] ?? 0));
  const persp =
    Math.abs(R[3]![0]!) > 1e-6 ||
    Math.abs(R[3]![1]!) > 1e-6 ||
    Math.abs(R[3]![2]!) > 1e-6 ||
    Math.abs(R[3]![3]! - 1) > 1e-6;
  if (Math.abs(R[3]![3]!) > 1e-12 && Math.abs(R[3]![3]! - 1) > 1e-12) {
    const w = R[3]![3]!;
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) R[r]![c]! /= w;
    }
  }

  const tx = R[0]![3]!;
  const ty = R[1]![3]!;
  const tz = R[2]![3]!;
  const row: [number[], number[], number[]] = [
    R[0]!.slice(0, 3),
    R[1]!.slice(0, 3),
    R[2]!.slice(0, 3),
  ];
  const norm = (v: number[]): number => Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
  const dot3 = (a: number[], b: number[]): number =>
    (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);

  let sx = norm(row[0]) || 1;
  row[0] = row[0].map((v) => v / sx);
  let skewXY = dot3(row[0], row[1]);
  row[1] = row[1].map((b, i) => b - (row[0][i] ?? 0) * skewXY);
  let sy = norm(row[1]) || 1;
  row[1] = row[1].map((v) => v / sy);
  skewXY /= sy;

  let skewXZ = dot3(row[0], row[2]);
  row[2] = row[2].map((c, i) => c - (row[0][i] ?? 0) * skewXZ);
  let skewYZ = dot3(row[1], row[2]);
  row[2] = row[2].map((c, i) => c - (row[1][i] ?? 0) * skewYZ);
  let sz = norm(row[2]) || 1;
  row[2] = row[2].map((v) => v / sz);
  skewXZ /= sz;
  skewYZ /= sz;

  const det =
    row[0][0]! * (row[1][1]! * row[2][2]! - row[1][2]! * row[2][1]!) -
    row[0][1]! * (row[1][0]! * row[2][2]! - row[1][2]! * row[2][0]!) +
    row[0][2]! * (row[1][0]! * row[2][1]! - row[1][1]! * row[2][0]!);
  if (det < 0) {
    sx = -sx;
    sy = -sy;
    sz = -sz;
    for (let i = 0; i < 3; i += 1) row[i] = row[i]!.map((v) => -v);
  }

  const clamp = (v: number): number => Math.max(-1, Math.min(1, v));
  const ry = Math.asin(clamp(-(row[2][0] ?? 0)));
  const rx = Math.atan2(row[2][1] ?? 0, row[2][2] ?? 1);
  const rz = Math.atan2(row[1][0] ?? 0, row[0][0] ?? 1);
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const r4 = (v: number): number => Math.round(v * 10000) / 10000;
  const deg = (rad: number): number => r2((rad * 180) / Math.PI);

  const out: DecomposedMatrix3D = {};
  if (Math.abs(tx) > 0.01 || Math.abs(ty) > 0.01 || Math.abs(tz) > 0.01) {
    out.t = [r2(tx), r2(ty), r2(tz)];
  }
  if (Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001 || Math.abs(sz - 1) > 0.001) {
    out.s = [r4(sx), r4(sy), r4(sz)];
  }
  if (Math.abs(rx) > 0.01 || Math.abs(ry) > 0.01 || Math.abs(rz) > 0.01) {
    out.r = [deg(rx), deg(ry), deg(rz)];
  }
  if (Math.abs(skewXY) > 0.001 || Math.abs(skewXZ) > 0.001 || Math.abs(skewYZ) > 0.001) {
    out.k = [deg(Math.atan(skewXY)), deg(Math.atan(skewXZ)), deg(Math.atan(skewYZ))];
  }
  if (persp) out.p = 1;
  return Object.keys(out).length > 0 ? out : null;
}
