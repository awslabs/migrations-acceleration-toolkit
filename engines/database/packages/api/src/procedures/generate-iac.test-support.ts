/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { z } from 'zod';
import type { IInventoryRecord } from '../schema/inventory.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import { buildIacGenerationContext } from './generate-iac.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

/** What Generate IaC renders the project for `record` from, with these execution settings. */
export function iacContext(
  record: IInventoryRecord,
  settings: Partial<z.input<typeof MigrationExecutionSettingsSchema>> = {},
  ruInfo?: Parameters<typeof buildIacGenerationContext>[5],
): ReturnType<typeof buildIacGenerationContext> {
  return buildIacGenerationContext(
    record,
    MIGRATION_ID,
    MigrationExecutionSettingsSchema.parse({
      migrationId: MIGRATION_ID,
      targetVpcCidr: '10.1.0.0/16',
      ...settings,
    }),
    'ext-id-1',
    '111122223333',
    ruInfo,
  );
}
