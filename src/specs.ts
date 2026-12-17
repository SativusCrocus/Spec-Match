import {
  FuelPropertyKey,
  PortCode,
  PropertySpecLimit,
  PropertyVerdict,
  ReferenceTempC,
  SCHEMA_VERSION,
  SpecEdition,
  SpecEvaluationResult,
  TamperFlag,
  VerdictState
} from './types.js';

export interface SpecGradeDefinition {
  edition: SpecEdition;
  grade: string;
  label: string;
  referenceTempC: ReferenceTempC;
  limits: PropertySpecLimit[];
  /** Optional custom conditional rule (e.g., ASTM D1655 dual Smoke Point / Naphthalenes) */
  conditionalEvaluator?: (
    props: Partial<Record<FuelPropertyKey, number>>
  ) => PropertyVerdict[];
}

// ---------------------------------------------------------------------------
// ISO 4259:2026 Reproducibility (R) & ±0.59R Dispute Band Classifier
// ---------------------------------------------------------------------------

export function resolveReproducibilityR(
  rule: number | ((value: number) => number),
  value: number
): number {
  return typeof rule === 'function' ? rule(value) : rule;
}

/**
 * ISO 4259:2026 3-state verdict using ±0.59R reproducibility dispute band:
 * - PASS: strictly within specification limit(s)
 * - MARGINAL_WITHIN_0.59R: exceeds limit by <= 0.59R (recipient dispute zone; cannot reject on single test)
 * - HARD_FAIL_BEYOND_0.59R: exceeds limit by > 0.59R (statistically proven off-spec at 95% confidence)
 */
export function classifyIso4259(
  limit: PropertySpecLimit,
  measured: number
): PropertyVerdict {
  const R = resolveReproducibilityR(limit.reproducibilityR, measured);
  const band = 0.59 * R;

  let verdict: VerdictState = 'PASS';
  let margin = 0;
  let explanation = 'Within specification limit';

  if (limit.max !== undefined && measured > limit.max) {
    const excess = measured - limit.max;
    margin = -excess;
    if (excess <= band) {
      verdict = 'MARGINAL_WITHIN_0.59R';
      explanation = `Exceeds max ${limit.max} ${limit.unit} by ${excess.toFixed(2)}, within ISO 4259:2026 0.59R dispute band (±${band.toFixed(2)}, R=${R.toFixed(2)})`;
    } else {
      verdict = 'HARD_FAIL_BEYOND_0.59R';
      explanation = `Exceeds max ${limit.max} ${limit.unit} by ${excess.toFixed(2)}, beyond ISO 4259:2026 0.59R dispute band (${(limit.max + band).toFixed(2)} ${limit.unit})`;
    }
  } else if (limit.min !== undefined && measured < limit.min) {
    const deficit = limit.min - measured;
    margin = -deficit;
    if (deficit <= band) {
      verdict = 'MARGINAL_WITHIN_0.59R';
      explanation = `Below min ${limit.min} ${limit.unit} by ${deficit.toFixed(2)}, within ISO 4259:2026 0.59R dispute band (±${band.toFixed(2)}, R=${R.toFixed(2)})`;
    } else {
      verdict = 'HARD_FAIL_BEYOND_0.59R';
      explanation = `Below min ${limit.min} ${limit.unit} by ${deficit.toFixed(2)}, beyond ISO 4259:2026 0.59R dispute band (${(limit.min - band).toFixed(2)} ${limit.unit})`;
    }
  } else {
    const margins: number[] = [];
    if (limit.max !== undefined) margins.push(limit.max - measured);
    if (limit.min !== undefined) margins.push(measured - limit.min);
    margin = margins.length > 0 ? Math.min(...margins) : 0;
    explanation = `Pass (margin +${margin.toFixed(2)} ${limit.unit}; 0.59R=±${band.toFixed(2)})`;
  }

  return {
    property: limit.property,
    label: limit.label,
    unit: limit.unit,
    measured,
    min: limit.min,
    max: limit.max,
    reproducibilityR: R,
    disputeBand059R: band,
    verdict,
    margin,
    testMethod: limit.testMethod,
    explanation
  };
}

