/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import { loadServerBackupPlan } from './native-backup-plan.js';
import { BACKUP_PLAN } from './native-backup-plan.test-support.js';
import { planFindings } from './source-checks.js';
import { RESTORABLE_DATABASE_NAME_RULE } from './tsql-literals.js';
import {
  MIGRATION_ID,
  sqlServer,
  useFakeSqlServers,
} from './sqlserver-fakes.test-support.js';

useFakeSqlServers();

describe('loadServerBackupPlan', () => {
  it.each([
    [' Express ', false],
    ['Enterprise', true],
  ])(
    'compresses the backups of the %j edition: %s',
    async (sqlServerEditionShort, compression) => {
      const { record } = await sqlServer('sql1');

      const plan = await loadServerBackupPlan(MIGRATION_ID, {
        ...record,
        sqlServerEditionShort,
      } as IInventoryRecord);

      expect(plan.compression).toBe(compression);
    },
  );
});

describe('planFindings', () => {
  it('tells a server listing only names MAT cannot restore why, rather than to list its databases again', () => {
    const [finding] = planFindings({
      ...BACKUP_PLAN,
      databaseNames: [],
      manualDatabaseNames: ['Sales$'],
    });

    expect(finding.message).toContain(RESTORABLE_DATABASE_NAME_RULE);
  });
});
