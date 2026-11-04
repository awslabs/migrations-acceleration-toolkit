/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { buildReportFacts } from './report-facts.js';
import type { IInventoryData } from '../schema/discovery.js';
import type { IInventoryRecord } from '../schema/inventory.js';

/** Build a record with sensible defaults; override only what a test cares about. */
function rec(overrides: Partial<IInventoryRecord>): IInventoryRecord {
  return {
    dbIdentifier: 'DB',
    clusterName: 'cluster',
    sourceEngine: 'oracle',
    dbEngineVersion: '19c',
    included: true,
    storageUsedGb: 100,
    clusterVcpuCount: 16,
    clusterTotalMemoryGb: 128,
    ...overrides,
  } as IInventoryRecord;
}

function data(records: IInventoryRecord[]): IInventoryData {
  return { migrationId: 'm', revisionId: 'r', records } as IInventoryData;
}

/** A fully-assessed RDS record with cost + storage + optional read replica. */
function assessedRec(o: Partial<IInventoryRecord>): IInventoryRecord {
  return rec({
    assessmentStatus: 'success',
    recTargetPlatform: 'rds',
    recLicenseModel: 'byol',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.m5.large',
    recInstanceVcpu: 2,
    recInstanceMemoryGib: 8,
    recStorageType: 'gp3',
    recStorageSizeGB: 200,
    recStorageYearlyUSD: 331,
    recReadReplicaYearlyUSD: 0,
    recMigrationStrategy: 'oracle-data-pump',
    recPricingRi1yrFullUpfrontYearlyUSD: 1500,
    ...o,
  });
}

