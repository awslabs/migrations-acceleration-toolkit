/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildCalculatorEstimate,
  calculatorServiceSlug,
  hasRecommendation,
  REGION_DISPLAY_NAMES,
} from './estimate-builder';
import type { IInventoryRecord } from '../schema/inventory.js';

const NOW = '2026-07-29T00:00:00.000Z';

function sqlServerRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'PROD-CRM-01',
    clusterName: 'crm-cluster',
    sourceEngine: 'sqlserver',
    dbEngineVersion: '2019',
    dbEngineEdition: 'Enterprise',
    nodeCount: 1,
    targetAWSRegion: 'us-west-2',
    included: true,
    environment: 'prod',
    tags: ['pci', 'crm'],
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-li',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.r6i.large',
    recRequireMultiAZ: true,
    recStorageType: 'gp3',
    recStorageSizeGB: 500,
    recStorageIOPS: 3000,
    recPricingYearlyUSD: 12000,
    recStorageYearlyUSD: 600,
    // Assessment decided this License-Included instance is unbundled (SQL/Windows
    // licenses billed separately per vCPU-hour) — the calculator's Unbundled = TRUE.
    recUnbundledLicensing: true,
    ...overrides,
  } as unknown as IInventoryRecord;
}

function oracleRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'ORA-FIN-01',
    clusterName: 'fin-cluster',
    sourceEngine: 'oracle',
    dbEngineVersion: '19',
    dbEngineEdition: 'EE',
    nodeCount: 1,
    targetAWSRegion: 'us-east-1',
    included: true,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byol',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.r5.xlarge',
    recRequireMultiAZ: false,
    recStorageType: 'io1',
    recStorageSizeGB: 200,
    recPricingYearlyUSD: 24000,
    recStorageYearlyUSD: 1200,
    ...overrides,
  } as unknown as IInventoryRecord;
}

function firstService(est: ReturnType<typeof buildCalculatorEstimate>) {
  const key = Object.keys(est.services)[0];
  return { key, svc: est.services[key] as any };
}

describe('calculatorServiceSlug', () => {
  it('maps engines to config-route slugs', () => {
    expect(calculatorServiceSlug(sqlServerRecord())).toBe('RDSSQLServer');
    expect(calculatorServiceSlug(oracleRecord())).toBe('amazonRDSOracle');
  });
});

describe('hasRecommendation', () => {
  it('requires an instance type and a successful assessment', () => {
    expect(hasRecommendation(sqlServerRecord())).toBe(true);
    expect(
      hasRecommendation(sqlServerRecord({ recInstanceType: undefined })),
    ).toBe(false);
    expect(
      hasRecommendation(sqlServerRecord({ assessmentStatus: 'error' })),
    ).toBe(false);
  });
});

describe('buildCalculatorEstimate — SQL Server', () => {
  const est = buildCalculatorEstimate(sqlServerRecord(), NOW);
  const { key, svc } = firstService(est);

  it('uses the SQL Server service identity', () => {
    expect(key.startsWith('amazonRDSForSQLServer-')).toBe(true);
    expect(svc.serviceCode).toBe('amazonRDSForSQLServer');
    expect(svc.serviceName).toBe('Amazon RDS for SQL server');
    expect(svc.estimateFor).toBe('rdsForOracle');
    expect(svc.version).toBe('0.0.134');
  });

  it('maps region code and display name', () => {
    expect(svc.region).toBe('us-west-2');
    expect(svc.regionName).toBe('US West (Oregon)');
  });

  it('maps the instance line fields', () => {
    const row = svc.calculationComponents.columnFormIPM.value[0];
    expect(row['Instance Type'].value).toBe('db.r6i.large');
    expect(row['Number of Nodes'].value).toBe('1');
    expect(row['Deployment Option'].value).toBe('Multi-AZ');
    expect(row['TermType'].value).toBe('OnDemand');
    expect(row['License Model'].value).toBe('License included');
    expect(row['Database Edition'].value).toBe('Enterprise');
    expect(row['Unbundled Licensing'].value).toBe('TRUE');
    expect(row['undefined'].value).toEqual({
      unit: '100',
      selectedId: '%Utilized/Month',
    });
  });

  it('maps gp3 storage to the calculator stored value', () => {
    expect(svc.calculationComponents.storageType.value).toBe(
      'General Purpose-GP3',
    );
    expect(svc.calculationComponents.storageAmount).toEqual({
      value: '500',
      unit: 'gb|NA',
    });
  });

  it('includes gp3 IOPS + throughput inputs (else the recompute breaks)', () => {
    // SQL Server gp3 baseline is 3000 IOPS / 125 MiBps. recStorageIOPS=3000 is at
    // the baseline (stays 3000); recStorageThroughputMiBps unset → baseline 125.
    expect(svc.calculationComponents.gp3Iops).toEqual({ value: '3000' });
    expect(svc.calculationComponents.gp3Throughput).toEqual({
      value: '125',
      unit: 'mbps',
    });
  });

  it('includes the SQL-Server-only optimize + unbundled fields', () => {
    expect(svc.calculationComponents.optimize).toEqual({ value: '0' });
  });

  it('disables additive services so only RDS sizing/cost is estimated', () => {
    expect(svc.calculationComponents.createRDSProxy.value).toBe('0');
    expect(svc.calculationComponents.DatabaseInsightsSelected.value).toBe('0');
    expect(svc.calculationComponents.retentionPeriod.value).toBe('0');
  });

  it('seeds MAT monthly cost from recPricingYearlyUSD (storage already included)', () => {
    // recPricingYearlyUSD already includes storage/license/replica, so it is the
    // sole source: 12000 / 12 = 1000. recStorageYearlyUSD must NOT be added again.
    expect(svc.serviceCost.monthly).toBe(1000);
    expect(est.totalCost.monthly).toBe(1000);
    // Regression guard: the double-counted value would be (12000+600)/12 = 1050.
    expect(svc.serviceCost.monthly).not.toBe(1050);
  });

  it('sets the required metaData envelope incl. createdOn', () => {
    expect(est.metaData).toEqual({
      locale: 'en_US',
      currency: 'USD',
      createdOn: NOW,
      source: 'calculator-platform',
    });
  });
});

