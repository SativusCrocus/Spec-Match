import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  CanonicalProof,
  CrossPropertyCliff,
  SCHEMA_VERSION,
  SpecEvaluationResult,
  VerdictState
} from '../types.js';

export const CARD_WIDTH = 800;
export const CARD_HEIGHT = 1040;
export const VERIFY_BASE_URL = 'https://spec-match.io/verify';

/** Deterministic JSON Canonicalization (JCS-style recursive sorted keys) */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalizeJson(v)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    '{' +
    keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`)
      .join(',') +
    '}'
  );
}

/** Universal SHA-256 hex digest (works in Browser WebCrypto, Cloudflare Workers, and Node 18+) */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    const nodeCrypto = await import('node:crypto');
    return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
  }
  const digest = await subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildCanonicalProof(params: {
  sourcePdfSha256: string;
  specEvaluation: SpecEvaluationResult;
  blendingSummary?: {
    feasible: boolean;
    bindingProperty: string;
    cutterVolumePct: number;
    cliffFailures: CrossPropertyCliff[];
    savedUsd?: number;
  };
  generatedAt?: string;
}): Promise<CanonicalProof> {
  const generatedAt = params.generatedAt ?? new Date().toISOString();
  const payload = {
    schema: SCHEMA_VERSION,
    generatedAt,
    sourcePdfSha256: params.sourcePdfSha256.toLowerCase(),
    specEvaluation: params.specEvaluation,
    blendingSummary: params.blendingSummary
  };
  const canonicalProofSha256 = await sha256Hex(canonicalizeJson(payload));
  const shortHash = canonicalProofSha256.slice(0, 16);

  return {
    ...payload,
    canonicalProofSha256,
    shortHash,
    verifyUrl: `${VERIFY_BASE_URL}/${shortHash}`
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function verdictBadgeColor(v: VerdictState): { bg: string; fg: string; label: string } {
  switch (v) {
    case 'PASS':
      return { bg: '#064e3b', fg: '#34d399', label: 'PASS' };
    case 'MARGINAL_WITHIN_0.59R':
      return { bg: '#78350f', fg: '#fbbf24', label: 'MARGINAL (±0.59R)' };
    case 'HARD_FAIL_BEYOND_0.59R':
      return { bg: '#7f1d1d', fg: '#f87171', label: 'HARD FAIL (>0.59R)' };
  }
}

/**
 * Synthesize 800x1040 1-Page Clearance Card SVG locally (<2ms).
 */
export function renderClearanceCardSvg(
  proof: CanonicalProof,
  meta?: { title?: string; vesselName?: string; laboratory?: string }
): string {
  const ev = proof.specEvaluation;
  const overall = verdictBadgeColor(ev.overallVerdict);
  const title = meta?.title ?? `${ev.specEdition} · ${ev.grade}`;
  const vessel = meta?.vesselName ?? 'Zero-Upload Local Cargo';
  const lab = meta?.laboratory ?? (ev.iso17025Detected ? 'ISO/IEC 17025 Accredited Lab' : 'Unverified Lab');

  const rows = ev.propertyVerdicts.slice(0, 10);
  const rowSvg = rows
    .map((r, idx) => {
      const y = 310 + idx * 42;
      const badge = verdictBadgeColor(r.verdict);
      const limitStr =
        r.min !== undefined && r.max !== undefined
          ? `${r.min} – ${r.max}`
          : r.max !== undefined
            ? `<= ${r.max}`
            : r.min !== undefined
              ? `>= ${r.min}`
              : 'Report';
      return `
      <rect x="36" y="${y - 24}" width="728" height="36" rx="4" fill="${idx % 2 === 0 ? '#0f172a' : '#131c31'}"/>
      <text x="48" y="${y}" fill="#e2e8f0" font-size="13" font-family="ui-monospace, Menlo, monospace">${escapeXml(r.label)}</text>
      <text x="305" y="${y}" fill="#94a3b8" font-size="12" font-family="ui-monospace, Menlo, monospace">${escapeXml(r.testMethod)}</text>
      <text x="455" y="${y}" fill="#f8fafc" font-size="13" font-weight="700" text-anchor="end" font-family="ui-monospace, Menlo, monospace">${r.measured.toFixed(2)} ${escapeXml(r.unit)}</text>
      <text x="580" y="${y}" fill="#cbd5e1" font-size="12" text-anchor="end" font-family="ui-monospace, Menlo, monospace">${escapeXml(limitStr)}</text>
      <rect x="605" y="${y - 16}" width="148" height="22" rx="4" fill="${badge.bg}"/>
      <text x="679" y="${y - 1}" fill="${badge.fg}" font-size="10.5" font-weight="700" text-anchor="middle" font-family="ui-monospace, Menlo, monospace">${badge.label}</text>`;
    })
    .join('');

  const blendY = 755;
  const blend = proof.blendingSummary;
  const blendSvg = blend
    ? `
    <rect x="36" y="${blendY}" width="728" height="104" rx="8" fill="#0f172a" stroke="${blend.cliffFailures.length > 0 ? '#ef4444' : '#334155'}" stroke-width="1.5"/>
    <text x="52" y="${blendY + 24}" fill="#94a3b8" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">NON-LINEAR BLENDING &amp; ARBITRAGE SUMMARY</text>
    <text x="52" y="${blendY + 48}" fill="#f8fafc" font-size="13" font-family="ui-monospace, Menlo, monospace">Binding: ${escapeXml(blend.bindingProperty)} | Cutter: ${blend.cutterVolumePct.toFixed(2)}% vol | Feasible: ${blend.feasible ? 'YES' : 'NO (CLIFF)'}</text>
    <text x="52" y="${blendY + 72}" fill="${blend.cliffFailures.length > 0 ? '#fca5a5' : '#34d399'}" font-size="12" font-family="ui-monospace, Menlo, monospace">${escapeXml(
      blend.cliffFailures.length > 0
        ? blend.cliffFailures[0].message.slice(0, 92)
        : blend.savedUsd !== undefined
          ? `Refutas Giveaway Saved vs Naive Linear Blending: $${Math.round(blend.savedUsd).toLocaleString('en-US')}`
          : 'All non-linear cross-property checks (Refutas, Wickey-Chittenden, Hu-Burns) clear.'
    )}</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#020617"/>
  <rect x="20" y="20" width="760" height="1000" rx="12" fill="#090f1f" stroke="#1e293b" stroke-width="2"/>

  <!-- Header -->
  <text x="40" y="62" fill="#38bdf8" font-size="13" font-weight="700" letter-spacing="1.5" font-family="ui-monospace, Menlo, monospace">SPEC-MATCH/1.0 · ZERO-UPLOAD CLEARANCE CARD</text>
  <text x="40" y="96" fill="#f8fafc" font-size="24" font-weight="800" font-family="ui-sans-serif, system-ui">${escapeXml(title)}</text>
  <text x="40" y="122" fill="#94a3b8" font-size="13" font-family="ui-sans-serif, system-ui">Cargo: ${escapeXml(vessel)} · Lab: ${escapeXml(lab)} · Ref Temp: ${ev.referenceTempC}°C</text>

  <!-- Overall Verdict Pill -->
  <rect x="550" y="48" width="214" height="46" rx="8" fill="${overall.bg}" stroke="${overall.fg}" stroke-width="1.5"/>
  <text x="657" y="77" fill="${overall.fg}" font-size="15" font-weight="800" text-anchor="middle" font-family="ui-monospace, Menlo, monospace">${overall.label}</text>

  <!-- Metadata Strip -->
  <rect x="36" y="144" width="728" height="96" rx="8" fill="#0f172a" stroke="#1e293b"/>
  <text x="52" y="168" fill="#94a3b8" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">PORT / CALENDAR</text>
  <text x="52" y="190" fill="#f8fafc" font-size="13" font-family="ui-monospace, Menlo, monospace">${escapeXml(ev.portOrRegion ?? 'GLOBAL')} · ${escapeXml(ev.evaluationDate ?? '')}</text>
  <text x="275" y="168" fill="#94a3b8" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">ISO 17025 PEDIGREE</text>
  <text x="275" y="190" fill="${ev.iso17025Detected ? '#34d399' : '#fbbf24'}" font-size="13" font-family="ui-monospace, Menlo, monospace">${ev.iso17025Detected ? 'DETECTED' : 'NOT DETECTED'}</text>
  <text x="490" y="168" fill="#94a3b8" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">TAMPER / PLAUSIBILITY</text>
  <text x="490" y="190" fill="${ev.tamperFlags.some((f) => f.severity === 'CRITICAL') ? '#f87171' : '#34d399'}" font-size="13" font-family="ui-monospace, Menlo, monospace">${ev.tamperFlags.length === 0 ? 'CLEAN (0 FLAGS)' : `${ev.tamperFlags.length} FLAG(S)`}</text>
  <text x="52" y="222" fill="#64748b" font-size="11" font-family="ui-monospace, Menlo, monospace">ISO 4259:2026 ±0.59R Reproducibility Dispute Bands Active</text>

  <!-- Table Header -->
  <text x="48" y="274" fill="#64748b" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">PROPERTY</text>
  <text x="305" y="274" fill="#64748b" font-size="11" font-weight="700" font-family="ui-sans-serif, system-ui">METHOD</text>
  <text x="455" y="274" fill="#64748b" font-size="11" font-weight="700" text-anchor="end" font-family="ui-sans-serif, system-ui">MEASURED</text>
  <text x="580" y="274" fill="#64748b" font-size="11" font-weight="700" text-anchor="end" font-family="ui-sans-serif, system-ui">SPEC LIMIT</text>
  <text x="679" y="274" fill="#64748b" font-size="11" font-weight="700" text-anchor="middle" font-family="ui-sans-serif, system-ui">ISO 4259 VERDICT</text>

  ${rowSvg}
  ${blendSvg}

  <!-- Cryptographic Zero-Trust Footer -->
  <rect x="36" y="882" width="728" height="118" rx="8" fill="#0f172a" stroke="#0284c7" stroke-width="1.2"/>
  <text x="52" y="906" fill="#38bdf8" font-size="11" font-weight="700" font-family="ui-monospace, Menlo, monospace">CRYPTOGRAPHIC PROVENANCE (ZERO-UPLOAD VERIFY LOOP)</text>
  <text x="52" y="930" fill="#cbd5e1" font-size="11.5" font-family="ui-monospace, Menlo, monospace">Source PDF SHA-256:    ${proof.sourcePdfSha256}</text>
  <text x="52" y="952" fill="#cbd5e1" font-size="11.5" font-family="ui-monospace, Menlo, monospace">Canonical Proof SHA-256: ${proof.canonicalProofSha256}</text>
  <text x="52" y="980" fill="#34d399" font-size="12.5" font-weight="700" font-family="ui-monospace, Menlo, monospace">Verify Counterparty Dropzone: ${escapeXml(proof.verifyUrl)}</text>
