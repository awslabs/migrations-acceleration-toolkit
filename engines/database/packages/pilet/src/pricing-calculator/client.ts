/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Client for turning a MAT recommendation into a public AWS Pricing Calculator link.
 *
 * The estimate document AND the `saveAs` endpoint are resolved by the engine
 * backend (single source of truth) and fetched via the
 * `reviewAssessment.getPricingCalculatorEstimate` tRPC query. The backend reads the
 * calculator's own published runtime config so the endpoint self-heals if AWS moves
 * it. The `saveAs` POST is still made FROM THE BROWSER so MAT's own servers never
 * send customer sizing to calculator.aws. The endpoint is public and unauthenticated
 * (the same call the calculator's Share UI makes). On any failure the caller falls
 * back to opening the empty config route for manual entry.
 */

/** Base of the public calculator SPA. */
export const CALCULATOR_BASE_URL = 'https://calculator.aws';

/**
 * Hardcoded fallback for the "save estimate" endpoint. Used only if the backend
 * did not supply a resolved endpoint. Kept in sync with the value the calculator's
 * runtime config currently returns (`CONTENT.RESOURCES.SAVE_ESTIMATES_API`).
 */
export const SAVE_AS_ENDPOINT_FALLBACK =
  'https://dnd5zrqcec4or.cloudfront.net/Prod/v2/saveAs';

/** URL that opens a saved estimate in the calculator. */
export function estimateUrl(id: string): string {
  return `${CALCULATOR_BASE_URL}/#/estimate?id=${id}`;
}

/** URL of the empty config route for the given engine slug (manual-entry fallback). */
export function configRouteUrl(slug: string): string {
  return `${CALCULATOR_BASE_URL}/#/createCalculator/${slug}`;
}

/**
 * The `saveAs` response is a Lambda-proxy envelope whose `body` is a JSON string
 * containing `{ savedKey }`.
 */
function parseSavedKey(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const outer = payload as { body?: unknown; savedKey?: unknown };
  if (typeof outer.savedKey === 'string') return outer.savedKey;
  if (typeof outer.body === 'string') {
    try {
      const inner = JSON.parse(outer.body) as { savedKey?: unknown };
      if (typeof inner.savedKey === 'string') return inner.savedKey;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * POST a backend-built estimate document to the calculator's `saveAs` endpoint and
 * return the shareable URL. `endpoint` is the backend-resolved endpoint; when
 * omitted we use the hardcoded fallback. A fresh estimate/id is created on every
 * call (no caching), so the 1-year link expiry is never a concern.
 *
 * Throws on network/validation failure so callers can fall back to manual entry.
 */
export async function postCalculatorEstimate(
  estimate: unknown,
  endpoint?: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(endpoint || SAVE_AS_ENDPOINT_FALLBACK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(estimate),
    signal,
  });

  if (!res.ok) {
    throw new Error(
      `AWS Pricing Calculator saveAs failed with HTTP ${res.status}`,
    );
  }

  const payload = (await res.json()) as unknown;
  const savedKey = parseSavedKey(payload);
  if (!savedKey) {
    throw new Error('AWS Pricing Calculator saveAs returned no estimate id');
  }
  return estimateUrl(savedKey);
}