describe('buildCalculatorEstimate — Oracle', () => {
  const est = buildCalculatorEstimate(oracleRecord(), NOW);
  const { key, svc } = firstService(est);

  it('uses the Oracle service identity and version', () => {
    expect(key.startsWith('amazonRdsForOracle-')).toBe(true);
    expect(svc.serviceCode).toBe('amazonRdsForOracle');
    expect(svc.version).toBe('0.0.88');
  });

  it('uses the Oracle BYOL label and omits SQL-Server-only fields', () => {
    const row = svc.calculationComponents.columnFormIPM.value[0];
    expect(row['License Model'].value).toBe('Bring your own license');
    expect(row['Unbundled Licensing']).toBeUndefined();
    expect(svc.calculationComponents.optimize).toBeUndefined();
  });

  it('maps Single-AZ and io1 storage with provisioned IOPS', () => {
    const row = svc.calculationComponents.columnFormIPM.value[0];
    expect(row['Deployment Option'].value).toBe('Single-AZ');
    expect(svc.calculationComponents.storageType.value).toBe(
      'Provisioned IOPS',
    );
    // io1 requires the provisioningIOPS field.
    expect(svc.calculationComponents.provisioningIOPS).toBeDefined();
  });
});

describe('buildCalculatorEstimate — storage-type input fields', () => {
  it('maps provisioned gp3 IOPS/throughput within Oracle bounds', () => {
    const est = buildCalculatorEstimate(
      oracleRecord({
        recStorageType: 'gp3',
        recStorageIOPS: 20000,
        recStorageThroughputMiBps: 800,
      }),
      NOW,
    );
    const cc = firstService(est).svc.calculationComponents;
    expect(cc.gp3Iops).toEqual({ value: '20000' });
    expect(cc.gp3Throughput).toEqual({ value: '800', unit: 'mbps' });
  });

  it('clamps gp3 values to the Oracle maximum (16000/1000 differ for SQL Server)', () => {
    const est = buildCalculatorEstimate(
      oracleRecord({
        recStorageType: 'gp3',
        recStorageIOPS: 999999,
        recStorageThroughputMiBps: 999999,
      }),
      NOW,
    );
    const cc = firstService(est).svc.calculationComponents;
    expect(cc.gp3Iops).toEqual({ value: '64000' });
    expect(cc.gp3Throughput).toEqual({ value: '4000', unit: 'mbps' });
  });

  it('clamps gp3 to the SQL Server bounds (lower than Oracle)', () => {
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        recStorageType: 'gp3',
        recStorageIOPS: 999999,
        recStorageThroughputMiBps: 999999,
      }),
      NOW,
    );
    const cc = firstService(est).svc.calculationComponents;
    expect(cc.gp3Iops).toEqual({ value: '16000' });
    expect(cc.gp3Throughput).toEqual({ value: '1000', unit: 'mbps' });
  });

  it('maps io2 to provisionedIOPSIO2', () => {
    const est = buildCalculatorEstimate(
      oracleRecord({ recStorageType: 'io2', recStorageIOPS: 5000 }),
      NOW,
    );
    const cc = firstService(est).svc.calculationComponents;
    expect(cc.storageType.value).toBe('Provisioned IOPS-IO2');
    expect(cc.provisionedIOPSIO2).toEqual({ value: '5000' });
  });

  it('adds no extra storage inputs for gp2', () => {
    const est = buildCalculatorEstimate(
      oracleRecord({ recStorageType: 'gp2' }),
      NOW,
    );
    const cc = firstService(est).svc.calculationComponents;
    expect(cc.storageType.value).toBe('General Purpose');
    expect(cc.gp3Iops).toBeUndefined();
    expect(cc.gp3Throughput).toBeUndefined();
    expect(cc.provisioningIOPS).toBeUndefined();
    expect(cc.provisionedIOPSIO2).toBeUndefined();
  });
});

