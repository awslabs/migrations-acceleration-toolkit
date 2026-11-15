/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomBytes, timingSafeEqual } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { matDataPath } from './constants/data-dir.js';

/**
 * The shared secret internal callers present to the backend.
 *
 * The MCP server, the kiro chat agent and engine callbacks reach the backend over
 * the internal Docker network rather than through the ALB, so no Cognito
 * authentication runs on their requests and they carry no token to trust. Today
 * they each forge a JWT-shaped string that the JWT middleware fails to parse, so
 * they arrive with *no* identity — which currently means "allow everything". This
 * token replaces that: a real credential that says "an internal MAT component
 * made this call", which the backend maps to a narrow, fixed permission set.
 *
 * It authenticates the *component*, not a user. Which component is claimed by a
 * companion header, and that claim only ever selects among equally-trusted
 * internal permission sets — it can never widen a caller's authority beyond
 * "internal component".
 *
 * Resolution order:
 *
 * 1. `MAT_SERVICE_TOKEN` — how a deployment injects it, since the kiro-agent
 *    container has no `$MAT_DATA_DIR` volume of its own.
 * 2. `$MAT_DATA_DIR/service-token` — created on first use, which is what makes
 *    local development work with no configuration.
 */

/** Header carrying the shared secret. */
export const SERVICE_TOKEN_HEADER = 'x-mat-service-token';

/** Header naming the internal component making the call. */
export const SERVICE_NAME_HEADER = 'x-mat-service-name';

/** File under `$MAT_DATA_DIR` holding the locally-generated token. */
export const SERVICE_TOKEN_FILE = 'service-token';

let cached: string | undefined;

/**
 * The service token, generating and persisting one if this installation has
 * none. Callers on both sides (issuer and validator) get the same value.
 */
export function serviceToken(): string {
  if (cached) return cached;

  const fromEnv = process.env.MAT_SERVICE_TOKEN?.trim();
  if (fromEnv) {
    cached = fromEnv;
    return cached;
  }

  const path = matDataPath(SERVICE_TOKEN_FILE);
  try {
    const existing = readFileSync(path, 'utf-8').trim();
    if (existing) {
      cached = existing;
      return cached;
    }
  } catch {
    // Not created yet — fall through and create it.
  }

  const generated = randomBytes(32).toString('hex');
  try {
    mkdirSync(matDataPath(), { recursive: true });
    // `wx` so two processes starting together cannot clobber each other: the
    // loser reads back the winner's token instead of overwriting it.
    writeFileSync(path, `${generated}\n`, {
      encoding: 'utf-8',
      flag: 'wx',
      mode: 0o600,
    });
    cached = generated;
  } catch {
    const existing = readFileSync(path, 'utf-8').trim();
    cached = existing;
  }

  return cached;
}

/** The headers an internal caller sends to identify itself. */
export function serviceTokenHeaders(
  serviceName: string,
): Record<string, string> {
  return {
    [SERVICE_TOKEN_HEADER]: serviceToken(),
    [SERVICE_NAME_HEADER]: serviceName,
  };
}

/**
 * Whether `presented` is this installation's service token. Compared in constant
 * time: the comparison is on a secret, and a length-or-content early exit is
 * exactly what a timing attack reads.
 */
export function isValidServiceToken(presented: string | undefined): boolean {
  if (!presented) return false;
  const expected = serviceToken();
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Test seam: forget the cached token so the next call re-resolves it. */
export function resetServiceTokenCache(): void {
  cached = undefined;
}
