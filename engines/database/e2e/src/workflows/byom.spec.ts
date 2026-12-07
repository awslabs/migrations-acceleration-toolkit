/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 2 — SQL Server BYOM (Bring Your Own Media) on regular Amazon RDS.
 *
 * The feature's own end-to-end case, which the other SQL Server specs cannot
 * cover: they assert `recTargetPlatform` with a loose `/rds/i`, which passes
 * identically before and after the platform/licence split, and none of them
 * reads `recLicenseModel` at all.
 *
 * Two rows that differ in exactly one input — `softwareAssuranceAvailable` —
 * so the comparison isolates the licence model:
 *   - SQL-BYOM-01 (SA = Y) → RDS + BYOM;
 *   - SQL-HAPPY-01 (SA = N) → RDS + License Included.
 *
 * What it asserts beyond the recommendation itself is the cost arithmetic that
 * makes BYOM worth having: under BYOM the SQL Server licence is the customer's
 * own, so that component of the hourly rate is **zero** while the per-vCPU
 * **Windows** fee remains. That is the whole shape of a BYOM bill, and it is
 * the part a unit test with a stubbed pricing client cannot confirm against
 * live published pricing.
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { HOURS_PER_YEAR } from '../helpers/cost';
import { assertClose } from '../helpers/money';
import { runToAssessment } from '../helpers/flows';

/**
 * The region `sqlserver-scenarios.csv` pins for every SQL Server row (see
 * fixtures/README.md: Oracle rows use us-west-2, SQL Server rows us-east-1).
 * Named rather than inlined so a fixture that moves region fails in one
 * obvious place instead of inside a trail regex.
 */
const FIXTURE_REGION = 'us-east-1';

const BYOM = 'SQL-BYOM-01';
const LI = 'SQL-HAPPY-01';

