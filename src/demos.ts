import {
  evaluateBlend,
  invertTwoComponentBlend,
  solveMultiComponentBlendLP
} from './blending.js';
import { buildCanonicalProof } from './card/clearance-card.js';
import { parseCoQTextWithProvenance } from './extractor/pdfjs-worker.js';
import { evaluateCoQAgainstSpec } from './specs.js';
import { BlendComponent, BlendTargets, CanonicalProof, CoQDocument } from './types.js';

export const ATLANTIC_DIESEL_COQ_TEXT = `CERTIFICATE OF QUALITY - SGS NEDERLAND B.V. (ISO/IEC 17025 RvA L058)
Vessel: M/T ATLANTIC HORIZON | Cargo: 35,000 MT Gasoil (Dangote Export -> Rotterdam NLRTM)
Sample Date: 2026-12-17 | Reference Temperature: 40 C
Density @ 15 C        EN ISO 12185    838.4 kg/m3
Total Sulfur          EN ISO 20846    8.6 mg/kg
Kinematic Viscosity @ 40 C  EN ISO 3104  3.42 cSt
Flash Point (PMCC)    EN ISO 2719     66.0 C
Cloud Point           EN ISO 3015     -2.0 C
CFPP                  EN 116          -4.0 C
Cetane Number         EN ISO 5165     53.4 CN
Cetane Index          EN ISO 4264     52.1 CI
Water Content         EN ISO 12937    72 mg/kg
FAME Content          EN 14078        0.0 % v/v`;

export const MARINE_BUNKER_COQ_TEXT = `CERTIFICATE OF QUALITY - INTERTEK CALEB BRETT (ISO/IEC 17025 UKAS 0198)
Vessel: M/V PACIFIC MERIDIAN | Cargo: 10,000 MT VLSFO RMG 380 (Fujairah / Singapore)
Sample Date: 2026-12-17 | Reference Temperature: 50 C
Density @ 15 C        ISO 12185       988.0 kg/m3
Total Sulfur          ISO 8754        0.46 % m/m
Kinematic Viscosity @ 50 C  ISO 3104  450.0 cSt
Flash Point (PMCC)    ISO 2719        78.0 C
Pour Point            ISO 3016        24.0 C
CCAI                  ISO 8217        847.2 index`;

export const DEFAULT_TANK_HEEL_LIBRARY: BlendComponent[] = [
  {
    id: 'jet-a1-cutter',
    name: 'Jet A-1 Kerosene Cutter (Tank 104)',
    referenceTempC: 40,
    density_15c_kg_m3: 800.0,
    sulfur_mg_kg: 12.0,
    kinematic_viscosity_cst: 1.35,
    flash_point_c: 40.0,
    cloud_point_c: -47.0,
    pour_point_c: -50.0,
    price_usd_per_mt: 795,
    maxVolumeFraction: 0.45
  },
  {
    id: 'arctic-ulsd-heel',
    name: 'Rotterdam Arctic Class 2 ULSD (Tank 212)',
    referenceTempC: 40,
    density_15c_kg_m3: 822.0,
    sulfur_mg_kg: 6.2,
    kinematic_viscosity_cst: 2.15,
    flash_point_c: 62.0,
    cloud_point_c: -24.0,
    pour_point_c: -33.0,
    price_usd_per_mt: 765,
    maxVolumeFraction: 0.65
  },
  {
    id: 'hvo-renewable-heel',
    name: 'Neste HVO Winter Paraffinic (Tank 308)',
    referenceTempC: 40,
    density_15c_kg_m3: 780.0,
    sulfur_mg_kg: 1.0,
    kinematic_viscosity_cst: 2.85,
    flash_point_c: 74.0,
    cloud_point_c: -32.0,
    pour_point_c: -38.0,
    price_usd_per_mt: 940,
    maxVolumeFraction: 0.3
  }
];

