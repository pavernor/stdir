/**
 * Dua verdict, bukan satu.
 *
 * Halaman hasil selalu boleh dibandingkan dengan TRACE yang direkam darinya —
 * itu konsistensi-diri. Sebagian kontrak (layout, oklusi, pin, media, runtime)
 * mengukur hal itu secara langsung di halaman pembanding.
 *
 * Kontrak visual berbeda: ia membandingkan halaman pembanding dengan FRAME
 * REFERENSI dari situs asli. Bila frame itu sendiri belum stabil (kanvas/video
 * masih bergerak saat diambil), skornya bukan bukti tentang fidelitas. Check
 * semacam itu berstatus `vacuous`: keluar dari denominator pass/fail, dan
 * memblokir klaim `reference-faithful`.
 *
 * Karena itu satu verdict tidak cukup:
 *   - `traceConsistent`  : halaman cocok dengan trace? (bisa dipakai apa adanya)
 *   - `referenceFaithful` : halaman terbukti menyerupai situs hidup?
 * Verdict kedua hanya `established` bila seluruh bukti referensi PASS dan
 * tidak ada stop yang vacuous.
 */
import type { DemoCheck } from './demo-contract.js';

export type TraceVerdict = 'pass' | 'incomplete' | 'fail';
export type FaithfulVerdict = 'established' | 'not-established' | 'fail';

export interface ContractSummary {
  /** Verdict lama (tiga keadaan). `vacuous` dihitung seperti `unverified`. */
  verdict: TraceVerdict;
  traceConsistent: TraceVerdict;
  referenceFaithful: FaithfulVerdict;
  pass: number;
  fail: number;
  unverified: number;
  vacuous: number;
  notApplicable: number;
  unverifiedChecks: string[];
  failedChecks: string[];
  vacuousChecks: string[];
  /** Kontrak referensi yang tidak PASS; penghalang klaim fidelitas. */
  referenceBlockers: string[];
  referenceFaithfulReason: string;
}

const REFERENCE_PREFIX = 'reference:';

function worst(statuses: string[]): TraceVerdict {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('unverified') || statuses.includes('vacuous')) return 'incomplete';
  return 'pass';
}

/**
 * Versi untuk `traceConsistent`: `vacuous` berarti "tidak ada bukti", bukan
 * "bukti negatif". Konsistensi terhadap trace diukur oleh pemeriksaan yang
 * benar-benar berjalan; stop yang vacuous tidak boleh menjatuhkannya, dan
 * juga tidak boleh dipakai untuk mengklaim fidelitas (lihat `referenceFaithful`).
 */
function worstEvidence(statuses: string[]): TraceVerdict {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('unverified')) return 'incomplete';
  return 'pass';
}

export function summarizeContract(checks: DemoCheck[]): ContractSummary {
  const vacuous = checks.filter((check) => check.status === 'vacuous');
  const unverified = checks.filter((check) => check.status === 'unverified');
  const failures = checks.filter((check) => check.status === 'fail');

  const referenceChecks = checks.filter((check) => check.name.startsWith(REFERENCE_PREFIX));
  const bodyChecks = checks.filter((check) => !check.name.startsWith(REFERENCE_PREFIX));

  const traceConsistent = worstEvidence(bodyChecks.map((check) => check.status));
  const referenceBlockers = referenceChecks
    .filter((check) => check.status !== 'pass')
    .map((check) => `${check.name}=${check.status}`);

  let referenceFaithful: FaithfulVerdict;
  let referenceFaithfulReason: string;
  if (traceConsistent === 'fail') {
    referenceFaithful = 'fail';
    referenceFaithfulReason = 'halaman tidak cocok dengan trace-nya sendiri, jadi klaim fidelitas tidak berlaku';
  } else if (referenceBlockers.length > 0) {
    referenceFaithful = 'not-established';
    referenceFaithfulReason = `bukti referensi tidak lengkap: ${referenceBlockers.join(', ')}`;
  } else if (vacuous.length > 0) {
    referenceFaithful = 'not-established';
    referenceFaithfulReason = `${vacuous.length} pemeriksaan vacuous (bukti tidak sah): ${vacuous
      .slice(0, 6)
      .map((check) => check.name)
      .join(', ')}`;
  } else if (traceConsistent === 'incomplete') {
    referenceFaithful = 'not-established';
    referenceFaithfulReason = 'masih ada pemeriksaan yang belum terverifikasi';
  } else {
    referenceFaithful = 'established';
    referenceFaithfulReason = 'seluruh kontrak PASS dengan bukti referensi utuh';
  }

  return {
    verdict: worst(checks.map((check) => check.status)),
    traceConsistent,
    referenceFaithful,
    pass: checks.filter((check) => check.status === 'pass').length,
    fail: failures.length,
    unverified: unverified.length,
    vacuous: vacuous.length,
    notApplicable: checks.filter((check) => check.status === 'not-applicable').length,
    unverifiedChecks: unverified.map((check) => check.name),
    failedChecks: failures.map((check) => check.name),
    vacuousChecks: vacuous.map((check) => check.name),
    referenceBlockers,
    referenceFaithfulReason,
  };
}