test('SQL Server BYOM: recommended with Software Assurance, priced without the SQL Server licence', async ({
  migrations,
  discovery,
  reviewInventory,
  assessment,
  reviewAssessment,
  tracker,
}) => {
  const { migrationId, outcome } = await runToAssessment({
    migrations,
    discovery,
    reviewInventory,
    assessment,
    tracker,
    workflowName: workflows.sqlServer,
    migrationName: `e2e-byom-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: [BYOM, LI],
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  // ── The recommendation ──────────────────────────────────────────────────────
  // Platform and licence model are separate fields now; asserting only the
  // platform is what let the split through without coverage.
  // Waited on, not read once: the grid fills in asynchronously (the
  // recLicenseModel assertions below rely on the same), so a bare read can
  // catch an empty or stale cell and fail intermittently.
  await reviewAssessment.waitForCell(BYOM, 'recTargetPlatform', /^rds$/i);
  expect(await reviewAssessment.cellText(BYOM, 'recTargetPlatform')).toMatch(
    /^rds$/i,
  );
  // Anchored: the cell renders the stored value verbatim (`String(val)`), and an
  // unanchored /byom/i would also be satisfied by a label that merely contains
  // it. The control row matters more — /li/i matches "Bring Your Own License",
  // so a wrongly-recommended BYOL row would have passed the check whose whole
  // job is to prove SA = N gives License Included.
  await reviewAssessment.waitForCell(BYOM, 'recLicenseModel', /^byom$/i);

  // The control row differs in Software Assurance alone.
  await reviewAssessment.waitForCell(LI, 'recTargetPlatform', /^rds$/i);
  expect(await reviewAssessment.cellText(LI, 'recTargetPlatform')).toMatch(
    /^rds$/i,
  );
  await reviewAssessment.waitForCell(LI, 'recLicenseModel', /^li$/i);

  // ── The licence arithmetic ──────────────────────────────────────────────────
  const byomTrail = await reviewAssessment.readTrail(BYOM);
  const liTrail = await reviewAssessment.readTrail(LI);

  expect(
    byomTrail.license,
    'BYOM row prices an unbundled licence',
  ).toBeTruthy();
  expect(liTrail.license, 'LI row prices an unbundled licence').toBeTruthy();
  const byomLicense = byomTrail.license!;
  const liLicense = liTrail.license!;

  // Under BYOM the SQL Server licence is customer-provided: no SQL Server
  // component at all, and AWS publishes no `SQLServer | *-BYOM` rate to charge.
  // The trail says so in words; the parser records it as an explicit zero.
  expect(byomTrail.raw.join('\n')).toContain(
    '[License] SQL Server: not billed by AWS',
  );
  expect(byomLicense.sqlServerPerVCpuHourUSD).toBe(0);
  expect(byomLicense.sqlServerHourlyUSD).toBe(0);

  // Windows still bills per vCPU, and it is the entire licence cost.
  expect(byomLicense.windowsPerVCpuHourUSD).toBeGreaterThan(0);
  expect(byomLicense.windowsHourlyUSD).toBeGreaterThan(0);
  assertClose(
    byomLicense.combinedHourlyUSD,
    byomLicense.windowsHourlyUSD,
    { absTol: 0.0001 },
    'BYOM licence cost is Windows only',
  );
  assertClose(
    byomLicense.windowsHourlyUSD,
    byomLicense.windowsPerVCpuHourUSD * byomLicense.windowsBillableVCpu,
    { absTol: 0.0001 },
    'Windows fee is per billable vCPU',
  );
  assertClose(
    byomLicense.licenseYearlyUSD,
    byomLicense.combinedHourlyUSD * HOURS_PER_YEAR,
    { absTol: 0.5 },
    'yearly licence cost is the hourly rate over a year',
  );

  // And the comparison that justifies the feature: the control row pays a SQL
  // Server licence per vCPU, BYOM does not — at the same published Windows rate.
  expect(liLicense.sqlServerPerVCpuHourUSD).toBeGreaterThan(0);
  expect(byomLicense.windowsPerVCpuHourUSD).toBeCloseTo(
    liLicense.windowsPerVCpuHourUSD,
    6,
  );
  expect(byomLicense.combinedHourlyUSD).toBeLessThan(
    liLicense.combinedHourlyUSD,
  );

  // ── The trail says why ──────────────────────────────────────────────────────
  // Assert the SELECTION-stage lines, not merely that the word BYOM appears
  // anywhere. A bare /BYOM/ was a tautology: the cost stage always prints
  // "[License] SQL Server: not billed by AWS — the customer supplies the
  // license (BYOM / Developer Edition)", which this spec has already asserted
  // above, so the match said nothing about the decision having been made or
  // explained. /Software Assurance/i was no better — it is also in the
  // fallback line "Microsoft Software Assurance is not available…", so it
  // passed on a License Included record too.
  const trail = byomTrail.raw.join('\n');
  // The gates' verdict, naming what was checked — the reviewable part of the
  // decision.
  expect(trail).toContain(
    'All BYOM checks passed (edition, version, no SSRS/SSAS, region and active Software Assurance); proceeding with RDS BYOM',
  );
  // The region/edition probe that fed the verdict, read from published pricing
  // rather than the orderable-options API — and the instance-family gate
  // confirming the class actually recommended is one of the families it found.
  //
  // Derived from the recommendation rather than hardcoding `db.r7i.xlarge`: the
  // class comes from live pricing, so pinning it would make this spec fail on
  // price drift instead of on a regression. Naming the real instance keeps the
  // assertion strong — the family gate has to be about what was recommended.
  // The trail assertions below are built from this, so an empty or not-yet
  // -filled cell makes `family` wrong and fails them confusingly rather than
  // here.
  await reviewAssessment.waitForCell(BYOM, 'recInstanceType', /^db\./i);
  const instanceType = await reviewAssessment.cellText(BYOM, 'recInstanceType');
  const family = instanceType.split('.')[1];
  expect(family, `family parsed from ${instanceType}`).toBeTruthy();
  // Escaped before it reaches a RegExp: `family` is parsed out of a live
  // pricing instance class, so a metacharacter would quietly change the match
  // rather than fail. Alphanumeric today; the assertion should not rely on it.
  const familyPattern = family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  expect(trail).toContain(
    `BYOM is offered for SQL Server Standard in ${FIXTURE_REGION} on instance families:`,
  );
  expect(trail).toMatch(
    new RegExp(
      `BYOM is offered for SQL Server Standard in ${FIXTURE_REGION} on instance families: .*\\b${familyPattern}\\b`,
    ),
  );
  expect(trail).toContain(
    `Recommended instance ${instanceType} is on BYOM-eligible family ${family}; keeping the RDS BYOM recommendation.`,
  );

  // The control row states the opposite verdict, which is what makes the
  // comparison above meaningful rather than two reads of the same outcome.
  expect(liTrail.raw.join('\n')).toContain(
    'Microsoft Software Assurance is not available, so License Mobility cannot be used; falling back to RDS License Included',
  );
});
