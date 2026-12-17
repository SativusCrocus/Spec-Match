import { describe, expect, it } from 'vitest';
import {
  apiToDensityKgM3,
  apiToSpecificGravity,
  celsiusToFahrenheit,
  cloudPointIndex,
  evaluateBlend,
  fahrenheitToCelsius,
  flashPointIndex,
  inverseCloudPointIndex,
  inverseFlashPointIndex,
  inversePourPointIndexF,
  inverseRefutasVbn,
  invertTwoComponentBlend,
  pourPointIndexF,
  refutasVbn,
  solveMultiComponentBlendLP
} from '../src/blending.js';
import { runAtlanticDieselDemo, runMarineBunkerDemo } from '../src/demos.js';
import { BlendComponent } from '../src/types.js';

describe('Exact Non-Linear Blending Engine (src/blending.ts)', () => {
  it('normalizes °API via SG = 141.5 / (API + 131.5) and guards v > 0.2 cSt', () => {
    expect(apiToSpecificGravity(35.0)).toBeCloseTo(141.5 / 166.5, 6);
    expect(apiToDensityKgM3(35.0)).toBeCloseTo((141.5 / 166.5) * 999.016, 2);
    expect(() => refutasVbn(0.2)).toThrow(/strictly greater than 0.2 cSt/);
    expect(() => refutasVbn(0.15)).toThrow(/strictly greater than 0.2 cSt/);
  });

  it('enforces mandatory reference temperature lock (-20°C, 40°C, 50°C)', () => {
    const comp40: BlendComponent = {
      id: 'a',
      name: 'Distillate',
      referenceTempC: 40,
      density_15c_kg_m3: 838,
      sulfur_mg_kg: 8,
      kinematic_viscosity_cst: 3.4,
      flash_point_c: 66
    };
    const comp50: BlendComponent = { ...comp40, id: 'b', name: 'Residual', referenceTempC: 50 };
    expect(() => evaluateBlend([comp40, comp50], [0.5, 0.5])).toThrow(/Reference temperature mismatch/);
  });

  it('verifies exact forward & inverse identities for Hu-Burns CP, Refutas VBN, Wickey-Chittenden FP, and Pour Point', () => {
    expect(inverseCloudPointIndex(cloudPointIndex(-12.5))).toBeCloseTo(-12.5, 4);
    expect(inverseRefutasVbn(refutasVbn(370.0))).toBeCloseTo(370.0, 4);
    expect(inverseFlashPointIndex(flashPointIndex(55.0))).toBeCloseTo(55.0, 4);
    expect(inversePourPointIndexF(pourPointIndexF(celsiusToFahrenheit(24.0)))).toBeCloseTo(
      celsiusToFahrenheit(24.0),
      4
    );
  });

  it('reproduces exact 35% Jet A-1 flash-point cliff (50.7°C Wickey-Chittenden vs 56.9°C linear)', async () => {
    const demo = await runAtlanticDieselDemo();
    expect(demo.jetCliffBlend.flash_point_c).toBeCloseTo(50.71, 2);
    expect(demo.jetCliffBlend.linear_flash_point_c).toBeCloseTo(56.9, 2);
    expect(demo.jetInversion.feasible).toBe(false);
    expect(demo.jetInversion.cliffFailures.length).toBeGreaterThan(0);
    expect(demo.jetInversion.cliffFailures[0].property).toBe('flash_point_c');
    expect(demo.jetInversion.cliffFailures[0].actualNonLinear).toBeLessThan(55.0);
  });

  it('verifies exact coupled density, mass-linear sulfur, Refutas viscosity, and pour point', () => {
    const c1: BlendComponent = {
      id: 'base',
      name: 'Base Diesel',
      referenceTempC: 40,
      density_15c_kg_m3: 840.0,
      sulfur_mg_kg: 12.0,
      kinematic_viscosity_cst: 4.0,
      flash_point_c: 68.0,
      cloud_point_c: 0.0,
      pour_point_c: -5.0
    };
    const c2: BlendComponent = {
      id: 'cutter',
      name: 'Arctic Cutter',
      referenceTempC: 40,
      density_15c_kg_m3: 800.0,
      sulfur_mg_kg: 4.0,
      kinematic_viscosity_cst: 1.5,
      flash_point_c: 48.0,
      cloud_point_c: -30.0,
      pour_point_c: -35.0
    };
    const mix = evaluateBlend([c1, c2], [0.7, 0.3], 40);
    // rho_mix = 0.7*840 + 0.3*800 = 828.0
    expect(mix.density_15c_kg_m3).toBeCloseTo(828.0, 2);
    // w1 = (0.7*840)/828 = 0.710145, w2 = (0.3*800)/828 = 0.289855
    expect(mix.massFractions[0]).toBeCloseTo(588 / 828, 6);
    expect(mix.massFractions[1]).toBeCloseTo(240 / 828, 6);
    // S_mix = w1*12 + w2*4 = 9.6812 mg/kg
    expect(mix.sulfur_mg_kg).toBeCloseTo((588 * 12 + 240 * 4) / 828, 2);
    // Pour point stays heavily weighted toward higher pour point component (non-linear)
    expect(mix.pour_point_c!).toBeGreaterThan(-14.0);
    expect(mix.pour_point_c!).toBeLessThan(-5.0);
    expect(fahrenheitToCelsius(mix.pour_point_f!)).toBeCloseTo(mix.pour_point_c!, 4);
  });

  it('reproduces Marine Bunker 10,000 MT 450 cSt VLSFO -> 370 cSt Refutas $392,317 giveaway saver', async () => {
    const demo = await runMarineBunkerDemo();
    const g = demo.refutasInversion.linearVsNonLinearGiveaway!;
    expect(demo.refutasInversion.feasible).toBe(true);
    expect(demo.refutasInversion.bindingProperty).toBe('kinematic_viscosity_cst');
    expect(demo.refutasInversion.mixture.kinematic_viscosity_cst).toBeCloseTo(370.0, 2);
    expect(g.nonLinearCutterMt).toBeCloseTo(218.25, 2);
    expect(g.linearCutterMt).toBeCloseTo(2179.84, 2);
    expect(g.savedCutterMt).toBeCloseTo(1961.58, 2);
    expect(Math.round(g.savedUsd)).toBe(392317);
  });

  it('solves 3+ component exact Simplex LP avoiding the Jet A-1 flash-point cliff', async () => {
    const demo = await runAtlanticDieselDemo();
    const lp = demo.lpOptimization;
    expect(lp.feasible).toBe(true);
    expect(lp.status).toBe('OPTIMAL');
    expect(lp.mixture.flash_point_c).toBeGreaterThanOrEqual(54.99);
    expect(lp.mixture.cloud_point_c!).toBeLessThanOrEqual(-9.99);
    expect(lp.mixture.sulfur_mg_kg).toBeLessThanOrEqual(10.01);
    expect(lp.mixture.density_15c_kg_m3).toBeGreaterThanOrEqual(819.99);
    expect(lp.mixture.density_15c_kg_m3).toBeLessThanOrEqual(845.01);
    expect(lp.mixture.kinematic_viscosity_cst).toBeGreaterThanOrEqual(1.99);
    expect(lp.totalCostUsdPerMt).toBeGreaterThan(700);
    expect(lp.totalCostUsdPerMt).toBeLessThan(850);
  });

  it('returns INFEASIBLE cleanly in Simplex LP when constraints cannot be satisfied', () => {
    const comps: BlendComponent[] = [
      {
        id: 'c1',
        name: 'High Sulfur 1',
        referenceTempC: 40,
        density_15c_kg_m3: 840,
        sulfur_mg_kg: 50,
        kinematic_viscosity_cst: 3.0,
        flash_point_c: 65,
        price_usd_per_mt: 700
      },
      {
        id: 'c2',
        name: 'High Sulfur 2',
        referenceTempC: 40,
        density_15c_kg_m3: 830,
        sulfur_mg_kg: 30,
        kinematic_viscosity_cst: 2.5,
        flash_point_c: 62,
        price_usd_per_mt: 750
      }
    ];
    const res = solveMultiComponentBlendLP(comps, { referenceTempC: 40, maxSulfurMgKg: 10 });
    expect(res.feasible).toBe(false);
    expect(res.status).toBe('INFEASIBLE');
  });
});
