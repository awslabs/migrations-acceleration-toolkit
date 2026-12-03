/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { buildReportFacts } from './report-facts.js';
import {
  renderReportMarkdown,
  defaultProse,
  reportProseSchema,
  type ReportProse,
} from './report-render.js';
import type { IInventoryData } from '../schema/discovery.js';
import type { IInventoryRecord } from '../schema/inventory.js';

function assessedRec(o: Partial<IInventoryRecord>): IInventoryRecord {
  return {
    dbIdentifier: 'DB',
    clusterName: 'c',
    sourceEngine: 'oracle',
    dbEngineVersion: '19c',
    included: true,
    storageUsedGb: 100,
    clusterVcpuCount: 16,
    clusterTotalMemoryGb: 128,
    assessmentStatus: 'success',
    recTargetPlatform: 'rds-byol',
    recEdition: 'enterprise-edition',
    recInstanceType: 'db.m5.large',
    recInstanceVcpu: 2,
    recInstanceMemoryGib: 8,
    recStorageType: 'gp3',
    recStorageSizeGB: 200,
    recStorageYearlyUSD: 331,
    recReadReplicaYearlyUSD: 0,
    recMigrationStrategy: 'oracle-data-pump',
    ...o,
  } as IInventoryRecord;
}

const PROSE: ReportProse = {
  executiveSummary: ['exec paragraph one', 'exec paragraph two'],
  licensingNote: ['licensing bullet'],
  rightSizingNote: ['rightsizing bullet'],
  conclusion: ['conclusion bullet'],
};

describe('licensing references', () => {
  /** One assessed record of the given engine, rendered to markdown. */
  function reportFor(sourceEngine: string): string {
    const data = {
      migrationId: 'm',
      revisionId: 'r',
      records: [assessedRec({ dbIdentifier: 'A', sourceEngine })],
    } as IInventoryData;
    return renderReportMarkdown(buildReportFacts(data), PROSE);
  }

  it('offers BYOM, not BYOL, for a SQL Server portfolio', () => {
    // SQL Server has no BYOL on RDS — its bring-your-own model is BYOM. The
    // BYOL reference used to be appended unconditionally *and* pointed at the
    // Oracle FAQ, so a SQL-Server-only report cited the wrong licence model and
    // the wrong engine's documentation.
    const md = reportFor('sqlserver');
    expect(md).toContain('Bring Your Own Media (BYOM) for Amazon RDS for SQL');
    expect(md).toContain('sqlserver-byom.html');
    expect(md).not.toContain('BYOL');
    expect(md).not.toContain('rds/oracle/faqs');
  });

  it('offers BYOL for an Oracle portfolio', () => {
    const md = reportFor('oracle');
    expect(md).toContain(
      'Bring Your Own License (BYOL) guidance for Amazon RDS for Oracle',
    );
    expect(md).not.toContain('BYOM');
  });

  it('offers each engine its own reference in a mixed portfolio', () => {
    const data = {
      migrationId: 'm',
      revisionId: 'r',
      records: [
        assessedRec({ dbIdentifier: 'A', sourceEngine: 'oracle' }),
        assessedRec({ dbIdentifier: 'B', sourceEngine: 'sqlserver' }),
      ],
    } as IInventoryData;
    const md = renderReportMarkdown(buildReportFacts(data), PROSE);
    expect(md).toContain('(BYOL) guidance for Amazon RDS for Oracle');
    expect(md).toContain('(BYOM) for Amazon RDS for SQL');
  });

  it.each(['postgresql', 'mysql'])(
    'offers no SQL Server guidance for a %s portfolio',
    (sourceEngine) => {
      // `includes('sql')` matched these too, so an open-source portfolio was
      // handed SQL Server licensing *and* BYOM references. Not reachable from
      // today's `SOURCE_ENGINES` (oracle | sqlserver), but records pass unknown
      // fields through, and this is the behaviour to keep if MAT gains these
      // engines.
      const md = reportFor(sourceEngine);
      expect(md).not.toContain('SQL Server');
      expect(md).not.toContain('BYOM');
      expect(md).not.toContain('BYOL');
      // The engine-agnostic reference still stands.
      expect(md).toContain('Amazon RDS pricing & licensing overview');
    },
  );

  it('still matches the SQL Server spellings that do mean SQL Server', () => {
    for (const sourceEngine of ['sqlserver', 'SQL Server', 'mssql']) {
      expect(reportFor(sourceEngine)).toContain(
        '(BYOM) for Amazon RDS for SQL',
      );
    }
  });

  it('always keeps the engine-agnostic pricing reference', () => {
    for (const engine of ['oracle', 'sqlserver']) {
      expect(reportFor(engine)).toContain(
        'Amazon RDS pricing & licensing overview',
      );
    }
  });
});

