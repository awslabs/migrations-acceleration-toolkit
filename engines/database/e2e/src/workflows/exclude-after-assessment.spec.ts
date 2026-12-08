/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Excluding a successfully-assessed database on "Review recommended migration".
 *
 * A database can turn out to be out of scope for reasons the assessment cannot
 * know about, after it has already assessed cleanly. This spec drives the whole
 * switch-off story on the review screen:
 *
 *   1. every row offers the include/exclude switch, enabled, switched on;
 *   2. switching one off marks the row off (dimmed) WITHOUT removing it, and
 *      regenerates the recommendation report so its figures cover only the
 *      databases still in scope;
 *   3. switching it back on regenerates the report again — the choice is free
 *      to change as many times as the user likes before finalizing;
 *   4. after Finalize assessment the switches are greyed out and the excluded
 *      databases are gone from wave planning, while the rest are all there.
 *
 * The report assertion keys off the deterministic exclusion note the renderer
 * emits ("N database(s) were excluded from this migration on review") plus the
 * "Databases" object count, NOT the model-written prose — those are computed in
 * code, so they prove both that a regeneration happened and that it was scoped
 * correctly.
 *
 * SQL Server is used because its scenario inventory assesses cleanly end to end
 * and lands straight on "Review recommended migration" (us-east-1); the Oracle
 * fixtures deliberately route through the specialist-issues task first.
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { runToAssessment } from '../helpers/flows';

/**
 * Every server in `sqlserver-scenarios.csv`, in fixture order. The report's
 * object counts are asserted against `length`, so a row added to the fixture
 * has to be added here too — otherwise this reads the new row as a count that
 * drifted.
 */
const ALL_DBS = [
  'SQL-HAPPY-01',
  'SQL-BYOM-01',
  'SQL-DEV-01',
  'SQL-MULTIAZ-01',
  'SQL-SMALL-01',
  'SQL-ENT-01',
  'SQL-CUSTOM-01',
];
/** The database switched off, then back on, then off again for good. */
const DROPPED = 'SQL-SMALL-01';
/** A second exclusion, so the count in the report has to move twice. */
const ALSO_DROPPED = 'SQL-DEV-01';
const KEPT = ALL_DBS.filter((db) => db !== DROPPED && db !== ALSO_DROPPED);

const EXCLUSION_NOTE = /(\d+) database\(s\) were excluded from this migration/;

/**
 * The "Databases" row of the report's object-count table.
 *
 * Anchored to a whole line, because this runs against the rendered report's
 * full text — which includes the model-written executive summary. An unanchored
 * match takes the first hit anywhere, so prose like "Databases 2019 ..." ahead
 * of the table would be read as the count, quietly asserting the wrong number
 * in a spec whose whole premise is keying off deterministic content. A second
 * matching line is treated as a failure rather than silently taking the first.
 */
function reportedDatabaseCount(reportText: string): number {
  // Tolerates the rendered table row ("Databases\t5") and a raw markdown row
  // ("| Databases | 5 |"), but not a number appearing mid-sentence.
  const rows = [
    ...reportText.matchAll(/^[ \t|]*Databases[ \t|]+([\d,]+)[ \t|]*$/gm),
  ];
  if (rows.length !== 1) {
    throw new Error(
      `expected exactly one "Databases <count>" row in the report, found ${rows.length}:\n${reportText}`,
    );
  }
  return Number(rows[0][1].replace(/,/g, ''));
}

function excludedCount(reportText: string): number {
  const note = reportText.match(EXCLUSION_NOTE);
  return note ? Number(note[1]) : 0;
}

// One live assessment (6 SQL Server rows against the real AWS pricing/sizing
// APIs) plus three report regenerations, each waiting on a model prose call.
test.setTimeout(25 * 60 * 1000);

