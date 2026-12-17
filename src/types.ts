export const SCHEMA_VERSION = 'spec-match/1.0' as const;

export type ReferenceTempC = -20 | 40 | 50;

export type SpecEdition =
  | 'EN_590_2022'
  | 'ASTM_D975_26C'
  | 'ASTM_D1655'
  | 'ISO_8217_2024';

export type PortCode = 'NLRTM' | 'DEHAM' | 'GBFXT' | 'CH' | 'FR';

export type VerdictState =
  | 'PASS'
  | 'MARGINAL_WITHIN_0.59R'
  | 'HARD_FAIL_BEYOND_0.59R';

export type FuelPropertyKey =
  | 'density_15c_kg_m3'
  | 'sulfur_mg_kg'
  | 'kinematic_viscosity_cst'
  | 'flash_point_c'
  | 'cloud_point_c'
  | 'cfpp_c'
  | 'pour_point_c'
  | 'freeze_point_c'
  | 'cetane_number'
  | 'cetane_index'
  | 'smoke_point_mm'
  | 'naphthalenes_vol_pct'
  | 'water_mg_kg'
  | 'fame_vol_pct'
  | 'ccai';

export interface NormalizedBBox {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ExtractedCell {
  property: FuelPropertyKey;
  rawLabel: string;
  rawValue: string;
  numericValue: number;
  unit: string;
  normalizedValue: number;
  normalizedUnit: string;
  testMethod?: string;
  confidence: number;
  quarantined: boolean;
  bbox?: NormalizedBBox;
}

export interface CoQDocument {
  schema: typeof SCHEMA_VERSION;
  documentId: string;
  sourcePdfSha256: string;
  fileName: string;
  vesselName?: string;
  laboratory?: string;
  sampleDate?: string;
  referenceTempC: ReferenceTempC;
  rawText: string;
  iso17025Detected: boolean;
  iso17025Matches: string[];
  extractionTier: 'pdfjs-born-digital' | 'tesseract-wasm-local' | 'mistral-ocr-4.1-cropped' | 'json-direct';
  extractionMs: number;
  tokenCount: number;
  cells: ExtractedCell[];
  quarantinedCells: ExtractedCell[];
  properties: Partial<Record<FuelPropertyKey, number>>;
}

export interface PropertySpecLimit {
  property: FuelPropertyKey;
  label: string;
  unit: string;
  min?: number;
  max?: number;
  /** Reproducibility R per ASTM/ISO test method (constant or function of value) */
  reproducibilityR: number | ((value: number) => number);
  testMethod: string;
  notes?: string;
}

export interface PropertyVerdict {
  property: FuelPropertyKey;
  label: string;
  unit: string;
  measured: number;
  min?: number;
  max?: number;
  reproducibilityR: number;
  disputeBand059R: number;
  verdict: VerdictState;
  margin: number;
  testMethod: string;
  explanation: string;
}

export interface TamperFlag {
  code:
    | 'CETANE_NUMBER_VS_INDEX_GAP'
    | 'CCAI_IGNITION_DELAY_RISK'
    | 'CCAI_IMPLAUSIBLE_LOW'
    | 'CCAI_REPORTED_MISMATCH'
    | 'ISO_17025_NOT_DETECTED'
    | 'ISO_8217_2017_DEPRECATED_SEASONAL_ASSUMPTION';
  severity: 'WARNING' | 'CRITICAL';
  message: string;
  computedValue?: number;
  reportedValue?: number;
}

export interface SpecEvaluationResult {
  schema: typeof SCHEMA_VERSION;
  specEdition: SpecEdition;
  grade: string;
  referenceTempC: ReferenceTempC;
  portOrRegion?: string;
  evaluationDate?: string;
  overallVerdict: VerdictState;
  iso17025Detected: boolean;
  iso17025Matches: string[];
  propertyVerdicts: PropertyVerdict[];
  tamperFlags: TamperFlag[];
  warnings: string[];
}

export interface BlendComponent {
  id: string;
  name: string;
  referenceTempC: ReferenceTempC;
  /** Volume fraction 0..1 when evaluating a fixed blend */
  volumeFraction?: number;
  /** Density at 15°C in kg/m³ */
  density_15c_kg_m3: number;
  /** Sulfur in mg/kg (ppmw) */
  sulfur_mg_kg: number;
  /** Kinematic viscosity in cSt at referenceTempC (> 0.2 cSt) */
  kinematic_viscosity_cst: number;
  /** Flash point in °C */
  flash_point_c: number;
  /** Cloud point in °C (optional for residual fuels) */
  cloud_point_c?: number;
  /** Pour point in °C (optional) */
  pour_point_c?: number;
  /** Price in USD per metric ton ($/MT) */
  price_usd_per_mt?: number;
  /** Maximum available volume fraction (0..1) in tank-heel LP */
  maxVolumeFraction?: number;
  /** Minimum volume fraction (0..1) in tank-heel LP */
  minVolumeFraction?: number;
}

export interface BlendMixtureResult {
  referenceTempC: ReferenceTempC;
  volumeFractions: number[];
  massFractions: number[];
  density_15c_kg_m3: number;
  sulfur_mg_kg: number;
  kinematic_viscosity_cst: number;
  flash_point_c: number;
  linear_flash_point_c: number;
  cloud_point_c?: number;
  pour_point_c?: number;
  pour_point_f?: number;
  blend_cost_usd_per_mt?: number;
}

export interface BlendTargets {
  referenceTempC: ReferenceTempC;
  maxSulfurMgKg?: number;
  maxCloudPointC?: number;
  maxViscosityCst?: number;
  minViscosityCst?: number;
  minFlashPointC?: number;
  maxPourPointC?: number;
  minDensityKgM3?: number;
  maxDensityKgM3?: number;
}

export interface CrossPropertyCliff {
  property: FuelPropertyKey;
  actualNonLinear: number;
  naiveLinear: number;
  specLimit: number;
  limitType: 'min' | 'max';
  message: string;
}

export interface TwoComponentInversionResult {
  feasible: boolean;
  bindingProperty: FuelPropertyKey | 'NONE';
  bindingCutterVolumeFraction: number;
  bindingCutterMassFraction: number;
  individualRequirements: {
    sulfur?: number;
    cloudPoint?: number;
    viscosity?: number;
    pourPoint?: number;
  };
  mixture: BlendMixtureResult;
  cliffFailures: CrossPropertyCliff[];
  linearVsNonLinearGiveaway?: {
    baseCargoMt: number;
    cutterSpreadUsdPerMt: number;
    nonLinearCutterMt: number;
    linearCutterMt: number;
    savedCutterMt: number;
    savedUsd: number;
  };
}

export interface SimplexLPResult {
  feasible: boolean;
  status: 'OPTIMAL' | 'INFEASIBLE' | 'UNBOUNDED';
  volumeFractions: Record<string, number>;
  massFractions: Record<string, number>;
  mixture: BlendMixtureResult;
  totalCostUsdPerMt: number;
  iterations: number;
}

export interface CanonicalProof {
  schema: typeof SCHEMA_VERSION;
  generatedAt: string;
  sourcePdfSha256: string;
  canonicalProofSha256: string;
  shortHash: string;
  verifyUrl: string;
  specEvaluation: SpecEvaluationResult;
  blendingSummary?: {
    feasible: boolean;
    bindingProperty: string;
    cutterVolumePct: number;
    cliffFailures: CrossPropertyCliff[];
    savedUsd?: number;
  };
}
