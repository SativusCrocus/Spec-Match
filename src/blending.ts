import {
  BlendComponent,
  BlendMixtureResult,
  BlendTargets,
  CrossPropertyCliff,
  FuelPropertyKey,
  ReferenceTempC,
  SimplexLPResult,
  TwoComponentInversionResult
} from './types.js';

export const WATER_DENSITY_60F_KG_M3 = 999.016;
export const MIN_VALID_VISCOSITY_CST = 0.2;
export const MANDATORY_REF_TEMPS: readonly ReferenceTempC[] = [-20, 40, 50] as const;

// ---------------------------------------------------------------------------
// Unit Normalization & Physical Guards
// ---------------------------------------------------------------------------

/** Convert °API gravity to Specific Gravity (60/60°F): SG = 141.5 / (API + 131.5) */
export function apiToSpecificGravity(api: number): number {
  if (!Number.isFinite(api) || api <= -131.5) {
    throw new RangeError(`Invalid °API value: ${api}`);
  }
  return 141.5 / (api + 131.5);
}

/** Convert °API gravity to normalized density (kg/m³ at 15°C) */
export function apiToDensityKgM3(api: number): number {
  return apiToSpecificGravity(api) * WATER_DENSITY_60F_KG_M3;
}

/** Convert density (kg/m³) to °API gravity */
export function densityKgM3ToApi(rhoKgM3: number): number {
  if (!Number.isFinite(rhoKgM3) || rhoKgM3 <= 0) {
    throw new RangeError(`Invalid density (kg/m³): ${rhoKgM3}`);
  }
  const sg = rhoKgM3 / WATER_DENSITY_60F_KG_M3;
  return 141.5 / sg - 131.5;
}

/** Convert sulfur % (m/m) to mg/kg (ppmw) */
export function sulfurPctToMgKg(pct: number): number {
  return pct * 10000;
}

export function celsiusToFahrenheit(c: number): number {
  return (c * 9) / 5 + 32;
}

export function fahrenheitToCelsius(f: number): number {
  return ((f - 32) * 5) / 9;
}

export function assertValidViscosity(vCst: number, label = 'kinematic_viscosity_cst'): void {
  if (!Number.isFinite(vCst) || vCst <= MIN_VALID_VISCOSITY_CST) {
    throw new RangeError(
      `${label} must be strictly greater than ${MIN_VALID_VISCOSITY_CST} cSt for Refutas ln(ln(v + 0.8)); received ${vCst}`
    );
  }
}

export function assertReferenceTemperatureLock(
  components: readonly BlendComponent[],
  expectedTempC?: ReferenceTempC
): ReferenceTempC {
  if (components.length === 0) {
    throw new Error('At least one blend component is required');
  }
  const refTemp = expectedTempC ?? components[0].referenceTempC;
  if (!MANDATORY_REF_TEMPS.includes(refTemp)) {
    throw new Error(
      `Reference temperature ${refTemp}°C violates mandatory lock (-20°C Jet A-1, 40°C distillate/EN 590/DMA, 50°C residual RMG/VLSFO)`
    );
  }
  for (const c of components) {
    if (c.referenceTempC !== refTemp) {
      throw new Error(
        `Reference temperature mismatch: component "${c.name}" is at ${c.referenceTempC}°C, expected locked ${refTemp}°C`
      );
    }
    assertValidViscosity(c.kinematic_viscosity_cst, `${c.name}.kinematic_viscosity_cst`);
    if (!Number.isFinite(c.density_15c_kg_m3) || c.density_15c_kg_m3 <= 0) {
      throw new RangeError(`Invalid density for "${c.name}": ${c.density_15c_kg_m3}`);
    }
  }
  return refTemp;
}

// ---------------------------------------------------------------------------
// Individual Non-Linear Blending Index Equations
// ---------------------------------------------------------------------------

/** Cloud Point Blending Index (Normalized Hu-Burns / Riazi, x = 0.05, T_ref = 273.15 K) */
export function cloudPointIndex(cpCelsius: number): number {
  const ratio = (cpCelsius + 273.15) / 273.15;
  if (ratio <= 0) {
    throw new RangeError(`Cloud point ${cpCelsius}°C cannot be <= -273.15°C`);
  }
  return Math.pow(ratio, 20);
}

