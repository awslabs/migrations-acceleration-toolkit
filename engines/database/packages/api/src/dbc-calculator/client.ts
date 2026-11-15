/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * HTTP client for the DBC calculator API ("cmdb" model).
 *
 * The API sits behind API Gateway, which requires an `x-api-key` header; DBC
 * itself authenticates the user via fields in the JSON body. Error messages
 * carry a short excerpt of the response body so failures are diagnosable from
 * the engine log, with every credential value redacted first — a misbehaving
 * endpoint could echo the request (and its secrets) back.
 */
import type { DbcRequest, DbcResponse } from './types.js';
import { DbcResponseSchema } from './types.js';

export type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** DBC prices several servers per call; give it a generous budget. */
export const DBC_REQUEST_TIMEOUT_MS = 60_000;

/** Longest body excerpt that may appear in an error message / log line. */
const BODY_EXCERPT_CHARS = 240;

/**
 * Short, single-line excerpt of a response body with every known secret value
 * replaced by `***`. Safe to log.
 */
export function redactedExcerpt(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > BODY_EXCERPT_CHARS
    ? `${out.slice(0, BODY_EXCERPT_CHARS)}… (${text.length} bytes)`
    : out;
}

export class DbcCalculatorError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DbcCalculatorError';
  }
}

export async function postDbcCalculation(
  endpoint: string,
  apiKey: string,
  body: DbcRequest,
  options: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<DbcResponse> {
  const fetchImpl: FetchLike =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = options.timeoutMs ?? DBC_REQUEST_TIMEOUT_MS;
  const secrets = [apiKey, body.user_key, body.userId];
  const controller = new AbortController();
  // Our own flag, rather than `error.name === 'AbortError'`, decides whether an
  // abort was this timeout — keeps the classification correct if a caller-side
  // signal is ever wired in.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new DbcCalculatorError(
        `DBC calculator returned HTTP ${res.status}: ${redactedExcerpt(text, secrets)}`,
        res.status,
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new DbcCalculatorError(
        `DBC calculator returned a non-JSON body: ${redactedExcerpt(text, secrets)}`,
        res.status,
      );
    }
    const parsed = DbcResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new DbcCalculatorError(
        `DBC calculator response did not match the expected shape (${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}); body: ${redactedExcerpt(text, secrets)}`,
        res.status,
      );
    }
    return parsed.data;
  } catch (error) {
    if (timedOut) {
      throw new DbcCalculatorError(
        `DBC calculator request timed out after ${timeoutMs} ms`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
