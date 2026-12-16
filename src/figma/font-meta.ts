/**
 * Pure-TypeScript SFNT (TTF / OTF) metadata reader.
 *
 * Reads OpenType `name` and `fvar` tables directly from decompressed `.ttf`/`.otf`
 * font binaries (no Python subprocess needed). Used to map CSS `@font-face` aliases
 * (e.g. `NeueMontreal`, `Seasonsans`, `font`) to the real family/style names that
 * Figma indexes when a font is installed locally (`nameID 16/17`, fallback `1/2`,
 * plus `fvar` named instances for variable fonts).
 */

export interface FontAxis {
  tag: string;
  minValue: number;
  defaultValue: number;
  maxValue: number;
}

export interface FontNamedInstance {
  style: string;
  coordinates: Record<string, number>;
}

export interface OpenTypeMeta {
  format: 'otf' | 'ttf';
  /** Legacy family name (nameID 1). */
  family: string;
  /** Legacy subfamily name (nameID 2). */
  subfamily: string;
  /** Typographic family name (nameID 16), when distinct from nameID 1. */
  typographicFamily?: string;
  /** Typographic subfamily name (nameID 17), when distinct from nameID 2. */
  typographicSubfamily?: string;
  /** PostScript name (nameID 6). */
  postScriptName?: string;
  /** True when the font carries an OpenType `fvar` variable-font table. */
  variable: boolean;
  axes: FontAxis[];
  instances: FontNamedInstance[];
}

function decodeUtf16BE(buf: Buffer): string {
  const len = buf.length - (buf.length % 2);
  if (len <= 0) return '';
  const swapped = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 2) {
    swapped[i] = buf[i + 1]!;
    swapped[i + 1] = buf[i]!;
  }
  return swapped.toString('utf16le').replace(/\0+/g, '').trim();
}

function decodeNameString(buf: Buffer, platformID: number, encodingID: number): string {
  if (platformID === 3 || platformID === 0) return decodeUtf16BE(buf);
  if (platformID === 1 && encodingID === 0) return buf.toString('latin1').replace(/\0+/g, '').trim();
  return '';
}

function recordPriority(platformID: number, languageID: number): number {
  if (platformID === 3 && languageID === 0x0409) return 4; // Windows English (US)
  if (platformID === 3 || platformID === 0) return 3;
  if (platformID === 1 && languageID === 0) return 2; // Macintosh English
  if (platformID === 1) return 1;
  return 0;
}

function readFixed1616(buf: Buffer, offset: number): number {
  return buf.readInt32BE(offset) / 65536;
}

/**
 * Parses OpenType `name` and `fvar` tables from an uncompressed SFNT buffer
 * (`.ttf` or `.otf`). Returns `null` if the buffer is not a valid SFNT font
 * (e.g. still WOFF2-compressed).
 */
