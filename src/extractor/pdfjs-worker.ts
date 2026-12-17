import {
  apiToDensityKgM3,
  fahrenheitToCelsius,
  sulfurPctToMgKg
} from '../blending.js';
import { detectIso17025Pedigree } from '../specs.js';
import {
  CoQDocument,
  ExtractedCell,
  FuelPropertyKey,
  NormalizedBBox,
  ReferenceTempC,
  SCHEMA_VERSION
} from '../types.js';
import {
  evaluateOcrFallbackNeed,
  partitionQuarantinedCells,
  QUARANTINE_CONFIDENCE_THRESHOLD
} from './ocr-fallback.js';

export interface PdfTextToken {
  text: string;
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence?: number;
}

interface PropertyRule {
  property: FuelPropertyKey;
  patterns: RegExp[];
  defaultUnit: string;
  normalize: (value: number, unit: string) => { value: number; unit: string };
}

const PROPERTY_RULES: readonly PropertyRule[] = [
  {
    property: 'density_15c_kg_m3',
    patterns: [/density\s*(?:@|at)?\s*15\s*°?\s*c/i, /api\s*gravity/i, /\bdensity\b/i],
    defaultUnit: 'kg/m3',
    normalize: (val, unit) => {
      if (/api/i.test(unit)) return { value: apiToDensityKgM3(val), unit: 'kg/m3' };
      if (/g\/ml|g\/cm3|kg\/l/i.test(unit) || (val > 0.6 && val < 1.2)) {
        return { value: val * 1000, unit: 'kg/m3' };
      }
      return { value: val, unit: 'kg/m3' };
    }
  },
  {
    property: 'sulfur_mg_kg',
    patterns: [/total\s*sul(?:f|ph)ur/i, /\bsul(?:f|ph)ur\b/i],
    defaultUnit: 'mg/kg',
    normalize: (val, unit) => {
      if (/%|wt%|m\/m/i.test(unit)) return { value: sulfurPctToMgKg(val), unit: 'mg/kg' };
      return { value: val, unit: 'mg/kg' };
    }
  },
  {
    property: 'kinematic_viscosity_cst',
    patterns: [/kinematic\s*viscosity/i, /\bviscosity\b/i],
    defaultUnit: 'cSt',
    normalize: (val) => ({ value: val, unit: 'cSt' })
  },
  {
    property: 'flash_point_c',
    patterns: [/flash\s*point/i, /\bpmcc\b/i],
    defaultUnit: '°C',
    normalize: (val, unit) => {
      if (/°?f\b/i.test(unit)) return { value: fahrenheitToCelsius(val), unit: '°C' };
      return { value: val, unit: '°C' };
    }
  },
  {
    property: 'cloud_point_c',
    patterns: [/cloud\s*point/i],
    defaultUnit: '°C',
    normalize: (val, unit) => {
      if (/°?f\b/i.test(unit)) return { value: fahrenheitToCelsius(val), unit: '°C' };
      return { value: val, unit: '°C' };
    }
  },
  {
    property: 'cfpp_c',
    patterns: [/\bcfpp\b/i, /cold\s*filter\s*plugging\s*point/i],
    defaultUnit: '°C',
    normalize: (val, unit) => {
      if (/°?f\b/i.test(unit)) return { value: fahrenheitToCelsius(val), unit: '°C' };
      return { value: val, unit: '°C' };
    }
  },
  {
    property: 'pour_point_c',
    patterns: [/pour\s*point/i],
    defaultUnit: '°C',
    normalize: (val, unit) => {
      if (/°?f\b/i.test(unit)) return { value: fahrenheitToCelsius(val), unit: '°C' };
      return { value: val, unit: '°C' };
    }
  },
  {
    property: 'freeze_point_c',
    patterns: [/freez(?:e|ing)\s*point/i],
    defaultUnit: '°C',
    normalize: (val, unit) => {
      if (/°?f\b/i.test(unit)) return { value: fahrenheitToCelsius(val), unit: '°C' };
      return { value: val, unit: '°C' };
    }
  },
  {
    property: 'cetane_number',
    patterns: [/cetane\s*number/i],
    defaultUnit: 'CN',
    normalize: (val) => ({ value: val, unit: 'CN' })
  },
  {
    property: 'cetane_index',
    patterns: [/cetane\s*index/i],
    defaultUnit: 'CI',
    normalize: (val) => ({ value: val, unit: 'CI' })
  },
  {
    property: 'smoke_point_mm',
    patterns: [/smoke\s*point/i],
    defaultUnit: 'mm',
    normalize: (val) => ({ value: val, unit: 'mm' })
  },
  {
    property: 'naphthalenes_vol_pct',
    patterns: [/naphthalenes/i],
    defaultUnit: '% vol',
    normalize: (val) => ({ value: val, unit: '% vol' })
  },
  {
    property: 'water_mg_kg',
    patterns: [/water\s*content/i, /\bwater\b/i],
    defaultUnit: 'mg/kg',
    normalize: (val, unit) => {
      if (/%/i.test(unit)) return { value: val * 10000, unit: 'mg/kg' };
      return { value: val, unit: 'mg/kg' };
    }
  },
  {
    property: 'fame_vol_pct',
    patterns: [/\bfame\b/i, /biodiesel\s*content/i],
    defaultUnit: '% v/v',
    normalize: (val) => ({ value: val, unit: '% v/v' })
  },
  {
    property: 'ccai',
    patterns: [/\bccai\b/i, /calculated\s*carbon\s*aromaticity/i],
    defaultUnit: 'index',
    normalize: (val) => ({ value: val, unit: 'index' })
  }
];

