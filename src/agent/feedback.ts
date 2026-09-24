/**
 * Umpan balik diagnostik evaluator → loop kritik LLM (Pilar 4).
 *
 * Evaluator v3 mengeluarkan pelanggaran bertipe + target simpul; modul ini
 * menerjemahkannya menjadi pesan kritik yang ringkas (bukan kode mentah) dan
 * menentukan himpunan target yang kunci kinetika/AST-nya dibuka untuk ronde
 * perbaikan. Tidak ada impor runtime dari evaluator — hanya tipe.
 */
import type { DiagnosticViolation, EvaluationReportV3 } from '../eval/metrics-v3.js';

export interface DiagnosticFeedbackViolation {
  type: DiagnosticViolation['type'] | string;
  /** Format `${tag}#${nodeId}` seperti yang dipakai evaluator. */
  target: string;
  message: string;
  expected?: string;
  actual?: string;
  severity?: 'FATAL' | 'HIGH' | 'MEDIUM';
}

export interface DiagnosticFeedback {
  summary?: string;
  violations: DiagnosticFeedbackViolation[];
  /** Bukti visual multi-fase (mis. proof/scroll_0.png, scroll_400.png, …). */
  visualDiffImages?: string[];
}

function describe(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Ambil node id dari target evaluator (`img#q0.1.0` → `q0.1.0`). */
export function violationTargetId(target: string): string {
  const hash = target.indexOf('#');
  return hash >= 0 ? target.slice(hash + 1) : target;
}

/** Semua node id yang terkena pelanggaran (untuk pembukaan kunci). */
export function violationTargetIds(feedback: DiagnosticFeedback | undefined): string[] {
  if (!feedback) return [];
  return [...new Set(feedback.violations.map((violation) => violationTargetId(violation.target)).filter(Boolean))];
}

function flattenReport(report: EvaluationReportV3): DiagnosticViolation[] {
  return [
    ...report.topological_evaluation.violations,
    ...report.kinematic_evaluation.violations,
    ...report.appearance_evaluation.violations,
  ];
}

/** Ambang cakupan text-align agar pelanggaran alignment layak dikirim ke LLM. */
export const MIN_TEXT_ALIGN_COVERAGE = 0.99;

const SEVERITY_RANK: Record<string, number> = { FATAL: 0, HIGH: 1, MEDIUM: 2 };

export interface FeedbackGate {
  /** Alasan laporan sama sekali tidak boleh dipakai loop kritik. */
  blockers: string[];
  /** Tipe pelanggaran yang kanalnya tak teramati → gejala palsu, dibuang. */
  excludedTypes: Map<string, string>;
}

/**
 * P5: LLM dijalankan paling akhir dan hanya atas pengukuran yang sah.
 * Konteks tidak valid memblokir seluruh ronde; kanal yang belum teramati
 * (text-align tak terukur, H-pass tidak jalan) membuang tipe pelanggarannya —
 * kalau tidak, LLM "memperbaiki" gejala palsu dan merusak simpul yang benar.
 */
export function gateReport(report: EvaluationReportV3): FeedbackGate {
  const blockers: string[] = [];
  const context = report.evaluation_context;
  if (!context) {
    blockers.push('MISSING_EVALUATION_CONTEXT (report predates the P0 measurement protocol)');
  } else if (report.verdict === 'INVALID_EVALUATION_CONTEXT' || context.status === 'INVALID_EVALUATION_CONTEXT') {
    blockers.push(`INVALID_EVALUATION_CONTEXT (${context.mismatches.join(', ') || 'context mismatch'})`);
  }
  if (report.verdict === 'NO_DATA') blockers.push('NO_DATA');

  const excludedTypes = new Map<string, string>();
  const coverage = report.observability?.textAlign.coverage;
  if (coverage === undefined || coverage < MIN_TEXT_ALIGN_COVERAGE) {
    excludedTypes.set('ALIGNMENT_INVERSION', `textAlign coverage ${coverage ?? 'unknown'} < ${MIN_TEXT_ALIGN_COVERAGE}`);
  }
  const horizontal = report.kinematic_evaluation.horizontal;
  if (!horizontal || horizontal.status === 'UNMEASURED') {
    const reason = `horizontal channel ${horizontal?.status ?? 'not evaluated'} (no H-pass on the candidate)`;
    excludedTypes.set('FROZEN_CONTAINER_F6', reason);
    excludedTypes.set('HORIZONTAL_RANGE_MISMATCH', reason);
  }
  return { blockers, excludedTypes };
}

export function feedbackFromReport(
  report: EvaluationReportV3,
  options: { visualDiffImages?: string[]; referenceImages?: string[]; maxViolations?: number } = {},
): DiagnosticFeedback {
  const gate = gateReport(report);
  if (gate.blockers.length > 0) {
    throw new Error(`feedback refused: ${gate.blockers.join('; ')} — fix the measurement before running the critique loop`);
  }
  const max = options.maxViolations ?? 12;
  const causeById = new Map((report.observability?.missing ?? []).map((entry) => [entry.id, entry.cause]));
  const eligible = flattenReport(report).filter((violation) => !gate.excludedTypes.has(violation.type));
  const excluded = flattenReport(report).length - eligible.length;
  // Paling parah dulu: FATAL (simpul hilang, shelf beku) sebelum MEDIUM.
  const ordered = eligible
    .map((violation, index) => ({ violation, index }))
    .sort((a, b) =>
      (SEVERITY_RANK[a.violation.severity] ?? 3) - (SEVERITY_RANK[b.violation.severity] ?? 3) || a.index - b.index)
    .map(({ violation }) => violation);
  const violations = ordered
    .slice(0, max)
    .map((violation) => {
      const cause = causeById.get(violationTargetId(violation.target));
      return {
        type: violation.type,
        target: violation.target,
        message: cause && cause !== 'not-in-dom' ? `${violation.diagnosis} (candidate: ${cause})` : violation.diagnosis,
        expected: describe(violation.expected),
        actual: describe(violation.actual),
        severity: violation.severity,
      };
    });
  // Bukti visual gabungan: cuplikan generated (fase) + ground-truth referensi,
  // supaya kritik LLM benar-benar komparatif.
  const images = [...(options.visualDiffImages ?? []), ...(options.referenceImages ?? [])];
  const excludedNote = gate.excludedTypes.size > 0 && excluded > 0
    ? ` excluded=${excluded} (${[...gate.excludedTypes].map(([type, reason]) => `${type}: ${reason}`).join('; ')})`
    : '';
  return {
    summary:
      `verdict=${report.verdict} fidelity=${report.fidelity_score} ` +
      `epr=${report.topological_evaluation.epr} dtw=${report.kinematic_evaluation.dtw_cost}${excludedNote}`,
    violations,
    ...(images.length > 0 ? { visualDiffImages: images } : {}),
  };
}

/** Pesan kritik terarah yang dikirim ke LLM (bukan dump laporan penuh). */
export function buildDiagnosticPrompt(feedback: DiagnosticFeedback): string {
  const lines = [
    'DIAGNOSTIC FEEDBACK from the spatiotemporal evaluator (multimodal critique round).',
    feedback.summary ? `Verdict summary: ${feedback.summary}.` : '',
    'The attached images are ground-truth vs generated comparisons at key scroll phases (top, mid, bottom).',
    'Fix ONLY the listed violations and keep every unlisted element unchanged.',
    'For each listed target id the kinetics/AST lock is OPEN for this round: you may correct its visual fields and emit corrected kinetics tracks for it.',
    'Every other node keeps sensor-locked kinetics.',
  ].filter(Boolean);
  for (const violation of feedback.violations) {
    const parts = [`- [${violation.severity ?? 'HIGH'}] ${violation.type} target=${violation.target}: ${violation.message}`];
    if (violation.expected) parts.push(`  expected: ${violation.expected}`);
    if (violation.actual) parts.push(`  actual:   ${violation.actual}`);
    lines.push(parts.join('\n'));
  }
  return lines.join('\n');
}