export function parseOpenTypeMeta(buf: Buffer): OpenTypeMeta | null {
  if (buf.length < 12) return null;
  const sfntAscii = buf.toString('ascii', 0, 4);
  const sfntU32 = buf.readUInt32BE(0);
  let format: 'otf' | 'ttf';
  if (sfntAscii === 'OTTO') {
    format = 'otf';
  } else if (sfntU32 === 0x00010000 || sfntAscii === 'true' || sfntAscii === 'typ1') {
    format = 'ttf';
  } else {
    return null;
  }

  const numTables = buf.readUInt16BE(4);
  if (12 + numTables * 16 > buf.length) return null;

  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i += 1) {
    const entry = 12 + i * 16;
    const tag = buf.toString('ascii', entry, entry + 4);
    const offset = buf.readUInt32BE(entry + 8);
    const length = buf.readUInt32BE(entry + 12);
    if (offset + length <= buf.length) {
      tables.set(tag, { offset, length });
    }
  }

  const nameTable = tables.get('name');
  if (!nameTable || nameTable.length < 6) return null;

  const tOff = nameTable.offset;
  const count = buf.readUInt16BE(tOff + 2);
  const stringOffset = buf.readUInt16BE(tOff + 4);
  const storageBase = tOff + stringOffset;
  if (tOff + 6 + count * 12 > buf.length) return null;

  const bestNames = new Map<number, { value: string; priority: number }>();
  for (let i = 0; i < count; i += 1) {
    const rOff = tOff + 6 + i * 12;
    const platformID = buf.readUInt16BE(rOff);
    const encodingID = buf.readUInt16BE(rOff + 2);
    const languageID = buf.readUInt16BE(rOff + 4);
    const nameID = buf.readUInt16BE(rOff + 6);
    const length = buf.readUInt16BE(rOff + 8);
    const strOffset = buf.readUInt16BE(rOff + 10);

    const priority = recordPriority(platformID, languageID);
    if (priority === 0) continue;
    const start = storageBase + strOffset;
    if (start < 0 || start + length > buf.length) continue;

    const prev = bestNames.get(nameID);
    if (prev && prev.priority >= priority) continue;

    const value = decodeNameString(buf.subarray(start, start + length), platformID, encodingID);
    if (!value) continue;
    bestNames.set(nameID, { value, priority });
  }

  const family = bestNames.get(1)?.value ?? '';
  const subfamily = bestNames.get(2)?.value ?? 'Regular';
  const typographicFamily = bestNames.get(16)?.value;
  const typographicSubfamily = bestNames.get(17)?.value;
  const postScriptName = bestNames.get(6)?.value;
  if (!family && !typographicFamily) return null;

  const axes: FontAxis[] = [];
  const instances: FontNamedInstance[] = [];
  const fvarTable = tables.get('fvar');
  const variable = Boolean(fvarTable && fvarTable.length >= 16);

  if (fvarTable && fvarTable.length >= 16) {
    const fOff = fvarTable.offset;
    const axesArrayOffset = buf.readUInt16BE(fOff + 4);
    const axisCount = buf.readUInt16BE(fOff + 8);
    const axisSize = buf.readUInt16BE(fOff + 10);
    const instanceCount = buf.readUInt16BE(fOff + 12);
    const instanceSize = buf.readUInt16BE(fOff + 14);

    const axesStart = fOff + axesArrayOffset;
    if (axisSize >= 20 && axesStart + axisCount * axisSize <= buf.length) {
      for (let a = 0; a < axisCount; a += 1) {
        const aOff = axesStart + a * axisSize;
        axes.push({
          tag: buf.toString('ascii', aOff, aOff + 4),
          minValue: readFixed1616(buf, aOff + 4),
          defaultValue: readFixed1616(buf, aOff + 8),
          maxValue: readFixed1616(buf, aOff + 12),
        });
      }

      const instStart = axesStart + axisCount * axisSize;
      if (instanceSize >= 4 + axisCount * 4 && instStart + instanceCount * instanceSize <= buf.length) {
        for (let k = 0; k < instanceCount; k += 1) {
          const iOff = instStart + k * instanceSize;
          const subfamilyNameID = buf.readUInt16BE(iOff);
          const style = bestNames.get(subfamilyNameID)?.value;
          if (!style) continue;
          const coordinates: Record<string, number> = {};
          for (let a = 0; a < axisCount; a += 1) {
            coordinates[axes[a]!.tag] = readFixed1616(buf, iOff + 4 + a * 4);
          }
          instances.push({ style, coordinates });
        }
      }
    }
  }

  return {
    format,
    family: family || typographicFamily || '',
    subfamily,
    ...(typographicFamily ? { typographicFamily } : {}),
    ...(typographicSubfamily ? { typographicSubfamily } : {}),
    ...(postScriptName ? { postScriptName } : {}),
    variable,
    axes,
    instances,
  };
}

/**
 * Resolves the `(family, style)` pair that Figma indexes for this font binary
 * at the requested CSS weight.
 *
 * - Prefers Typographic Family/Subfamily (nameID 16/17), falling back to legacy
 *   nameID 1/2 (matches Figma Desktop / CoreText / DirectWrite indexing).
 * - For variable fonts (`fvar`), picks the named instance closest to `weight`
 *   while keeping secondary axes (e.g. `opsz`, `cnct`) closest to their default.
 */
export function resolveFigmaFontName(
  meta: OpenTypeMeta,
  targetWeight: number,
): { family: string; style: string } {
  const family = meta.typographicFamily || meta.family;
  if (meta.variable && meta.instances.length > 0) {
    const hasWght = meta.axes.some((a) => a.tag === 'wght');
    if (hasWght) {
      let best: { style: string; wghtDiff: number; otherDev: number } | null = null;
      for (const inst of meta.instances) {
        const w = inst.coordinates['wght'];
        if (w === undefined) continue;
        const wghtDiff = Math.abs(w - targetWeight);
        let otherDev = 0;
        for (const axis of meta.axes) {
          if (axis.tag === 'wght') continue;
          const v = inst.coordinates[axis.tag];
          if (v === undefined) continue;
          const span = Math.max(1, axis.maxValue - axis.minValue);
          otherDev += Math.abs(v - axis.defaultValue) / span;
        }
        if (
          !best ||
          wghtDiff < best.wghtDiff - 0.01 ||
          (Math.abs(wghtDiff - best.wghtDiff) <= 0.01 && otherDev < best.otherDev - 1e-4)
        ) {
          best = { style: inst.style, wghtDiff, otherDev };
        }
      }
      if (best) return { family, style: best.style };
    }
  }
  const style = meta.typographicSubfamily || meta.subfamily || 'Regular';
  return { family, style };
}
