/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AwsCredentialIdentityProvider } from '@smithy/types';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import {
  loadExecutionSettings,
  loadOrCreateExternalId,
} from '../procedures/inventory-io.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { missingTargetAccountError } from './executor-role.js';
import { assumeExecutorRole } from './executor-credentials.js';

export interface ITargetAccount {
  readonly projectName: string;
  readonly accountId: string;
  readonly region: string;
  readonly credentials: AwsCredentialIdentityProvider;
}

export async function resolveTargetAccount(
  migrationId: string,
  record: IInventoryRecord,
): Promise<ITargetAccount> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });
  const projectName = sanitizeProjectName(record.dbIdentifier);
  if (!settings.targetAwsAccountId) {
    throw missingTargetAccountError(migrationId, projectName);
  }
  const region = record.targetAWSRegion;
  const externalId = await loadOrCreateExternalId(migrationId, projectName);
  return {
    projectName,
    accountId: settings.targetAwsAccountId,
    region,
    credentials: assumeExecutorRole(
      settings.targetAwsAccountId,
      projectName,
      externalId,
    ),
  };
}