describe('buildReportFacts', () => {
  it('counts readiness, surfaces specialists, and excludes them from cost rollups', () => {
    const f = buildReportFacts(
      data([
        assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 2390 }),
        assessedRec({
          dbIdentifier: 'B',
          recTargetPlatform: 'rds-li',
          recPricingYearlyUSD: 2390,
        }),
        rec({
          dbIdentifier: 'C',
          clusterName: 'legacy',
          assessmentStatus: 'failure',
          assessmentStatusReason: 'Contact AWS Specialist for EC2',
          osLevelAccessRequired: true,
        }),
      ]),
    );

    expect((f.executiveSummary as any).totalDatabases).toBe(3);
    expect((f.executiveSummary as any).assessedDatabases).toBe(2);

    const readiness = f.readiness as any[];
    expect(readiness).toEqual([
      { category: 'Ready for RDS', count: 2, percentage: expect.any(Number) },
      {
        category: 'Needs specialist / EC2',
        count: 1,
        percentage: expect.any(Number),
      },
    ]);

    const specialists = f.specialistDatabases as any[];
    expect(specialists).toHaveLength(1);
    expect(specialists[0]).toMatchObject({
      server: 'legacy',
      database: 'C',
      reason: 'Contact AWS Specialist for EC2',
    });
    // Failed DB contributes no cost.
    expect((f.financial as any).onDemandAnnualCostUSD).toBe(4780);
  });

  it('sums cost figures exactly and keeps the cost breakdown reconciled', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'A',
          recPricingYearlyUSD: 6838,
          recStorageYearlyUSD: 331,
          recReadReplicaYearlyUSD: 4448,
          recReadReplicaCount: 1,
          recReadReplicaInstanceType: 'db.m5.xlarge',
        }),
        assessedRec({
          dbIdentifier: 'B',
          recPricingYearlyUSD: 2390,
          recStorageYearlyUSD: 331,
        }),
      ]),
    );

    const ta = f.targetArchitecture as any;
    const fin = f.financial as any;
    // On-demand total identical wherever repeated.
    expect(fin.onDemandAnnualCostUSD).toBe(9228);
    expect(ta.instanceDistributionTotalUSD).toBe(9228);
    // Instance distribution rows sum to the total.
    const distSum = ta.instanceDistribution.reduce(
      (s: number, r: any) => s + r.annualCostUSD,
      0,
    );
    expect(distSum).toBe(9228);
    // Cost breakdown reconciles: compute + storage + read-replica == on-demand.
    const breakdownSum = fin.costBreakdown.reduce(
      (s: number, r: any) => s + r.annualCostUSD,
      0,
    );
    expect(breakdownSum).toBe(9228);
    const compute = fin.costBreakdown.find(
      (r: any) => r.category === 'Compute',
    );
    const storage = fin.costBreakdown.find(
      (r: any) => r.category === 'Storage',
    );
    const rr = fin.costBreakdown.find(
      (r: any) => r.category === 'Read replicas',
    );
    expect(storage.annualCostUSD).toBe(662);
    expect(rr.annualCostUSD).toBe(4448);
    expect(compute.annualCostUSD).toBe(9228 - 662 - 4448);
  });

  it('counts read replicas by recReadReplicaCount and groups by instance type', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'A',
          recPricingYearlyUSD: 1,
          recReadReplicaCount: 1,
          recReadReplicaInstanceType: 'db.m5.xlarge',
        }),
        assessedRec({
          dbIdentifier: 'B',
          recPricingYearlyUSD: 1,
          recReadReplicaCount: 1,
          recReadReplicaInstanceType: 'db.m5.xlarge',
        }),
        assessedRec({
          dbIdentifier: 'C',
          recPricingYearlyUSD: 1,
          recReadReplicaCount: 1,
          recReadReplicaInstanceType: 'db.r5.xlarge',
        }),
        assessedRec({
          dbIdentifier: 'D',
          recPricingYearlyUSD: 1,
          recReadReplicaCount: 0,
        }),
      ]),
    );
    const ha = (f.targetArchitecture as any).highAvailability;
    expect(ha.readReplicas.databaseCount).toBe(3);
    expect(ha.readReplicas.byInstanceType).toEqual([
      { instanceType: 'db.m5.xlarge', count: 2 },
      { instanceType: 'db.r5.xlarge', count: 1 },
    ]);
  });

  it('includes a commitment priced for some records, blending the rest at on-demand', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'A',
          recPricingYearlyUSD: 1000,
          recPricingRi1yrFullUpfrontYearlyUSD: 800,
          recPricingSavingsPlan1yrYearlyUSD: 900,
        }),
        assessedRec({
          dbIdentifier: 'B',
          recPricingYearlyUSD: 1000,
          recPricingRi1yrFullUpfrontYearlyUSD: 800,
          // No savings-plan price -> B is blended at its on-demand price (1000).
        }),
      ]),
    );
    const commitments = (f.financial as any).commitments as any[];
    const labels = commitments.map((c) => c.commitment);
    expect(labels).toContain('On-Demand');
    expect(labels).toContain('RI 1yr Full Upfront');
    // SP is now included (A is priced); B falls back to its on-demand price.
    expect(labels).toContain('Savings Plan 1yr');
    // RI 3yr options were priced for no record -> still skipped entirely.
    expect(labels).not.toContain('RI 3yr Full Upfront');
    expect(labels).not.toContain('RI 3yr Partial Upfront');

    const ri = commitments.find((c) => c.commitment === 'RI 1yr Full Upfront');
    expect(ri.annualCostUSD).toBe(1600);
    expect(ri.annualSavingsUSD).toBe(2000 - 1600);

    const sp = commitments.find((c) => c.commitment === 'Savings Plan 1yr');
    // 900 (A, priced) + 1000 (B, on-demand fallback) = 1900.
    expect(sp.annualCostUSD).toBe(1900);
    expect(sp.annualSavingsUSD).toBe(2000 - 1900);
  });

  it('omits a commitment option priced for no assessed record', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'A',
          recPricingYearlyUSD: 1000,
          recPricingRi1yrFullUpfrontYearlyUSD: undefined,
        }),
        assessedRec({
          dbIdentifier: 'B',
          recPricingYearlyUSD: 1000,
          recPricingRi1yrFullUpfrontYearlyUSD: undefined,
        }),
      ]),
    );
    const labels = ((f.financial as any).commitments as any[]).map(
      (c) => c.commitment,
    );
    // No commitment prices anywhere -> only On-Demand remains.
    expect(labels).toEqual(['On-Demand']);
  });

  it('buckets by size over the whole portfolio and detects over-provisioning', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'small',
          storageUsedGb: 10,
          clusterVcpuCount: 16,
          recInstanceVcpu: 2,
          recPricingYearlyUSD: 1,
        }),
        assessedRec({
          dbIdentifier: 'medium',
          storageUsedGb: 200,
          clusterVcpuCount: 16,
          recInstanceVcpu: 2,
          recPricingYearlyUSD: 1,
        }),
        assessedRec({
          dbIdentifier: 'large',
          storageUsedGb: 800,
          clusterVcpuCount: 2,
          recInstanceVcpu: 2,
          recPricingYearlyUSD: 1,
        }),
      ]),
    );
    const bySize = (f.discovery as any).bySize as any[];
    expect(bySize.map((b) => [b.sizeCategory, b.count])).toEqual([
      ['Small (< 50 GB)', 1],
      ['Medium (50-500 GB)', 1],
      ['Large (500 GB - 2 TB)', 1],
    ]);
    // 'small' and 'medium' recommend fewer vCPUs than source (16 -> 2); 'large' does not (2 -> 2).
    expect((f.financial as any).rightSizing.overProvisionedDatabases).toBe(2);
  });
});

