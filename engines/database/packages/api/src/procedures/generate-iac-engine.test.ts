/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Engine-awareness of IaC generation: buildIacGenerationContext must derive the
 * CDK engine, custom-engine string, port, and migration capabilities from the
 * record's sourceEngine, and refuse an unknown engine rather than silently
 * emitting an Oracle stack.
 */
import { describe, it, expect } from 'vitest';

import type { IInventoryRecord } from '../schema/inventory.js';
import { iacContext } from './generate-iac.test-support.js';

function record(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'FINDB',
    assessmentStatus: 'success',
    targetAWSRegion: 'us-east-1',
    ...overrides,
  } as unknown as IInventoryRecord;
}

describe('buildIacGenerationContext engine awareness', () => {
  it('builds a SQL Server RDS Custom context for a sqlserver record', () => {
    const ctx = iacContext(
      record({
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds-custom',
        recEdition: 'standard-edition',
        recTargetVersion: 15,
        recMigrationStrategy: 'native-backup-restore-dms',
        // A DMS strategy now requires an explicit schema list — the
        // replication task's selection rules are built from it.
        migrationSchemas: ['MATSCHEMA'],
      }),
    );

    expect(ctx.sourceEngine).toBe('sqlserver');
    expect(ctx.engineLabel).toBe('SQL Server');
    expect(ctx.dbPort).toBe(1433);
    expect(ctx.customEngine).toBe('custom-sqlserver-se');
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.sqlServerSe({ version: rds.SqlServerEngineVersion.VER_15 })',
    );
    expect(ctx.dmsEngineName).toBe('sqlserver');
    expect(ctx.needsDms).toBe(true);
    expect(ctx.needsGoldenGate).toBe(false);
    expect(ctx.needsStagingEc2).toBe(false);
  });

  it('uses the SQL Server Enterprise custom engine for an enterprise record', () => {
    const ctx = iacContext(
      record({ sourceEngine: 'sqlserver', recEdition: 'enterprise-edition' }),
    );
    expect(ctx.customEngine).toBe('custom-sqlserver-ee');
  });

  it('defaults an unset SQL Server version and strategy from the profile', () => {
    const ctx = iacContext(record({ sourceEngine: 'sqlserver' }));
    expect(ctx.targetVersion).toBe(15);
    expect(ctx.migrationStrategy).toBe('native-backup-restore');
  });

  it('builds an Oracle context for an oracle record', () => {
    const ctx = iacContext(
      record({
        sourceEngine: 'oracle',
        recEdition: 'enterprise-edition',
        recTargetVersion: 19,
        recMigrationStrategy: 'oracle-data-pump-and-golden-gate',
      }),
    );
    expect(ctx.dbPort).toBe(1521);
    expect(ctx.customEngine).toBe('custom-oracle-ee');
    expect(ctx.cdkEngine).toBe(
      'rds.DatabaseInstanceEngine.oracleEe({ version: rds.OracleEngineVersion.VER_19 })',
    );
    expect(ctx.needsGoldenGate).toBe(true);
  });

  it('throws for a missing source engine rather than assuming Oracle', () => {
    expect(() => iacContext(record())).toThrow(/unknown source engine/i);
  });

  it('throws for an unknown source engine', () => {
    expect(() =>
      iacContext(record({ sourceEngine: 'postgres' as unknown as 'oracle' })),
    ).toThrow(/unknown source engine/i);
  });
});