</svg>`;
}

/**
 * Synthesize 800x1040 1-Page Vector PDF locally via pdf-lib (<20ms).
 */
export async function generateClearanceCardPdf(
  proof: CanonicalProof,
  meta?: { title?: string; vesselName?: string; laboratory?: string }
): Promise<{ pdfBytes: Uint8Array; elapsedMs: number }> {
  const t0 = performance.now();
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([CARD_WIDTH, CARD_HEIGHT]);

  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const ev = proof.specEvaluation;
  const title = meta?.title ?? `${ev.specEdition} - ${ev.grade}`;
  const vessel = meta?.vesselName ?? 'Zero-Upload Local Cargo';

  // Background
  page.drawRectangle({ x: 0, y: 0, width: CARD_WIDTH, height: CARD_HEIGHT, color: rgb(0.01, 0.03, 0.09) });
  page.drawRectangle({
    x: 20,
    y: 20,
    width: CARD_WIDTH - 40,
    height: CARD_HEIGHT - 40,
    color: rgb(0.04, 0.06, 0.12),
    borderColor: rgb(0.12, 0.16, 0.23),
    borderWidth: 1.5
  });

  // Top Header (PDF origin is bottom-left)
  page.drawText('SPEC-MATCH/1.0  |  ZERO-UPLOAD CLEARANCE CARD', {
    x: 40,
    y: CARD_HEIGHT - 60,
    size: 11,
    font: fontMonoBold,
    color: rgb(0.22, 0.74, 0.97)
  });

  page.drawText(title, {
    x: 40,
    y: CARD_HEIGHT - 94,
    size: 22,
    font: fontBold,
    color: rgb(0.97, 0.98, 0.99)
  });

  page.drawText(`Cargo: ${vessel} | Ref Temp: ${ev.referenceTempC} C | ISO 17025: ${ev.iso17025Detected ? 'DETECTED' : 'NONE'}`, {
    x: 40,
    y: CARD_HEIGHT - 118,
    size: 11,
    font: fontMono,
    color: rgb(0.58, 0.64, 0.72)
  });

  // Verdict badge
  const verdictColor =
    ev.overallVerdict === 'PASS'
      ? rgb(0.2, 0.83, 0.6)
      : ev.overallVerdict === 'MARGINAL_WITHIN_0.59R'
        ? rgb(0.98, 0.75, 0.14)
        : rgb(0.97, 0.44, 0.44);

  page.drawRectangle({
    x: 545,
    y: CARD_HEIGHT - 96,
    width: 215,
    height: 40,
    color: rgb(0.06, 0.09, 0.16),
    borderColor: verdictColor,
    borderWidth: 1.5
  });
  page.drawText(ev.overallVerdict, {
    x: 558,
    y: CARD_HEIGHT - 81,
    size: 11,
    font: fontMonoBold,
    color: verdictColor
  });

  // Property table rows
  let cursorY = CARD_HEIGHT - 175;
  page.drawText('PROPERTY                       METHOD           MEASURED       LIMIT          VERDICT', {
    x: 40,
    y: cursorY,
    size: 10,
    font: fontMonoBold,
    color: rgb(0.45, 0.53, 0.64)
  });
  cursorY -= 26;

  for (const r of ev.propertyVerdicts.slice(0, 12)) {
    const limitStr =
      r.min !== undefined && r.max !== undefined
        ? `${r.min}-${r.max}`
        : r.max !== undefined
          ? `<=${r.max}`
          : r.min !== undefined
            ? `>=${r.min}`
            : 'Report';
    const line = `${r.label.slice(0, 28).padEnd(30)} ${r.testMethod.slice(0, 15).padEnd(16)} ${(r.measured.toFixed(2) + ' ' + r.unit).replace('°', '').replace('³', '3').padEnd(14)} ${limitStr.padEnd(14)} ${r.verdict}`;
    page.drawText(line, {
      x: 40,
      y: cursorY,
      size: 9.5,
      font: fontMono,
      color: rgb(0.9, 0.93, 0.96)
    });
    cursorY -= 28;
  }

  // Blending summary block
  if (proof.blendingSummary) {
    const b = proof.blendingSummary;
    const by = 220;
    page.drawRectangle({
      x: 36,
      y: by,
      width: 728,
      height: 82,
      color: rgb(0.06, 0.09, 0.16),
      borderColor: b.cliffFailures.length > 0 ? rgb(0.94, 0.27, 0.27) : rgb(0.2, 0.25, 0.33),
      borderWidth: 1.2
    });
    page.drawText('NON-LINEAR BLENDING & ARBITRAGE SUMMARY', {
      x: 50,
      y: by + 60,
      size: 10,
      font: fontMonoBold,
      color: rgb(0.58, 0.64, 0.72)
    });
    page.drawText(
      `Binding: ${b.bindingProperty} | Cutter: ${b.cutterVolumePct.toFixed(2)}% vol | Feasible: ${b.feasible ? 'YES' : 'NO (CLIFF)'}`,
      { x: 50, y: by + 40, size: 10.5, font: fontMono, color: rgb(0.97, 0.98, 0.99) }
    );
    const detail =
      b.cliffFailures.length > 0
        ? b.cliffFailures[0].message.replace(/°/g, ' C').slice(0, 96)
        : b.savedUsd !== undefined
          ? `Refutas Giveaway Saved vs Naive Linear Blending: $${Math.round(b.savedUsd).toLocaleString('en-US')}`
          : 'All coupled non-linear cross-property checks pass.';
    page.drawText(detail, {
      x: 50,
      y: by + 18,
      size: 9.5,
      font: fontMono,
      color: b.cliffFailures.length > 0 ? rgb(0.98, 0.65, 0.65) : rgb(0.2, 0.83, 0.6)
    });
  }

  // Cryptographic Zero-Trust Footer
  page.drawRectangle({
    x: 36,
    y: 44,
    width: 728,
    height: 122,
    color: rgb(0.06, 0.09, 0.16),
    borderColor: rgb(0.01, 0.52, 0.78),
    borderWidth: 1.2
  });
  page.drawText('CRYPTOGRAPHIC PROVENANCE (ZERO-UPLOAD VERIFY LOOP)', {
    x: 50,
    y: 142,
    size: 10,
    font: fontMonoBold,
    color: rgb(0.22, 0.74, 0.97)
  });
  page.drawText(`Source PDF SHA-256:      ${proof.sourcePdfSha256}`, {
    x: 50,
    y: 118,
    size: 9.5,
    font: fontMono,
    color: rgb(0.8, 0.84, 0.88)
  });
  page.drawText(`Canonical Proof SHA-256: ${proof.canonicalProofSha256}`, {
    x: 50,
    y: 96,
    size: 9.5,
    font: fontMono,
    color: rgb(0.8, 0.84, 0.88)
  });
  page.drawText(`Verify URL:              ${proof.verifyUrl}`, {
    x: 50,
    y: 68,
    size: 11,
    font: fontMonoBold,
    color: rgb(0.2, 0.83, 0.6)
  });

  pdfDoc.setTitle(`spec-match Clearance Card - ${title}`);
  pdfDoc.setSubject(proof.verifyUrl);
  pdfDoc.setKeywords([SCHEMA_VERSION, proof.sourcePdfSha256, proof.canonicalProofSha256]);

  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, elapsedMs: performance.now() - t0 };
}