// ---------------------------------------------------------------------------
// Edition-Explicit Spec Tables
// ---------------------------------------------------------------------------

const EN590_TEMPERATE_CFPP: Record<string, number> = {
  'Grade A': 5,
  'Grade B': 0,
  'Grade C': -5,
  'Grade D': -10,
  'Grade E': -15,
  'Grade F': -20
};

const EN590_ARCTIC_LIMITS: Record<
  string,
  { cfppMax: number; cloudMax: number; densityMin: number; densityMax: number; viscMin: number; cetaneMin: number }
> = {
  'Class 0': { cfppMax: -20, cloudMax: -10, densityMin: 800, densityMax: 845, viscMin: 1.5, cetaneMin: 49 },
  'Class 1': { cfppMax: -26, cloudMax: -16, densityMin: 800, densityMax: 845, viscMin: 1.5, cetaneMin: 49 },
  'Class 2': { cfppMax: -32, cloudMax: -22, densityMin: 800, densityMax: 840, viscMin: 1.5, cetaneMin: 48 },
  'Class 3': { cfppMax: -38, cloudMax: -28, densityMin: 800, densityMax: 840, viscMin: 1.4, cetaneMin: 47 },
  'Class 4': { cfppMax: -44, cloudMax: -34, densityMin: 800, densityMax: 840, viscMin: 1.2, cetaneMin: 47 }
};

/**
 * EN 590:2022 National Switch Calendars for NLRTM, DEHAM, GBFXT, CH, FR.
 * Dates evaluated by month (1..12) and day (1..31).
 */