describe('buildReportFacts › licensing rollup', () => {
  function facts(records: Partial<IInventoryRecord>[]) {
    return buildReportFacts({
      migrationId: 'm',
      revisionId: 'r',
      records: records.map((r, i) =>
        assessedRec({ dbIdentifier: `DB${i}`, ...r }),
      ),
    } as IInventoryData).financial.licensing;
  }

  it('counts each license model from recLicenseModel', () => {
    // The count used to key off `recTargetPlatform === 'rds-byol'`, a value the
    // platform/license split removed — so every BYOL *and* BYOM record was
    // reported as License Included, in the table and in the LLM prompt alike.
    expect(
      facts([
        {
          sourceEngine: 'oracle',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byol',
        },
        {
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'byom',
        },
        {
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds',
          recLicenseModel: 'li',
        },
      ]),
    ).toEqual({
      byolDatabases: 1,
      byomDatabases: 1,
      licenseIncludedDatabases: 1,
    });
  });

  it('counts BYOM apart from BYOL', () => {
    // SQL Server has no BYOL on RDS, so folding BYOM into it would report a
    // model AWS does not sell for that engine.
    const only = facts([
      {
        sourceEngine: 'sqlserver',
        recTargetPlatform: 'rds',
        recLicenseModel: 'byom',
      },
    ]);
    expect(only.byomDatabases).toBe(1);
    expect(only.byolDatabases).toBe(0);
    expect(only.licenseIncludedDatabases).toBe(0);
  });

  it('reads the license model from a legacy combined platform value', () => {
    expect(
      facts([
        { recTargetPlatform: 'rds-byol', recLicenseModel: undefined },
        { recTargetPlatform: 'rds-li', recLicenseModel: undefined },
        // Legacy `rds-byom` only ever meant RDS Custom BYOM.
        { recTargetPlatform: 'rds-byom', recLicenseModel: undefined },
      ]),
    ).toEqual({
      byolDatabases: 1,
      byomDatabases: 1,
      licenseIncludedDatabases: 1,
    });
  });

  it('ignores an invalid recLicenseModel in favour of the platform', () => {
    expect(
      facts([
        { recTargetPlatform: 'rds-byol', recLicenseModel: 'BYOL' },
        { recTargetPlatform: 'rds-li', recLicenseModel: '' },
      ]),
    ).toEqual({
      byolDatabases: 1,
      byomDatabases: 0,
      licenseIncludedDatabases: 1,
    });
  });

  it('every record lands in exactly one bucket', () => {
    const l = facts([
      { recTargetPlatform: 'rds', recLicenseModel: 'byol' },
      { recTargetPlatform: 'rds', recLicenseModel: 'byom' },
      { recTargetPlatform: 'rds', recLicenseModel: 'li' },
      // Unrecognised platform, no license model: falls to License Included.
      { recTargetPlatform: 'aurora', recLicenseModel: undefined },
    ]);
    expect(l.byolDatabases + l.byomDatabases + l.licenseIncludedDatabases).toBe(
      4,
    );
  });
});

