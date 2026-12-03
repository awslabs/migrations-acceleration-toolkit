/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Deterministic assembly of the migration-summary report.
 *
 * All numeric tables and bullets are rendered here from {@link ReportFacts} so
 * they are always correct — LLMs proved unreliable at transcribing multi-row
 * dollar tables even when the exact figures were supplied. The model is used
 * ONLY for the qualitative prose (see {@link buildProsePrompt}); those blocks
 * are slotted into the fixed skeleton below. If the prose call fails,
 * {@link defaultProse} keeps the report complete and correct.
 */
import { z } from 'zod';
import type { ReportFacts } from './report-facts.js';

/** One or more non-empty lines of prose. */
const proseLines = z.array(z.string().trim().min(1)).min(1);

/**
 * Prose blocks authored by the model (or by {@link defaultProse} on failure).
 * `executiveSummary` renders as flowing narrative paragraphs; the remaining
 * blocks render as bullet lists. The model's answer is validated against this
 * schema (structured output), so a malformed reply fails the call instead of
 * reaching the report.
 */
export const reportProseSchema = z.object({
  executiveSummary: proseLines,
  licensingNote: proseLines,
  rightSizingNote: proseLines,
  conclusion: proseLines,
});

export type ReportProse = z.infer<typeof reportProseSchema>;

/**
 * System prompt for the prose call. Formerly the kiro `report-agent` profile.
 */
export const REPORT_PROSE_SYSTEM_PROMPT =
  'You are a senior AWS database migration consultant helping write a database migration assessment report. ' +
  "All of the report's numeric tables are produced deterministically by the platform and are authoritative; " +
  'your ONLY job is the qualitative narrative prose the user message asks for.\n\n' +
  'Absolute rules:\n' +
  '1. Return exactly what the user message asks for: a single JSON object whose values are the requested prose strings, and nothing else.\n' +
  '2. Cite only the figures supplied in the user message, copied exactly. Never recompute or invent numbers, and never mention hosts, operating systems, cost categories, or DR topology that are not in the supplied figures.\n' +
  "3. When you write a monetary amount, use a leading '$' with thousands separators (e.g. 48501 -> $48,501).\n" +
  '4. Keep the prose concise, executive-ready, and consistent with the supplied figures.\n';

const usd = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;
const tb = (n: number): string => `${n} TB`;
const pctStr = (n: number): string => `${n}%`;

/**
 * Render a list of items as a markdown bullet list. Strips a leading list
 * marker ("- " / "* ") when an item already has one, but leaves `**bold**`
 * (which starts with `*` but no following space) intact.
 */
function bullets(items: string[]): string {
  return items.map((i) => `- ${i.trim().replace(/^[-*]\s+/, '')}`).join('\n');
}

/** Render a list of strings as flowing paragraphs (one per blank-line block). */
function paragraphs(items: string[]): string {
  return items.map((i) => i.trim()).join('\n\n');
}

/**
 * AWS licensing-guidance links for the report's Licensing section, filtered to
 * the engines actually present in the portfolio.
 */
function licensingLinks(byEngine: Record<string, number>): string[] {
  const engines = Object.keys(byEngine).map((e) => e.toLowerCase());
  const links: string[] = [];
  // `includes('sql')` would also match 'postgresql' and 'mysql', handing an
  // open-source portfolio two pieces of SQL Server licensing guidance. The keys
  // are `sourceEngine` values (canonically 'sqlserver'), but records pass
  // through unknown fields, so match the engine's own spellings rather than a
  // substring that any SQL-flavoured name satisfies.
  const isSqlServer = (e: string) =>
    e.includes('sqlserver') || e.includes('sql server') || e.includes('mssql');
  if (engines.some((e) => e.includes('oracle'))) {
    links.push(
      '[Amazon RDS for Oracle licensing options (BYOL vs License Included)](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Oracle.Concepts.Licensing.html)',
      // Bring-your-own on RDS is engine-specific, so this reference is too:
      // Oracle's model is BYOL, and this is the Oracle FAQ.
      '[Bring Your Own License (BYOL) guidance for Amazon RDS for Oracle](https://aws.amazon.com/rds/oracle/faqs/#Licensing)',
    );
  }
  if (engines.some(isSqlServer)) {
    links.push(
      '[Amazon RDS for SQL Server licensing](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_SQLServer.html#SQLServer.Concepts.General.Licensing.Overview)',
      // SQL Server has no BYOL on RDS — its bring-your-own model is BYOM
      // (License Mobility through Software Assurance).
      '[Bring Your Own Media (BYOM) for Amazon RDS for SQL Server](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/sqlserver-byom.html)',
    );
  }
  // Engine-agnostic reference, safe for any portfolio.
  links.push(
    '[Amazon RDS pricing & licensing overview](https://aws.amazon.com/rds/pricing/)',
  );
  return links;
}

