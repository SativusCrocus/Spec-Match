import { describe, expect, it } from 'vitest';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  generateClearanceCardPdf,
  renderClearanceCardSvg
} from '../src/card/clearance-card.js';
import { ATLANTIC_DIESEL_COQ_TEXT, runAtlanticDieselDemo } from '../src/demos.js';
import {
  evaluateOcrFallbackNeed,
  filterWetStampInkRgba,
  parseCoQTextWithProvenance
} from '../src/extractor/index.js';

describe('Two-Tier Local Extractor, HSV Wet-Stamp Filter & 1-Page Clearance Card', () => {
  it('triggers Tier 2 OCR fallback when <40 tokens or missing test-method anchors', () => {
    const lowTokens = evaluateOcrFallbackNeed('Density 838.4 kg/m3');
    expect(lowTokens.needsOcrFallback).toBe(true);
    expect(lowTokens.reason).toBe('LOW_TOKEN_COUNT');

    const noAnchors = evaluateOcrFallbackNeed(
      Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ')
    );
    expect(noAnchors.needsOcrFallback).toBe(true);
    expect(noAnchors.reason).toBe('MISSING_TEST_METHOD_ANCHORS');

    const bornDigital = evaluateOcrFallbackNeed(ATLANTIC_DIESEL_COQ_TEXT);
    expect(bornDigital.needsOcrFallback).toBe(false);
    expect(bornDigital.reason).toBe('SUFFICIENT_BORN_DIGITAL');
  });

  it('filters blue and red surveyor wet-stamp pixels while preserving black printed text', () => {
    // 3 pixels: [blue stamp, red stamp, black printed ink]
    const rgba = new Uint8ClampedArray([
      25, 75, 220, 255,   // saturated blue wet stamp
      215, 30, 35, 255,   // saturated red wet stamp
      18, 20, 22, 255     // dark black printed text
    ]);
    const { filtered, removedStampPixels } = filterWetStampInkRgba(rgba);
    expect(removedStampPixels).toBe(2);
    // Blue & red replaced with white (255,255,255)
    expect([filtered[0], filtered[1], filtered[2]]).toEqual([255, 255, 255]);
    expect([filtered[4], filtered[5], filtered[6]]).toEqual([255, 255, 255]);
    // Black text preserved
    expect([filtered[8], filtered[9], filtered[10]]).toEqual([18, 20, 22]);
  });

  it('quarantines extracted cells with confidence < 0.95 and preserves bbox provenance', () => {
    const doc = parseCoQTextWithProvenance({
      rawText: ATLANTIC_DIESEL_COQ_TEXT,
      sourcePdfSha256: 'a'.repeat(64),
      fileName: 'scan.pdf',
      referenceTempC: 40,
      extractionTier: 'tesseract-wasm-local',
      tokens: [{ text: '66.0', page: 1, x0: 0.62, y0: 0.41, x1: 0.71, y1: 0.44 }],
      cellConfidences: { flash_point_c: 0.91, sulfur_mg_kg: 0.98 }
    });
    expect(doc.quarantinedCells.length).toBe(1);
    expect(doc.quarantinedCells[0].property).toBe('flash_point_c');
    expect(doc.quarantinedCells[0].bbox?.x0).toBeCloseTo(0.62, 2);
    expect(doc.extractionMs).toBeLessThan(500);
  });

  it('synthesizes 800x1040 Clearance Card SVG and pdf-lib vector PDF with SHA-256 provenance', async () => {
    const demo = await runAtlanticDieselDemo();
    const svg = renderClearanceCardSvg(demo.proof, {
      title: 'Atlantic Diesel 35,000 MT',
      vesselName: demo.coq.vesselName
    });
    expect(svg).toContain(`width="${CARD_WIDTH}" height="${CARD_HEIGHT}"`);
    expect(svg).toContain(demo.proof.sourcePdfSha256);
    expect(svg).toContain(demo.proof.canonicalProofSha256);
    expect(svg).toContain(demo.proof.verifyUrl);

    const { pdfBytes, elapsedMs } = await generateClearanceCardPdf(demo.proof);
    expect(pdfBytes.byteLength).toBeGreaterThan(1500);
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');
    // Fast local synthesis (<200ms even on cold font embed in CI/VM)
    expect(elapsedMs).toBeLessThan(200);
  });
});

it('reads sulphur in both spellings and normalises mass percent', () => {
  for (const name of ['Sulfur', 'Sulphur']) {
    const doc = parseCoQTextWithProvenance({rawText: name + ' ISO 8754 0.46 % m/m',
      referenceTempC: 50, sourcePdfSha256: '', fileName: 'sample.pdf'})
    expect(doc.properties.sulfur_mg_kg).toBeCloseTo(4600)
  }
})

it('preserves separate measurements on a single PDF page', async () => {
  const {PDFDocument} = await import('pdf-lib')
  const {extractBornDigitalPdfTokens} = await import('../src/extractor/pdfjs-worker.js')
  const pdf = await PDFDocument.create()
  const page = pdf.addPage()
  page.drawText('Density @ 15 C EN ISO 12185 832 kg/m3', {x:30,y:700})
  page.drawText('Total Sulfur EN ISO 20846 14 mg/kg', {x:30,y:670})
  page.drawText('Flash Point EN ISO 2719 63 C', {x:30,y:640})
  const {rawText} = await extractBornDigitalPdfTokens(await pdf.save())
  const {properties} = parseCoQTextWithProvenance({rawText,referenceTempC:40,
    sourcePdfSha256:'', fileName:'multi-row.pdf'})
  expect(properties).toMatchObject({density_15c_kg_m3:832, sulfur_mg_kg:14, flash_point_c:63})
})