describe('buildCalculatorEstimate — SQL Server unbundled licensing flag', () => {
  it('sets Unbundled Licensing TRUE when the assessment marked it unbundled', () => {
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        recTargetPlatform: 'rds-li',
        recUnbundledLicensing: true,
      }),
      NOW,
    );
    const row =
      firstService(est).svc.calculationComponents.columnFormIPM.value[0];
    expect(row['License Model'].value).toBe('License included');
    expect(row['Unbundled Licensing'].value).toBe('TRUE');
  });

  it('sets Unbundled Licensing FALSE for a bundled License-Included instance', () => {
    const est = buildCalculatorEstimate(
      // Bundled: License Included but recUnbundledLicensing unset/false.
      sqlServerRecord({
        recTargetPlatform: 'rds-li',
        recUnbundledLicensing: undefined,
      }),
      NOW,
    );
    const row =
      firstService(est).svc.calculationComponents.columnFormIPM.value[0];
    expect(row['License Model'].value).toBe('License included');
    expect(row['Unbundled Licensing'].value).toBe('FALSE');
  });

  it('sets Unbundled Licensing FALSE for BYO media when not flagged unbundled', () => {
    // recTargetPlatform alone must NOT drive the flag — only recUnbundledLicensing.
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        recTargetPlatform: 'rds-byom',
        recUnbundledLicensing: undefined,
      }),
      NOW,
    );
    const row =
      firstService(est).svc.calculationComponents.columnFormIPM.value[0];
    expect(row['License Model'].value).toBe('Bring your own media');
    expect(row['Unbundled Licensing'].value).toBe('FALSE');
  });

  it('never reports a bring-your-own-license path for SQL Server', () => {
    // SQL Server has no BYOL on RDS; its bring-your-own model is BYOM. Whatever
    // non-LI license model a record carries (including a `byol` value that only
    // makes sense for Oracle), the calculator's SQL Server rows must say
    // "Bring your own media" so the estimate is priced against a real SKU.
    for (const recLicenseModel of ['byom', 'byol']) {
      const est = buildCalculatorEstimate(
        sqlServerRecord({ recTargetPlatform: 'rds', recLicenseModel }),
        NOW,
      );
      const row =
        firstService(est).svc.calculationComponents.columnFormIPM.value[0];
      expect(row['License Model'].value).toBe('Bring your own media');
    }
  });

  it('reads the license model from recLicenseModel, not the platform', () => {
    const byom = buildCalculatorEstimate(
      sqlServerRecord({ recTargetPlatform: 'rds', recLicenseModel: 'byom' }),
      NOW,
    );
    const li = buildCalculatorEstimate(
      sqlServerRecord({ recTargetPlatform: 'rds', recLicenseModel: 'li' }),
      NOW,
    );
    expect(
      firstService(byom).svc.calculationComponents.columnFormIPM.value[0][
        'License Model'
      ].value,
    ).toBe('Bring your own media');
    expect(
      firstService(li).svc.calculationComponents.columnFormIPM.value[0][
        'License Model'
      ].value,
    ).toBe('License included');
  });

  it.each(['', 'LI', 'li ', 'License Included', 'nonsense'])(
    'ignores the invalid recLicenseModel %o and uses the platform',
    (recLicenseModel) => {
      // Free text in the record: an empty string from a cleared edit, or a
      // near-miss, must not win over the platform's own license model — `??`
      // let both through and priced a legacy License Included record as BYOM.
      const est = buildCalculatorEstimate(
        sqlServerRecord({ recTargetPlatform: 'rds-li', recLicenseModel }),
        NOW,
      );
      const row =
        firstService(est).svc.calculationComponents.columnFormIPM.value[0];
      expect(row['License Model'].value).toBe('License included');
    },
  );

  it.each(['rds-custom', 'ec2'])(
    'never reports License Included for Oracle on the %s platform',
    (recTargetPlatform) => {
      // Oracle's rule: RDS Custom for Oracle is BYOL-only and EC2 is
      // self-managed, so License Included there prices against a SKU Oracle
      // does not publish.
      const est = buildCalculatorEstimate(
        oracleRecord({ recTargetPlatform, recLicenseModel: 'li' }),
        NOW,
      );
      expect(
        firstService(est).svc.calculationComponents.columnFormIPM.value[0][
          'License Model'
        ].value,
      ).toBe('Bring your own license');
    },
  );

  it('keeps License Included for SQL Server on RDS Custom', () => {
    // This is the ordinary no-Software-Assurance recommendation
    // (`capacityAssessmentForRdsCustom` returns `rds-custom` + `li`), and RDS
    // Custom for SQL Server genuinely offers License Included — AWS-provided
    // media. Applying Oracle's "no LI off regular RDS" rule to SQL Server
    // priced it as bring-your-own and dropped the SQL Server licence from the
    // estimate, understating what the customer will actually pay.
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        recTargetPlatform: 'rds-custom',
        recLicenseModel: 'li',
      }),
      NOW,
    );
    expect(
      firstService(est).svc.calculationComponents.columnFormIPM.value[0][
        'License Model'
      ].value,
    ).toBe('License included');
  });

  it('reports customer-provided media for SQL Server on EC2', () => {
    // EC2 is self-managed whatever the record says.
    const est = buildCalculatorEstimate(
      sqlServerRecord({ recTargetPlatform: 'ec2', recLicenseModel: 'li' }),
      NOW,
    );
    expect(
      firstService(est).svc.calculationComponents.columnFormIPM.value[0][
        'License Model'
      ].value,
    ).toBe('Bring your own media');
  });

  it('unbundledOverride wins over the raw flag (calculator support gating)', () => {
    // Assessment marked it unbundled, but the caller resolved that the calculator
    // does NOT support TRUE for this instance type → override forces FALSE.
    const forcedFalse = buildCalculatorEstimate(
      sqlServerRecord({
        recTargetPlatform: 'rds-li',
        recUnbundledLicensing: true,
      }),
      NOW,
      undefined,
      { unbundledOverride: false },
    );
    const row1 =
      firstService(forcedFalse).svc.calculationComponents.columnFormIPM
        .value[0];
    expect(row1['Unbundled Licensing'].value).toBe('FALSE');

    // And the reverse: override TRUE even if the raw flag was unset.
    const forcedTrue = buildCalculatorEstimate(
      sqlServerRecord({
        recTargetPlatform: 'rds-li',
        recUnbundledLicensing: undefined,
      }),
      NOW,
      undefined,
      { unbundledOverride: true },
    );
    const row2 =
      firstService(forcedTrue).svc.calculationComponents.columnFormIPM.value[0];
    expect(row2['Unbundled Licensing'].value).toBe('TRUE');
  });
});

