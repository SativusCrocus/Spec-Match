import { readFile, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { invertTwoComponentBlend } from './blending.js';
import {
  buildCanonicalProof,
  generateClearanceCardPdf,
  renderClearanceCardSvg,
  sha256Hex
} from './card/clearance-card.js';
import { runAtlanticDieselDemo, runMarineBunkerDemo } from './demos.js';
import {
  extractBornDigitalPdfTokens,
  parseCoQTextWithProvenance
} from './extractor/pdfjs-worker.js';
import { evaluateCoQAgainstSpec, getSpecDefinition } from './specs.js';
import {
  BlendComponent,
  PortCode,
  ReferenceTempC,
  SpecEdition
} from './types.js';

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function defaultRefTempForSpec(spec: SpecEdition): ReferenceTempC {
  if (spec === 'ASTM_D1655') return -20;
  if (spec === 'ISO_8217_2024') return 50;
  return 40;
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;

  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`spec-match (spec-match/1.0) — Zero-Upload Fuel CoQ Spec Matcher & Non-Linear Blending Compiler

Usage:
  npx spec-match check <coq.pdf|coq.json|coq.txt> --spec <EN_590_2022|ASTM_D975_26C|ASTM_D1655|ISO_8217_2024>
                       [--port NLRTM|DEHAM|GBFXT|CH|FR] [--grade "Grade F"] [--state NY]
                       [--date 2026-12-17] [--blend cutter.json] [--card out.pdf] [--svg out.svg] [--json]
  npx spec-match demo <atlantic-diesel|marine-bunker> [--card out.pdf] [--json]
  npx spec-match verify <coq.pdf> --hash <expected_sha256>
`);
    return 0;
  }

  if (cmd === 'demo') {
    const which = rest[0] ?? 'atlantic-diesel';
    const cardPath = getArg(rest, '--card');
    const asJson = hasFlag(rest, '--json');

    if (which === 'atlantic-diesel') {
      const res = await runAtlanticDieselDemo();
      if (cardPath) {
        const { pdfBytes } = await generateClearanceCardPdf(res.proof, {
          title: 'Atlantic Diesel 35,000 MT · EN 590:2022 Grade F (NLRTM)',
          vesselName: res.coq.vesselName,
          laboratory: res.coq.laboratory
        });
        await writeFile(cardPath, pdfBytes);
      }
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`=== ATLANTIC DIESEL DEMO (35,000 MT Dangote -> Rotterdam Winter Grade F) ===`);
        console.log(`Overall Verdict: ${res.proof.specEvaluation.overallVerdict}`);
        console.log(`35% Jet A-1 Flash Point (Wickey-Chittenden): ${res.jetCliffBlend.flash_point_c.toFixed(1)}°C vs Naive Linear: ${res.jetCliffBlend.linear_flash_point_c.toFixed(1)}°C`);
        for (const cf of res.jetInversion.cliffFailures) console.log(`  [CLIFF] ${cf.message}`);
        console.log(`Multi-Component Simplex LP Feasible: ${res.lpOptimization.feasible} | Optimal Cost: $${res.lpOptimization.totalCostUsdPerMt.toFixed(2)}/MT`);
        console.log(`Verify URL: ${res.proof.verifyUrl}`);
      }
      return 0;
    }

    if (which === 'marine-bunker') {
      const res = await runMarineBunkerDemo();
      if (cardPath) {
        const { pdfBytes } = await generateClearanceCardPdf(res.proof, {
          title: 'Marine Bunker 10,000 MT · ISO 8217:2024 RMG 380',
          vesselName: res.coq.vesselName,
          laboratory: res.coq.laboratory
        });
        await writeFile(cardPath, pdfBytes);
      }
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const g = res.refutasInversion.linearVsNonLinearGiveaway!;
        console.log(`=== MARINE BUNKER DEMO (10,000 MT 450 cSt VLSFO -> 370 cSt Refutas) ===`);
        console.log(`Overall Verdict (Base Cargo): ${res.proof.specEvaluation.overallVerdict}`);
        console.log(`Refutas MGO Cutter Needed: ${g.nonLinearCutterMt.toFixed(1)} MT vs Linear: ${g.linearCutterMt.toFixed(1)} MT`);
        console.log(`Giveaway Saved: ${g.savedCutterMt.toFixed(1)} MT MGO = $${Math.round(g.savedUsd).toLocaleString('en-US')}`);
        console.log(`Verify URL: ${res.proof.verifyUrl}`);
      }
      return 0;
    }

    console.error(`Unknown demo "${which}". Choose atlantic-diesel or marine-bunker.`);
    return 1;
  }

  if (cmd === 'verify') {
    const filePath = rest[0];
    const expectedHash = getArg(rest, '--hash')?.toLowerCase();
    if (!filePath || !expectedHash) {
      console.error('Usage: npx spec-match verify <coq.pdf> --hash <expected_sha256>');
      return 1;
    }
    const bytes = await readFile(filePath);
    const actualHash = await sha256Hex(bytes);
    const matched = actualHash === expectedHash;
    console.log(
      matched
        ? `MATCH VERIFIED (SHA-256 IDENTICAL): ${actualHash}`
        : `HASH MISMATCH!\n  Expected: ${expectedHash}\n  Actual:   ${actualHash}`
    );
    return matched ? 0 : 2;
  }

  if (cmd === 'check') {
    const filePath = rest[0];
    if (!filePath) {
      console.error('Missing input CoQ file path.');
      return 1;
    }
    const spec = (getArg(rest, '--spec') ?? 'EN_590_2022') as SpecEdition;
    const port = getArg(rest, '--port') as PortCode | undefined;
    const grade = getArg(rest, '--grade');
    const usState = getArg(rest, '--state');
    const date = getArg(rest, '--date') ?? '2026-12-17';
    const blendPath = getArg(rest, '--blend');
    const cardPath = getArg(rest, '--card');
    const svgPath = getArg(rest, '--svg');
    const asJson = hasFlag(rest, '--json');

    const bytes = await readFile(filePath);
    const sourcePdfSha256 = await sha256Hex(bytes);
    const ext = extname(filePath).toLowerCase();
    const refTemp = defaultRefTempForSpec(spec);

    let properties: Record<string, number> = {};
    let rawText = '';
    let iso17025Detected: boolean | undefined;

    if (ext === '.json') {
      const parsed = JSON.parse(bytes.toString('utf8'));
      properties = parsed.properties ?? parsed;
      rawText = parsed.rawText ?? '';
      iso17025Detected = parsed.iso17025Detected;
    } else if (ext === '.pdf') {
      const extracted = await extractBornDigitalPdfTokens(new Uint8Array(bytes));
      const doc = parseCoQTextWithProvenance({
        rawText: extracted.rawText,
        tokens: extracted.tokens,
        sourcePdfSha256,
        fileName: filePath,
        referenceTempC: refTemp
      });
      properties = doc.properties as Record<string, number>;
      rawText = doc.rawText;
      iso17025Detected = doc.iso17025Detected;
    } else {
      const doc = parseCoQTextWithProvenance({
        rawText: bytes.toString('utf8'),
        sourcePdfSha256,
        fileName: filePath,
        referenceTempC: refTemp
      });
      properties = doc.properties as Record<string, number>;
      rawText = doc.rawText;
      iso17025Detected = doc.iso17025Detected;
    }

    const specEval = evaluateCoQAgainstSpec(properties, {
      edition: spec,
      port,
      grade,
      usState,
      date,
      rawText,
      iso17025Detected
    });

    const { definition } = getSpecDefinition(spec, {port, grade, usState, date});
    const missing = definition.limits.filter(limit => !Number.isFinite(properties[limit.property]));
    if (spec === 'ASTM_D1655' && (!Number.isFinite(properties.smoke_point_mm) ||
        (properties.smoke_point_mm < 25 && !Number.isFinite(properties.naphthalenes_vol_pct)))) {
      console.error('Incomplete Jet A-1 smoke point assessment.');
      return 1;
    }
    if (!specEval.propertyVerdicts.length || missing.length) {
      console.error('Incomplete certificate. Missing measurements: ' + missing.map(l => l.label).join(', '));
      return 1;
    }

    let blendingSummary;
    if (blendPath) {
      const cutter = JSON.parse(await readFile(blendPath, 'utf8')) as BlendComponent;
      const base: BlendComponent = {
        id: 'base-cargo',
        name: filePath,
        referenceTempC: refTemp,
        density_15c_kg_m3: properties.density_15c_kg_m3 ?? 838,
        sulfur_mg_kg: properties.sulfur_mg_kg ?? 10,
        kinematic_viscosity_cst: properties.kinematic_viscosity_cst ?? 3.0,
        flash_point_c: properties.flash_point_c ?? 60,
        cloud_point_c: properties.cloud_point_c,
        pour_point_c: properties.pour_point_c
      };
      const inv = invertTwoComponentBlend(base, cutter, {
        referenceTempC: refTemp,
        maxSulfurMgKg: spec === 'EN_590_2022' ? 10 : spec === 'ISO_8217_2024' ? 5000 : 15,
        minFlashPointC: spec === 'EN_590_2022' ? 55 : spec === 'ISO_8217_2024' ? 60 : 52,
        maxViscosityCst: spec === 'ISO_8217_2024' ? 370 : 4.5
      });
      blendingSummary = {
        feasible: inv.feasible,
        bindingProperty: inv.bindingProperty,
        cutterVolumePct: inv.bindingCutterVolumeFraction * 100,
        cliffFailures: inv.cliffFailures
      };
    }

    const proof = await buildCanonicalProof({
      sourcePdfSha256,
      specEvaluation: specEval,
      blendingSummary
    });

    if (svgPath) {
      await writeFile(svgPath, renderClearanceCardSvg(proof), 'utf8');
    }
    if (cardPath) {
      const { pdfBytes } = await generateClearanceCardPdf(proof);
      await writeFile(cardPath, pdfBytes);
    }

    if (asJson) {
      console.log(JSON.stringify(proof, null, 2));
    } else {
      console.log(`spec-match/1.0 | ${specEval.specEdition} (${specEval.grade}) | Verdict: ${specEval.overallVerdict}`);
      for (const pv of specEval.propertyVerdicts) {
        console.log(`  - ${pv.label.padEnd(26)} ${pv.measured.toFixed(2)} ${pv.unit.padEnd(7)} [${pv.verdict}]`);
      }
      console.log(`Source PDF SHA-256:      ${proof.sourcePdfSha256}`);
      console.log(`Canonical Proof SHA-256: ${proof.canonicalProofSha256}`);
      console.log(`Verify URL:              ${proof.verifyUrl}`);
    }

    return specEval.overallVerdict === 'HARD_FAIL_BEYOND_0.59R' ? 2 : 0;
  }

  console.error(`Unknown command: ${cmd}`);
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