/** Render a markdown table. `rows` cells are pre-stringified. */
function table(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
  return `${head}\n${sep}\n${body}`;
}

/** Spec for an embedded chart. Mirrors `ChartSpec` in the pilet's report-chart.tsx. */
interface ChartSpec {
  type: 'pie' | 'bar' | 'line';
  title?: string;
  /** Pie charts. */
  data?: { title: string; value: number }[];
  /** Bar / line charts. */
  series?: { title: string; data: { x: string | number; y: number }[] }[];
  xTitle?: string;
  yTitle?: string;
  currency?: boolean;
}

/**
 * How many points a spec would plot. For a cartesian chart that is the number of
 * distinct x categories — one category is one point however many series share
 * it, so a two-series chart over a single x is still a single point.
 */
function chartDataPointCount(spec: ChartSpec): number {
  if (spec.type === 'pie') return spec.data?.length ?? 0;
  return new Set(
    (spec.series ?? []).flatMap((s) => s.data.map((p) => String(p.x))),
  ).size;
}

/**
 * Render a chart spec as a fenced ```chart block. The pilet's Markdown renderer
 * turns these into Cloudscape charts (and captures them in the PDF export); in
 * a plain-Markdown context the fence degrades to a readable code block beneath
 * its source table, so no data is lost.
 *
 * A single-point chart is dropped: a one-slice pie is a filled circle labelled
 * 100% and a one-bar bar chart is a bar with nothing to compare against, so it
 * costs a screenful and adds nothing the table above it doesn't already say.
 * Returns the block as a list so callers can splice it into the report and have
 * "no chart" spread to nothing.
 */
function chartBlock(spec: ChartSpec): string[] {
  if (chartDataPointCount(spec) < 2) return [];
  return ['```chart\n' + JSON.stringify(spec) + '\n```'];
}

/**
 * Assemble the full report markdown from deterministic tables (facts) and the
 * supplied prose. Sections with no data are omitted.
 */