export function inverseCloudPointIndex(biCp: number): number {
  if (!Number.isFinite(biCp) || biCp <= 0) {
    throw new RangeError(`Invalid BI_CP: ${biCp}`);
  }
  return 273.15 * Math.pow(biCp, 0.05) - 273.15;
}

/** Kinematic Viscosity Blending Number (Refutas / ASTM D7152) */
export function refutasVbn(vCst: number): number {
  assertValidViscosity(vCst);
  return 14.534 * Math.log(Math.log(vCst + 0.8)) + 10.975;
}

export function inverseRefutasVbn(vbn: number): number {
  return Math.exp(Math.exp((vbn - 10.975) / 14.534)) - 0.8;
}

/** Flash Point Blending Index (Wickey-Chittenden 1963) */
export function flashPointIndex(fpCelsius: number): number {
  const denom = fpCelsius + 230.5556;
  if (denom <= 0) {
    throw new RangeError(`Flash point ${fpCelsius}°C out of Wickey-Chittenden domain`);
  }
  return Math.pow(10, -6.1188 + 2414 / denom);
}

export function inverseFlashPointIndex(biFp: number): number {
  if (!Number.isFinite(biFp) || biFp <= 0) {
    throw new RangeError(`Invalid BI_FP: ${biFp}`);
  }
  return 2414 / (Math.log10(biFp) + 6.1188) - 230.5556;
}

/** Pour Point Blending Index (Generic Marine/Distillate Index, °F) */
export function pourPointIndexF(ppFahrenheit: number): number {
  const rankine = ppFahrenheit + 460;
  if (rankine <= 0) {
    throw new RangeError(`Pour point ${ppFahrenheit}°F out of Rankine domain`);
  }
  return Math.exp(-73.0883 + 12.8852 * Math.log(rankine));
}

export function inversePourPointIndexF(biPp: number): number {
  if (!Number.isFinite(biPp) || biPp <= 0) {
    throw new RangeError(`Invalid BI_PP: ${biPp}`);
  }
  return Math.exp((Math.log(biPp) + 73.0883) / 12.8852) - 460;
}

// ---------------------------------------------------------------------------
// Coupled Multi-Component Forward Blending Model
// ---------------------------------------------------------------------------

export function evaluateBlend(
  components: readonly BlendComponent[],
  volumeFractions: readonly number[],
  expectedTempC?: ReferenceTempC
): BlendMixtureResult {
  const refTemp = assertReferenceTemperatureLock(components, expectedTempC);
  if (components.length !== volumeFractions.length) {
    throw new Error('components and volumeFractions must have identical length');
  }

  const vSum = volumeFractions.reduce((acc, v) => acc + v, 0);
  if (Math.abs(vSum - 1) > 1e-4) {
    throw new RangeError(`Volume fractions must sum to 1.0 (received ${vSum})`);
  }
  const normalizedV = volumeFractions.map((v) => {
    if (v < -1e-9) throw new RangeError(`Volume fraction cannot be negative (${v})`);
    return Math.max(0, v) / vSum;
  });

  // 1. Density & Mass Fractions (Volume-Linear)
  const rhoMix = components.reduce((acc, c, i) => acc + normalizedV[i] * c.density_15c_kg_m3, 0);
  const massFractions = components.map((c, i) => (normalizedV[i] * c.density_15c_kg_m3) / rhoMix);

  // 2. Sulfur (Mass-Linear)
  const sulfurMix = components.reduce((acc, c, i) => acc + massFractions[i] * c.sulfur_mg_kg, 0);

  // 3. Kinematic Viscosity (Refutas / ASTM D7152, Mass-Weighted)
  const vbnMix = components.reduce(
    (acc, c, i) => acc + massFractions[i] * refutasVbn(c.kinematic_viscosity_cst),
    0
  );
  const viscosityMix = inverseRefutasVbn(vbnMix);

  // 4. Flash Point (Wickey-Chittenden 1963, Volume-Weighted)
  const biFpMix = components.reduce(
    (acc, c, i) => acc + normalizedV[i] * flashPointIndex(c.flash_point_c),
    0
  );
  const flashPointMix = inverseFlashPointIndex(biFpMix);
  const linearFlashPoint = components.reduce(
    (acc, c, i) => acc + normalizedV[i] * c.flash_point_c,
    0
  );

  // 5. Cloud Point (Normalized Hu-Burns / Riazi, Volume-Weighted)
  let cloudPointMix: number | undefined;
  if (components.every((c) => typeof c.cloud_point_c === 'number')) {
    const biCpMix = components.reduce(
      (acc, c, i) => acc + normalizedV[i] * cloudPointIndex(c.cloud_point_c!),
      0
    );
    cloudPointMix = inverseCloudPointIndex(biCpMix);
  }

  // 6. Pour Point (Generic Marine/Distillate Index, °F, Volume-Weighted)
  let pourPointF: number | undefined;
  let pourPointC: number | undefined;
  if (components.every((c) => typeof c.pour_point_c === 'number')) {
    const biPpMix = components.reduce(
      (acc, c, i) => acc + normalizedV[i] * pourPointIndexF(celsiusToFahrenheit(c.pour_point_c!)),
      0
    );
    pourPointF = inversePourPointIndexF(biPpMix);
    pourPointC = fahrenheitToCelsius(pourPointF);
  }

  // Optional blend cost ($/MT, mass-weighted)
  let blendCostUsdPerMt: number | undefined;
  if (components.every((c) => typeof c.price_usd_per_mt === 'number')) {
    blendCostUsdPerMt = components.reduce(
      (acc, c, i) => acc + massFractions[i] * c.price_usd_per_mt!,
      0
    );
  }

  return {
    referenceTempC: refTemp,
    volumeFractions: normalizedV,
    massFractions,
    density_15c_kg_m3: rhoMix,
    sulfur_mg_kg: sulfurMix,
    kinematic_viscosity_cst: viscosityMix,
    flash_point_c: flashPointMix,
    linear_flash_point_c: linearFlashPoint,
    cloud_point_c: cloudPointMix,
    pour_point_c: pourPointC,
    pour_point_f: pourPointF,
    blend_cost_usd_per_mt: blendCostUsdPerMt
  };
}

