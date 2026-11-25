/**
 * STAGE112A — identitas sumber untuk `export-manifest.json` → `REPORT.md`.
 *
 * Bug: `source.url` diisi `opts.url ?? spec.metadata?.title`, sehingga ekspor
 * dari trace beku (`--trace`, tanpa `--url`) mencetak JUDUL halaman pada baris
 * `Source URL` REPORT.md ("Polpharma Biologics | Global Biosimilar…"). URL
 * asli memang tersimpan di `trace.metadata.url` / `spec.metadata.url`.
 *
 * Aturan (murni, tanpa I/O): `--url` (probe live) menang, lalu URL spec, lalu
 * URL trace. Judul TIDAK PERNAH dipakai sebagai URL — ia dicatat di kolom
 * terpisah `source.title`.
 */
export interface SourceIdentityInput {
  /** `--url` pada CLI: probe live — otoritas tertinggi. */
  url?: string;
  /** `spec.metadata.url` (spec dibangun dari trace membawa URL asli). */
  specUrl?: string;
  /** `trace.metadata.url`. */
  traceUrl?: string;
  /** Judul halaman (hanya untuk kolom `title`). */
  title?: string;
  /** Judul dari trace bila spec tidak membawanya. */
  traceTitle?: string;
}

export interface SourceIdentity {
  url: string | null;
  title: string | null;
}

const clean = (value: string | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/** URL sumber pertama yang tersedia; `null` bila tidak ada sama sekali (jujur). */
export function resolveSourceUrl(input: SourceIdentityInput): string | null {
  return clean(input.url) ?? clean(input.specUrl) ?? clean(input.traceUrl);
}

/** Identitas sumber lengkap untuk manifest: URL asli + judul sebagai kolom terpisah. */
export function resolveSourceIdentity(input: SourceIdentityInput): SourceIdentity {
  return {
    url: resolveSourceUrl(input),
    title: clean(input.title) ?? clean(input.traceTitle),
  };
}