test('a successfully-assessed database can be excluded, regenerating the report, and never reaches wave planning', async ({
  migrations,
  discovery,
  reviewInventory,
  assessment,
  reviewAssessment,
  planWaves,
  tracker,
}) => {
  const { migrationId, outcome } = await runToAssessment({
    migrations,
    discovery,
    reviewInventory,
    assessment,
    tracker,
    workflowName: workflows.sqlServer,
    migrationName: `e2e-exclude-${Date.now()}`,
    csvPath: fixtures.sqlServerScenarios,
    expectedIds: ALL_DBS,
  });
  expect(outcome).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();

  // ── 1. Every row offers the switch, on and operable ────────────────────────
  for (const db of ALL_DBS) {
    await reviewAssessment.expectIncluded(db, true);
    await reviewAssessment.expectIncludeEditable(db, true);
  }

  const baseline = await reviewAssessment.waitForReport();
  expect(reportedDatabaseCount(baseline)).toBe(ALL_DBS.length);
  expect(excludedCount(baseline)).toBe(0);

  // ── 2. Switching one off marks it off and regenerates the report ───────────
  await reviewAssessment.setIncluded(DROPPED, false);
  await reviewAssessment.expectIncluded(DROPPED, false);
  // Marked off, not removed: the row — and its recommendation — are still there.
  await expect(
    reviewAssessment.rowIdentifierCell(DROPPED),
    'the excluded row should stay on screen',
  ).toBeVisible();
  await reviewAssessment.expectRowDimmed(DROPPED);
  expect(await reviewAssessment.cellText(DROPPED, 'recInstanceType')).toMatch(
    /^db\./,
  );

  const afterOne = await reviewAssessment.waitForReportChanged(baseline);
  expect(excludedCount(afterOne)).toBe(1);
  expect(reportedDatabaseCount(afterOne)).toBe(ALL_DBS.length - 1);

  // ── 3. Switching it back on regenerates again ─────────────────────────────
  await reviewAssessment.setIncluded(DROPPED, true);
  await reviewAssessment.expectIncluded(DROPPED, true);
  const afterRestore = await reviewAssessment.waitForReportChanged(afterOne);
  expect(excludedCount(afterRestore)).toBe(0);
  expect(reportedDatabaseCount(afterRestore)).toBe(ALL_DBS.length);

  // …and so does excluding two of them.
  await reviewAssessment.setIncluded(DROPPED, false);
  const afterSecond = await reviewAssessment.waitForReportChanged(afterRestore);
  await reviewAssessment.setIncluded(ALSO_DROPPED, false);
  const afterBoth = await reviewAssessment.waitForReportChanged(afterSecond);
  expect(excludedCount(afterBoth)).toBe(2);
  expect(reportedDatabaseCount(afterBoth)).toBe(ALL_DBS.length - 2);

  // ── 4. Finalize: switches lock, excluded databases leave the migration ────
  await reviewAssessment.finalize();
  // Wait for the screen to re-render as read-only before reading the switches:
  // finalize() returns on the submit response, which lands just before the
  // task-state refetch flips the table.
  await reviewAssessment.waitFinalized();

  for (const db of ALL_DBS) {
    await reviewAssessment.expectIncludeEditable(db, false);
  }
  // The record of what was excluded survives finalizing.
  await reviewAssessment.expectIncluded(DROPPED, false);
  await reviewAssessment.expectIncluded(ALSO_DROPPED, false);
  await reviewAssessment.expectIncluded(KEPT[0], true);

  await planWaves.goto(migrationId);
  // Membership is asserted against the migration API: the rendered rows
  // paginate at 10 and the per-row ids disappear once a wave starts, so the DOM
  // cannot prove absence. The rendered wave count is checked too, so the page
  // is shown to agree with the data.
  await planWaves.expectPlannedEntities({
    migrationId,
    expected: KEPT,
    absent: [DROPPED, ALSO_DROPPED],
  });
  await planWaves.expectRenderedWaveCounts([KEPT.length]);
});