// ---------------------------------------------------------------------------
// Closed-Form Two-Component Inversion & Cross-Property Cliff Protection
// ---------------------------------------------------------------------------

/** Convert required cutter mass fraction w2* to volume fraction v2* */
export function massFractionToVolumeFraction(w2: number, rho1: number, rho2: number): number {
  if (w2 <= 0) return 0;
  if (w2 >= 1) return 1;
  return (w2 * rho1) / (w2 * rho1 + (1 - w2) * rho2);
}

/** Convert cutter volume fraction v2 to mass fraction w2 */
export function volumeFractionToMassFraction(v2: number, rho1: number, rho2: number): number {
  const denom = (1 - v2) * rho1 + v2 * rho2;
  return (v2 * rho2) / denom;
}

export function invertTwoComponentBlend(
  base: BlendComponent,
  cutter: BlendComponent,
  targets: BlendTargets,
  options?: { baseCargoMt?: number }
): TwoComponentInversionResult {
  assertReferenceTemperatureLock([base, cutter], targets.referenceTempC);

  const individualRequirements: TwoComponentInversionResult['individualRequirements'] = {};
  let infeasible = false;

  // 1. Sulfur closed-form inversion (mass-linear -> volume fraction)
  if (targets.maxSulfurMgKg !== undefined && base.sulfur_mg_kg > targets.maxSulfurMgKg) {
    if (cutter.sulfur_mg_kg >= targets.maxSulfurMgKg) {
      infeasible = true;
      individualRequirements.sulfur = Infinity;
    } else {
      const w2S = (targets.maxSulfurMgKg - base.sulfur_mg_kg) / (cutter.sulfur_mg_kg - base.sulfur_mg_kg);
      individualRequirements.sulfur = massFractionToVolumeFraction(
        w2S,
        base.density_15c_kg_m3,
        cutter.density_15c_kg_m3
      );
    }
  } else if (targets.maxSulfurMgKg !== undefined) {
    individualRequirements.sulfur = 0;
  }

  // 2. Cloud Point closed-form inversion (Hu-Burns / Riazi BI_CP, volume-weighted)
  if (
    targets.maxCloudPointC !== undefined &&
    base.cloud_point_c !== undefined &&
    cutter.cloud_point_c !== undefined
  ) {
    if (base.cloud_point_c > targets.maxCloudPointC) {
      if (cutter.cloud_point_c >= targets.maxCloudPointC) {
        infeasible = true;
        individualRequirements.cloudPoint = Infinity;
      } else {
        const bi1 = cloudPointIndex(base.cloud_point_c);
        const bi2 = cloudPointIndex(cutter.cloud_point_c);
        const biT = cloudPointIndex(targets.maxCloudPointC);
        individualRequirements.cloudPoint = (biT - bi1) / (bi2 - bi1);
      }
    } else {
      individualRequirements.cloudPoint = 0;
    }
  }

  // 3. Viscosity closed-form inversion (Refutas VBN, mass-weighted -> volume fraction)
  if (targets.maxViscosityCst !== undefined) {
    assertValidViscosity(targets.maxViscosityCst, 'targets.maxViscosityCst');
    if (base.kinematic_viscosity_cst > targets.maxViscosityCst) {
      if (cutter.kinematic_viscosity_cst >= targets.maxViscosityCst) {
        infeasible = true;
        individualRequirements.viscosity = Infinity;
      } else {
        const vbn1 = refutasVbn(base.kinematic_viscosity_cst);
        const vbn2 = refutasVbn(cutter.kinematic_viscosity_cst);
        const vbnT = refutasVbn(targets.maxViscosityCst);
        const w2V = (vbnT - vbn1) / (vbn2 - vbn1);
        individualRequirements.viscosity = massFractionToVolumeFraction(
          w2V,
          base.density_15c_kg_m3,
          cutter.density_15c_kg_m3
        );
      }
    } else {
      individualRequirements.viscosity = 0;
    }
  }

  // 4. Pour Point closed-form inversion (volume-weighted BI_PP in °F)
  if (
    targets.maxPourPointC !== undefined &&
    base.pour_point_c !== undefined &&
    cutter.pour_point_c !== undefined
  ) {
    if (base.pour_point_c > targets.maxPourPointC) {
      if (cutter.pour_point_c >= targets.maxPourPointC) {
        infeasible = true;
        individualRequirements.pourPoint = Infinity;
      } else {
        const bi1 = pourPointIndexF(celsiusToFahrenheit(base.pour_point_c));
        const bi2 = pourPointIndexF(celsiusToFahrenheit(cutter.pour_point_c));
        const biT = pourPointIndexF(celsiusToFahrenheit(targets.maxPourPointC));
        individualRequirements.pourPoint = (biT - bi1) / (bi2 - bi1);
      }
    } else {
      individualRequirements.pourPoint = 0;
    }
  }

  // Determine binding v_2^bind = max(v_2,S*, v_2,CP*, v_2,v*, v_2,PP*)
  const candidates: Array<{ prop: FuelPropertyKey; v2: number }> = [];
  if (individualRequirements.sulfur !== undefined) {
    candidates.push({ prop: 'sulfur_mg_kg', v2: individualRequirements.sulfur });
  }
  if (individualRequirements.cloudPoint !== undefined) {
    candidates.push({ prop: 'cloud_point_c', v2: individualRequirements.cloudPoint });
  }
  if (individualRequirements.viscosity !== undefined) {
    candidates.push({ prop: 'kinematic_viscosity_cst', v2: individualRequirements.viscosity });
  }
  if (individualRequirements.pourPoint !== undefined) {
    candidates.push({ prop: 'pour_point_c', v2: individualRequirements.pourPoint });
  }

  let bindingProperty: FuelPropertyKey | 'NONE' = 'NONE';
  let v2Bind = 0;
  for (const c of candidates) {
    if (c.v2 > v2Bind) {
      v2Bind = c.v2;
      bindingProperty = c.prop;
    }
  }

  const clampedV2 = infeasible ? 1 : Math.min(1, Math.max(0, v2Bind));
  const mixture = evaluateBlend([base, cutter], [1 - clampedV2, clampedV2], targets.referenceTempC);

  // Back-substitute into ALL remaining non-linear equations and detect cross-property cliffs
  const cliffFailures: CrossPropertyCliff[] = [];
  const EPS = 1e-6;

  if (targets.minFlashPointC !== undefined && mixture.flash_point_c < targets.minFlashPointC - EPS) {
    cliffFailures.push({
      property: 'flash_point_c',
      actualNonLinear: mixture.flash_point_c,
      naiveLinear: mixture.linear_flash_point_c,
      specLimit: targets.minFlashPointC,
      limitType: 'min',
      message: `CROSS-PROPERTY FLASH POINT CLIFF: ${(clampedV2 * 100).toFixed(1)}% ${cutter.name} drops Wickey-Chittenden FP_mix to ${mixture.flash_point_c.toFixed(1)}°C (below ${targets.minFlashPointC.toFixed(1)}°C floor) despite ${mixture.linear_flash_point_c.toFixed(1)}°C naive linear FP`
    });
  }

  if (
    targets.minViscosityCst !== undefined &&
    mixture.kinematic_viscosity_cst < targets.minViscosityCst - EPS
  ) {
    const naiveLinearVisc =
      (1 - clampedV2) * base.kinematic_viscosity_cst + clampedV2 * cutter.kinematic_viscosity_cst;
    cliffFailures.push({
      property: 'kinematic_viscosity_cst',
      actualNonLinear: mixture.kinematic_viscosity_cst,
      naiveLinear: naiveLinearVisc,
      specLimit: targets.minViscosityCst,
      limitType: 'min',
      message: `VISCOSITY FLOOR BREACH: Refutas v_mix drops to ${mixture.kinematic_viscosity_cst.toFixed(2)} cSt below ${targets.minViscosityCst.toFixed(2)} cSt minimum`
    });
  }

  if (targets.minDensityKgM3 !== undefined && mixture.density_15c_kg_m3 < targets.minDensityKgM3 - EPS) {
    cliffFailures.push({
      property: 'density_15c_kg_m3',
      actualNonLinear: mixture.density_15c_kg_m3,
      naiveLinear: mixture.density_15c_kg_m3,
      specLimit: targets.minDensityKgM3,
      limitType: 'min',
      message: `DENSITY FLOOR BREACH: rho_mix = ${mixture.density_15c_kg_m3.toFixed(1)} kg/m³ below ${targets.minDensityKgM3.toFixed(1)} kg/m³ minimum`
    });
  }

  if (targets.maxDensityKgM3 !== undefined && mixture.density_15c_kg_m3 > targets.maxDensityKgM3 + EPS) {
    cliffFailures.push({
      property: 'density_15c_kg_m3',
      actualNonLinear: mixture.density_15c_kg_m3,
      naiveLinear: mixture.density_15c_kg_m3,
      specLimit: targets.maxDensityKgM3,
      limitType: 'max',
      message: `DENSITY CEILING BREACH: rho_mix = ${mixture.density_15c_kg_m3.toFixed(1)} kg/m³ above ${targets.maxDensityKgM3.toFixed(1)} kg/m³ maximum`
    });
  }

  // Compute Refutas vs naive linear viscosity giveaway when viscosity is binding and prices/baseCargoMt exist
  let linearVsNonLinearGiveaway: TwoComponentInversionResult['linearVsNonLinearGiveaway'];
  if (
    bindingProperty === 'kinematic_viscosity_cst' &&
    targets.maxViscosityCst !== undefined &&
    options?.baseCargoMt &&
    base.price_usd_per_mt !== undefined &&
    cutter.price_usd_per_mt !== undefined &&
    !infeasible
  ) {
    const w2Refutas = mixture.massFractions[1];
    const w2Linear =
      (targets.maxViscosityCst - base.kinematic_viscosity_cst) /
      (cutter.kinematic_viscosity_cst - base.kinematic_viscosity_cst);
    const nonLinearCutterMt = (options.baseCargoMt * w2Refutas) / (1 - w2Refutas);
    const linearCutterMt = (options.baseCargoMt * w2Linear) / (1 - w2Linear);
    const savedCutterMt = Math.max(0, linearCutterMt - nonLinearCutterMt);
    const spread = cutter.price_usd_per_mt - base.price_usd_per_mt;
    linearVsNonLinearGiveaway = {
      baseCargoMt: options.baseCargoMt,
      cutterSpreadUsdPerMt: spread,
      nonLinearCutterMt,
      linearCutterMt,
      savedCutterMt,
      savedUsd: savedCutterMt * spread
    };
  }

  const feasible = !infeasible && cliffFailures.length === 0 && v2Bind <= 1 + EPS;

  return {
    feasible,
    bindingProperty,
    bindingCutterVolumeFraction: clampedV2,
    bindingCutterMassFraction: mixture.massFractions[1],
    individualRequirements,
    mixture,
    cliffFailures,
    linearVsNonLinearGiveaway
  };
}

