import { ExtractedCell, NormalizedBBox } from '../types.js';

export const MIN_BORN_DIGITAL_TOKENS = 40;
export const QUARANTINE_CONFIDENCE_THRESHOLD = 0.95;

export const TEST_METHOD_ANCHOR_REGEX = /\b(?:ASTM\s*D\d+[a-z]?|EN\s*ISO\s*\d+|ISO\s*\d+|IP\s*\d+)\b/i;

export interface OcrFallbackDecision {
  needsOcrFallback: boolean;
  reason: 'SUFFICIENT_BORN_DIGITAL' | 'LOW_TOKEN_COUNT' | 'MISSING_TEST_METHOD_ANCHORS';
  tokenCount: number;
  hasTestMethodAnchor: boolean;
}

/**
 * Determine whether born-digital pdfjs-dist extraction is sufficient or
 * must trigger Tier 2 OCR fallback (<40 tokens or missing ASTM/EN ISO/IP anchors).
 */
export function evaluateOcrFallbackNeed(rawText: string): OcrFallbackDecision {
  const tokens = rawText
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const tokenCount = tokens.length;
  const hasTestMethodAnchor = TEST_METHOD_ANCHOR_REGEX.test(rawText);

  if (tokenCount < MIN_BORN_DIGITAL_TOKENS) {
    return {
      needsOcrFallback: true,
      reason: 'LOW_TOKEN_COUNT',
      tokenCount,
      hasTestMethodAnchor
    };
  }
  if (!hasTestMethodAnchor) {
    return {
      needsOcrFallback: true,
      reason: 'MISSING_TEST_METHOD_ANCHORS',
      tokenCount,
      hasTestMethodAnchor
    };
  }
  return {
    needsOcrFallback: false,
    reason: 'SUFFICIENT_BORN_DIGITAL',
    tokenCount,
    hasTestMethodAnchor
  };
}

/** Convert RGB (0..255) to HSV (H in 0..360, S in 0..1, V in 0..1) */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : d / max;
  const v = max;
  return [h, s, v];
}

/**
 * HSV Blue/Red Wet-Stamp Ink Filter for scanned CoQ pages (rasterized at 2.5x–3x).
 * Replaces saturated blue/red surveyor wet-stamp pixels with clean white (255,255,255)
 * while preserving black/dark-gray printed laboratory table text.
 */
export function filterWetStampInkRgba(
  rgba: Uint8ClampedArray
): { filtered: Uint8ClampedArray; removedStampPixels: number } {
  const filtered = new Uint8ClampedArray(rgba.length);
  let removedStampPixels = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];

    const [h, s, v] = rgbToHsv(r, g, b);

    const isBlueStamp = h >= 195 && h <= 255 && s >= 0.28 && v >= 0.2;
    const isRedStamp = (h <= 20 || h >= 340) && s >= 0.3 && v >= 0.2;

    if (isBlueStamp || isRedStamp) {
      filtered[i] = 255;
      filtered[i + 1] = 255;
      filtered[i + 2] = 255;
      filtered[i + 3] = a;
      removedStampPixels++;
    } else {
      filtered[i] = r;
      filtered[i + 1] = g;
      filtered[i + 2] = b;
      filtered[i + 3] = a;
    }
  }

  return { filtered, removedStampPixels };
}

/**
 * Quarantine any extracted cell whose OCR/extraction confidence is strictly below 0.95
 * so the browser UI surfaces it in the inline 2-second verification strip.
 */
export function partitionQuarantinedCells(cells: readonly ExtractedCell[]): {
  verified: ExtractedCell[];
  quarantined: ExtractedCell[];
} {
  const verified: ExtractedCell[] = [];
  const quarantined: ExtractedCell[] = [];
  for (const cell of cells) {
    const isQuarantined = cell.confidence < QUARANTINE_CONFIDENCE_THRESHOLD;
    const updated: ExtractedCell = { ...cell, quarantined: isQuarantined };
    if (isQuarantined) quarantined.push(updated);
    else verified.push(updated);
  }
  return { verified, quarantined };
}

/**
 * Opt-in Pro/Desk Tier 2B client: uploads ONLY a PII-cropped PNG of the results table
 * (excluding vessel name, counterparty header, and signature footer) to POST /api/ocr-table
 * backed by Mistral OCR 4.1 on Cloudflare Workers.
 */
export async function requestMistralCroppedTableOcr(params: {
  endpointUrl: string;
  apiKey?: string;
  croppedTablePngBase64: string;
  tableCropBBox: NormalizedBBox;
}): Promise<{ rawText: string; cellConfidences: Record<string, number> }> {
  const res = await fetch(params.endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {})
    },
    body: JSON.stringify({
      image_base64: params.croppedTablePngBase64,
      crop_bbox: params.tableCropBBox,
      pii_redacted: true
    })
  });

  if (!res.ok) {
    throw new Error(`POST /api/ocr-table failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as { rawText: string; cellConfidences: Record<string, number> };
}
