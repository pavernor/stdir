import type { ProbeOutput } from '../probe/types.js';

export interface FontContext {
  /** CSS `dominantFontFamily` recorded by the probe. */
  dominantFamily?: string;
  /** Families inferred from captured .woff2 asset URLs (ranked, dominant first). */
  capturedFamilies?: string[];
}

export function buildSystemPrompt(schemaJson: string): string {
  return [
    'You are a design-intent extractor for a spatiotemporal UI generation pipeline (neurosymbolic stage).',
    'You receive (1) Set-of-Marks screenshots of a reference webpage and (2) a pruned spatiotemporal trace of its DOM elements with scroll keyframes.',
    'Your task: emit ONE JSON object that conforms EXACTLY to the OpenCodeSpatiotemporalWebSpecV2 JSON schema below.',
    'Rules:',
    '1. Output ONLY the JSON object. No markdown fences, no commentary.',
    '2. Preserve the recursive AST: use the trace parent pointers (p) and your visual grouping judgment; every trace element id you include must keep its exact id.',
    '3. Group elements into semantic sections (hero, feature grid, gallery, footer). Prefer compact, deep-enough hierarchy; do not emit a flat list.',
    '4. theme.scaleRange (max font-size / min font-size) MUST be >= 10.0. Preserve extreme typographic contrast from the trace typeScale.',
    '5. layout: infer display/direction/gap/align/justify from sibling rects and the screenshots. Use grid for card matrices, flex-col for stacked stages.',
    '6. kinetics: copy the trace motion semantics only where you are certain; the downstream compiler re-locks kinetics from the sensor. EXCEPTION: node ids listed in a DIAGNOSTIC FEEDBACK message have their kinetics/AST lock OPEN — for those ids you must emit corrected tracks (e.g. a scroll-driven clipPath channel for a frozen reveal) and corrected visual fields.',
    '7. Do not invent elements absent from the trace; do not drop visible elements.',
    '8. sizing/visual fields: echo the trace values (widths, minHeight, colors) rather than guessing.',
    '9. typography: theme.typography.displayFamily and bodyFamily MUST be the authentic font families of the reference page (trace metadata.dominantFontFamily and the "Target authentic web fonts detected" list). Never substitute generic families like Inter/Arial/Roboto when an authentic family is known.',
    '',
    'JSON SCHEMA:',
    schemaJson,
  ].join('\n');
}

export function buildUserPrompt(trace: ProbeOutput, screenshotCount: number, fontContext?: FontContext): string {
  const payload = {
    metadata: trace.metadata,
    legend: trace.legend,
    elements: trace.elements,
  };
  const families = [
    ...new Set(
      [fontContext?.dominantFamily, ...(fontContext?.capturedFamilies ?? [])].filter(
        (family): family is string => Boolean(family && family.trim().length > 0),
      ),
    ),
  ];
  const lines = [
    `Build the ST-DIR v2 spec for this captured page. ${screenshotCount} Set-of-Marks screenshots are attached as images (marks [n] map to element ids elem_n).`,
  ];
  if (families.length > 0) {
    lines.push(
      '',
      `Target authentic web fonts detected: ${JSON.stringify(families.slice(0, 6))} ` +
        `(dominant CSS family: "${fontContext?.dominantFamily ?? families[0]}"). ` +
        'Align theme.typography.displayFamily and bodyFamily to these families.',
    );
  }
  lines.push('', 'TRACE:', JSON.stringify(payload));
  return lines.join('\n');
}

export function buildRepairPrompt(errors: string[]): string {
  return [
    'Your previous JSON violated the ST-DIR v2 schema. Fix ALL of the following errors and reply with the corrected JSON object only:',
    ...errors.map((error, index) => `${index + 1}. ${error}`),
  ].join('\n');
}
