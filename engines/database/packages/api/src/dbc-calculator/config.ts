/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * DBC calculator availability + credentials.
 *
 * The integration is only available when MAT is deployed in AWS
 * (`AWS_DEPLOYMENT=1`, set by the EC2 hosting stack and forwarded into engine
 * containers): the endpoint, API Gateway key and DBC user credentials live in a
 * single AWS Secrets
 * Manager secret and the engine reaches Secrets Manager through its instance
 * role. On any other hosting platform {@link loadDbcCalculatorConfig} resolves
 * to `null` and callers skip the labor-cost step entirely.
 *
 * Failures (missing secret, access denied, malformed JSON) are logged once and
 * negatively cached for a short window so a misconfigured deployment degrades
 * to "no labor cost" rather than failing the assessment or hammering the API.
 */
import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';

/** Secrets Manager secret holding `{ endpoint, apiKey, userId, user_key }`. */
export const DBC_CALCULATOR_SECRET_ID = 'mat/dbc-calculator';

const DbcCalculatorConfigSchema = z.object({
  endpoint: z.string().url(),
  /** API Gateway key, sent as the `x-api-key` header. */
  apiKey: z.string().min(1),
  userId: z.string().min(1),
  user_key: z.string().min(1),
});
export type DbcCalculatorConfig = z.infer<typeof DbcCalculatorConfigSchema>;

/** Successful loads are held for an hour; failures are retried after 5 min. */
const SUCCESS_TTL_MS = 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  config: DbcCalculatorConfig | null;
  expiresAt: number;
}
let cache: CacheEntry | undefined;
let inflight: Promise<DbcCalculatorConfig | null> | undefined;

/** True when running inside an AWS deployment of MAT. */
export function isAwsDeployment(): boolean {
  return process.env.AWS_DEPLOYMENT === '1';
}

async function fetchConfigFromSecretsManager(): Promise<DbcCalculatorConfig | null> {
  const client = new SecretsManagerClient({});
  try {
    const response = await client.send(
      new GetSecretValueCommand({ SecretId: DBC_CALCULATOR_SECRET_ID }),
    );
    if (!response.SecretString) {
      console.warn(
        `[DbcCalculator] Secret ${DBC_CALCULATOR_SECRET_ID} has no string value; labor cost disabled`,
      );
      return null;
    }
    const parsed = DbcCalculatorConfigSchema.safeParse(
      JSON.parse(response.SecretString),
    );
    if (!parsed.success) {
      console.warn(
        `[DbcCalculator] Secret ${DBC_CALCULATOR_SECRET_ID} is malformed (expected { endpoint, apiKey, userId, user_key }); labor cost disabled`,
      );
      return null;
    }
    return parsed.data;
  } catch (error) {
    const name = (error as { name?: string }).name ?? 'Error';
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[DbcCalculator] Could not read secret ${DBC_CALCULATOR_SECRET_ID} (${name}: ${message}); labor cost disabled`,
    );
    return null;
  } finally {
    client.destroy();
  }
}

/**
 * Resolve the DBC calculator config, or `null` when the integration is not
 * available (non-AWS hosting, missing/unreadable secret). Never throws.
 */
export async function loadDbcCalculatorConfig(): Promise<DbcCalculatorConfig | null> {
  if (!isAwsDeployment()) return null;

  const now = Date.now();
  if (cache && cache.expiresAt > now) return cache.config;
  if (inflight) return inflight;

  inflight = fetchConfigFromSecretsManager()
    .then((config) => {
      cache = {
        config,
        expiresAt: Date.now() + (config ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
      };
      return config;
    })
    .finally(() => {
      inflight = undefined;
    });
  return inflight;
}

/** Test hook: drop the cached secret so the next call re-reads it. */
export function __resetDbcCalculatorConfigCache(): void {
  cache = undefined;
  inflight = undefined;
}