export function renderReportMarkdown(
  facts: ReportFacts,
  prose: ReportProse,
): string {
  const out: string[] = ['# Database migration assessment report'];

  // 1. Executive summary (flowing narrative paragraphs)
  out.push('## Executive summary', paragraphs(prose.executiveSummary));

  // Every figure in this report covers the in-scope databases only, so say so
  // when the user has excluded some — otherwise the totals look like the whole
  // estate and silently disagree with the uploaded inventory.
  const excluded = facts.executiveSummary.excludedDatabases;
  if (excluded > 0) {
    out.push(
      `> ${excluded} database(s) were excluded from this migration on review and are not included in any figure below.`,
    );
  }

  // 1b. Notable findings and migration concerns (deterministic, numbered).
  if (facts.notableFindings.length) {
    out.push('## Notable findings and migration concerns');
    facts.notableFindings.forEach((f, i) => {
      out.push(`### ${i + 1}. ${f.title}`, bullets(f.details));
    });
  }

  // 2. Migration readiness summary (pie: portfolio readiness breakdown)
  if (facts.readiness.length) {
    out.push(
      '## Migration readiness summary',
      table(
        ['Category', 'Count', 'Percentage'],
        facts.readiness.map((r) => [
          r.category,
          `${r.count}`,
          pctStr(r.percentage),
        ]),
      ),
      ...chartBlock({
        type: 'pie',
        title: 'Migration readiness',
        data: facts.readiness.map((r) => ({
          title: r.category,
          value: r.count,
        })),
      }),
    );
  }

  // 3. Databases needing further specialist investigation
  if (facts.specialistDatabases.length) {
    out.push(
      '## Databases needing further specialist investigation',
      table(
        ['Server', 'Database', 'Feature(s) / reason'],
        facts.specialistDatabases.map((s) => [s.server, s.database, s.reason]),
      ),
    );
  }

  // 4. Portfolio discovery
  const disc = facts.discovery;
  out.push('## Portfolio discovery');

  // Database object counts (source inventory rollup).
  const oc = disc.objectCounts;
  const objCount = (n: number): string =>
    n > 0 ? n.toLocaleString('en-US') : '0 (not collected)';
  out.push(
    '### Database objects',
    table(
      ['Object type', 'Total count'],
      [
        ['Databases', `${oc.databases.toLocaleString('en-US')}`],
        ['Tables', objCount(oc.tables)],
        ['Stored procedures', objCount(oc.storedProcedures)],
        ['Views', objCount(oc.views)],
        ['Indexes', objCount(oc.indexes)],
      ],
    ),
  );

  if (disc.byTypeVersion.length) {
    out.push(
      '### By database type & version',
      table(
        ['Engine', 'Version', 'Count'],
        [
          ...disc.byTypeVersion.map((t) => [t.engine, t.version, `${t.count}`]),
          ['**Total**', '', `**${disc.totalCount}**`],
        ],
      ),
      // Bar: relative database counts per engine + version.
      ...chartBlock({
        type: 'bar',
        title: 'Databases by type & version',
        xTitle: 'Engine / version',
        yTitle: 'Count',
        series: [
          {
            title: 'Count',
            data: disc.byTypeVersion.map((t) => ({
              x: `${t.engine} ${t.version}`,
              y: t.count,
            })),
          },
        ],
      }),
    );
  }
  if (disc.bySize.length) {
    out.push(
      '### By size category',
      table(
        ['Size category', 'Count', 'Total size (TB)', 'Percentage'],
        disc.bySize.map((s) => [
          s.sizeCategory,
          `${s.count}`,
          tb(s.totalSizeTB),
          pctStr(s.percentage),
        ]),
      ),
      // Pie: breakdown of the portfolio by size category.
      ...chartBlock({
        type: 'pie',
        title: 'Databases by size category',
        data: disc.bySize.map((s) => ({
          title: s.sizeCategory,
          value: s.count,
        })),
      }),
    );
  }
  const infra = disc.infrastructure;
  out.push(
    '### Infrastructure summary',
    [
      `- **Source clusters:** ${infra.sourceClusters}`,
      `- **RAC vs single-instance:** ${infra.racClusters} RAC, ${infra.singleInstance} single-instance`,
      `- **Total source vCPU:** ${infra.totalSourceVcpu}`,
      `- **Total source memory:** ${infra.totalSourceMemoryGB} GB`,
    ].join('\n'),
  );

  // 5. Compatibility & readiness
  out.push('## Compatibility & readiness');
  if (facts.compatibility.overallReadiness.length) {
    out.push(
      '### Overall readiness status',
      table(
        ['Migration path', 'Count', 'Percentage', 'Effort level'],
        facts.compatibility.overallReadiness.map((r) => [
          r.migrationPath,
          `${r.count}`,
          pctStr(r.percentage),
          r.effortLevel,
        ]),
      ),
    );
  }
  if (facts.compatibility.topCompatibilityIssues.length) {
    out.push(
      '### Top compatibility issues',
      facts.compatibility.topCompatibilityIssues
        .map((i) => `- ${i}`)
        .join('\n'),
    );
  }

  // 6. Target architecture
  const ta = facts.targetArchitecture;
  out.push('## Target architecture');
  if (ta.instanceDistribution.length) {
    out.push(
      '### RDS instance distribution',
      table(
        ['Instance type', 'Count', 'Annual cost'],
        [
          ...ta.instanceDistribution.map((d) => [
            d.instanceType,
            `${d.count}`,
            usd(d.annualCostUSD),
          ]),
          ['**Total**', '', `**${usd(ta.instanceDistributionTotalUSD)}**`],
        ],
      ),
      ...chartBlock({
        type: 'bar',
        title: 'RDS instances by type',
        xTitle: 'Instance type',
        yTitle: 'Count',
        series: [
          {
            title: 'Count',
            data: ta.instanceDistribution.map((d) => ({
              x: d.instanceType,
              y: d.count,
            })),
          },
        ],
      }),
    );
  }
  if (ta.engineEditionSummary.length) {
    out.push(
      '### Engine & edition summary',
      table(
        ['Engine', 'Edition', 'Instance type', 'Count', 'Annual cost'],
        ta.engineEditionSummary.map((e) => [
          e.engine,
          e.edition,
          e.instanceType,
          `${e.count}`,
          usd(e.annualCostUSD),
        ]),
      ),
    );
  }
  if (ta.storageSummary.length) {
    out.push(
      '### Storage summary',
      table(
        ['Engine', 'Storage type', 'Size (TB)', 'Annual cost'],
        [
          ...ta.storageSummary.map((s) => [
            s.engine,
            s.storageType,
            tb(s.sizeTB),
            usd(s.annualCostUSD),
          ]),
          [
            '**Total**',
            '',
            `**${tb(ta.totalStorageTB)}**`,
            `**${usd(ta.totalStorageCostUSD)}**`,
          ],
        ],
      ),
    );
  }
  const ha = ta.highAvailability;
  const haBullets: string[] = [];
  if (ha.multiAzCount > 0) {
    haBullets.push(
      `- **Multi-AZ:** ${ha.multiAzCount} database(s) require Multi-AZ deployment`,
    );
  }
  if (ha.readReplicas.databaseCount > 0) {
    const types = ha.readReplicas.byInstanceType
      .map((t) => `${t.count}× ${t.instanceType}`)
      .join(', ');
    haBullets.push(
      `- **Read replicas:** ${ha.readReplicas.databaseCount} database(s) require read replicas (${types})`,
    );
  }
  if (haBullets.length) {
    out.push('### High availability & read replicas', haBullets.join('\n'));
  }

  // 7. Financial analysis & optimisation
  const fin = facts.financial;
  out.push('## Financial analysis & optimisation');
  if (fin.costBreakdown.length) {
    out.push(
      '### Annual cost breakdown',
      table(
        ['Cost category', 'Annual cost', 'Percentage'],
        [
          ...fin.costBreakdown.map((c) => [
            c.category,
            usd(c.annualCostUSD),
            pctStr(c.percentage),
          ]),
          ['**Total**', `**${usd(fin.onDemandAnnualCostUSD)}**`, '**100%**'],
        ],
      ),
      // Pie: breakdown of the annual on-demand cost by category.
      ...chartBlock({
        type: 'pie',
        title: 'Annual cost breakdown',
        data: fin.costBreakdown.map((c) => ({
          title: c.category,
          value: c.annualCostUSD,
        })),
      }),
    );
  }
  out.push(
    '### Licensing',
    bullets(prose.licensingNote),
    '**Licensing guidance:**',
    bullets(licensingLinks(facts.executiveSummary.byEngine)),
  );
  out.push('### Right-sizing', bullets(prose.rightSizingNote));
  if (fin.commitments.length > 1) {
    out.push(
      '### Reserved Instance & Savings Plan',
      table(
        ['Commitment', 'Annual cost', 'Annual savings vs On-Demand'],
        fin.commitments.map((c) => [
          c.commitment,
          usd(c.annualCostUSD),
          c.annualSavingsUSD > 0 ? usd(c.annualSavingsUSD) : '-',
        ]),
      ),
      // Grouped bars: annual cost beside annual savings for each commitment
      // option, so the options can be compared side by side. Drawn from the
      // exact commitment figures — no estimation.
      ...chartBlock({
        type: 'bar',
        title: 'Annual cost & savings by commitment option',
        xTitle: 'Commitment',
        yTitle: 'Annual (USD)',
        currency: true,
        series: [
          {
            title: 'Annual cost',
            data: fin.commitments.map((c) => ({
              x: c.commitment,
              y: c.annualCostUSD,
            })),
          },
          {
            title: 'Annual savings',
            data: fin.commitments.map((c) => ({
              x: c.commitment,
              y: c.annualSavingsUSD,
            })),
          },
        ],
      }),
    );
  }

  if (fin.laborCost) {
    const lc = fin.laborCost;
    out.push(
      '### Labor cost',
      `Estimated yearly database operations labor for the ${lc.databases} database(s) priced by the DBC calculator, comparing the current source estate with the recommended AWS targets.`,
      table(
        ['Estate', 'Annual labor cost'],
        [
          ['Source (current)', usd(lc.sourceAnnualCostUSD)],
          ['AWS target (recommended)', usd(lc.targetAnnualCostUSD)],
          [
            '**Annual labor savings**',
            `**${lc.annualSavingsUSD >= 0 ? usd(lc.annualSavingsUSD) : `-${usd(-lc.annualSavingsUSD)}`}**`,
          ],
        ],
      ),
    );
  }

  // 8. Migration strategy
  const mig = facts.migration;
  out.push('## Migration strategy');
  if (mig.tooling.length) {
    out.push(
      '### Migration tooling',
      table(
        ['Migration tool', 'Count', 'Percentage'],
        mig.tooling.map((t) => [t.tool, `${t.count}`, pctStr(t.percentage)]),
      ),
    );
  }

  // 9. Conclusion (prose bullets)
  out.push('## Conclusion', bullets(prose.conclusion));

  return out.join('\n\n') + '\n';
}