export async function runAtlanticDieselDemo(): Promise<{
  coq: CoQDocument;
  proof: CanonicalProof;
  jetCliffBlend: ReturnType<typeof evaluateBlend>;
  jetInversion: ReturnType<typeof invertTwoComponentBlend>;
  lpOptimization: ReturnType<typeof solveMultiComponentBlendLP>;
}> {
  const coq = parseCoQTextWithProvenance({
    rawText: ATLANTIC_DIESEL_COQ_TEXT,
    sourcePdfSha256: 'a4f8c1d2e3b49017c8d6a5e4f3b21098a7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2',
    fileName: 'Dangote_35kMT_Rotterdam_Winter_GradeF_CoQ.pdf',
    referenceTempC: 40,
    extractionTier: 'pdfjs-born-digital'
  });

  const specEval = evaluateCoQAgainstSpec(coq.properties, {
    edition: 'EN_590_2022',
    port: 'NLRTM',
    date: '2026-12-17',
    rawText: coq.rawText,
    iso17025Detected: coq.iso17025Detected,
    iso17025Matches: coq.iso17025Matches
  });

  const baseCargo: BlendComponent = {
    id: 'dangote-base',
    name: 'Dangote 35,000 MT Gasoil Base',
    referenceTempC: 40,
    density_15c_kg_m3: coq.properties.density_15c_kg_m3 ?? 838.4,
    sulfur_mg_kg: coq.properties.sulfur_mg_kg ?? 8.6,
    kinematic_viscosity_cst: coq.properties.kinematic_viscosity_cst ?? 3.42,
    flash_point_c: coq.properties.flash_point_c ?? 66.0,
    cloud_point_c: coq.properties.cloud_point_c ?? -2.0,
    pour_point_c: -8.0,
    price_usd_per_mt: 710,
    minVolumeFraction: 0.45
  };

  const jetCutter = DEFAULT_TANK_HEEL_LIBRARY[0];

  // Demonstrate exact 35% Jet A-1 flash point cliff: 50.7°C Wickey-Chittenden vs 56.9°C linear
  const jetCliffBlend = evaluateBlend([baseCargo, jetCutter], [0.65, 0.35], 40);

  const targets: BlendTargets = {
    referenceTempC: 40,
    maxSulfurMgKg: 10.0,
    maxCloudPointC: -10.0,
    minFlashPointC: 55.0,
    minDensityKgM3: 820.0,
    maxDensityKgM3: 845.0,
    minViscosityCst: 2.0,
    maxViscosityCst: 4.5
  };

  const jetInversion = invertTwoComponentBlend(baseCargo, jetCutter, targets);
  const lpOptimization = solveMultiComponentBlendLP(
    [baseCargo, ...DEFAULT_TANK_HEEL_LIBRARY],
    targets
  );

  const proof = await buildCanonicalProof({
    sourcePdfSha256: coq.sourcePdfSha256,
    specEvaluation: specEval,
    blendingSummary: {
      feasible: jetInversion.feasible,
      bindingProperty: jetInversion.bindingProperty,
      cutterVolumePct: jetInversion.bindingCutterVolumeFraction * 100,
      cliffFailures: jetInversion.cliffFailures
    }
  });

  return { coq, proof, jetCliffBlend, jetInversion, lpOptimization };
}

export async function runMarineBunkerDemo(): Promise<{
  coq: CoQDocument;
  proof: CanonicalProof;
  refutasInversion: ReturnType<typeof invertTwoComponentBlend>;
}> {
  const coq = parseCoQTextWithProvenance({
    rawText: MARINE_BUNKER_COQ_TEXT,
    sourcePdfSha256: 'f9e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    fileName: 'VLSFO_10kMT_450cSt_RMG380_CoQ.pdf',
    referenceTempC: 50,
    extractionTier: 'pdfjs-born-digital'
  });

  const specEval = evaluateCoQAgainstSpec(coq.properties, {
    edition: 'ISO_8217_2024',
    grade: 'RMG 380',
    date: '2026-12-17',
    rawText: coq.rawText,
    iso17025Detected: coq.iso17025Detected,
    iso17025Matches: coq.iso17025Matches
  });

  const baseVlsfo: BlendComponent = {
    id: 'vlsfo-450',
    name: '10,000 MT 450 cSt VLSFO',
    referenceTempC: 50,
    density_15c_kg_m3: 988.0,
    sulfur_mg_kg: 4600,
    kinematic_viscosity_cst: 450.0,
    flash_point_c: 78.0,
    pour_point_c: 24.0,
    price_usd_per_mt: 580
  };

  const mgoCutter: BlendComponent = {
    id: 'mgo-dma',
    name: 'MGO DMA Cutter (3.0 cSt @ 50°C)',
    referenceTempC: 50,
    density_15c_kg_m3: 845.0,
    sulfur_mg_kg: 800,
    kinematic_viscosity_cst: 3.0,
    flash_point_c: 64.0,
    pour_point_c: -12.0,
    price_usd_per_mt: 780
  };

  const refutasInversion = invertTwoComponentBlend(
    baseVlsfo,
    mgoCutter,
    {
      referenceTempC: 50,
      maxViscosityCst: 370.0,
      maxSulfurMgKg: 5000.0,
      minFlashPointC: 60.0,
      maxDensityKgM3: 991.0
    },
    { baseCargoMt: 10000 }
  );

  const proof = await buildCanonicalProof({
    sourcePdfSha256: coq.sourcePdfSha256,
    specEvaluation: specEval,
    blendingSummary: {
      feasible: refutasInversion.feasible,
      bindingProperty: refutasInversion.bindingProperty,
      cutterVolumePct: refutasInversion.bindingCutterVolumeFraction * 100,
      cliffFailures: refutasInversion.cliffFailures,
      savedUsd: refutasInversion.linearVsNonLinearGiveaway?.savedUsd
    }
  });

  return { coq, proof, refutasInversion };
}
