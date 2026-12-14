/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import type { z } from 'zod';
import { ENGINE_PROFILES } from '../procedures/engine-profiles.js';
import {
  OracleSourceDbSecretSchema,
  type IOracleSourceDbSecret,
} from '../schema/oracle-execution-tasks.js';
import {
  SqlServerSourceDbSecretSchema,
  type ISqlServerSourceDbSecret,
} from '../schema/sqlserver-source-db-secret.js';
import { readJsonSecret } from './json-secret.js';
import { assertProjectName } from './project-scoped-names.js';
import type { SourceEngine } from '../schema/source-engine.js';

/**
 * Suffix every placeholder the migration stack templates into this secret ends
 * with (`SOURCE_HOST_PLACEHOLDER` and friends).
 *
 * Matched on the suffix rather than the exact literals so renaming or adding a
 * placeholder in the engine profile cannot silently disable the check below.
 */
const PLACEHOLDER_SUFFIX = '_PLACEHOLDER';

const SOURCE_DB_SECRET_SCHEMAS = {
  oracle: OracleSourceDbSecretSchema,
  sqlserver: SqlServerSourceDbSecretSchema,
} as const satisfies Record<SourceEngine, z.ZodObject>;

type SourceDbSecret<TEngine extends SourceEngine> = z.output<
  (typeof SOURCE_DB_SECRET_SCHEMAS)[TEngine]
>;

/**
 * The fields the customer fills in after deploying: the engine profile's
 * placeholders. `password` is never one: the stack generates it, and it must
 * not be echoed anywhere.
 */
function topologyFields(engine: SourceEngine): string[] {
  return Object.entries(ENGINE_PROFILES[engine].sourceDbSecret.placeholders)
    .filter(([, value]) => isPlaceholder(value))
    .map(([field]) => field);
}

function isPlaceholder(value: unknown): boolean {
  return String(value).endsWith(PLACEHOLDER_SUFFIX);
}

function unpopulatedFields(
  engine: SourceEngine,
  secret: Record<string, unknown>,
): string[] {
  return topologyFields(engine).filter((field) => isPlaceholder(secret[field]));
}

/**
 * CloudFormation fills the secret in only when it creates it, so a redeploy
 * never corrects it, while `cdk diff` shows the change as if it would. MAT
 * cannot tell a stale value from a real one, but it can tell one that was never
 * filled in, and failing here names the field instead of timing out against a
 * host called SOURCE_HOST_PLACEHOLDER.
 */
function assertSourceSecretPopulated(
  engine: SourceEngine,
  projectName: string,
  unpopulated: string[],
): void {
  if (unpopulated.length === 0) return;

  throw new Error(
    `Source DB secret ${sourceDbSecretName(projectName)} still holds template placeholders for: ` +
      `${unpopulated.join(', ')}. MAT cannot reach the Source until the real connection topology is in ` +
      `the secret. Note that re-running 'cdk deploy' will NOT fix this: the stack sets these values through ` +
      `generateSecretString, which CloudFormation evaluates only when the secret is first created, so a ` +
      `SecretStringTemplate change in 'cdk diff' is never actually applied to an existing secret. ` +
      `Populate ${Object.keys(SOURCE_DB_SECRET_SCHEMAS[engine].shape).join('/')} with 'aws secretsmanager put-secret-value' ` +
      `(supply the password via stdin, not as a command-line argument).`,
  );
}

export async function getOracleSourceDbSecret(
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<IOracleSourceDbSecret> {
  const secret = await readSourceDbSecret(
    'oracle',
    projectName,
    credentials,
    region,
  );
  assertSourceSecretPopulated(
    'oracle',
    projectName,
    unpopulatedFields('oracle', secret),
  );
  return secret;
}

/**
 * Undefined while the secret still holds every placeholder. The secret exists
 * only for a server with Hybrid data migration = Yes, whose login has to be in
 * it before Check the servers: that and the full backup fail the server
 * without it. Taking a server's backups yourself means setting its Hybrid data
 * migration to No.
 */
export async function getSqlServerSourceDbSecret(
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<ISqlServerSourceDbSecret | undefined> {
  const secret = await readSourceDbSecret(
    'sqlserver',
    projectName,
    credentials,
    region,
  );
  const unpopulated = unpopulatedFields('sqlserver', secret);
  if (unpopulated.length === topologyFields('sqlserver').length) {
    return undefined;
  }
  assertSourceSecretPopulated('sqlserver', projectName, unpopulated);
  return secret;
}

export function sourceDbSecretName(projectName: string): string {
  assertProjectName(projectName, 'the source login secret name');
  return `${projectName}-source-db-credentials`;
}

export function dmsSourceSecretName(projectName: string): string {
  assertProjectName(projectName, 'the DMS source login secret name');
  return `${projectName}-dms-source-credentials`;
}

async function readSourceDbSecret<TEngine extends SourceEngine>(
  engine: TEngine,
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<SourceDbSecret<TEngine>> {
  return (await readJsonSecret(
    sourceDbSecretName(projectName),
    SOURCE_DB_SECRET_SCHEMAS[engine],
    credentials,
    region,
    `Source DB secret for project ${projectName}`,
  )) as SourceDbSecret<TEngine>;
}