/**
 * Build the prompt that asks the model for ONLY the narrative prose, as a JSON
 * object. Headline scalar figures are supplied so the prose can cite them
 * (scalars are copied reliably; it is multi-row tables the model corrupts).
 */
export function buildProsePrompt(facts: ReportFacts): string {
  const e = facts.executiveSummary;
  const fin = facts.financial;
  const best = fin.commitments
    .filter((c) => c.annualSavingsUSD > 0)
    .sort((a, b) => b.annualSavingsUSD - a.annualSavingsUSD)[0];
  const rs = fin.rightSizing;
  const ha = facts.targetArchitecture.highAvailability;
  const largeDatabases = facts.discovery.bySize
    .filter(
      (s) =>
        s.sizeCategory.startsWith('Large') ||
        s.sizeCategory.startsWith('Very large'),
    )
    .reduce((sum, s) => sum + s.count, 0);
  const context = {
    totalDatabases: e.totalDatabases,
    assessedDatabases: e.assessedDatabases,
    excludedDatabases: e.excludedDatabases,
    byEngine: e.byEngine,
    totalDataVolumeTB: e.totalDataVolumeTB,
    onDemandAnnualCostUSD: e.onDemandAnnualCostUSD,
    readiness: facts.readiness,
    specialistCount: facts.specialistDatabases.length,
    topCompatibilityIssues: facts.compatibility.topCompatibilityIssues,
    multiAzCount: ha.multiAzCount,
    readReplicaDatabaseCount: ha.readReplicas.databaseCount,
    largeDatabaseCount: largeDatabases,
    licensing: fin.licensing,
    rightSizing: rs,
    bestCommitment: best
      ? {
          commitment: best.commitment,
          annualCostUSD: best.annualCostUSD,
          annualSavingsUSD: best.annualSavingsUSD,
        }
      : null,
    environmentsPresent: [
      ...new Set(
        facts.migration.perDatabase.map((d) => d.environment).filter(Boolean),
      ),
    ],
  };

  return `You are writing the narrative prose for a database migration assessment report. The numeric tables are produced separately and are authoritative — your job is ONLY the prose blocks listed below.

Return a SINGLE JSON object (and nothing else — no markdown, no code fence) using exactly these keys:
- "executiveSummary": an ARRAY of 1-2 flowing narrative PARAGRAPH strings (full sentences, NOT bullet points) that read as an executive overview — cover the total databases, the Oracle/SQL Server mix, how many are ready for Amazon RDS vs need a specialist/EC2, the total data volume in TB, and the projected annual on-demand AWS cost. If "excludedDatabases" is greater than zero, state that exact number of databases was excluded from the migration on review (copy the figure — do not write "many" or "several") and that every figure covers the in-scope databases only. Use ONLY the numbers given below, verbatim.
- "licensingNote": an array of 1-2 bullet strings on the licensing model split (BYOL vs License Included) using the licensing counts below.
- "rightSizingNote": an array of 1-2 bullet strings describing the over-provisioning using the rightSizing figures below (source vCPU/memory vs recommended, and how many databases are over-provisioned).
- "conclusion": an array of 2-3 bullet strings synthesising readiness, the projected annual cost, and the single biggest optimisation opportunity (the best commitment saving below). Use ONLY the numbers given below.

Rules: "executiveSummary" values are prose paragraphs; every other key's values are one-line bullet strings (no leading "-" or "*"). Every value MUST be a JSON array of strings. Cite only the figures provided here (copy them exactly — do not recompute). When writing money use a leading "$" with thousands separators. Do not invent hosts, OS, cost categories, or a wave/phase plan. Keep the prose concise and executive-ready.

FIGURES (JSON):
${JSON.stringify(context, null, 2)}

Return only the JSON object.`;
}