export function resolveEn590GradeForPort(port: PortCode, isoDate: string): {
  grade: string;
  seasonWindow: string;
} {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid ISO date for national switch calendar: ${isoDate}`);
  }
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const md = m * 100 + day;

  switch (port) {
    case 'NLRTM': // Netherlands (Rotterdam): Apr 16-Sep 30 Grade B, Oct 1-Nov 30 & Mar 1-Apr 15 Grade D, Dec 1-Feb 29 Grade F
      if (md >= 416 && md <= 930) return { grade: 'Grade B', seasonWindow: 'NLRTM Summer (Apr 16 – Sep 30)' };
      if (md >= 1201 || md <= 229) return { grade: 'Grade F', seasonWindow: 'NLRTM Winter (Dec 1 – Feb 29)' };
      return { grade: 'Grade D', seasonWindow: 'NLRTM Intermediate (Mar 1 – Apr 15 / Oct 1 – Nov 30)' };

    case 'DEHAM': // Germany (Hamburg, DIN EN 590): Apr 15-Sep 30 Grade B, Oct 1-Nov 15 & Mar 1-Apr 14 Grade D, Nov 16-Feb 29 Grade F
      if (md >= 415 && md <= 930) return { grade: 'Grade B', seasonWindow: 'DEHAM Summer (Apr 15 – Sep 30)' };
      if (md >= 1116 || md <= 229) return { grade: 'Grade F', seasonWindow: 'DEHAM Winter (Nov 16 – Feb 29)' };
      return { grade: 'Grade D', seasonWindow: 'DEHAM Transition (Mar 1 – Apr 14 / Oct 1 – Nov 15)' };

    case 'GBFXT': // UK (Felixstowe, BS EN 590): Mar 16-Nov 15 Grade C (-5°C), Nov 16-Mar 15 Grade E (-15°C)
      if (md >= 316 && md <= 1115) return { grade: 'Grade C', seasonWindow: 'GBFXT Summer (Mar 16 – Nov 15)' };
      return { grade: 'Grade E', seasonWindow: 'GBFXT Winter (Nov 16 – Mar 15)' };

    case 'CH': // Switzerland (SN EN 590): May 1-Sep 30 Grade B, Oct 1-Nov 15 & Mar 1-Apr 30 Grade D, Nov 16-Feb 29 Grade F (Arctic Class 0/1 in alpine)
      if (md >= 501 && md <= 930) return { grade: 'Grade B', seasonWindow: 'CH Summer (May 1 – Sep 30)' };
      if (md >= 1116 || md <= 229) return { grade: 'Grade F', seasonWindow: 'CH Winter (Nov 16 – Feb 29)' };
      return { grade: 'Grade D', seasonWindow: 'CH Transition (Mar 1 – Apr 30 / Oct 1 – Nov 15)' };

    case 'FR': // France (NF EN 590): Apr 1-Oct 31 Grade B (0°C), Nov 1-Mar 31 Grade E (-15°C)
      if (md >= 401 && md <= 1031) return { grade: 'Grade B', seasonWindow: 'FR Summer (Apr 1 – Oct 31)' };
      return { grade: 'Grade E', seasonWindow: 'FR Winter (Nov 1 – Mar 31)' };
  }
}

/**
 * ASTM D975-26c Appendix X5 State Monthly 10th-Percentile Cloud Point Guidance (°C)
 * Months indexed 0 (Jan) .. 11 (Dec)
 */
export const ASTM_D975_STATE_10TH_PCT_CP_C: Record<string, readonly number[]> = {
  NY: [-18, -17, -11, -3, 3, 9, 12, 11, 6, 0, -6, -14],
  NJ: [-14, -13, -7, -1, 5, 11, 14, 13, 8, 2, -4, -10],
  TX: [-4, -2, 2, 7, 13, 18, 20, 20, 16, 9, 3, -2],
  LA: [-1, 1, 5, 10, 15, 20, 22, 22, 18, 11, 5, 1],
  CA: [0, 2, 3, 5, 8, 11, 13, 13, 11, 7, 3, 0],
  MN: [-31, -28, -20, -9, -1, 5, 9, 7, 1, -6, -16, -26],
  ND: [-32, -29, -21, -10, -2, 4, 8, 6, 0, -7, -18, -28],
  IL: [-21, -18, -11, -3, 4, 10, 13, 12, 7, 0, -8, -16],
  WA: [-7, -5, -2, 1, 5, 8, 10, 10, 7, 2, -2, -6],
  FL: [5, 6, 9, 13, 18, 22, 23, 23, 22, 17, 11, 7]
};

export function getAstmD975CloudGuidanceC(stateCode: string, isoDate: string): number {
  const row = ASTM_D975_STATE_10TH_PCT_CP_C[stateCode.toUpperCase()];
  if (!row) {
    throw new Error(`Unsupported US state code for ASTM D975-26c CP guidance: ${stateCode}`);
  }
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  return row[d.getUTCMonth()];
}

export function getSpecDefinition(
  edition: SpecEdition,
  gradeOrOptions?: {
    grade?: string;
    port?: PortCode;
    usState?: string;
    date?: string;
  }
): { definition: SpecGradeDefinition; calendarNote?: string } {
  const evalDate = gradeOrOptions?.date ?? '2026-12-17';

  if (edition === 'EN_590_2022') {
    let grade = gradeOrOptions?.grade;
    let calendarNote: string | undefined;
    if (!grade && gradeOrOptions?.port) {
      const resolved = resolveEn590GradeForPort(gradeOrOptions.port, evalDate);
      grade = resolved.grade;
      calendarNote = `${resolved.seasonWindow} -> EN 590:2022 ${grade}`;
    }
    grade = grade ?? 'Grade F';

    if (grade in EN590_ARCTIC_LIMITS) {
      const a = EN590_ARCTIC_LIMITS[grade];
      return {
        calendarNote,
        definition: {
          edition: 'EN_590_2022',
          grade,
          label: `EN 590:2022 Arctic ${grade}`,
          referenceTempC: 40,
          limits: [
            { property: 'density_15c_kg_m3', label: 'Density @ 15°C', unit: 'kg/m³', min: a.densityMin, max: a.densityMax, reproducibilityR: 1.5, testMethod: 'EN ISO 12185' },
            { property: 'sulfur_mg_kg', label: 'Sulfur', unit: 'mg/kg', max: 10.0, reproducibilityR: 2.0, testMethod: 'EN ISO 20846' },
            { property: 'kinematic_viscosity_cst', label: 'Viscosity @ 40°C', unit: 'cSt', min: a.viscMin, max: 4.0, reproducibilityR: (v) => 0.0065 * v, testMethod: 'EN ISO 3104' },
            { property: 'flash_point_c', label: 'Flash Point (PMCC)', unit: '°C', min: 55.0, reproducibilityR: 3.5, testMethod: 'EN ISO 2719' },
            { property: 'cfpp_c', label: 'CFPP', unit: '°C', max: a.cfppMax, reproducibilityR: 3.0, testMethod: 'EN 116' },
            { property: 'cloud_point_c', label: 'Cloud Point', unit: '°C', max: a.cloudMax, reproducibilityR: 4.0, testMethod: 'EN ISO 3015' },
            { property: 'cetane_number', label: 'Cetane Number', unit: 'CN', min: a.cetaneMin, reproducibilityR: 4.1, testMethod: 'EN ISO 5165' },
            { property: 'cetane_index', label: 'Cetane Index', unit: 'CI', min: 46.0, reproducibilityR: 2.0, testMethod: 'EN ISO 4264' },
            { property: 'water_mg_kg', label: 'Water Content', unit: 'mg/kg', max: 200, reproducibilityR: 40, testMethod: 'EN ISO 12937' },
            { property: 'fame_vol_pct', label: 'FAME Content', unit: '% v/v', max: 7.0, reproducibilityR: 0.4, testMethod: 'EN 14078' }
          ]
        }
      };
    }

    const cfppMax = EN590_TEMPERATE_CFPP[grade] ?? -20;
    return {
      calendarNote,
      definition: {
        edition: 'EN_590_2022',
        grade,
        label: `EN 590:2022 Temperate ${grade}`,
        referenceTempC: 40,
        limits: [
          { property: 'density_15c_kg_m3', label: 'Density @ 15°C', unit: 'kg/m³', min: 820.0, max: 845.0, reproducibilityR: 1.5, testMethod: 'EN ISO 12185' },
          { property: 'sulfur_mg_kg', label: 'Sulfur', unit: 'mg/kg', max: 10.0, reproducibilityR: 2.0, testMethod: 'EN ISO 20846' },
          { property: 'kinematic_viscosity_cst', label: 'Viscosity @ 40°C', unit: 'cSt', min: 2.0, max: 4.5, reproducibilityR: (v) => 0.0065 * v, testMethod: 'EN ISO 3104' },
          { property: 'flash_point_c', label: 'Flash Point (PMCC)', unit: '°C', min: 55.0, reproducibilityR: 3.5, testMethod: 'EN ISO 2719' },
          { property: 'cfpp_c', label: 'CFPP', unit: '°C', max: cfppMax, reproducibilityR: 3.0, testMethod: 'EN 116' },
          { property: 'cetane_number', label: 'Cetane Number', unit: 'CN', min: 51.0, reproducibilityR: 4.1, testMethod: 'EN ISO 5165' },
          { property: 'cetane_index', label: 'Cetane Index', unit: 'CI', min: 46.0, reproducibilityR: 2.0, testMethod: 'EN ISO 4264' },
          { property: 'water_mg_kg', label: 'Water Content', unit: 'mg/kg', max: 200, reproducibilityR: 40, testMethod: 'EN ISO 12937' },
          { property: 'fame_vol_pct', label: 'FAME Content', unit: '% v/v', max: 7.0, reproducibilityR: 0.4, testMethod: 'EN 14078' }
        ]
      }
    };
  }

  if (edition === 'ASTM_D975_26C') {
    const state = (gradeOrOptions?.usState ?? 'NY').toUpperCase();
    const cpGuidance = getAstmD975CloudGuidanceC(state, evalDate);
    return {
      calendarNote: `ASTM D975-26c No. 2-D S15 (${state} 10th-percentile Cloud Point guidance: ${cpGuidance}°C)`,
      definition: {
        edition: 'ASTM_D975_26C',
        grade: `No. 2-D S15 (${state})`,
        label: `ASTM D975-26c No. 2-D S15`,
        referenceTempC: 40,
        limits: [
          { property: 'sulfur_mg_kg', label: 'Sulfur (S15 ULSD)', unit: 'mg/kg', max: 15.0, reproducibilityR: 2.5, testMethod: 'ASTM D5453' },
          { property: 'kinematic_viscosity_cst', label: 'Viscosity @ 40°C', unit: 'cSt', min: 1.9, max: 4.1, reproducibilityR: (v) => 0.0065 * v, testMethod: 'ASTM D445' },
          { property: 'flash_point_c', label: 'Flash Point (PMCC)', unit: '°C', min: 52.0, reproducibilityR: 3.5, testMethod: 'ASTM D93' },
          { property: 'cloud_point_c', label: `Cloud Point (${state} 10th-pct)`, unit: '°C', max: cpGuidance, reproducibilityR: 4.0, testMethod: 'ASTM D2500' },
          { property: 'cetane_number', label: 'Cetane Number', unit: 'CN', min: 40.0, reproducibilityR: 4.1, testMethod: 'ASTM D613' }
        ]
      }
    };
  }

  if (edition === 'ASTM_D1655') {
    return {
      definition: {
        edition: 'ASTM_D1655',
        grade: 'Jet A-1',
        label: 'ASTM D1655 Jet A-1',
        referenceTempC: -20,
        limits: [
          { property: 'density_15c_kg_m3', label: 'Density @ 15°C', unit: 'kg/m³', min: 775.0, max: 840.0, reproducibilityR: 1.5, testMethod: 'ASTM D4052' },
          { property: 'sulfur_mg_kg', label: 'Total Sulfur', unit: 'mg/kg', max: 3000.0, reproducibilityR: 150.0, testMethod: 'ASTM D4294' },
          { property: 'kinematic_viscosity_cst', label: 'Viscosity @ -20°C', unit: 'cSt', max: 8.0, reproducibilityR: 0.25, testMethod: 'ASTM D445' },
          { property: 'flash_point_c', label: 'Flash Point (Tag/Abel)', unit: '°C', min: 38.0, reproducibilityR: 2.5, testMethod: 'ASTM D56 / IP 170' },
          { property: 'freeze_point_c', label: 'Freezing Point', unit: '°C', max: -47.0, reproducibilityR: 2.5, testMethod: 'ASTM D2386' }
        ],
        conditionalEvaluator: (props) => {
          const sp = props.smoke_point_mm;
          const naph = props.naphthalenes_vol_pct;
          if (sp === undefined && naph === undefined) return [];

          // ASTM D1655 dual Smoke Point / Naphthalenes conditional rule:
          // Option A: Smoke Point >= 25.0 mm
          // Option B: Smoke Point >= 18.0 mm AND Naphthalenes <= 3.0 % vol
          if (sp !== undefined && sp >= 25.0) {
            return [
              classifyIso4259(
                {
                  property: 'smoke_point_mm',
                  label: 'Smoke Point (Option A >= 25 mm)',
                  unit: 'mm',
                  min: 25.0,
                  reproducibilityR: 3.0,
                  testMethod: 'ASTM D1322'
                },
                sp
              )
            ];
          }

          const results: PropertyVerdict[] = [];
          if (sp !== undefined) {
            results.push(
              classifyIso4259(
                {
                  property: 'smoke_point_mm',
                  label: 'Smoke Point (Option B >= 18 mm w/ Naphthalenes <= 3.0%)',
                  unit: 'mm',
                  min: 18.0,
                  reproducibilityR: 3.0,
                  testMethod: 'ASTM D1322'
                },
                sp
              )
            );
          }
          if (naph !== undefined) {
            results.push(
              classifyIso4259(
                {
                  property: 'naphthalenes_vol_pct',
                  label: 'Naphthalenes (Option B <= 3.0% vol)',
                  unit: '% vol',
                  max: 3.0,
                  reproducibilityR: 0.15,
                  testMethod: 'ASTM D1840'
                },
                naph
              )
            );
          } else if (sp !== undefined && sp < 25.0) {
            // Missing Naphthalenes when Smoke Point < 25 mm -> fail Option A
            return [
              classifyIso4259(
                {
                  property: 'smoke_point_mm',
                  label: 'Smoke Point (Naphthalenes not reported; requires >= 25 mm)',
                  unit: 'mm',
                  min: 25.0,
                  reproducibilityR: 3.0,
                  testMethod: 'ASTM D1322'
                },
                sp
              )
            ];
          }
          return results;
        }
      }
    };
  }

  // ISO_8217_2024 (Table 2 VLSFO/ULSFO & Table 3 Bio-Residuals)
  const grade = gradeOrOptions?.grade ?? 'RMG 380';
  const isBioResidual = grade.startsWith('RF ');
  const isUlsfo = grade.includes('ULSFO');
  const maxVisc = grade.split(/\s+/).includes('80')
    ? 80.0
    : grade.includes('180')
      ? 180.0
      : grade.includes('500')
        ? 500.0
        : 380.0;
  const maxSulfur = isUlsfo ? 1000.0 : 5000.0;

  const limits: PropertySpecLimit[] = [
    { property: 'density_15c_kg_m3', label: 'Density @ 15°C', unit: 'kg/m³', max: 991.0, reproducibilityR: 1.5, testMethod: 'ISO 12185' },
    { property: 'sulfur_mg_kg', label: isUlsfo ? 'Sulfur (ECA ULSFO 0.10%)' : 'Sulfur (IMO 2020 VLSFO 0.50%)', unit: 'mg/kg', max: maxSulfur, reproducibilityR: (s) => Math.max(50, 0.05 * s), testMethod: 'ISO 8754' },
    { property: 'kinematic_viscosity_cst', label: 'Viscosity @ 50°C', unit: 'cSt', max: maxVisc, reproducibilityR: (v) => 0.074 * v, testMethod: 'ISO 3104' },
    { property: 'flash_point_c', label: 'Flash Point (PMCC)', unit: '°C', min: 60.0, reproducibilityR: 3.5, testMethod: 'ISO 2719' },
    { property: 'pour_point_c', label: 'Pour Point (ISO 8217:2024)', unit: '°C', max: 30.0, reproducibilityR: 6.0, testMethod: 'ISO 3016' },
    { property: 'ccai', label: 'CCAI', unit: 'index', max: 870.0, reproducibilityR: 10.0, testMethod: 'ISO 8217:2024 Calc' }
  ];

  if (isBioResidual) {
    limits.push({
      property: 'fame_vol_pct',
      label: 'Bio-FAME Content (Table 3 Bio-Residual)',
      unit: '% v/v',
      max: 100.0,
      reproducibilityR: 1.0,
      testMethod: 'EN 14078 / ASTM D7963'
    });
  }

  return {
    calendarNote: isBioResidual
      ? `ISO 8217:2024 Table 3 Bio-Residual (${grade})`
      : `ISO 8217:2024 Table 2 Residual Marine Fuel (${grade})`,
    definition: {
      edition: 'ISO_8217_2024',
      grade,
      label: isBioResidual ? `ISO 8217:2024 Table 3 ${grade}` : `ISO 8217:2024 Table 2 ${grade}`,
      referenceTempC: 50,
      limits
    }
  };
}

// ---------------------------------------------------------------------------
// Pedigree & Tamper / Plausibility Checks
// ---------------------------------------------------------------------------

const ISO_17025_PATTERNS: readonly RegExp[] = [
  /ISO\s*\/?\s*IEC\s*17025/i,
  /ISO\s*17025/i,
  /\bUKAS\b/,
  /\bDAkkS\b/i,
  /\bRvA\b/,
  /\bANAB\b/,
  /\bA2LA\b/,
  /\bCOFRAC\b/
];

export function detectIso17025Pedigree(rawText: string): {
  detected: boolean;
  matches: string[];
} {
  const matches: string[] = [];
  for (const rx of ISO_17025_PATTERNS) {
    const m = rawText.match(rx);
    if (m) matches.push(m[0]);
  }
  return { detected: matches.length > 0, matches };
}

/**
 * Calculated Carbon Aromaticity Index (ISO 8217):
 * CCAI = rho_15C - 81 - 141 * log10(log10(v_T + 0.85)) - 483 * log10((T + 273) / 323)
 */
export function calculateCcai(density15cKgM3: number, viscosityCst: number, tempC = 50): number {
  if (viscosityCst <= 0.15) {
    throw new RangeError(`Viscosity ${viscosityCst} cSt too low for CCAI log10(log10(v + 0.85))`);
  }
  return (
    density15cKgM3 -
    81 -
    141 * Math.log10(Math.log10(viscosityCst + 0.85)) -
    483 * Math.log10((tempC + 273) / 323)
  );
}

export function runTamperAndPlausibilityChecks(
  properties: Partial<Record<FuelPropertyKey, number>>,
  options: {
    edition: SpecEdition;
    referenceTempC: ReferenceTempC;
    rawText?: string;
    iso17025Detected: boolean;
  }
): TamperFlag[] {
  const flags: TamperFlag[] = [];

  if (!options.iso17025Detected) {
    flags.push({
      code: 'ISO_17025_NOT_DETECTED',
      severity: 'WARNING',
      message: 'No ISO/IEC 17025 accreditation anchor (UKAS/DAkkS/RvA/ANAB/A2LA/COFRAC) detected on CoQ'
    });
  }

  // 1. Cetane Number vs Cetane Index gap (> 5.0 points indicates 2-EHN additive doping or tampered CoQ)
  if (properties.cetane_number !== undefined && properties.cetane_index !== undefined) {
    const gap = Math.abs(properties.cetane_number - properties.cetane_index);
    if (gap > 5.0) {
      flags.push({
        code: 'CETANE_NUMBER_VS_INDEX_GAP',
        severity: 'CRITICAL',
        computedValue: gap,
        message: `CETANE_NUMBER_VS_INDEX_GAP: |CN (${properties.cetane_number}) - CI (${properties.cetane_index})| = ${gap.toFixed(1)} > 5.0 (suspected 2-EHN cetane improver doping or altered lab report)`
      });
    }
  }

  // 2. CCAI plausibility & mismatch check for residual marine fuels
  if (
    options.edition === 'ISO_8217_2024' &&
    properties.density_15c_kg_m3 !== undefined &&
    properties.kinematic_viscosity_cst !== undefined
  ) {
    const computedCcai = calculateCcai(
      properties.density_15c_kg_m3,
      properties.kinematic_viscosity_cst,
      options.referenceTempC
    );
    if (computedCcai > 870) {
      flags.push({
        code: 'CCAI_IGNITION_DELAY_RISK',
        severity: 'CRITICAL',
        computedValue: computedCcai,
        message: `Computed CCAI ${computedCcai.toFixed(1)} exceeds 870.0 ISO 8217:2024 ceiling (severe ignition delay / aromaticity risk)`
      });
    } else if (computedCcai < 780) {
      flags.push({
        code: 'CCAI_IMPLAUSIBLE_LOW',
        severity: 'WARNING',
        computedValue: computedCcai,
        message: `Computed CCAI ${computedCcai.toFixed(1)} is below 780.0 (implausible density/viscosity pairing for residual fuel)`
      });
    }
    if (properties.ccai !== undefined && Math.abs(computedCcai - properties.ccai) > 5.0) {
      flags.push({
        code: 'CCAI_REPORTED_MISMATCH',
        severity: 'CRITICAL',
        computedValue: computedCcai,
        reportedValue: properties.ccai,
        message: `Reported CCAI (${properties.ccai.toFixed(1)}) deviates from physics-computed CCAI (${computedCcai.toFixed(1)}) by ${Math.abs(computedCcai - properties.ccai).toFixed(1)} (> 5.0 tamper threshold)`
      });
    }
  }

  // 3. Warn against deprecated ISO 8217:2017 seasonal pour/cloud/CFPP assumptions
  if (
    options.edition === 'ISO_8217_2024' &&
    options.rawText &&
    /ISO\s*8217\s*:\s*2017|winter\s+quality\s+pour\s+point|summer\s+quality\s+pour\s+point/i.test(
      options.rawText
    )
  ) {
    flags.push({
      code: 'ISO_8217_2017_DEPRECATED_SEASONAL_ASSUMPTION',
      severity: 'WARNING',
      message:
        'CoQ references deprecated ISO 8217:2017 seasonal pour/cloud/CFPP split; ISO 8217:2024 removed seasonal winter/summer pour point tiers in favor of explicit report-and-verify cold flow characteristics'
    });
  }

  return flags;
}

// ---------------------------------------------------------------------------
// Full Spec Evaluator
// ---------------------------------------------------------------------------

export function evaluateCoQAgainstSpec(
  properties: Partial<Record<FuelPropertyKey, number>>,
  options: {
    edition: SpecEdition;
    grade?: string;
    port?: PortCode;
    usState?: string;
    date?: string;
    rawText?: string;
    iso17025Detected?: boolean;
    iso17025Matches?: string[];
  }
): SpecEvaluationResult {
  const { definition, calendarNote } = getSpecDefinition(options.edition, {
    grade: options.grade,
    port: options.port,
    usState: options.usState,
    date: options.date
  });

  const pedigree =
    options.iso17025Detected !== undefined
      ? { detected: options.iso17025Detected, matches: options.iso17025Matches ?? [] }
      : detectIso17025Pedigree(options.rawText ?? '');

  // Auto-compute CCAI for ISO 8217 if density + viscosity present and ccai not explicitly passed
  const effectiveProps: Partial<Record<FuelPropertyKey, number>> = { ...properties };
  if (
    options.edition === 'ISO_8217_2024' &&
    effectiveProps.ccai === undefined &&
    effectiveProps.density_15c_kg_m3 !== undefined &&
    effectiveProps.kinematic_viscosity_cst !== undefined
  ) {
    effectiveProps.ccai = calculateCcai(
      effectiveProps.density_15c_kg_m3,
      effectiveProps.kinematic_viscosity_cst,
      definition.referenceTempC
    );
  }

  const propertyVerdicts: PropertyVerdict[] = [];
  for (const limit of definition.limits) {
    const val = effectiveProps[limit.property];
    if (val === undefined) continue;
    propertyVerdicts.push(classifyIso4259(limit, val));
  }

  if (definition.conditionalEvaluator) {
    propertyVerdicts.push(...definition.conditionalEvaluator(effectiveProps));
  }

  let overallVerdict: VerdictState = 'PASS';
  if (propertyVerdicts.some((v) => v.verdict === 'HARD_FAIL_BEYOND_0.59R')) {
    overallVerdict = 'HARD_FAIL_BEYOND_0.59R';
  } else if (propertyVerdicts.some((v) => v.verdict === 'MARGINAL_WITHIN_0.59R')) {
    overallVerdict = 'MARGINAL_WITHIN_0.59R';
  }

  const tamperFlags = runTamperAndPlausibilityChecks(properties, {
    edition: options.edition,
    referenceTempC: definition.referenceTempC,
    rawText: options.rawText,
    iso17025Detected: pedigree.detected
  });

  const warnings: string[] = [];
  if (calendarNote) warnings.push(calendarNote);
  if (options.edition === 'ISO_8217_2024') {
    warnings.push(
      'ISO 8217:2024 enforced (deprecated ISO 8217:2017 seasonal pour/cloud/CFPP assumptions disabled).'
    );
  }

  return {
    schema: SCHEMA_VERSION,
    specEdition: options.edition,
    grade: definition.grade,
    referenceTempC: definition.referenceTempC,
    portOrRegion: options.port ?? options.usState,
    evaluationDate: options.date ?? '2026-12-17',
    overallVerdict,
    iso17025Detected: pedigree.detected,
    iso17025Matches: pedigree.matches,
    propertyVerdicts,
    tamperFlags,
    warnings
  };
}