// ---------------------------------------------------------------------------
// Multi-Component Exact 2-Phase Simplex LP Solver (3+ Terminal Blendstocks)
// ---------------------------------------------------------------------------
// Key thermodynamic insight:
//   - Mass-linear constraints (Sulfur, Refutas VBN):
//     sum(w_i * P_i) <= P_max  <=>  sum(v_i * rho_i * (P_i - P_max)) <= 0
//     which is EXACTLY linear in volume fractions v_i!
//   - Volume-linear index constraints (Density, BI_CP, BI_FP, BI_PP):
//     sum(v_i * BI_i) <= BI_max (note: FP >= FP_min <=> BI_FP <= BI_FP(FP_min))
//     which is ALSO EXACTLY linear in volume fractions v_i!
//   - Objective: minimize volumetric cost proxy sum(v_i * rho_i * price_i) / rho_ref
//     (exact mass-cost minimization when refined by 2 Dinkelbach fractional-LP iterations).

interface LinearConstraint {
  coeffs: number[];
  rhs: number;
  sense: '<=' | '>=' | '=';
}

function solveTwoPhaseSimplex(
  cost: number[],
  constraints: LinearConstraint[]
): { status: 'OPTIMAL' | 'INFEASIBLE' | 'UNBOUNDED'; x: number[]; iterations: number } {
  const n = cost.length;
  const m = constraints.length;

  // Normalize rows so rhs >= 0
  const norm = constraints.map((c) => {
    if (c.rhs < 0) {
      return {
        coeffs: c.coeffs.map((v) => -v),
        rhs: -c.rhs,
        sense: c.sense === '<=' ? ('>=' as const) : c.sense === '>=' ? ('<=' as const) : ('=' as const)
      };
    }
    return { coeffs: [...c.coeffs], rhs: c.rhs, sense: c.sense };
  });

  // Count slack, surplus, and artificial variables
  const slackCols: number[] = [];
  const artCols: number[] = [];
  let totalVars = n;

  for (let i = 0; i < m; i++) {
    if (norm[i].sense === '<=') {
      slackCols.push(totalVars++);
    } else if (norm[i].sense === '>=') {
      slackCols.push(totalVars++); // surplus (-1)
      artCols.push(totalVars++);   // artificial (+1)
    } else {
      artCols.push(totalVars++);   // artificial (+1)
    }
  }

  // Build Phase I tableau: (m + 1) rows x (totalVars + 1) cols
  const tableau: number[][] = Array.from({ length: m + 1 }, () => new Array(totalVars + 1).fill(0));
  const basis: number[] = new Array(m).fill(-1);

  let sIdx = 0;
  let aIdx = 0;
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < n; j++) {
      tableau[i][j] = norm[i].coeffs[j];
    }
    tableau[i][totalVars] = norm[i].rhs;

    if (norm[i].sense === '<=') {
      const sc = slackCols[sIdx++];
      tableau[i][sc] = 1;
      basis[i] = sc;
    } else if (norm[i].sense === '>=') {
      const sc = slackCols[sIdx++];
      const ac = artCols[aIdx++];
      tableau[i][sc] = -1;
      tableau[i][ac] = 1;
      basis[i] = ac;
    } else {
      const ac = artCols[aIdx++];
      tableau[i][ac] = 1;
      basis[i] = ac;
    }
  }

  const artSet = new Set(artCols);
  let iterations = 0;
  const MAX_ITER = 500;
  const EPS = 1e-9;

  const pivot = (row: number, col: number) => {
    const pv = tableau[row][col];
    for (let j = 0; j <= totalVars; j++) {
      tableau[row][j] /= pv;
    }
    for (let i = 0; i <= m; i++) {
      if (i === row) continue;
      const factor = tableau[i][col];
      if (Math.abs(factor) > 1e-15) {
        for (let j = 0; j <= totalVars; j++) {
          tableau[i][j] -= factor * tableau[row][j];
        }
      }
    }
    basis[row] = col;
    iterations++;
  };

  const runSimplex = (forbidCols?: Set<number>): 'OPTIMAL' | 'UNBOUNDED' => {
    while (iterations < MAX_ITER) {
      // Bland's rule: pick first column with reduced cost < -EPS (minimizing objective)
      let enterCol = -1;
      for (let j = 0; j < totalVars; j++) {
        if (forbidCols?.has(j)) continue;
        if (tableau[m][j] < -EPS) {
          enterCol = j;
          break;
        }
      }
      if (enterCol === -1) return 'OPTIMAL';

      let leaveRow = -1;
      let minRatio = Infinity;
      for (let i = 0; i < m; i++) {
        const a = tableau[i][enterCol];
        if (a > EPS) {
          const ratio = tableau[i][totalVars] / a;
          if (ratio < minRatio - EPS || (Math.abs(ratio - minRatio) <= EPS && basis[i] < basis[leaveRow])) {
            minRatio = ratio;
            leaveRow = i;
          }
        }
      }
      if (leaveRow === -1) return 'UNBOUNDED';
      pivot(leaveRow, enterCol);
    }
    return 'OPTIMAL';
  };

  // Phase I: minimize sum of artificial variables
  if (artCols.length > 0) {
    for (const ac of artCols) {
      tableau[m][ac] = 1;
    }
    for (let i = 0; i < m; i++) {
      if (artSet.has(basis[i])) {
        for (let j = 0; j <= totalVars; j++) {
          tableau[m][j] -= tableau[i][j];
        }
      }
    }
    runSimplex();
    // Phase I objective value is -tableau[m][totalVars]
    if (Math.abs(tableau[m][totalVars]) > 1e-6) {
      return { status: 'INFEASIBLE', x: new Array(n).fill(0), iterations };
    }
    // Pivot out any artificial variables remaining in basis at zero level
    for (let i = 0; i < m; i++) {
      if (artSet.has(basis[i])) {
        for (let j = 0; j < totalVars; j++) {
          if (!artSet.has(j) && Math.abs(tableau[i][j]) > EPS) {
            pivot(i, j);
            break;
          }
        }
      }
    }
  }

  // Phase II: minimize actual objective
  tableau[m].fill(0);
  for (let j = 0; j < n; j++) {
    tableau[m][j] = cost[j];
  }
  for (let i = 0; i < m; i++) {
    const b = basis[i];
    if (b < n && Math.abs(tableau[m][b]) > 1e-15) {
      const factor = tableau[m][b];
      for (let j = 0; j <= totalVars; j++) {
        tableau[m][j] -= factor * tableau[i][j];
      }
    }
  }

  const status = runSimplex(artSet);
  const x = new Array(n).fill(0);
  for (let i = 0; i < m; i++) {
    if (basis[i] >= 0 && basis[i] < n) {
      x[basis[i]] = Math.max(0, tableau[i][totalVars]);
    }
  }
  return { status, x, iterations };
}

