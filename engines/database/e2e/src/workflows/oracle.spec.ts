/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 *
 * Phase 1 — Oracle happy path + specialist-issue routing + recovery.
 *
 * Uploads the multi-row Oracle scenario inventory, runs the assessment, and
 * verifies:
 *   1. the workflow routes to "Review assessment issues" (the two RAC /
 *      RDS-unsupported-feature rows fail there);
 *   2. the RAC row's failure reason is the target-selection / specialist branch;
 *   3. resolving those rows two different ways — FIXING one (edit the inventory)
 *      and DE-INCLUDING the other — lets "Re-assess" run with no
 *      exclude-incomplete confirmation, and recovers the workflow to
 *      "Review recommended migration";
 *   4. the fixed row comes back assessed with a real Oracle RDS recommendation
 *      (it was included in the re-assessment), while the de-included row stays
 *      out of it.
 *
 * NOTE on step 3 — this is the behaviour the fix is about. Editing a failing row
 * moves it from "Incomplete" to "Pending assessment", so it no longer counts as
 * unresolved and the "Exclude incomplete assessments?" confirmation does not
 * appear. Before the fix an edit preserved the row's `failure` status, the
 * confirmation always appeared, and answering Yes excluded the very row the user
 * had just fixed — so this spec could only assert recommendations on a row that
 * had passed the first assessment. `reviewIssues.reAssess()` now FAILS if that
 * confirmation shows up.
 *
 * The guard itself is still checked, before anything is resolved
 * (`expectReassessGuarded`, answered No so the task stays open): the point is
 * that it fires for genuinely unresolved rows and only for those.
 *
 * REGION: the Oracle fixtures pin targetAWSRegion=us-west-2. Oracle EE orderable
 * DB instance options (DescribeOrderableDBInstanceOptions for oracle-ee) are
 * region/account-specific — this account has none in us-east-1 but does in
 * us-west-2, so Oracle sizing succeeds there. (SQL Server uses us-east-1.)
 */

import { expect, test } from '../fixtures';
import { fixtures, workflows } from '../helpers/paths';

import { runToAssessment } from '../helpers/flows';

// The identifiers as the engine STORES them, which is what every page and
// `data-testid` carries — not as the CSV writes them.
//
// `oracle-scenarios.csv` writes the CDB/PDB pair with a slash (`RACEXA/PDB1`),
// and the engine rewrites the slash to an underscore on upload and stores it
// that way, so the DataPump dump file named after it and every screen agree
// (`normalizeOracleDbIdentifier`, applied in `discovery.ts`'s CSV parse). The
// CSV deliberately keeps the slashes so that path stays covered; the constants
// below have to be the normalised form or no row matches them.
const RAC = 'RACEXA_PDB1';
const DROP = 'DROPME_PDB1';
const HAPPY = 'HAPPY_PDB1';
const EXPECTED_IDS = [HAPPY, RAC, DROP, 'MULTIAZ_PDB1', 'UPGRADE_PDB1'];

// This spec runs TWO sequential assessment cycles (initial → specialist fix →
// re-assess), each up to ~8 min on the deployed instance (9-row Oracle inventory
// hitting live AWS APIs across regions), plus UI steps — well beyond the default
// per-test timeout. Budget past the sum of both waits (2 × 8 min) so a genuinely
// slow instance hits the assessment poll's own timeout — which says what it was
// waiting for — rather than a bare per-test timeout that says nothing.
test.setTimeout(25 * 60 * 1000);