describe('buildCalculatorEstimate — read replicas', () => {
  it('adds an extra Single-AZ instance line for read replicas', () => {
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        recReadReplicaCount: 2,
        recReadReplicaInstanceType: 'db.r6i.xlarge',
      }),
      NOW,
    );
    const { svc } = firstService(est);
    const rows = svc.calculationComponents.columnFormIPM.value;
    expect(rows).toHaveLength(2);
    expect(rows[1]['Instance Type'].value).toBe('db.r6i.xlarge');
    expect(rows[1]['Number of Nodes'].value).toBe('2');
    expect(rows[1]['Deployment Option'].value).toBe('Single-AZ');
  });
});

describe('buildCalculatorEstimate — privacy', () => {
  it('does not leak any customer-specific data into the estimate', () => {
    const est = buildCalculatorEstimate(
      sqlServerRecord({
        dbIdentifier: 'SECRET-DB-NAME',
        clusterName: 'secret-cluster',
        environment: 'prod',
        tags: ['pii', 'confidential'],
      }),
      NOW,
    );
    const serialized = JSON.stringify(est);
    expect(serialized).not.toContain('SECRET-DB-NAME');
    expect(serialized).not.toContain('secret-cluster');
    expect(serialized).not.toContain('confidential');
    expect(serialized).not.toContain('pii');
    // Generic estimate name, no descriptions.
    expect(est.name).toBe('MAT recommended migration');
    const { svc } = firstService(est);
    expect(svc.description).toBeNull();
  });
});

describe('region fallback', () => {
  it('falls back to the raw code for unknown regions and default when unset', () => {
    const est = buildCalculatorEstimate(
      oracleRecord({ targetAWSRegion: 'xx-nowhere-1' }),
      NOW,
    );
    const { svc } = firstService(est);
    expect(svc.region).toBe('xx-nowhere-1');
    expect(svc.regionName).toBe('xx-nowhere-1');

    const est2 = buildCalculatorEstimate(
      oracleRecord({ targetAWSRegion: '' as any }),
      NOW,
    );
    expect((firstService(est2).svc as any).region).toBe('us-east-1');
  });

  it('has display names for all common regions', () => {
    expect(REGION_DISPLAY_NAMES['us-east-1']).toBe('US East (N. Virginia)');
    expect(REGION_DISPLAY_NAMES['eu-west-1']).toBe('EU (Ireland)');
  });
});
