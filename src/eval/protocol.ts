/**
 * Validasi konteks evaluasi (P0): skor hanya sah bila kedua arm diukur pada
 * kondisi identik. Setiap field yang diketahui di referensi harus sama di
 * kandidat; field yang tak direkam referensi dilaporkan "unverified".
 * Beda viewport (atau field lain yang diketahui) → INVALID_EVALUATION_CONTEXT,
 * bukan FAIL: pelanggaran yang diukur pada viewport berbeda bukan bukti.
 */
import type { EvaluationEnvironment, ProbeConfig, ProbeOutput } from '../probe/types.js';

export type EvaluationContextStatus = 'VALID' | 'VALID_UNVERIFIED' | 'INVALID_EVALUATION_CONTEXT';

export interface EvaluationContextField {
  field: string;
  reference: unknown;
  candidate: unknown;
  status: 'match' | 'mismatch' | 'unverified';
}

export interface EvaluationContextReport {
  status: EvaluationContextStatus;
  reference: EvaluationEnvironment;
  candidate: EvaluationEnvironment | null;
  fields: EvaluationContextField[];
  mismatches: string[];
  unverified: string[];
}

/**
 * Lingkungan referensi: dari `metadata.environment` bila sensor merekamnya;
 * trace lama hanya menjamin viewport (+UA probe v2). Lebar layout diturunkan
 * dari kotak <html> bila ada (sensor v3 merekam simpul html).
 */
export function referenceEnvironment(trace: ProbeOutput): EvaluationEnvironment {
  const [width, height] = trace.metadata.viewport;
  const recorded = trace.metadata.environment;
  if (recorded) return { ...recorded, viewport: recorded.viewport ?? [width, height] };
  const htmlNode = trace.elements.find((element) => element.tag === 'html');
  const env: EvaluationEnvironment = { viewport: [width, height] };
  if (htmlNode && htmlNode.rect[2] > 0) env.layoutWidth = htmlNode.rect[2];
  if (trace.metadata.userAgent) env.userAgent = trace.metadata.userAgent;
  return env;
}

/** Konfigurasi probe kandidat yang mereplikasi lingkungan referensi. */
export function candidateProbeSettings(reference: EvaluationEnvironment): Partial<ProbeConfig> {
  const [width, height] = reference.viewport;
  const settings: Partial<ProbeConfig> = {
    viewport: { width: Math.round(width), height: Math.round(height) },
    showScrollbars: reference.layoutWidth !== undefined && reference.layoutWidth < width - 0.5,
  };
  if (reference.deviceScaleFactor) settings.deviceScaleFactor = reference.deviceScaleFactor;
  if (reference.userAgent) settings.userAgent = reference.userAgent;
  if (reference.locale) settings.locale = reference.locale;
  if (reference.colorScheme) settings.colorScheme = reference.colorScheme;
  if (reference.reducedMotion) settings.reducedMotion = reference.reducedMotion;
  return settings;
}

export function candidateEnvironment(trace: ProbeOutput): EvaluationEnvironment | null {
  return trace.metadata.environment ?? null;
}

const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.5;
  return a === b;
};

export function compareEvaluationContext(
  reference: EvaluationEnvironment,
  candidate: EvaluationEnvironment | null,
): EvaluationContextReport {
  const fields: EvaluationContextField[] = [];
  const push = (field: string, ref: unknown, cand: unknown): void => {
    if (ref === undefined || ref === null) {
      fields.push({ field, reference: ref ?? null, candidate: cand ?? null, status: 'unverified' });
      return;
    }
    fields.push({ field, reference: ref, candidate: cand ?? null, status: cand !== undefined && cand !== null && same(ref, cand) ? 'match' : 'mismatch' });
  };

  push('viewport.width', reference.viewport[0], candidate?.viewport[0]);
  push('viewport.height', reference.viewport[1], candidate?.viewport[1]);
  push('layoutWidth', reference.layoutWidth, candidate?.layoutWidth);
  push('deviceScaleFactor', reference.deviceScaleFactor, candidate?.deviceScaleFactor);
  push('userAgent', reference.userAgent, candidate?.userAgent);
  push('locale', reference.locale, candidate?.locale);
  push('colorScheme', reference.colorScheme, candidate?.colorScheme);
  push('reducedMotion', reference.reducedMotion, candidate?.reducedMotion);
  // Protokol font/media: yang dibandingkan adalah prosedur tunggu yang sama,
  // bukan hasilnya (font yang termuat adalah sinyal sintesis, bukan konteks).
  push('fontsProtocol', reference.fonts?.waited, candidate?.fonts?.waited);
  push('mediaProtocol', reference.media?.waited, candidate?.media?.waited);

  const mismatches = fields.filter((field) => field.status === 'mismatch').map((field) => field.field);
  const unverified = fields.filter((field) => field.status === 'unverified').map((field) => field.field);
  const status: EvaluationContextStatus = mismatches.length > 0
    ? 'INVALID_EVALUATION_CONTEXT'
    : unverified.length > 0
      ? 'VALID_UNVERIFIED'
      : 'VALID';
  return { status, reference, candidate, fields, mismatches, unverified };
}
