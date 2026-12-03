/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  buildDbcBatches,
  buildDbcRequest,
  DBC_MAX_SERVERS_PER_REQUEST,
  DBC_PLACEHOLDER_OPPORTUNITY_ID,
  dbcSourceEdition,
  dbcTargetEdition,
  dbcTargetLicenseModel,
  isDbcEligible,
  toDbcServer,
  uniqueServerNames,
} from './request-builder.js';

function oracle(overrides: Partial<IInventoryRecord> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'ORA-PROD-01',
    clusterName: 'ora-prod',
    sourceEngine: 'oracle',
    dbEngineVersion: '19c',
    dbEngineEdition: 'Enterprise Edition',
    clusterVcpuCount: 64,
    storageAllocatedGb: 5000,
    storageUsedGb: 3200,
    targetAWSRegion: 'us-west-2',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byol',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.r7g.4xlarge',
    recRequireMultiAZ: true,
    ...overrides,
  } as unknown as IInventoryRecord;
}

function sqlServer(overrides: Record<string, unknown> = {}): IInventoryRecord {
  return {
    dbIdentifier: 'SQL-DEV-01',
    serverName: 'sql-dev',
    sourceEngine: 'sqlserver',
    sqlServerCurrentEdition: 'Standard Edition (64-bit)',
    sqlServerCurrentVersion: '2019',
    logicalCpuCount: 16,
    totalStorageGb: 1000,
    targetAWSRegion: 'us-east-1',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-li',
    recEdition: 'standard-edition',
    recInstanceType: 'db.m6i.xlarge',
    recRequireMultiAZ: false,
    ...overrides,
  } as unknown as IInventoryRecord;
}

describe('dbcSourceEdition', () => {
  it('maps Oracle EE spellings to Enterprise and everything else to SE2', () => {
    expect(dbcSourceEdition(oracle({ dbEngineEdition: 'EE' }))).toBe(
      'Enterprise',
    );
    expect(
      dbcSourceEdition(oracle({ dbEngineEdition: 'Enterprise Edition' })),
    ).toBe('Enterprise');
    expect(dbcSourceEdition(oracle({ dbEngineEdition: 'SE2' }))).toBe(
      'Standard Edition 2',
    );
    expect(
      dbcSourceEdition(oracle({ dbEngineEdition: 'Standard Edition 2' })),
    ).toBe('Standard Edition 2');
  });

  it('reads the SQL Server edition field and uses the SQL Server spelling', () => {
    expect(
      dbcSourceEdition(
        sqlServer({
          sqlServerCurrentEdition: 'Enterprise Edition: Core-based',
        }),
      ),
    ).toBe('Enterprise');
    expect(dbcSourceEdition(sqlServer())).toBe('Standard');
  });
});

describe('dbcTargetEdition', () => {
  it('maps the recEdition slug per engine', () => {
    expect(dbcTargetEdition(oracle())).toBe('Enterprise');
    expect(dbcTargetEdition(oracle({ recEdition: 'standard-edition' }))).toBe(
      'Standard Edition 2',
    );
    expect(dbcTargetEdition(sqlServer())).toBe('Standard');
    expect(
      dbcTargetEdition(sqlServer({ recEdition: 'enterprise-edition' })),
    ).toBe('Enterprise');
  });
});

