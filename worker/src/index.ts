export interface Env {
  PROOFS_KV?: KVNamespace;
  MISTRAL_API_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_TRADER_PRO?: string;
  STRIPE_PRICE_DESK_API?: string;
  PUBLIC_APP_URL?: string;
}

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
  });
}

// In-memory fallback for local wrangler dev without KV binding
const memoryProofStore = new Map<string, string>();

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/health') {
      return jsonResponse({ status: 'ok', schema: 'spec-match/1.0', zeroUpload: true });
    }

    // 1. Store non-PII canonical proof hashes only (zero PDF bytes ever uploaded)
    if (url.pathname === '/api/proofs' && request.method === 'POST') {
      const body = (await request.json()) as {
        shortHash?: string;
        sourcePdfSha256?: string;
        canonicalProofSha256?: string;
        specEdition?: string;
        grade?: string;
        overallVerdict?: string;
        blendingSummary?: unknown;
      };
      if (!body.shortHash || !body.sourcePdfSha256 || !body.canonicalProofSha256) {
        return jsonResponse({ error: 'Missing required proof hashes' }, 400);
      }
      const record = JSON.stringify({
        schema: 'spec-match/1.0',
        shortHash: body.shortHash,
        sourcePdfSha256: body.sourcePdfSha256.toLowerCase(),
        canonicalProofSha256: body.canonicalProofSha256.toLowerCase(),
        specEdition: body.specEdition,
        grade: body.grade,
        overallVerdict: body.overallVerdict,
        blendingSummary: body.blendingSummary,
        storedAt: new Date().toISOString()
      });
      if (env.PROOFS_KV) {
        await env.PROOFS_KV.put(`proof:${body.shortHash}`, record, { expirationTtl: 60 * 60 * 24 * 90 });
      } else {
        memoryProofStore.set(body.shortHash, record);
      }
      return jsonResponse({
        stored: true,
        verifyUrl: `${env.PUBLIC_APP_URL ?? 'https://spec-match.io'}/verify/${body.shortHash}`
      });
    }

    // 2. Fetch canonical proof metadata for /verify/:hash zero-upload counterparty dropzone
    const proofMatch = url.pathname.match(/^\/api\/proofs\/([a-f0-9]{8,64})$/i);
    if (proofMatch && request.method === 'GET') {
      const hash = proofMatch[1].toLowerCase();
      const raw = env.PROOFS_KV
        ? await env.PROOFS_KV.get(`proof:${hash}`)
        : memoryProofStore.get(hash) ?? null;
      if (!raw) {
        return jsonResponse({ error: 'Proof hash not found' }, 404);
      }
      return new Response(raw, {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
      });
    }

    // 3. Opt-in Pro/Desk PII-cropped table OCR fallback (Mistral OCR 4.1)
    if (url.pathname === '/api/ocr-table' && request.method === 'POST') {
      const body = (await request.json()) as {
        image_base64?: string;
        pii_redacted?: boolean;
      };
      if (!body.image_base64 || body.pii_redacted !== true) {
        return jsonResponse(
          { error: 'Client must confirm pii_redacted: true and transmit only cropped table PNG' },
          400
        );
      }
      if (!env.MISTRAL_API_KEY) {
        return jsonResponse({ error: 'MISTRAL_API_KEY not configured on worker' }, 503);
      }

      const mistralRes = await fetch('https://api.mistral.ai/v1/ocr', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.MISTRAL_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'mistral-ocr-latest',
          document: {
            type: 'image_url',
            image_url: `data:image/png;base64,${body.image_base64}`
          }
        })
      });

      if (!mistralRes.ok) {
        return jsonResponse({ error: 'Upstream Mistral OCR 4.1 error', status: mistralRes.status }, 502);
      }
      const ocrJson = (await mistralRes.json()) as { pages?: Array<{ markdown?: string }> };
      const rawText = (ocrJson.pages ?? []).map((p) => p.markdown ?? '').join('\n');
      return jsonResponse({ rawText, cellConfidences: {}, piiStored: false });
    }

    // 4. Stripe Checkout ($149/mo Trader Pro | $499/mo Desk API with ACH + Card)
    if (url.pathname === '/api/checkout' && request.method === 'POST') {
      const body = (await request.json()) as {
        tier?: 'trader_pro' | 'desk_api';
        customerEmail?: string;
        enableAch?: boolean;
      };
      const tier = body.tier ?? 'trader_pro';
      const priceId =
        tier === 'desk_api'
          ? env.STRIPE_PRICE_DESK_API ?? 'price_specmatch_desk_api_499'
          : env.STRIPE_PRICE_TRADER_PRO ?? 'price_specmatch_trader_pro_149';

      if (!env.STRIPE_SECRET_KEY) {
        return jsonResponse({
          mode: 'test_stub',
          tier,
          amountUsdMonthly: tier === 'desk_api' ? 499 : 149,
          paymentMethods: body.enableAch || tier === 'desk_api' ? ['card', 'us_bank_account'] : ['card'],
          checkoutUrl: `${env.PUBLIC_APP_URL ?? 'https://spec-match.io'}/?checkout=stub&tier=${tier}`
        });
      }

      const form = new URLSearchParams();
      form.set('mode', 'subscription');
      form.set('line_items[0][price]', priceId);
      form.set('line_items[0][quantity]', '1');
      form.set('payment_method_types[0]', 'card');
      if (body.enableAch || tier === 'desk_api') {
        form.set('payment_method_types[1]', 'us_bank_account');
      }
      if (body.customerEmail) form.set('customer_email', body.customerEmail);
      const base = env.PUBLIC_APP_URL ?? 'https://spec-match.io';
      form.set('success_url', `${base}/?checkout=success&tier=${tier}`);
      form.set('cancel_url', `${base}/?checkout=cancelled`);

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: form.toString()
      });
      const session = (await stripeRes.json()) as { url?: string; id?: string; error?: unknown };
      if (!stripeRes.ok) {
        return jsonResponse({ error: session.error ?? 'Stripe Checkout creation failed' }, 502);
      }
      return jsonResponse({ sessionId: session.id, checkoutUrl: session.url, tier });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  }
};