describe('buildReportFacts › notableFindings', () => {
  const find = (f: any, titleFragment: string) =>
    (f.notableFindings as { title: string; details: string[] }[]).find((x) =>
      x.title.toLowerCase().includes(titleFragment.toLowerCase()),
    );

  it('derives comprehensive, data-driven findings for a SQL Server portfolio', () => {
    const f = buildReportFacts(
      data([
        // Excluded (failed) instance.
        rec({
          dbIdentifier: 'VP-VM-1019',
          sourceEngine: 'sqlserver',
          dbEngineVersion: '2016',
          assessmentStatus: 'failure',
          assessmentStatusReason:
            'Application not compatible with minimum supported version',
        }),
        // Version upgrade + edition downgrade + always-on HA + zero metrics.
        assessedRec({
          dbIdentifier: 'VP-VM-2001',
          sourceEngine: 'sqlserver',
          dbEngineVersion: '2012',
          dbEngineEdition: 'Enterprise Edition',
          recEdition: 'standard-edition',
          recIsUpgradeRequired: true,
          recTargetVersion: 2019,
          haSetup: 'Always On Availability Groups',
          recRequireMultiAZ: true,
        }),
        // RDS Custom due to FILESTREAM + storage discrepancy.
        assessedRec({
          dbIdentifier: 'VP-VM-1622',
          sourceEngine: 'sqlserver',
          recTargetPlatform: 'rds-custom',
          featureUsage: ['FILESTREAM'],
          storageAllocatedGb: 0,
          storageUsedGb: 1517,
        }),
        // Heterogeneous linked servers + developer edition exception.
        assessedRec({
          dbIdentifier: 'VP-VM-1886',
          sourceEngine: 'sqlserver',
          featureUsage: ['Heterogeneous Linked Servers'],
          recEdition: 'developer-edition',
        }),
      ]),
    );

    expect(find(f, 'Excluded')?.details.join(' ')).toContain('VP-VM-1019');
    expect(find(f, 'Version Upgrades')?.details.join(' ')).toContain(
      'SQL Server 2012 → 2019',
    );
    const custom = find(f, 'RDS Custom');
    expect(custom?.details.join(' ')).toContain('VP-VM-1622');
    expect(custom?.details.join(' ')).toContain('FILESTREAM');
    expect(find(f, 'Linked Servers')?.details.join(' ')).toContain(
      'VP-VM-1886',
    );
    const edition = find(f, 'Edition Downgrades');
    expect(edition?.details.join(' ')).toContain('Enterprise to Standard');
    expect(edition?.details.join(' ')).toContain('Developer Edition');
    expect(find(f, 'Performance Metrics')).toBeDefined();
    expect(find(f, 'High Availability')?.details.join(' ')).toContain(
      'Always On',
    );
    expect(find(f, 'Storage Allocation')?.details.join(' ')).toContain(
      '0 GB allocated, 1,517 GB in use',
    );
  });

  it('omits findings that do not apply (clean portfolio)', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'CLEAN',
          dbEngineEdition: 'standard-edition',
          recEdition: 'standard-edition',
          haSetup: 'None',
          storageAllocatedGb: 200,
          storageUsedGb: 100,
          clusterCpuAvgP99: 40,
          clusterIopsAvgP99: 500,
          clusterThroughputAvgP99: 20,
        }),
      ]),
    );
    const titles = (f.notableFindings as { title: string }[]).map(
      (x) => x.title,
    );
    expect(titles).not.toContain('Storage allocation discrepancies');
    expect(titles).not.toContain('Missing performance metrics');
    expect(titles).not.toContain('High availability configuration');
    expect(titles).not.toContain('Version upgrades required');
  });
});