describe('renderReportMarkdown', () => {
  const data: IInventoryData = {
    migrationId: 'm',
    revisionId: 'r',
    records: [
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
    ],
  } as IInventoryData;
  const md = renderReportMarkdown(buildReportFacts(data), PROSE);

  it('renders correct, reconciled numeric tables', () => {
    // On-demand total appears formatted and identical in 6a and 7a.
    expect(md).toContain('| db.m5.large | 2 | $9,228 |');
    expect(md).toContain('| **Total** |  | **$9,228** |'); // 6a total
    expect(md).toContain('| **Total** | **$9,228** | **100%** |'); // 7a total
    // Cost breakdown split.
    expect(md).toContain('| Storage | $662 |');
    expect(md).toContain('| Read replicas | $4,448 |');
    // Read replica bullet counts correctly.
    expect(md).toContain(
      '1 database(s) require read replicas (1× db.m5.xlarge)',
    );
  });

  // Pull every ```chart fenced block out of a rendered report, parsed to JSON.
  const chartSpecs = (markdown: string): any[] =>
    [...markdown.matchAll(/```chart\n([\s\S]*?)\n```/g)].map((m) =>
      JSON.parse(m[1]),
    );

  const specByTitle = (markdown: string, title: string): any =>
    chartSpecs(markdown).find((c) => c.title === title);

  // The Reserved Instance & Savings Plan chart. Looked up by title rather than
  // by type: several report charts are bar charts.
  const COMMITMENT_CHART = 'Annual cost & savings by commitment option';

  // The base portfolio is two identical Oracle databases, so its readiness,
  // size, engine/version and instance charts all collapse to a single point and
  // are dropped. This one is varied enough for every chart to have something to
  // compare: two engines/versions, two size categories, two instance types, and
  // a database that needs a specialist.
  const diverse: IInventoryData = {
    migrationId: 'm',
    revisionId: 'r',
    records: [
      assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 6838 }),
      assessedRec({
        dbIdentifier: 'B',
        sourceEngine: 'sqlserver',
        dbEngineVersion: '2019',
        storageUsedGb: 3000,
        recInstanceType: 'db.r5.xlarge',
        recPricingYearlyUSD: 2390,
      }),
      assessedRec({
        dbIdentifier: 'C',
        assessmentStatus: 'failure',
        recTargetPlatform: undefined,
        recInstanceType: undefined,
        assessmentStatusReason: 'needs specialist',
      }),
    ],
  } as IInventoryData;
  const diverseMd = renderReportMarkdown(buildReportFacts(diverse), PROSE);

  it('uses pie charts for breakdowns (readiness, size, cost)', () => {
    expect(specByTitle(diverseMd, 'Migration readiness')?.type).toBe('pie');
    expect(specByTitle(diverseMd, 'Databases by size category')?.type).toBe(
      'pie',
    );
    expect(specByTitle(md, 'Annual cost breakdown')?.type).toBe('pie');
    // Cost-breakdown pie slices come from the cost categories.
    expect(specByTitle(md, 'Annual cost breakdown').data).toEqual([
      { title: 'Compute', value: 4118 },
      { title: 'Storage', value: 662 },
      { title: 'Read replicas', value: 4448 },
    ]);
  });

  it('uses bar charts for relative counts (type/version, instances)', () => {
    const tv = specByTitle(diverseMd, 'Databases by type & version');
    expect(tv.type).toBe('bar');
    expect(tv.series[0].data).toEqual([
      { x: 'oracle 19c', y: 2 },
      { x: 'sqlserver 2019', y: 1 },
    ]);
    const inst = specByTitle(diverseMd, 'RDS instances by type');
    expect(inst.type).toBe('bar');
    // C is a specialist case with no recommended instance, so only A and B
    // land in the instance distribution.
    expect(inst.series[0].data).toEqual([
      { x: 'db.m5.large', y: 1 },
      { x: 'db.r5.xlarge', y: 1 },
    ]);
  });

  it('omits a chart that would plot only one data point', () => {
    // One slice / one bar says nothing the table above it does not, so the
    // chart is left out rather than rendered as a filled circle at 100%.
    expect(specByTitle(md, 'Migration readiness')).toBeUndefined();
    expect(specByTitle(md, 'Databases by size category')).toBeUndefined();
    expect(specByTitle(md, 'Databases by type & version')).toBeUndefined();
    expect(specByTitle(md, 'RDS instances by type')).toBeUndefined();
    // Nothing is lost: the tables those charts sat under are still rendered,
    // and a chart with something to compare is still drawn.
    expect(md).toContain('## Migration readiness summary');
    expect(md).toContain('| Ready for RDS | 2 | 100% |');
    expect(md).toContain('### By database type & version');
    expect(specByTitle(md, 'Annual cost breakdown')).toBeDefined();
  });

  it('uses a two-series bar chart for costs, only when commitments exist', () => {
    // The base data has no RI pricing → only On-Demand → no commitment chart.
    expect(specByTitle(md, COMMITMENT_CHART)).toBeUndefined();

    const withRi: IInventoryData = {
      ...data,
      records: data.records.map((r) => ({
        ...r,
        recPricingRi1yrFullUpfrontYearlyUSD:
          (r as any).recPricingYearlyUSD * 0.8,
      })),
    } as IInventoryData;
    const chart = specByTitle(
      renderReportMarkdown(buildReportFacts(withRi), PROSE),
      COMMITMENT_CHART,
    );
    expect(chart).toBeDefined();
    // Grouped bars, so cost and savings sit side by side per commitment.
    expect(chart.type).toBe('bar');
    expect(chart.currency).toBe(true);
    expect(chart.series.map((s: any) => s.title)).toEqual([
      'Annual cost',
      'Annual savings',
    ]);
    // Same x categories (commitment options) on both series.
    const xs = chart.series.map((s: any) => s.data.map((p: any) => p.x));
    expect(xs[0]).toEqual(xs[1]);
    expect(xs[0]).toContain('On-Demand');
    expect(xs[0]).toContain('RI 1yr Full Upfront');
  });

  it('renders the commitment bar chart for a mixed fleet (some DBs RI-only, some SP-only)', () => {
    // Regression: with some DBs priced only for RI and others only for Savings
    // Plan, every commitment option lacked a price for at least one DB, so all
    // options were dropped and the whole section + chart disappeared.
    const mixed: IInventoryData = {
      ...data,
      records: [
        assessedRec({
          dbIdentifier: 'ri-only',
          recPricingYearlyUSD: 10000,
          recPricingRi1yrFullUpfrontYearlyUSD: 8000,
        }),
        assessedRec({
          dbIdentifier: 'sp-only',
          recPricingYearlyUSD: 10000,
          recPricingSavingsPlan1yrYearlyUSD: 9000,
        }),
      ],
    } as IInventoryData;
    const chart = specByTitle(
      renderReportMarkdown(buildReportFacts(mixed), PROSE),
      COMMITMENT_CHART,
    );
    expect(chart).toBeDefined();
    const xs = chart.series[0].data.map((p: any) => p.x);
    expect(xs).toContain('RI 1yr Full Upfront');
    expect(xs).toContain('Savings Plan 1yr');
  });

  it('renders the executive summary as narrative paragraphs (not bullets)', () => {
    expect(md).toContain(
      '## Executive summary\n\nexec paragraph one\n\nexec paragraph two',
    );
    expect(md).not.toContain('- exec paragraph one');
  });

  it('renders the deterministic notable findings section as numbered subsections', () => {
    expect(md).toContain('## Notable findings and migration concerns');
    // Numbered subsections, driven by facts.notableFindings.
    expect(md).toMatch(/### 1\. /);
    // Base data (0 allocated, 100 GB used) surfaces the storage-discrepancy finding.
    expect(md).toContain('### ');
    expect(md).toContain('Storage allocation discrepancies');
    // Bold instance ids must survive the bullet-marker strip (regression guard).
    expect(md).toMatch(/- \*\*A\*\*: 0 GB allocated, 100 GB in use/);
  });

  it('renders the Database objects section with "not collected" fallbacks', () => {
    expect(md).toContain('## Portfolio discovery');
    expect(md).toContain('### Database objects');
    expect(md).toContain('| Databases | 2 |');
    expect(md).toContain('| Tables | 0 (not collected) |');
    expect(md).toContain('| Stored procedures | 0 (not collected) |');
  });

  it('shows real object counts when the inventory has them', () => {
    const withObjects: IInventoryData = {
      ...data,
      records: data.records.map((r) => ({ ...r, tableCount: 5 })),
    } as IInventoryData;
    const out = renderReportMarkdown(buildReportFacts(withObjects), PROSE);
    expect(out).toContain('| Tables | 10 |');
  });

  it('includes AWS licensing-guidance links', () => {
    expect(md).toContain('**Licensing guidance:**');
    expect(md).toContain(
      'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Oracle.Concepts.Licensing.html',
    );
    expect(md).toContain('https://aws.amazon.com/rds/pricing/');
  });

  it('drops the (sample) sections and the phased-approach wave plan', () => {
    expect(md).not.toContain('(sample)');
    expect(md).not.toContain('RDS Instance Mapping');
    expect(md).not.toContain('Database-Specific Strategy');
    expect(md).not.toContain('Phased Approach');
  });

  it('renders the remaining prose blocks as bullet lists', () => {
    expect(md).toContain('## Financial analysis');
    expect(md).toContain('- licensing bullet');
    expect(md).toContain('- rightsizing bullet');
    expect(md).toContain('## Conclusion\n\n- conclusion bullet');
  });

  it('omits the specialist section when there are no failures', () => {
    expect(md).not.toContain('Specialist investigation');
  });

  it('includes the specialist section when a database fails', () => {
    const withFail: IInventoryData = {
      ...data,
      records: [
        ...data.records,
        assessedRec({
          dbIdentifier: 'C',
          clusterName: 'legacy',
          assessmentStatus: 'failure',
          recTargetPlatform: undefined,
          recInstanceType: undefined,
          assessmentStatusReason: 'needs specialist',
        }),
      ],
    } as IInventoryData;
    const out = renderReportMarkdown(buildReportFacts(withFail), PROSE);
    expect(out).toContain(
      '## Databases needing further specialist investigation',
    );
    expect(out).toContain('| legacy | C | needs specialist |');
  });

  it('states how many databases were excluded on review', () => {
    // Every figure below covers the in-scope set, so a shrunken total has to be
    // explained — otherwise it silently disagrees with the uploaded inventory.
    const withExcluded = {
      migrationId: 'm',
      revisionId: 'r',
      records: [
        assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 1000 }),
        assessedRec({
          dbIdentifier: 'DROP',
          recPricingYearlyUSD: 1000,
          included: false,
        }),
      ],
    } as IInventoryData;

    const out = renderReportMarkdown(buildReportFacts(withExcluded), PROSE);

    expect(out).toContain(
      '> 1 database(s) were excluded from this migration on review and are not included in any figure below.',
    );
  });

  it('says nothing about exclusions when none were made', () => {
    expect(renderReportMarkdown(buildReportFacts(data), PROSE)).not.toContain(
      'were excluded from this migration on review',
    );
  });
});