test('Oracle assessment: specialist-issue routing then recovery to recommendation', async ({
  migrations,
  discovery,
  reviewInventory,
  assessment,
  reviewIssues,
  reviewAssessment,
  tracker,
}) => {
  const { migrationId, outcome } = await runToAssessment({
    migrations,
    discovery,
    reviewInventory,
    assessment,
    tracker,
    workflowName: workflows.oracle,
    migrationName: `e2e-oracle-${Date.now()}`,
    csvPath: fixtures.oracleScenarios,
    expectedIds: EXPECTED_IDS,
  });

  // The RAC/unsupported-feature rows force the workflow to the issues task.
  expect(outcome).toBe('review-issues');

  await migrations.openTask(migrationId, 'Review assessment issues');
  await reviewIssues.waitLoaded();

  // A task page shows the engine's task UI only — the workflow diagram belongs
  // to the migration's Phases tab (asserted at the end of this spec).
  await migrations.expectNoWorkflowDiagram();

  // The RAC row fails specifically in target-selection (specialist branch) —
  // this is environment-independent (no AWS sizing call needed to reach it).
  await reviewIssues.expectStatus(RAC, /incomplete/i);
  await reviewIssues.expectStatus(DROP, /incomplete/i);
  const reason = await reviewIssues.statusReason(RAC);
  expect(reason.toLowerCase()).toMatch(/specialist|target-selection/);

  // With both rows unresolved, Re-assess is guarded. Answer No so the task stays
  // open and the rows can be resolved properly below.
  await reviewIssues.expectExcludeIncompleteEnabled(true);
  await reviewIssues.expectReassessGuarded();

  // Specialist fix: answer "RAC required = No" so the target no longer needs
  // RAC, clear the remaining RDS-unsupported features, and save with the
  // mandatory comment — exercises the edit modal, both its tabs, the comment
  // requirement and the revision write on a row the assessment rejected.
  const modal = await reviewIssues.openEdit(RAC);
  await modal.goToQuestionnaireTab();
  await modal.setField('racRequired', 'No', 'boolean');
  await modal.goToGeneralInfoTab();
  await modal.setField('featureUsage', 'Partitioning', 'text');
  await modal.save('e2e: clear RAC + unsupported features');

  // Correcting the row's data clears its failure and marks it as awaiting the
  // re-assessment, so it is no longer something to exclude.
  await reviewIssues.expectStatus(RAC, /pending/i);

  // The other failing row is resolved the other way: switched to "not included".
  // An explicit exclusion wins regardless of status, so this row must also stop
  // counting as unresolved — without being edited.
  await reviewIssues.setIncluded(DROP, false);
  await reviewIssues.expectStatus(DROP, /incomplete/i);

  // Nothing is unresolved any more, so the exclude action is no longer offered…
  await reviewIssues.expectExcludeIncompleteEnabled(false);
  // …and re-assessing just runs: reAssess() asserts the exclude-incomplete
  // confirmation does NOT appear.
  await reviewIssues.reAssess();

  const recovered = await assessment.waitForOutcome(migrationId, undefined, {
    preferRecommended: true,
  });
  expect(recovered).toBe('review-recommended');

  await migrations.openTask(migrationId, 'Review recommended migration');
  await reviewAssessment.waitLoaded();
  await migrations.expectNoWorkflowDiagram();

  // The FIXED row was included in the re-assessment and now carries a real
  // Oracle RDS recommendation. This is the assertion the old exclude-on-reassess
  // behaviour made impossible.
  await reviewAssessment.waitForCell(RAC, 'recTargetPlatform', /rds/i);
  expect(await reviewAssessment.cellText(RAC, 'recInstanceType')).toMatch(
    /^db\./,
  );

  // A row that passed the first assessment is unaffected by the re-assessment.
  await reviewAssessment.waitForCell(HAPPY, 'recTargetPlatform', /rds/i);
  expect(await reviewAssessment.cellText(HAPPY, 'recInstanceType')).toMatch(
    /^db\./,
  );

  // The de-included row was skipped by the re-assessment: still excluded, and
  // with no recommendation of its own.
  await reviewAssessment.expectIncluded(DROP, false);
  expect(await reviewAssessment.cellText(DROP, 'recInstanceType')).toMatch(
    /^-?$/,
  );

  // The phases view: this phase's details, then its diagram and task timeline.
  await migrations.openPhasesTab(migrationId);
  const details = await migrations.phaseDetails();
  expect(details['Workflow']).toBe(workflows.oracle);
  expect(details['Version']).toMatch(/^\d/);
  expect(details['Execution ID']).toMatch(/[0-9a-f-]{36}/i);
  expect(details['Status']).toBeTruthy();
  expect(Number(details['Tasks executed'])).toBeGreaterThan(0);
});
