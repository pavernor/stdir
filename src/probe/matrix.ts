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
