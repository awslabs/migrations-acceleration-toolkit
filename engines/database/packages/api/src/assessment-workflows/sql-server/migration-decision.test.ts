/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the SQL Server migration-strategy decision, focused on the
 * platform routing: RDS Custom uses the self-managed strategies (native log
 * shipping / DB mirroring / distributed availability group) and regular RDS the
 * managed-service ones (native backup & restore, replication, DMS) — under
 * BOTH license models of each platform.
 */
import { describe, expect, it } from 'vitest';

import { migrationDecision } from './migration-decision.js';

const base = {
  targetEdition: 'standard-edition' as const,
  allTablesHavePk: true,
  usesSparseColumns: false,
  usesComputedColumns: false,
  usesTemporalTables: false,
  usesColumnLevelEncryption: false,
  usesClusteredColumnStoreIndex: false,
  usesMemoryOptimizedTables: false,
  usesDelayedDurability: false,
};

describe('migrationDecision — platform routing', () => {
  it('uses native backup & restore on regular RDS', () => {
    expect(
      migrationDecision(
        {
          ...base,
          targetPlatform: 'rds',
          minimalCutoverDowntimeRequired: false,
        },
        [],
      ),
    ).toBe('native-backup-restore');
  });

  it('uses native log shipping on RDS Custom', () => {
    expect(
      migrationDecision(
        {
          ...base,
          targetPlatform: 'rds-custom',
          minimalCutoverDowntimeRequired: false,
        },
        [],
      ),
    ).toBe('native-log-shipping');
  });

  it('uses DB mirroring for a Standard RDS Custom target needing minimal downtime', () => {
    expect(
      migrationDecision(
        {
          ...base,
          targetPlatform: 'rds-custom',
          minimalCutoverDowntimeRequired: true,
        },
        [],
      ),
    ).toBe('db-mirroring');
  });

  it('uses a distributed availability group for an Enterprise RDS Custom target', () => {
    expect(
      migrationDecision(
        {
          ...base,
          targetEdition: 'enterprise-edition',
          targetPlatform: 'rds-custom',
          minimalCutoverDowntimeRequired: true,
        },
        [],
      ),
    ).toBe('distributed-availability-group');
  });

  it('routes regular RDS to native replication when minimal downtime is required', () => {
    expect(
      migrationDecision(
        {
          ...base,
          targetPlatform: 'rds',
          minimalCutoverDowntimeRequired: true,
        },
        [],
      ),
    ).toBe('native-backup-restore-replication');
  });
});