describe('dbcTargetLicenseModel', () => {
  it('maps the recommended license model to the DBC label', () => {
    expect(dbcTargetLicenseModel(oracle({ recLicenseModel: 'li' }))).toBe('LI');
    expect(dbcTargetLicenseModel(oracle({ recLicenseModel: 'byol' }))).toBe(
      'BYOL',
    );
    expect(dbcTargetLicenseModel(sqlServer({ recLicenseModel: 'byom' }))).toBe(
      'BYOM',
    );
    // SQL Server has no BYOL, so a byol recommendation still reports BYOM.
    expect(dbcTargetLicenseModel(sqlServer({ recLicenseModel: 'byol' }))).toBe(
      'BYOM',
    );
  });

  it('reports BYOM only for SQL Server, never for Oracle', () => {
    // BYOM is the SQL Server-only value in DbcLicenseModel; Oracle's
    // bring-your-own option is BYOL, so an Oracle record carrying byom (an
    // explicit edit, or a legacy rds-byom value) must not send Oracle+BYOM.
    expect(dbcTargetLicenseModel(oracle({ recLicenseModel: 'byom' }))).toBe(
      'BYOL',
    );
    expect(dbcTargetLicenseModel(sqlServer({ recLicenseModel: 'byom' }))).toBe(
      'BYOM',
    );
  });

  it('reports bring-your-own for RDS Custom and EC2, whatever the license model', () => {
    // DBC has no RDS Custom or EC2 target, so LI cannot be reported against
    // one — the platform is checked before the license model.
    expect(
      dbcTargetLicenseModel(
        oracle({ recTargetPlatform: 'rds-custom', recLicenseModel: 'li' }),
      ),
    ).toBe('BYOL');
    expect(
      dbcTargetLicenseModel(
        sqlServer({ recTargetPlatform: 'rds-custom', recLicenseModel: 'li' }),
      ),
    ).toBe('BYOM');
    expect(
      dbcTargetLicenseModel(
        oracle({ recTargetPlatform: 'ec2', recLicenseModel: 'byol' }),
      ),
    ).toBe('BYOL');
  });

  it('falls back to the legacy combined recTargetPlatform', () => {
    expect(dbcTargetLicenseModel(oracle({ recTargetPlatform: 'rds-li' }))).toBe(
      'LI',
    );
    expect(
      dbcTargetLicenseModel(oracle({ recTargetPlatform: 'rds-byol' })),
    ).toBe('BYOL');
    // Legacy `rds-byom` meant RDS Custom BYOM.
    expect(
      dbcTargetLicenseModel(sqlServer({ recTargetPlatform: 'rds-byom' })),
    ).toBe('BYOM');
    // Legacy `rds-custom` meant RDS Custom License Included, but DBC has no
    // RDS Custom target to report LI against.
    expect(
      dbcTargetLicenseModel(sqlServer({ recTargetPlatform: 'rds-custom' })),
    ).toBe('BYOM');
  });

  it('does not report LI for a record with no or an unknown platform', () => {
    // `normalizeTargetPlatform` returns undefined for both, so the platform is
    // unknown — ruling out rds-custom/ec2 instead of requiring `rds` let a
    // `recLicenseModel: 'li'` on such a record report a DBC target that was
    // never recommended.
    expect(
      dbcTargetLicenseModel(
        oracle({ recTargetPlatform: undefined, recLicenseModel: 'li' }),
      ),
    ).toBe('BYOL');
    expect(
      dbcTargetLicenseModel(
        sqlServer({ recTargetPlatform: 'aurora', recLicenseModel: 'li' }),
      ),
    ).toBe('BYOM');
  });

  it('defaults to the engine bring-your-own variant with no recommendation', () => {
    expect(
      dbcTargetLicenseModel(oracle({ recTargetPlatform: undefined })),
    ).toBe('BYOL');
    expect(
      dbcTargetLicenseModel(sqlServer({ recTargetPlatform: undefined })),
    ).toBe('BYOM');
  });
});

describe('toDbcServer', () => {
  it('builds an Oracle server from cluster sizing and the recommendation', () => {
    expect(toDbcServer(oracle(), 'ORA-PROD-01')).toEqual({
      serverName: 'ORA-PROD-01',
      sourceDbEngine: 'Oracle',
      sourceDbEdition: 'Enterprise',
      sourceLocation: 'On-Premises',
      targetDbEngine: 'Oracle',
      targetDbEdition: 'Enterprise',
      targetLicenseModel: 'BYOL',
      storage: 5000,
      vcpu: 64,
      cpuUtilization: 100,
      targetInstanceType: '',
      deploymentOption: 'Multi-AZ',
    });
  });

  it('builds a SQL Server server from logical CPUs and total storage', () => {
    expect(toDbcServer(sqlServer(), 'SQL-DEV-01 (2)')).toEqual({
      serverName: 'SQL-DEV-01 (2)',
      sourceDbEngine: 'SQL Server',
      sourceDbEdition: 'Standard',
      sourceLocation: 'On-Premises',
      targetDbEngine: 'SQL Server',
      targetDbEdition: 'Standard',
      targetLicenseModel: 'LI',
      storage: 1000,
      vcpu: 16,
      cpuUtilization: 100,
      targetInstanceType: '',
      deploymentOption: 'Single-AZ',
    });
  });

  it('rounds fractional storage and never sends zero sizing', () => {
    const server = toDbcServer(
      oracle({
        storageAllocatedGb: 0.4,
        clusterVcpuCount: 0,
        recInstanceVcpu: 2,
      }),
      'X',
    );
    expect(server.storage).toBe(1);
    expect(server.vcpu).toBe(2);
  });
});