describe('defaultProse', () => {
  it('produces all prose fields from facts', () => {
    const facts = buildReportFacts({
      migrationId: 'm',
      revisionId: 'r',
      records: [assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 1000 })],
    } as IInventoryData);
    const p = defaultProse(facts);
    expect(p.executiveSummary.join(' ')).toContain('$1,000');
    expect(p.conclusion.length).toBeGreaterThan(0);
    expect(p.licensingNote.length).toBeGreaterThan(0);
    expect(p.rightSizingNote.length).toBeGreaterThan(0);
  });

  it('mentions the databases excluded on review', () => {
    const facts = buildReportFacts({
      migrationId: 'm',
      revisionId: 'r',
      records: [
        assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 1000 }),
        assessedRec({ dbIdentifier: 'DROP', included: false }),
      ],
    } as IInventoryData);

    expect(defaultProse(facts).executiveSummary.join(' ')).toContain(
      'after excluding 1 database(s) from the migration on review',
    );
  });

  it('does not produce a phased-approach wave plan', () => {
    const facts = buildReportFacts({
      migrationId: 'm',
      revisionId: 'r',
      records: [assessedRec({ dbIdentifier: 'A', recPricingYearlyUSD: 1000 })],
    } as IInventoryData);
    expect(defaultProse(facts)).not.toHaveProperty('phasedApproach');
  });
});