/** Deterministic fallback prose so the report is complete even if the prose call fails. */
export function defaultProse(facts: ReportFacts): ReportProse {
  const e = facts.executiveSummary;
  const engines = Object.entries(e.byEngine)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  const rdsReady =
    facts.readiness.find((r) => r.category === 'Ready for RDS')?.count ?? 0;
  const specialist = facts.specialistDatabases.length;
  const fin = facts.financial;
  const rs = fin.rightSizing;
  const best = fin.commitments
    .filter((c) => c.annualSavingsUSD > 0)
    .sort((a, b) => b.annualSavingsUSD - a.annualSavingsUSD)[0];

  return {
    executiveSummary: [
      `This assessment covers ${e.totalDatabases} database(s) (${engines}) totalling approximately ${e.totalDataVolumeTB} TB of data` +
        (e.excludedDatabases
          ? `, after excluding ${e.excludedDatabases} database(s) from the migration on review`
          : '') +
        `. ${rdsReady} are ready for migration to Amazon RDS` +
        (specialist
          ? `, while ${specialist} require specialist evaluation or Amazon EC2 due to compatibility constraints.`
          : '.'),
      `The projected annual cost of operating the portfolio on AWS is ${usd(e.onDemandAnnualCostUSD)} using on-demand pricing, with meaningful savings available through Reserved Instance and Savings Plan commitments.`,
    ],
    licensingNote: [
      // BYOM is its own line, not folded into BYOL: SQL Server has no BYOL on
      // RDS, so reporting those records as BYOL names a model AWS does not
      // sell for that engine.
      ...(fin.licensing.byolDatabases > 0
        ? [
            `${fin.licensing.byolDatabases} database(s) recommended for BYOL (customer-provided licenses).`,
          ]
        : []),
      ...(fin.licensing.byomDatabases > 0
        ? [
            `${fin.licensing.byomDatabases} database(s) recommended for BYOM (customer-supplied SQL Server media under Software Assurance).`,
          ]
        : []),
      `${fin.licensing.licenseIncludedDatabases} database(s) recommended for RDS License Included.`,
    ],
    rightSizingNote: [
      `Source clusters total ${rs.totalSourceVcpu} vCPUs and ${rs.totalSourceMemoryGB} GB of memory, versus recommended totals of ${rs.totalRecommendedVcpu} vCPUs and ${rs.totalRecommendedMemoryGiB} GiB.`,
      `${rs.overProvisionedDatabases} database(s) are over-provisioned relative to their target.`,
    ],
    conclusion: [
      `The portfolio is largely ready for Amazon RDS, with a projected annual on-demand cost of ${usd(e.onDemandAnnualCostUSD)}.`,
      ...(best
        ? [
            `Largest optimisation opportunity: ${best.commitment}, reducing the annual cost to ${usd(best.annualCostUSD)} (${usd(best.annualSavingsUSD)} in annual savings).`,
          ]
        : []),
    ],
  };
}