describe('buildReportFacts labor cost (DBC calculator)', () => {
  it('omits laborCost when no assessed record carries labor figures', () => {
    const f = buildReportFacts(
      data([assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 1000 })]),
    );
    expect(f.financial.laborCost).toBeUndefined();
  });

  it('sums source/target labor over the records that have it', () => {
    const f = buildReportFacts(
      data([
        assessedRec({
          dbIdentifier: 'A',
          recPricingYearlyUSD: 1000,
          recSourceLaborYearlyUSD: 92580,
          recTargetLaborYearlyUSD: 42273,
        }),
        assessedRec({
          dbIdentifier: 'B',
          recPricingYearlyUSD: 1000,
          recSourceLaborYearlyUSD: 10000.4,
          recTargetLaborYearlyUSD: 5000.4,
        }),
        // no labor figures → not counted
        assessedRec({ dbIdentifier: 'C', recPricingYearlyUSD: 1000 }),
        // excluded → never counted even with figures
        assessedRec({
          dbIdentifier: 'D',
          included: false,
          recSourceLaborYearlyUSD: 1,
          recTargetLaborYearlyUSD: 1,
        }),
      ]),
    );
    expect(f.financial.laborCost).toEqual({
      databases: 2,
      sourceAnnualCostUSD: 102580,
      targetAnnualCostUSD: 47273,
      annualSavingsUSD: 55307,
    });
  });

  describe('databases excluded on review', () => {
    // A database the user switched off is out of the migration entirely, so the
    // report must not speak for it anywhere — not in the portfolio totals, the
    // readiness mix, the discovery rollups or the named tables. Only the
    // `excludedDatabases` count records that it was set aside.
    // DROP gets its own clusterName so the infrastructure assertions below
    // cannot be satisfied by the two rows sharing a cluster. They catch the
    // regression either way today — `sourceClusters` is the in-scope record
    // count and `totalSourceVcpu` sums per row, so dropping the exclusion
    // filter makes them 2 and 80 against expectations of 1 and 16 — but a
    // shared default invites the reading that they are per-cluster, and would
    // stop catching it if either ever became per-cluster.
    const portfolio = () => [
      assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 2000 }),
      assessedRec({
        dbIdentifier: 'DROP',
        clusterName: 'drop-cluster',
        recPricingYearlyUSD: 9999,
        storageUsedGb: 4096,
        clusterVcpuCount: 64,
        tableCount: 500,
      }),
    ];

    it('leaves them out of the portfolio totals and reports the count', () => {
      const all = buildReportFacts(data(portfolio()));
      const [keep, drop] = portfolio();
      const scoped = buildReportFacts(
        data([keep, { ...drop, included: false }]),
      );

      expect(all.executiveSummary.totalDatabases).toBe(2);
      expect(all.executiveSummary.excludedDatabases).toBe(0);

      expect(scoped.executiveSummary.totalDatabases).toBe(1);
      expect(scoped.executiveSummary.assessedDatabases).toBe(1);
      expect(scoped.executiveSummary.excludedDatabases).toBe(1);
      // The excluded row's 4 TB no longer inflates the data volume, and its
      // cost is gone from the on-demand total.
      expect(scoped.executiveSummary.totalDataVolumeTB).toBeLessThan(
        all.executiveSummary.totalDataVolumeTB,
      );
      expect(scoped.executiveSummary.onDemandAnnualCostUSD).toBe(2000);
    });

    it('leaves them out of readiness, discovery and infrastructure rollups', () => {
      const [keep, drop] = portfolio();
      const f = buildReportFacts(data([keep, { ...drop, included: false }]));

      expect(f.readiness.reduce((s, r) => s + r.count, 0)).toBe(1);
      expect(f.discovery.totalCount).toBe(1);
      expect(f.discovery.objectCounts.databases).toBe(1);
      expect(f.discovery.objectCounts.tables).toBe(keep.tableCount ?? 0);
      expect(f.discovery.infrastructure.sourceClusters).toBe(1);
      expect(f.discovery.infrastructure.totalSourceVcpu).toBe(
        keep.clusterVcpuCount,
      );
      expect(f.discovery.bySize.reduce((s, b) => s + b.count, 0)).toBe(1);
    });

    it('counts RAC sources from their feature usage, excluded rows aside', () => {
      // The portfolio's RAC count describes the SOURCE estate, so it is read
      // from featureUsage — the record no longer carries a RAC boolean of its
      // own, and `racRequired` answers a different question (what the TARGET
      // needs), so neither can stand in for it here.
      const RAC = 'Real Application Clusters (RAC)';
      const f = buildReportFacts(
        data([
          assessedRec({ dbIdentifier: 'RAC-1', featureUsage: [RAC] }),
          assessedRec({
            dbIdentifier: 'RAC-2',
            featureUsage: ['Oracle Multitenant', RAC],
            // Needing no RAC on the target does not change what the source is.
            racRequired: false,
          }),
          assessedRec({
            dbIdentifier: 'SINGLE',
            featureUsage: ['Oracle Multitenant'],
            // Nor does needing RAC on a target make the source a cluster.
            racRequired: true,
          }),
          assessedRec({
            dbIdentifier: 'DROPPED-RAC',
            featureUsage: [RAC],
            included: false,
          }),
        ]),
      );

      expect(f.discovery.infrastructure.sourceClusters).toBe(3);
      expect(f.discovery.infrastructure.racClusters).toBe(2);
      expect(f.discovery.infrastructure.singleInstance).toBe(1);
    });

    it('survives a record whose featureUsage is not an array', () => {
      // `Rec` is `Record<string, unknown>` and revisions are read back off
      // disk, so featureUsage can be a non-array however its type reads. One
      // malformed record must not take the whole report build down with it.
      const f = buildReportFacts(
        data([
          assessedRec({
            dbIdentifier: 'BAD',
            featureUsage:
              'Real Application Clusters (RAC)' as unknown as string[],
          }),
          assessedRec({ dbIdentifier: 'OK', featureUsage: [] }),
        ]),
      );

      expect(f.discovery.infrastructure.sourceClusters).toBe(2);
      expect(f.discovery.infrastructure.racClusters).toBe(0);
      expect(f.discovery.infrastructure.singleInstance).toBe(2);
    });

    it('drops an excluded specialist database from the specialist table', () => {
      const f = buildReportFacts(
        data([
          assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 2000 }),
          rec({
            dbIdentifier: 'SPECIALIST',
            included: false,
            assessmentStatus: 'failure',
            assessmentStatusReason: 'Contact AWS Specialist for EC2',
          }),
        ]),
      );

      expect(f.specialistDatabases).toEqual([]);
      expect(
        f.notableFindings.some((n) => n.title.startsWith('Excluded instance')),
      ).toBe(false);
      expect(f.executiveSummary.excludedDatabases).toBe(1);
    });

    it('still counts a failed-but-included database as a specialist', () => {
      // Guard against over-filtering: only a user exclusion removes a row, an
      // assessment failure still has to be reported.
      const f = buildReportFacts(
        data([
          rec({
            dbIdentifier: 'SPECIALIST',
            assessmentStatus: 'failure',
            assessmentStatusReason: 'Contact AWS Specialist for EC2',
          }),
        ]),
      );

      expect(f.specialistDatabases.map((s) => s.database)).toEqual([
        'SPECIALIST',
      ]);
      expect(f.executiveSummary.excludedDatabases).toBe(0);
    });
  });
});
