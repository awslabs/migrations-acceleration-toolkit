/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import {
  TargetDbSecretSchema,
  type ITargetDbSecret,
} from '../schema/execution-tasks.js';
import { readJsonSecret } from './json-secret.js';
import { assertProjectName } from './project-scoped-names.js';

export function targetDbSecretName(projectName: string): string {
  assertProjectName(projectName, 'the target login secret name');
  return `${projectName}-target-db-credentials`;
}

/** What the generated admin password leaves out. The RDS stack's template
 * says which consumer forbids which. */
export const TARGET_DB_PASSWORD_EXCLUDED_CHARACTERS =
  '/@"\' ;.:+{}*&,%\\`$!#()|<>^~[]?=';

/**
 * Reads the Target DB master credentials secret (always present, §6.4.1
 * B3 Import — common to Path A/B and both execution modes). The secret name
 * follows the deterministic convention rds-stack.ts.template creates it
 * under (`<projectName>-target-db-credentials`); host/port come from
 * `readCfnStackOutputs` against the same project's RDS stack, not this
 * secret.
 */
export async function getTargetDbSecret(
  projectName: string,
  credentials: AwsCredentialIdentityProvider,
  region: string,
): Promise<ITargetDbSecret> {
  return readJsonSecret(
    targetDbSecretName(projectName),
    TargetDbSecretSchema,
    credentials,
    region,
    `Target DB secret for project ${projectName}`,
  );
}
