import { describe, expect, it } from 'vitest';
import {
  calculateCcai,
  evaluateCoQAgainstSpec,
  getAstmD975CloudGuidanceC,
  resolveEn590GradeForPort
} from '../src/specs.js';

describe('Edition-Explicit Specs, ISO 4259:2026 ±0.59R & Tamper Checks (src/specs.ts)', () => {
  it('resolves EN 590:2022 national switch calendars for NLRTM, DEHAM, GBFXT, CH, FR', () => {
    expect(resolveEn590GradeForPort('NLRTM', '2026-12-17').grade).toBe('Grade F');
    expect(resolveEn590GradeForPort('NLRTM', '2026-07-15').grade).toBe('Grade B');
    expect(resolveEn590GradeForPort('DEHAM', '2026-11-20').grade).toBe('Grade F');
    expect(resolveEn590GradeForPort('GBFXT', '2026-12-17').grade).toBe('Grade E');
    expect(resolveEn590GradeForPort('CH', '2026-12-17').grade).toBe('Grade F');
    expect(resolveEn590GradeForPort('FR', '2026-12-17').grade).toBe('Grade E');
  });

  it('classifies ISO 4259:2026 3-state verdicts (PASS, MARGINAL_WITHIN_0.59R, HARD_FAIL_BEYOND_0.59R)', () => {
    // EN 590 Sulfur limit = 10.0 mg/kg, R = 2.0 => 0.59R = 1.18 mg/kg (marginal band 10.01..11.18)
    const passRes = evaluateCoQAgainstSpec(
      { sulfur_mg_kg: 9.4, flash_point_c: 62.0 },
      { edition: 'EN_590_2022', grade: 'Grade F', rawText: 'ISO/IEC 17025' }
    );
    expect(passRes.overallVerdict).toBe('PASS');

    const marginalRes = evaluateCoQAgainstSpec(
      { sulfur_mg_kg: 10.8, flash_point_c: 62.0 },
      { edition: 'EN_590_2022', grade: 'Grade F', rawText: 'ISO/IEC 17025' }
    );
    expect(marginalRes.overallVerdict).toBe('MARGINAL_WITHIN_0.59R');
    expect(marginalRes.propertyVerdicts[0].disputeBand059R).toBeCloseTo(1.18, 2);

    const hardFailRes = evaluateCoQAgainstSpec(
      { sulfur_mg_kg: 12.5, flash_point_c: 62.0 },
      { edition: 'EN_590_2022', grade: 'Grade F', rawText: 'ISO/IEC 17025' }
    );
    expect(hardFailRes.overallVerdict).toBe('HARD_FAIL_BEYOND_0.59R');
  });

  it('enforces ASTM D1655 Jet A-1 dual Smoke Point / Naphthalenes conditional logic', () => {
    // Option A: Smoke Point >= 25 mm passes without Naphthalenes
    const optA = evaluateCoQAgainstSpec(
      { density_15c_kg_m3: 802, kinematic_viscosity_cst: 4.5, flash_point_c: 42, freeze_point_c: -50, smoke_point_mm: 26.0 },
      { edition: 'ASTM_D1655', rawText: 'ISO/IEC 17025' }
    );
    expect(optA.overallVerdict).toBe('PASS');

    // Option B: Smoke Point 20 mm (>=18) AND Naphthalenes 2.4% (<=3.0%) passes
    const optBPass = evaluateCoQAgainstSpec(
      { density_15c_kg_m3: 802, kinematic_viscosity_cst: 4.5, flash_point_c: 42, freeze_point_c: -50, smoke_point_mm: 20.0, naphthalenes_vol_pct: 2.4 },
      { edition: 'ASTM_D1655', rawText: 'ISO/IEC 17025' }
    );
    expect(optBPass.overallVerdict).toBe('PASS');

    // Option B fail: Smoke Point 20 mm AND Naphthalenes 3.6% (> 3.0 + 0.59*0.15)
    const optBFail = evaluateCoQAgainstSpec(
      { density_15c_kg_m3: 802, kinematic_viscosity_cst: 4.5, flash_point_c: 42, freeze_point_c: -50, smoke_point_mm: 20.0, naphthalenes_vol_pct: 3.6 },
      { edition: 'ASTM_D1655', rawText: 'ISO/IEC 17025' }
    );
    expect(optBFail.overallVerdict).toBe('HARD_FAIL_BEYOND_0.59R');
  });

  it('evaluates ASTM D975-26c state monthly 10th-percentile Cloud Point guidance', () => {
    expect(getAstmD975CloudGuidanceC('NY', '2026-12-17')).toBe(-14);
    expect(getAstmD975CloudGuidanceC('MN', '2026-01-15')).toBe(-31);
    const res = evaluateCoQAgainstSpec(
      { sulfur_mg_kg: 9.0, cloud_point_c: -5.0 },
      { edition: 'ASTM_D975_26C', usState: 'NY', date: '2026-12-17', rawText: 'ANAB ISO 17025' }
    );
    expect(res.overallVerdict).toBe('HARD_FAIL_BEYOND_0.59R');
  });

  it('detects CETANE_NUMBER_VS_INDEX_GAP, CCAI mismatch, and ISO 8217:2017 deprecation', () => {
    const cetaneTamper = evaluateCoQAgainstSpec(
      { cetane_number: 58.0, cetane_index: 48.0 },
      { edition: 'EN_590_2022', grade: 'Grade F', rawText: 'Uncertified lab report' }
    );
    expect(cetaneTamper.iso17025Detected).toBe(false);
    expect(cetaneTamper.tamperFlags.some((f) => f.code === 'CETANE_NUMBER_VS_INDEX_GAP')).toBe(true);
    expect(cetaneTamper.tamperFlags.some((f) => f.code === 'ISO_17025_NOT_DETECTED')).toBe(true);

    const ccaiCalc = calculateCcai(988.0, 450.0, 50);
    expect(ccaiCalc).toBeCloseTo(847.23, 2);

    const marineTamper = evaluateCoQAgainstSpec(
      { density_15c_kg_m3: 988.0, kinematic_viscosity_cst: 450.0, ccai: 830.0 },
      { edition: 'ISO_8217_2024', grade: 'RF 380', rawText: 'ISO 8217:2017 winter quality pour point' }
    );
    expect(marineTamper.tamperFlags.some((f) => f.code === 'CCAI_REPORTED_MISMATCH')).toBe(true);
    expect(
      marineTamper.tamperFlags.some((f) => f.code === 'ISO_8217_2017_DEPRECATED_SEASONAL_ASSUMPTION')
    ).toBe(true);
  });
});

it('matches marine viscosity grades as whole numbers', () => {
  for (const max of [80, 180, 380, 500]) {
    const result = evaluateCoQAgainstSpec({kinematic_viscosity_cst: 250},
      {edition: 'ISO_8217_2024', grade: 'RMG ' + max})
    expect(result.propertyVerdicts[0].max).toBe(max)
  }
})