export function solveMultiComponentBlendLP(
  components: readonly BlendComponent[],
  targets: BlendTargets
): SimplexLPResult {
  const refTemp = assertReferenceTemperatureLock(components, targets.referenceTempC);
  const n = components.length;

  const constraints: LinearConstraint[] = [];

  // 1. sum(v_i) = 1
  constraints.push({ coeffs: new Array(n).fill(1), rhs: 1, sense: '=' });

  // 2. Per-component volume bounds (tank availability)
  for (let i = 0; i < n; i++) {
    const c = components[i];
    if (c.maxVolumeFraction !== undefined && c.maxVolumeFraction < 1) {
      const coeffs = new Array(n).fill(0);
      coeffs[i] = 1;
      constraints.push({ coeffs, rhs: c.maxVolumeFraction, sense: '<=' });
    }
    if (c.minVolumeFraction !== undefined && c.minVolumeFraction > 0) {
      const coeffs = new Array(n).fill(0);
      coeffs[i] = 1;
      constraints.push({ coeffs, rhs: c.minVolumeFraction, sense: '>=' });
    }
  }

  // 3. Density bounds (volume-linear)
  if (targets.minDensityKgM3 !== undefined) {
    constraints.push({
      coeffs: components.map((c) => c.density_15c_kg_m3),
      rhs: targets.minDensityKgM3,
      sense: '>='
    });
  }
  if (targets.maxDensityKgM3 !== undefined) {
    constraints.push({
      coeffs: components.map((c) => c.density_15c_kg_m3),
      rhs: targets.maxDensityKgM3,
      sense: '<='
    });
  }

  // 4. Sulfur max (exact mass-linear transformation): sum(v_i * rho_i * (S_i - S_max)) <= 0
  if (targets.maxSulfurMgKg !== undefined) {
    constraints.push({
      coeffs: components.map((c) => c.density_15c_kg_m3 * (c.sulfur_mg_kg - targets.maxSulfurMgKg!)),
      rhs: 0,
      sense: '<='
    });
  }

  // 5. Viscosity bounds (exact Refutas mass-linear transformation)
  if (targets.maxViscosityCst !== undefined) {
    const vbnMax = refutasVbn(targets.maxViscosityCst);
    constraints.push({
      coeffs: components.map(
        (c) => c.density_15c_kg_m3 * (refutasVbn(c.kinematic_viscosity_cst) - vbnMax)
      ),
      rhs: 0,
      sense: '<='
    });
  }
  if (targets.minViscosityCst !== undefined) {
    const vbnMin = refutasVbn(targets.minViscosityCst);
    constraints.push({
      coeffs: components.map(
        (c) => c.density_15c_kg_m3 * (refutasVbn(c.kinematic_viscosity_cst) - vbnMin)
      ),
      rhs: 0,
      sense: '>='
    });
  }

  // 6. Cloud Point max (exact Hu-Burns / Riazi BI_CP, volume-linear)
  if (targets.maxCloudPointC !== undefined && components.every((c) => c.cloud_point_c !== undefined)) {
    constraints.push({
      coeffs: components.map((c) => cloudPointIndex(c.cloud_point_c!)),
      rhs: cloudPointIndex(targets.maxCloudPointC),
      sense: '<='
    });
  }

  // 7. Flash Point min (exact Wickey-Chittenden BI_FP: higher FP => lower BI_FP!)
  if (targets.minFlashPointC !== undefined) {
    constraints.push({
      coeffs: components.map((c) => flashPointIndex(c.flash_point_c)),
      rhs: flashPointIndex(targets.minFlashPointC),
      sense: '<='
    });
  }

  // 8. Pour Point max (exact BI_PP in °F, volume-linear)
  if (targets.maxPourPointC !== undefined && components.every((c) => c.pour_point_c !== undefined)) {
    constraints.push({
      coeffs: components.map((c) => pourPointIndexF(celsiusToFahrenheit(c.pour_point_c!))),
      rhs: pourPointIndexF(celsiusToFahrenheit(targets.maxPourPointC)),
      sense: '<='
    });
  }

  // Dinkelbach fractional-LP loop (2 iterations) to minimize exact mass-weighted $/MT cost:
  // min sum(v_i * rho_i * price_i) / sum(v_i * rho_i)
  const prices = components.map((c) => c.price_usd_per_mt ?? 0);
  let lambda = prices.reduce((a, b) => a + b, 0) / Math.max(1, n);
  let totalIterations = 0;
  let lastResult = solveTwoPhaseSimplex(
    components.map((c, i) => c.density_15c_kg_m3 * prices[i]),
    constraints
  );
  totalIterations += lastResult.iterations;

  if (lastResult.status !== 'OPTIMAL') {
    const fallbackV = components.map((_, i) => (i === 0 ? 1 : 0));
    return {
      feasible: false,
      status: lastResult.status,
      volumeFractions: Object.fromEntries(components.map((c) => [c.id, 0])),
      massFractions: Object.fromEntries(components.map((c) => [c.id, 0])),
      mixture: evaluateBlend(components, fallbackV, refTemp),
      totalCostUsdPerMt: Infinity,
      iterations: totalIterations
    };
  }

  for (let iter = 0; iter < 3; iter++) {
    const mix = evaluateBlend(components, lastResult.x, refTemp);
    const nextLambda = mix.blend_cost_usd_per_mt ?? lambda;
    if (Math.abs(nextLambda - lambda) < 1e-4) break;
    lambda = nextLambda;
    const nextRes = solveTwoPhaseSimplex(
      components.map((c, i) => c.density_15c_kg_m3 * (prices[i] - lambda)),
      constraints
    );
    totalIterations += nextRes.iterations;
    if (nextRes.status === 'OPTIMAL') {
      lastResult = nextRes;
    }
  }

  const finalMix = evaluateBlend(components, lastResult.x, refTemp);
  const volumeFractions = Object.fromEntries(
    components.map((c, i) => [c.id, finalMix.volumeFractions[i]])
  );
  const massFractions = Object.fromEntries(
    components.map((c, i) => [c.id, finalMix.massFractions[i]])
  );

  return {
    feasible: true,
    status: 'OPTIMAL',
    volumeFractions,
    massFractions,
    mixture: finalMix,
    totalCostUsdPerMt: finalMix.blend_cost_usd_per_mt ?? 0,
    iterations: totalIterations
  };
}