describe('reportProseSchema', () => {
  const good = {
    executiveSummary: ['a1', 'a2'],
    licensingNote: ['b'],
    rightSizingNote: ['c'],
    conclusion: ['d'],
  };

  it('accepts an object of non-empty prose arrays', () => {
    expect(reportProseSchema.parse(good).executiveSummary).toEqual([
      'a1',
      'a2',
    ]);
  });

  it('rejects a single string where an array is required', () => {
    expect(
      reportProseSchema.safeParse({ ...good, executiveSummary: 'a' }).success,
    ).toBe(false);
  });

  it('rejects a missing key', () => {
    const { conclusion: _dropped, ...missing } = good;
    expect(reportProseSchema.safeParse(missing).success).toBe(false);
  });

  it('rejects an empty array', () => {
    expect(
      reportProseSchema.safeParse({ ...good, conclusion: [] }).success,
    ).toBe(false);
  });

  it('rejects a blank line', () => {
    expect(
      reportProseSchema.safeParse({ ...good, licensingNote: ['  '] }).success,
    ).toBe(false);
  });
});

describe('renderReportMarkdown labor cost section', () => {
  const base = { migrationId: 'm', revisionId: 'r' } as IInventoryData;

  it('is omitted when the facts carry no labor cost', () => {
    const facts = buildReportFacts({
      ...base,
      records: [assessedRec({ recPricingYearlyUSD: 1000 })],
    });
    expect(renderReportMarkdown(facts, PROSE)).not.toContain('### Labor cost');
  });

  it('renders source, target and savings when present', () => {
    const facts = buildReportFacts({
      ...base,
      records: [
        assessedRec({
          recPricingYearlyUSD: 1000,
          recSourceLaborYearlyUSD: 92580,
          recTargetLaborYearlyUSD: 42273,
        }),
      ],
    });
    const md = renderReportMarkdown(facts, PROSE);
    expect(md).toContain('### Labor cost');
    expect(md).toContain('| Source (current) | $92,580 |');
    expect(md).toContain('| AWS target (recommended) | $42,273 |');
    expect(md).toContain('| **Annual labor savings** | **$50,307** |');
  });
});