const METHOD_RX = /\b(?:ASTM\s*D\d+[a-z]?|EN\s*ISO\s*\d+|ISO\s*\d+|IP\s*\d+|EN\s*\d+)\b/i;

/**
 * Parse lines of text (with optional normalized bounding boxes from pdfjs-dist)
 * into structured CoQ cells with click-to-crop provenance and unit normalization.
 */
export function parseCoQTextWithProvenance(params: {
  rawText: string;
  tokens?: PdfTextToken[];
  sourcePdfSha256: string;
  fileName: string;
  referenceTempC: ReferenceTempC;
  extractionTier?: CoQDocument['extractionTier'];
  cellConfidences?: Partial<Record<FuelPropertyKey, number>>;
}): CoQDocument {
  const t0 = performance.now();
  const lines = params.rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const extractedCells: ExtractedCell[] = [];
  const seenProps = new Set<FuelPropertyKey>();

  for (const line of lines) {
    for (const rule of PROPERTY_RULES) {
      if (seenProps.has(rule.property)) continue;
      if (!rule.patterns.some((rx) => rx.test(line))) continue;

      const methodMatch = line.match(METHOD_RX);
      const testMethod = methodMatch?.[0];

      // Strip test method and reference temperature tokens before matching numeric result
      const cleaned = line
        .replace(METHOD_RX, ' ')
        .replace(/@\s*-?\d+\s*°?\s*[CF]/gi, ' ')
        .replace(/at\s*-?\d+\s*°?\s*[CF]/gi, ' ');

      // Match final numeric value + optional unit
      const numMatches = [...cleaned.matchAll(/([+-]?\d+(?:\.\d+)?)\s*(kg\/m3|kg\/m³|g\/ml|g\/cm3|°?api|mg\/kg|ppmw?|%\s*m\/m|%\s*v\/v|%\s*vol|wt%|%|cst|mm2\/s|mm²\/s|°?c|°?f|mm|cn|ci|index)?/gi)];
      if (numMatches.length === 0) continue;

      const last = numMatches[numMatches.length - 1];
      const numericValue = Number(last[1]);
      if (!Number.isFinite(numericValue)) continue;

      const rawUnit = (last[2] ?? rule.defaultUnit).trim();
      const norm = rule.normalize(numericValue, rawUnit);

      // Resolve normalized bbox from pdfjs-dist tokens if available
      let bbox: NormalizedBBox | undefined;
      if (params.tokens && params.tokens.length > 0) {
        const hit = params.tokens.find((tok) => tok.text.includes(last[1]));
        if (hit) {
          bbox = {
            page: hit.page,
            x0: hit.x0,
            y0: hit.y0,
            x1: hit.x1,
            y1: hit.y1
          };
        }
      }

      const confidence =
        params.cellConfidences?.[rule.property] ??
        (params.extractionTier === 'pdfjs-born-digital' || !params.extractionTier ? 0.99 : 0.96);

      extractedCells.push({
        property: rule.property,
        rawLabel: line.slice(0, 48),
        rawValue: `${last[1]} ${rawUnit}`.trim(),
        numericValue,
        unit: rawUnit,
        normalizedValue: norm.value,
        normalizedUnit: norm.unit,
        testMethod,
        confidence,
        quarantined: confidence < QUARANTINE_CONFIDENCE_THRESHOLD,
        bbox
      });
      seenProps.add(rule.property);
      break;
    }
  }

  const { verified, quarantined } = partitionQuarantinedCells(extractedCells);
  const allCells = [...verified, ...quarantined];
  const properties: Partial<Record<FuelPropertyKey, number>> = {};
  for (const c of allCells) {
    properties[c.property] = c.normalizedValue;
  }

  const pedigree = detectIso17025Pedigree(params.rawText);
  const fallbackCheck = evaluateOcrFallbackNeed(params.rawText);

  const vesselMatch = params.rawText.match(/(?:vessel|m\/t|mt)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\s\-]{2,32})/i);
  const labMatch = params.rawText.match(/(SGS|Intertek|Bureau Veritas|Inspectorate|Saybolt|AmSpec|Camin Cargo)/i);

  return {
    schema: SCHEMA_VERSION,
    documentId: `coq_${params.sourcePdfSha256.slice(0, 12)}`,
    sourcePdfSha256: params.sourcePdfSha256,
    fileName: params.fileName,
    vesselName: vesselMatch?.[1]?.trim(),
    laboratory: labMatch?.[1],
    referenceTempC: params.referenceTempC,
    rawText: params.rawText,
    iso17025Detected: pedigree.detected,
    iso17025Matches: pedigree.matches,
    extractionTier: params.extractionTier ?? 'pdfjs-born-digital',
    extractionMs: Math.max(0.1, performance.now() - t0),
    tokenCount: fallbackCheck.tokenCount,
    cells: allCells,
    quarantinedCells: quarantined,
    properties
  };
}