describe('uniqueServerNames', () => {
  it('suffixes repeated dbIdentifiers so the response can be matched back', () => {
    const names = uniqueServerNames([
      oracle({ dbIdentifier: 'ORCL' }),
      oracle({ dbIdentifier: 'HR' }),
      oracle({ dbIdentifier: 'ORCL' }),
      oracle({ dbIdentifier: 'ORCL' }),
    ]);
    expect(names).toEqual(['ORCL', 'HR', 'ORCL (2)', 'ORCL (3)']);
  });
});

describe('isDbcEligible', () => {
  it('requires an included, successfully assessed record with sizing', () => {
    expect(isDbcEligible(oracle())).toBe(true);
    expect(isDbcEligible(oracle({ included: false }))).toBe(false);
    expect(isDbcEligible(oracle({ assessmentStatus: 'failure' }))).toBe(false);
    expect(isDbcEligible(oracle({ assessmentStatus: undefined }))).toBe(false);
    expect(
      isDbcEligible(
        oracle({
          clusterVcpuCount: 0,
          recInstanceVcpu: undefined,
        }),
      ),
    ).toBe(false);
  });
});

describe('buildDbcBatches', () => {
  it('groups by region, skips ineligible records and caps batch size', () => {
    const records = [
      oracle({ dbIdentifier: 'A', targetAWSRegion: 'us-west-2' }),
      sqlServer({ dbIdentifier: 'B', targetAWSRegion: 'us-east-1' }),
      oracle({
        dbIdentifier: 'C',
        targetAWSRegion: 'us-west-2',
        included: false,
      }),
      ...Array.from({ length: DBC_MAX_SERVERS_PER_REQUEST + 1 }, (_, i) =>
        oracle({ dbIdentifier: `W${i}`, targetAWSRegion: 'us-west-2' }),
      ),
    ];
    const batches = buildDbcBatches(records);

    expect(batches.map((b) => b.region)).toEqual([
      'us-west-2',
      'us-west-2',
      'us-east-1',
    ]);
    expect(batches[0]!.servers).toHaveLength(DBC_MAX_SERVERS_PER_REQUEST);
    expect(batches[0]!.recordIndices[0]).toBe(0);
    expect(batches[0]!.servers[0]!.serverName).toBe('A');
    // A plus the first 19 W records fill batch 0; the last two W records
    // (indices 22 and 23) spill into batch 1
    expect(batches[1]!.recordIndices).toEqual([22, 23]);
    expect(batches[1]!.servers.map((s) => s.serverName)).toEqual([
      'W19',
      'W20',
    ]);
    expect(batches[2]!.recordIndices).toEqual([1]);
    // excluded record C (index 2) never appears
    expect(batches.flatMap((b) => b.recordIndices)).not.toContain(2);
  });

  it('makes server names unique within a batch', () => {
    const [batch] = buildDbcBatches([
      oracle({ dbIdentifier: 'ORCL' }),
      oracle({ dbIdentifier: 'ORCL' }),
    ]);
    expect(batch!.servers.map((s) => s.serverName)).toEqual([
      'ORCL',
      'ORCL (2)',
    ]);
  });

  it('defaults a missing region to us-east-1', () => {
    const batches = buildDbcBatches([oracle({ targetAWSRegion: undefined })]);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.region).toBe('us-east-1');
  });

  it('returns no batches when nothing is eligible', () => {
    expect(buildDbcBatches([oracle({ included: false })])).toEqual([]);
  });
});

describe('buildDbcRequest', () => {
  it('fills auth, placeholders and the fixed 1-year horizon', () => {
    const [batch] = buildDbcBatches([oracle()]);
    const req = buildDbcRequest(
      { userId: 'alice', user_key: 'k' },
      'mig-123',
      batch!,
    );
    expect(req).toEqual({
      dbc_model: 'cmdb',
      userId: 'alice',
      user_key: 'k',
      customer_name: 'mat-mig-123',
      opportunity_id: DBC_PLACEHOLDER_OPPORTUNITY_ID,
      aws_region: 'us-west-2',
      tcoHorizon: 1,
      include_license_support_cost: true,
      servers: batch!.servers,
    });
    expect(req.servers).toHaveLength(1);
  });
});