/**
 * Browser/Node pdfjs-dist wrapper that extracts text tokens + normalized (0..1) bounding boxes
 * locally in a Web Worker without uploading bytes.
 */
export async function extractBornDigitalPdfTokens(pdfBytes: Uint8Array): Promise<{
  rawText: string;
  tokens: PdfTextToken[];
}> {
  // Dynamic import so CLI/Node environments without pdfjs-dist still run JSON/text/synthetic paths cleanly
  const pdfjs = await import('pdfjs-dist');
  const loadingTask = pdfjs.getDocument({ data: pdfBytes });
  const pdf = await loadingTask.promise;

  const tokens: PdfTextToken[] = [];
  const pageLines: string[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();

    let line = '';
    let previousY: number | undefined;
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const tx = item.transform;
      const x0 = Math.max(0, Math.min(1, tx[4] / viewport.width));
      const yBottom = tx[5];
      const height = Math.max(8, Math.abs(tx[3] || 10));
      const y0 = Math.max(0, Math.min(1, 1 - (yBottom + height) / viewport.height));
      const x1 = Math.max(x0, Math.min(1, (tx[4] + (item.width || 20)) / viewport.width));
      const y1 = Math.max(y0, Math.min(1, 1 - yBottom / viewport.height));

      tokens.push({
        text: item.str,
        page: p,
        x0,
        y0,
        x1,
        y1,
        confidence: 0.99
      });
      if (previousY !== undefined && Math.abs(yBottom - previousY) > 3) {
        pageLines.push(line);
        line = '';
      }
      line += ' ' + item.str;
      previousY = yBottom;
      if (item.hasEOL) {
        pageLines.push(line);
        line = '';
        previousY = undefined;
      }
    }
    if (line) pageLines.push(line);
  }

  return { rawText: pageLines.join('\n'), tokens };
}
