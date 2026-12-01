/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ReviewAssessmentInputSchema,
  ReviewAssessmentReportOutputSchema,
  UpdateReviewAssessmentRecordInputSchema,
  SubmitReviewAssessmentOutputSchema,
  ReviewAssessmentTaskStateSchema,
  GetPricingCalculatorEstimateInputSchema,
  GetPricingCalculatorEstimateOutputSchema,
  type IReviewAssessmentTaskState,
} from '../schema/review-assessment.js';
import {
  buildCalculatorEstimate,
  calculatorServiceSlug,
  hasRecommendation,
  regionDisplayName,
  effectiveRegionCode,
} from '../pricing-calculator/estimate-builder.js';
import {
  resolveCalculatorConfig,
  resolveUnbundledLicensing,
} from '../pricing-calculator/calculator-config.js';
import {
  InventoryDataSchema,
  type IInventoryData,
} from '../schema/discovery.js';
import { computeFieldDiff } from '../schema/revision-history.js';
import type { IRevisionMetadata } from '../schema/revision-history.js';
import { mergeRecordPreservingDerivedRecommendations } from '../schema/inventory.js';
import { RECOMMENDATION_OVERRIDE_KEYS } from '../assessment-workflows/types.js';
import {
  appendScopedRevisionMetadata,
  deriveInventoryScope,
  findLatestRevisionIdInScope,
  loadRevision,
  saveRevisionInScope,
} from './inventory-io.js';
import { createTaskStateStore } from './task-state-store.js';
import { applyTablesWithoutKeyEdit } from './tables-without-key.js';
import { applyDmsUnsupportedTypeEdit } from './dms-unsupported-types.js';
import { errorMessage } from '../utils/errors.js';
import { sleep } from '../utils/sleep.js';
import { TRPCError } from '@trpc/server';
import { missingMigrationSchemasProblem } from '../schema/migration-schemas-required.js';
import { checkEditedDbIdentifier } from '../schema/db-identifier.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { promises as fs } from 'fs';
import { join } from 'path';
import { generateJson } from '../llm/generate-json.js';
import { buildReportFacts } from './report-facts.js';
import {
  REPORT_PROSE_SYSTEM_PROMPT,
  buildProsePrompt,
  defaultProse,
  renderReportMarkdown,
  reportProseSchema,
} from './report-render.js';
import {
  toInventoryEntities,
  type InventoryEntity,
} from './inventory-entities.js';

const PROGRESS_INTERVAL_MS = 1_000;

const {
  ensureTasksDir,
  getTaskDir,
  readTaskState,
  writeTaskState,
  updateTaskState,
} = createTaskStateStore<IReviewAssessmentTaskState>('review-assessment');

function getReportFilePath(token: string): string {
  return join(getTaskDir(token), 'report.md');
}

/**
 * Generate a fallback report when AI generation fails.
 */
function generateFallbackReport(
  inventoryData: IInventoryData,
  error: unknown,
): string {
  const recordCount = inventoryData.records.length;
  const migrationId = inventoryData.migrationId;

  return `# Database migration assessment report

## Error notice
An error occurred while generating the AI-powered report. Below is a basic summary of the inventory data.

**Error**: ${errorMessage(error)}

## Inventory summary

- **Migration ID**: ${migrationId}
- **Revision ID**: ${inventoryData.revisionId}
- **Total records**: ${recordCount}
- **Uploaded at**: ${inventoryData.uploadedAt || 'N/A'}
- **Source file**: ${inventoryData.fileName || 'N/A'}

## Records overview

${inventoryData.records
  .slice(0, 10)
  .map((record, idx) => `${idx + 1}. ${JSON.stringify(record, null, 2)}`)
  .join('\n\n')}

${recordCount > 10 ? `\n... and ${recordCount - 10} more records` : ''}

---
*Please review the inventory data manually or retry report generation.*
`;
}

/**
 * Build a markdown recommendation report from the inventory data.
 *
 * Every count/total/table is computed deterministically ({@link buildReportFacts})
 * and rendered in code ({@link renderReportMarkdown}); the model is only asked
 * for the qualitative prose. This guarantees correct numbers — the model corrupts
 * multi-row dollar tables even when handed the exact figures — while keeping an
 * AI-written narrative. If the prose call fails, deterministic default prose is
 * used so the report is still complete and correct.
 */
const PROSE_TIMEOUT_MS = 120_000;

async function generateReportMarkdown(
  inventoryData: IInventoryData,
): Promise<string> {
  try {
    const facts = buildReportFacts(inventoryData);
    let prose = defaultProse(facts);
    try {
      prose = await generateJson(
        REPORT_PROSE_SYSTEM_PROMPT,
        buildProsePrompt(facts),
        reportProseSchema,
        PROSE_TIMEOUT_MS,
      );
    } catch (error) {
      console.warn(
        '[generateReportMarkdown] Prose generation failed; using default prose:',
        error,
      );
    }
    return renderReportMarkdown(facts, prose);
  } catch (error) {
    console.error('[generateReportMarkdown] Error generating report:', error);
    return generateFallbackReport(inventoryData, error);
  }
}

/**
 * Stop the task reporting that a render is in progress.
 *
 * Narrowed to `generating_report` on purpose: a queued run can land long after
 * it was queued, and "anything that isn't completed becomes ready" would let it
 * overwrite a status another flow had set in the meantime — a re-assessment in
 * progress, say. This function's only job is to clear the generating state, so
 * that is the only state it touches.
 */
function finishGenerating(state: IReviewAssessmentTaskState): void {
  if (state.status === 'generating_report') {
    state.status = 'ready';
  }
}

/**
 * Record that a render landed on disk: there IS a report, and this is the
 * revision it covers. Kept separate from {@link finishGenerating} on purpose —
 * a render is worth recording even when a newer revision means the task is not
 * ready yet, and a render that FAILED must not erase the knowledge of a report
 * already on disk from an earlier revision.
 */
function recordRenderedReport(
  state: IReviewAssessmentTaskState,
  revisionId: string | undefined,
  excludedDbIdentifiers: string[],
): void {
  state.reportGenerated = true;
  state.reportRevisionId = revisionId;
  state.reportExcludedDbIdentifiers = excludedDbIdentifiers;
}

/** The databases excluded from the migration, sorted, for comparison. */
export function excludedDbIdentifiersOf(
  records: ReadonlyArray<{ dbIdentifier?: string; included?: boolean }>,
): string[] {
  return records
    .filter((r) => r.included === false)
    .map((r) => r.dbIdentifier ?? '')
    .sort();
}

/**
 * Mark the task as generating a fresh report. Returns false, changing nothing,
 * for a submitted task, so a late regeneration can never reopen one.
 *
 * Deliberately does NOT clear `reportGenerated`. That flag means "a report
 * exists on disk", which stays true while a new one is being rendered —
 * clearing it would throw away the only record of the existing report, so a
 * failed render would leave the task `ready` with nothing to show even though
 * `reportRevisionId` still names a perfectly good file. Whether a render is in
 * progress is `status`; whether the report is up to date is
 * `reportRevisionId === currentRevisionId`. Those two answer everything
 * without a third, destructive flag.
 */
function beginReportGeneration(state: IReviewAssessmentTaskState): boolean {
  if (state.status === 'completed') return false;
  state.status = 'generating_report';
  return true;
}

// One report generation per token at a time, chained in request order, so two
// runs never write report.md concurrently.
const reportGenerationChains = new Map<string, Promise<void>>();

// Runs queued for a token and not yet finished, including the one executing.
// Used only to decide whether a run that cannot produce a report should settle
// the task or leave it to whoever is behind it — a liveness hint, never a
// correctness input. If it is ever wrong (a restart loses it) the error is in
// the safe direction: the run settles, so nobody is left on a spinner.
const outstandingRuns = new Map<string, number>();

function countRun(token: string, delta: number): void {
  const next = (outstandingRuns.get(token) ?? 0) + delta;
  if (next > 0) outstandingRuns.set(token, next);
  else outstandingRuns.delete(token);
}

/** Another run is already queued behind the one calling this. */
function hasLaterRunQueued(token: string): boolean {
  return (outstandingRuns.get(token) ?? 0) > 1;
}

/**
 * Queue a report generation for `token`, serialized behind any already-queued
 * one.
 *
 * Fire-and-forget: the returned promise never rejects (the generator swallows
 * its own errors), and is exposed only so tests can await the chain.
 */
export function queueReportGeneration(token: string): Promise<void> {
  countRun(token, 1);
  const next = (reportGenerationChains.get(token) ?? Promise.resolve()).then(
    () => generateRecommendationReport(token),
  );
  reportGenerationChains.set(token, next);
  // Drop the entries once the chain drains, so a long-lived process doesn't
  // accumulate one per task token.
  void next.then(() => {
    countRun(token, -1);
    if (reportGenerationChains.get(token) === next) {
      reportGenerationChains.delete(token);
    }
  });
  return next;
}

/** Give up after this many re-renders; see the loop in the generator. */
const MAX_REPORT_ATTEMPTS = 5;

/**
 * Generate report.md for the task's *current* inventory revision and record
 * which revision it covers.
 *
 * Freshness is a persisted fact: `reportRevisionId` is the revision the file on
 * disk was rendered from, so a report is stale exactly when it differs from
 * `currentRevisionId`. Both live in the task state, and the comparison happens
 * inside the {@link updateTaskState} mutator — which the store serializes per
 * token — so deciding and recording are one step.
 *
 * Earlier versions tracked this with an in-memory generation counter that each
 * run compared itself against. Every window that opened between bumping the
 * counter and persisting the matching state had to be closed by hand, and the
 * counter could still drift from the stored state — a failed state write, or a
 * restart, left a reservation that nothing would ever satisfy and the task
 * generating forever. Comparing revisions removes the second source of truth,
 * and with it that whole class of bug.
 *
 * If the revision moves while this run is rendering, the run does not abandon
 * its turn: it loops and renders the new one. So an edit landing mid-render
 * self-heals instead of leaving the task waiting for a generation nobody
 * queued. A run that finds the report already current returns immediately,
 * which makes a redundant queued run free.
 *
 * The LAST run for a token always leaves the task out of `generating_report`,
 * even if its render failed, so the user is never stuck watching a spinner. A
 * run with another queued behind it leaves the status alone — a render really
 * is still pending, and clearing it would advertise `ready` before that run
 * had started.
 *
 * One thing this cannot promise: that a `ready` task's report covers the
 * current inventory. A render can fail outright, so the report on disk may be
 * the previous revision's — which is why `reportRevisionId` is recorded and
 * why the review screen compares it (`isReportOutdated` in the pilet), warns,
 * and asks for confirmation before finalizing on it. The task state says
 * whether a render is pending; it does not claim the report is current.
 */
export async function generateRecommendationReport(
  token: string,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_REPORT_ATTEMPTS; attempt += 1) {
    let rendered: {
      target?: string;
      excluded: string[];
      ok: boolean;
      /** Where the render is parked until the mutator accepts it. */
      pendingPath?: string;
    };
    try {
      const state = await readTaskState(token);
      const target = state.currentRevisionId;

      if (state.reportGenerated && state.reportRevisionId === target) {
        // Another run in the chain already covered this revision — nothing to
        // render. Still settle the status: an earlier run may have recorded its
        // render and then failed to write the status, and returning here would
        // leave the user on a spinner nothing else is going to clear.
        //
        // Re-checked inside the mutator, not out here: between the read above
        // and the write, an inclusion edit can save a new revision, set
        // `generating_report` and queue the next run. Settling unconditionally
        // would then advertise `ready` with the report covering the OLD
        // inclusion set while that render is still pending.
        await settleIfReportCurrent(token);
        return;
      }

      console.log(
        `[ReviewAssessment] Generating recommendation report for token ${token} (revision ${target ?? 'none'}, attempt ${attempt})...`,
      );

      // A revision that cannot be loaded is a FAILED render, not a successful
      // empty one. Swallowing it here used to write the placeholder below over
      // report.md and record it as covering `target` — replacing a good report
      // from an earlier revision, and making every later queued run take the
      // "already covered" exit, so the task settled `ready` on an empty report
      // the user could finalize. Let it reach the outer catch instead.
      // (`generateReportMarkdown` handles its own failures and always returns
      // markdown, so only the load can throw here.)
      //
      // The placeholder is still correct for a task that genuinely has no
      // inventory revision yet — nothing failed, there is simply nothing to
      // report on.
      let excluded: string[] = [];
      let markdown: string;
      if (target) {
        const inventory = await loadRevision(state.migrationId, target);
        excluded = excludedDbIdentifiersOf(
          inventory.records as ReadonlyArray<{
            dbIdentifier?: string;
            included?: boolean;
          }>,
        );
        markdown = await generateReportMarkdown(inventory);
      } else {
        markdown =
          '# Database migration assessment report\n\nNo inventory data available.\n';
      }

      // Render into a temp file and let the mutator below decide whether it is
      // still wanted, moving it into place only if so.
      //
      // The decision has to be made under the store's per-token serialization:
      // a plain read followed by a write leaves a window in which the task can
      // be finalized, or the inventory can move, between deciding and writing.
      // A rename cannot happen inside a mutator (they are synchronous), so the
      // order is: write aside, decide and record under serialization, then
      // swap. The state and the file therefore never disagree about which
      // report is the current one.
      const taskDir = getTaskDir(token);
      await fs.mkdir(taskDir, { recursive: true });
      const pendingPath = `${getReportFilePath(token)}.pending`;
      await fs.writeFile(pendingPath, markdown, 'utf-8');
      rendered = { target, excluded, ok: true, pendingPath };
    } catch (error) {
      console.error(
        `[ReviewAssessment] Error generating recommendation report for token ${token}:`,
        error,
      );
      rendered = { target: undefined, excluded: [], ok: false };
    }

    // A render that produced nothing records nothing. Whether it also settles
    // the task depends on who is behind it: settling while a newer run is
    // queued would advertise `ready` before that run has even started, and
    // nothing puts the status back — so the user could finalize mid-render and
    // the run would then rewrite report.md underneath them. Leaving the status
    // alone is correct in that case, because a render really is still pending.
    if (!rendered.ok) {
      if (hasLaterRunQueued(token)) {
        console.log(
          `[ReviewAssessment] Report render failed for token ${token}; a newer run is queued and will settle it`,
        );
        return;
      }
      await settleQuietly(token);
      return;
    }

    // Recording the render and declaring the task ready are two decisions:
    //  - a successful render is ALWAYS recorded, even if the revision has since
    //    moved, so no completed report is ever thrown away;
    //  - the task only becomes `ready` once the recorded report covers the
    //    revision the table is showing, so a report for a different inclusion
    //    set is never advertised as the current one.
    // Both happen in one mutator, which the store serializes per token.
    let settled = false;
    let accepted = false;
    try {
      await updateTaskState(token, (state) => {
        // Two reasons not to take this render, both decided here rather than
        // before the render so nothing can slip in between:
        //  - the task was finalized on a different revision, so this report is
        //    not the one the user submitted;
        //  - a report is already recorded and this render is for an older
        //    revision, so taking it would replace something better.
        const notTheSubmittedReport =
          state.status === 'completed' &&
          rendered.target !== state.submittedRevisionId;
        const wouldDisplaceBetter =
          state.currentRevisionId !== rendered.target && state.reportGenerated;
        if (notTheSubmittedReport || wouldDisplaceBetter) return;

        recordRenderedReport(state, rendered.target, rendered.excluded);
        accepted = true;
        if (state.reportRevisionId === state.currentRevisionId) {
          finishGenerating(state);
          settled = true;
        }
      });
    } catch (error) {
      console.error(
        `[ReviewAssessment] Could not record report outcome for token ${token}:`,
        error,
      );
      await discardPendingReport(rendered.pendingPath);
      // The render is done but its outcome could not be stored. Best-effort
      // clear of `generating_report`, or the spinner never stops — the
      // "always leaves the task out of generating_report" guarantee above is
      // only true if this path honours it too.
      await settleQuietly(token);
      return;
    }

    if (accepted && rendered.pendingPath) {
      await fs.rename(rendered.pendingPath, getReportFilePath(token));
      console.log(
        `[ReviewAssessment] Report written for token ${token} (revision ${rendered.target ?? 'none'})`,
      );
    } else {
      await discardPendingReport(rendered.pendingPath);
      console.log(
        `[ReviewAssessment] Discarded a render for token ${token}: the task has moved on`,
      );
    }

    if (settled) {
      console.log(
        `[ReviewAssessment] Recommendation report ready for token ${token}`,
      );
      return;
    }

    console.log(
      `[ReviewAssessment] Inventory changed while rendering for token ${token}; re-rendering`,
    );
  }

  // The revision kept moving faster than the report could be rendered. Stop
  // re-rendering and settle on the last render, which is recorded and on disk:
  // a report one revision behind, shown, beats a spinner that never stops. The
  // next inclusion change queues a fresh run.
  console.warn(
    `[ReviewAssessment] Gave up re-rendering the report for token ${token} after ${MAX_REPORT_ATTEMPTS} attempts`,
  );
  // Same rule as a failed render: if something is queued behind, let it try
  // rather than advertising a report it is about to replace.
  if (!hasLaterRunQueued(token)) await settleQuietly(token);
}

/** Remove a render the mutator declined, ignoring a file that isn't there. */
async function discardPendingReport(path: string | undefined): Promise<void> {
  if (!path) return;
  await fs.rm(path, { force: true }).catch(() => {});
}

/**
 * Settle the task only if the report on disk still covers the current
 * revision — compare-and-set, decided inside the mutator so an edit landing
 * between the decision and the write cannot slip past it.
 */
async function settleIfReportCurrent(token: string): Promise<void> {
  try {
    await updateTaskState(token, (state) => {
      if (state.reportRevisionId === state.currentRevisionId) {
        finishGenerating(state);
      }
    });
  } catch (error) {
    console.error(
      `[ReviewAssessment] Could not settle report state for token ${token}:`,
      error,
    );
  }
}

/**
 * Best-effort "stop showing a spinner": take the task out of
 * `generating_report` and swallow any failure. Used on every path that ends a
 * run without a recorded outcome.
 */
async function settleQuietly(token: string): Promise<void> {
  try {
    await updateTaskState(token, finishGenerating);
  } catch (error) {
    console.error(
      `[ReviewAssessment] Could not settle report state for token ${token}:`,
      error,
    );
  }
}

/**
 * reviewAssessment - User task initiator.
 * Entered after a successful assessment (no failures).
 * Kicks off a background recommendation report generation,
 * then waits for user to review, optionally edit, and submit.
 */
export const reviewAssessment = publicProcedure
  .input(ReviewAssessmentInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, activityId } = opts.input;

    await ensureTasksDir();

    const scope = deriveInventoryScope(activityId);
    const latestRevisionId = await findLatestRevisionIdInScope(
      migrationId,
      scope,
    );

    const taskState: IReviewAssessmentTaskState = {
      migrationId,
      activityId,
      callback,
      createdAt: new Date().toISOString(),
      status: 'generating_report',
      currentRevisionId: latestRevisionId,
      originalRevisionId: latestRevisionId,
      reportGenerated: false,
      inventoryEdited: false,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[ReviewAssessment] Created task ${token} for migration ${migrationId}, activity ${activityId}, scope ${scope ?? '(root)'}`,
    );

    queueReportGeneration(token);

    return {};
  });

/**
 * Get the current state of a reviewAssessment task.
 */
export const getReviewAssessmentState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_assessment_state',
      description:
        'Get the current state of a review-assessment task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ReviewAssessmentTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }
  });

/**
 * Get inventory data for the review assessment task.
 */
export const getReviewAssessmentInventory = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_assessment_inventory',
      description: 'Get the inventory data for a review-assessment task.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(InventoryDataSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let taskState: IReviewAssessmentTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No inventory data available yet',
      });
    }
    return loadRevision(taskState.migrationId, taskState.currentRevisionId);
  });

/**
 * Build an AWS Pricing Calculator estimate document for a single recommendation
 * record so the pilet can POST it (from the browser) to the calculator's public
 * `saveAs` endpoint and open the prefilled estimate. Derived on demand from the
 * current revision — never persisted (avoids coupling saved revisions to the
 * calculator's undocumented, versioned schema and re-deriving on lever overrides).
 */
export const getPricingCalculatorEstimate = publicProcedure
  .input(GetPricingCalculatorEstimateInputSchema)
  .output(GetPricingCalculatorEstimateOutputSchema)
  .query(async (opts) => {
    const { token, recordIndex } = opts.input;
    let taskState: IReviewAssessmentTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No inventory data available yet',
      });
    }
    const inventory = await loadRevision(
      taskState.migrationId,
      taskState.currentRevisionId,
    );
    const record = inventory.records[recordIndex];
    if (!record) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `No record at index ${recordIndex}`,
      });
    }
    // Resolve the calculator's own endpoints + form schema (self-healing, with
    // last-known-good fallbacks). Fetching these PUBLIC config files sends no
    // customer data; the actual saveAs POST still happens in the browser.
    const config = await resolveCalculatorConfig();
    const slug = calculatorServiceSlug(record, config);
    if (!hasRecommendation(record)) {
      return {
        estimate: null,
        slug,
        saveAsEndpoint: config.saveAsEndpoint,
      };
    }
    // The calculator only accepts Unbundled Licensing = TRUE for instance types
    // it prices with separately-billed licensing. Resolve against the calculator's
    // own data so we never send an unsupported TRUE (which errors on load); if the
    // assessment marked it unbundled but the instance isn't TRUE-capable there, we
    // send FALSE. SQL Server only; harmless (ignored) for Oracle.
    const unbundledOverride =
      record.sourceEngine === 'sqlserver'
        ? await resolveUnbundledLicensing(
            (record as { recUnbundledLicensing?: boolean })
              .recUnbundledLicensing === true,
            record.recInstanceType,
            regionDisplayName(effectiveRegionCode(record)),
          )
        : false;
    const estimate = buildCalculatorEstimate(
      record,
      new Date().toISOString(),
      config,
      { unbundledOverride },
    );
    return {
      estimate: estimate as unknown as Record<string, unknown>,
      slug,
      saveAsEndpoint: config.saveAsEndpoint,
    };
  });

/**
 * Get the generated recommendation report markdown for a review assessment task.
 */
export const getReviewAssessmentReport = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_assessment_report',
      description:
        'Get the generated recommendation report markdown for a review-assessment task.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ReviewAssessmentReportOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;

    let taskState: IReviewAssessmentTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }

    if (!taskState.reportGenerated) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Report has not been generated yet',
      });
    }

    const reportPath = getReportFilePath(token);
    try {
      const markdown = await fs.readFile(reportPath, 'utf-8');
      return { markdown };
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Report file not found',
      });
    }
  });

/**
 * Update a single inventory record during review. Creates a new revision.
 * Tracks whether inventory input fields were edited (triggers re-assessment)
 * vs assessment output fields (does not trigger re-assessment).
 */
export const updateReviewAssessmentRecord = publicProcedure
  .input(UpdateReviewAssessmentRecordInputSchema)
  .mutation(async (opts) => {
    const { token, recordIndex, editSection, comment, resolvedField } =
      opts.input;

    let taskState: IReviewAssessmentTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }

    if (taskState.status === 'completed') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task has already been completed',
      });
    }

    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'No inventory data available yet',
      });
    }

    const currentData = await loadRevision(
      taskState.migrationId,
      taskState.currentRevisionId,
    );

    if (recordIndex < 0 || recordIndex >= currentData.records.length) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Record index ${recordIndex} out of range (0-${currentData.records.length - 1})`,
      });
    }

    const checked = checkEditedDbIdentifier(
      currentData.records,
      recordIndex,
      opts.input.record,
    );
    if (checked.problem !== undefined) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: checked.problem });
    }
    const { record } = checked;
    const oldRecord = currentData.records[recordIndex];
    // Discard edits to derived recommendation fields: they are recomputed from
    // the lever fields on every re-assessment, so persisting a manual value
    // would be misleading (it silently gets overwritten). Only lever
    // recommendation fields and inventory inputs from the incoming record stick.
    const sanitizedRecord = mergeRecordPreservingDerivedRecommendations(
      oldRecord,
      applyDmsUnsupportedTypeEdit(
        oldRecord,
        applyTablesWithoutKeyEdit(oldRecord, record),
      ),
    );

    const updatedRecords = [...currentData.records];
    updatedRecords[recordIndex] = sanitizedRecord;

    const scope = deriveInventoryScope(taskState.activityId);
    const { revisionId } = await saveRevisionInScope(
      taskState.migrationId,
      updatedRecords,
      currentData.fileName,
      scope,
    );

    // Compute field diff against the sanitized record (what was actually
    // persisted) so discarded derived-recommendation edits don't pollute the
    // history or falsely trigger a re-assessment.
    const changes = computeFieldDiff(oldRecord, sanitizedRecord);
    // Force a change entry for the resolved field even if value is unchanged
    if (resolvedField && !changes.some((c) => c.fieldKey === resolvedField)) {
      const currentVal = (sanitizedRecord as Record<string, unknown>)[
        resolvedField
      ];
      changes.push({
        fieldKey: resolvedField,
        previousValue: currentVal,
        newValue: currentVal,
      });
    }
    if (changes.length > 0) {
      const metadata: IRevisionMetadata = {
        revisionId,
        timestamp: new Date().toISOString(),
        editSource: 'manual',
        comment,
        recordChanges: [
          {
            recordIndex,
            dbIdentifier: sanitizedRecord.dbIdentifier,
            changes,
          },
        ],
      };
      await appendScopedRevisionMetadata(
        taskState.migrationId,
        metadata,
        scope,
      );
    }

    // Track edits that should trigger a re-assessment. Two cases:
    // 1. An inventory *input* field was edited (editSection === 'inventory').
    // 2. A recommendation *lever* field was manually overridden — those values
    //    are fed back into the next assessment pass as fixed inputs, so a
    //    re-assess is required for the override to take effect and cascade.
    const overrodeLeverField = changes.some(
      (c) => c.fieldKey in RECOMMENDATION_OVERRIDE_KEYS,
    );

    // Excluding (or re-including) a database changes what the recommendation
    // report covers — its totals, readiness mix and per-database mapping all
    // scope to the included set — so the report is regenerated. Deliberately
    // NOT an `inventoryEdited` edit: that flag forces a full re-assessment and
    // disables "Finalize assessment", and the point of the exclusion switch is
    // to drop a successfully-assessed database without re-running anything.
    const changedInclusion = changes.some((c) => c.fieldKey === 'included');

    let beganGenerating = false;
    const updated = await updateTaskState(token, (state) => {
      // Re-checked here, not only at the top of the procedure: everything in
      // between is asynchronous, so the task can be finalized while this edit
      // is being saved. Moving `currentRevisionId` afterwards would unfreeze a
      // submitted task's revision — which submit relies on staying put — and
      // let a late render be accepted for a revision nobody submitted.
      // Throwing aborts the write (see createTaskStateStore); the revision
      // already saved is simply never referenced.
      if (state.status === 'completed') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Task has already been completed',
        });
      }
      state.currentRevisionId = revisionId;
      if (editSection === 'inventory' || overrodeLeverField) {
        state.inventoryEdited = true;
      }
      if (changedInclusion) beganGenerating = beginReportGeneration(state);
    });

    // Queued only after the new state is durably written. Nothing is reserved
    // in memory, so a failed write leaves no dangling claim: the state on disk
    // still names the revision whose report is current, and whichever run gets
    // there next renders exactly that.
    const reportRegenerating = beganGenerating;
    if (beganGenerating) queueReportGeneration(token);

    console.log(
      `[ReviewAssessment] Updated record ${recordIndex} (section: ${editSection}), new revision ${revisionId}${
        reportRegenerating ? ' — regenerating report (inclusion changed)' : ''
      }`,
    );

    return {
      revisionId,
      recordCount: updatedRecords.length,
      inventoryEdited: updated.inventoryEdited,
      reportRegenerating,
    };
  });

/**
 * Reset inventory edits — restores the inventory to the original revision
 * and clears the inventoryEdited flag.
 */
export const resetReviewAssessmentInventory = publicProcedure
  .input(TaskTokenInputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;

    let taskState: IReviewAssessmentTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });
    }

    if (taskState.status === 'completed') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task has already been completed',
      });
    }

    if (!taskState.originalRevisionId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'No original revision to reset to',
      });
    }

    const originalRevisionId = taskState.originalRevisionId;
    await updateTaskState(token, (state) => {
      state.currentRevisionId = originalRevisionId;
      state.inventoryEdited = false;
    });

    console.log(
      `[ReviewAssessment] Reset inventory to original revision ${originalRevisionId} for token ${token}`,
    );

    return { revisionId: originalRevisionId, inventoryEdited: false };
  });

/**
 * Submit review assessment - completes the user task.
 * Reports inventoryEdited to MAT so the workflow can decide
 * whether to loop back to assessment or proceed to generate IaC.
 */
export const submitReviewAssessment = publicProcedure
  .input(TaskTokenInputSchema)
  .output(SubmitReviewAssessmentOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;

    const noInventoryError = () =>
      new TRPCError({
        code: 'BAD_REQUEST',
        message: 'No inventory data available yet.',
      });
    const notFoundError = () =>
      new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment task not found for token: ${token}`,
      });

    // Finalizing hands the migration on to the waves, where an inventory can
    // no longer be edited, so a database whose IaC cannot be generated there
    // is refused here, while it can still be fixed. Checked before the task
    // is claimed, so a refused finalize leaves it open. A re-assessment
    // (inventoryEdited) is not refused: it is how the fix is applied. The
    // check fails closed: a state or revision that cannot be read refuses the
    // finalize rather than skipping the check.
    const pending = await readTaskState(token).catch((err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw notFoundError();
      }
      console.error(
        `[ReviewAssessment] Could not read the task state of token ${token}: ${err}`,
      );
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message:
          'The review task could not be read to check it before finalizing. Try again.',
      });
    });
    let checkedRevisionId: string | undefined;
    if (
      pending.status !== 'completed' &&
      !pending.inventoryEdited &&
      pending.currentRevisionId
    ) {
      checkedRevisionId = pending.currentRevisionId;
      const revision = await loadRevision(
        pending.migrationId,
        checkedRevisionId,
      ).catch((err) => {
        console.error(
          `[ReviewAssessment] Could not read revision ${checkedRevisionId} to check migration schemas: ${err}`,
        );
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message:
            'The inventory could not be read to check it before finalizing. Try again.',
        });
      });
      const problem = missingMigrationSchemasProblem(revision.records);
      if (problem) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: problem });
      }
    }

    // Claiming the task and recording the revision to submit happen in one
    // mutation so a double submit cannot fire the callback twice, and so the
    // reported inventoryEdited is read atomically with the claim.
    let claimed: IReviewAssessmentTaskState;
    try {
      claimed = await updateTaskState(token, (state) => {
        if (state.status === 'completed') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Task already completed`,
          });
        }
        if (!state.currentRevisionId) throw noInventoryError();
        // A finalize goes through only for the revision checked above. Two
        // changes can make it something else while the check ran, neither of
        // which marks an edit: including or excluding a database moves the
        // revision, and Undo edits clears the mark and restores the original
        // revision after a re-assessment skipped the check. An edit that did
        // mark the inventory goes back to the assessment, so it needs no check.
        if (
          !state.inventoryEdited &&
          state.currentRevisionId !== checkedRevisionId
        ) {
          throw new TRPCError({
            code: 'CONFLICT',
            message:
              'The inventory changed while the assessment was being finalized. Review it and finalize again.',
          });
        }
        state.status = 'completed';
        state.submittedRevisionId = state.currentRevisionId;
      });
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw notFoundError();
    }

    const inventoryRevisionId = claimed.submittedRevisionId;
    if (!inventoryRevisionId) throw noInventoryError();
    const inventoryEdited = claimed.inventoryEdited ?? false;

    // Map the current inventory to the platform inventory contract. Records that
    // assessed successfully are `assessed`; any that failed stay `discovered`.
    let entities: InventoryEntity[] = [];
    try {
      const inventoryData = await loadRevision(
        claimed.migrationId,
        inventoryRevisionId,
      );
      entities = toInventoryEntities(
        inventoryData.records as Array<Record<string, unknown>>,
        'discovered',
      );
    } catch (err) {
      console.warn(
        `[ReviewAssessment] Could not build entities from inventory: ${err}`,
      );
    }

    console.log(
      `[ReviewAssessment] Submitted revision ${inventoryRevisionId} for migration ${claimed.migrationId}, inventoryEdited=${inventoryEdited}, entities=${entities.length}`,
    );

    // Call back to MAT with the result, including entities for the migration-workflow contract
    try {
      const response = await fetch(claimed.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'success',
          output: {
            inventoryRevisionId,
            inventoryEdited,
            entities,
          },
        }),
      });

      if (!response.ok) {
        console.error(
          `[ReviewAssessment] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(
          `[ReviewAssessment] Callback successful for token ${token}`,
        );
      }
    } catch (error) {
      console.error(
        `[ReviewAssessment] Callback error for token ${token}:`,
        error,
      );
    }

    return {
      status: 'completed',
      inventoryRevisionId,
      inventoryEdited,
    };
  });

/**
 * reviewAssessmentProgress - tRPC subscription that polls task state.
 * Used by the pilet to detect when the recommendation report is ready.
 */
export const reviewAssessmentProgress = publicProcedure
  .input(TaskTokenInputSchema)
  .subscription(async function* (opts) {
    const { token } = opts.input;

    while (true) {
      let state: IReviewAssessmentTaskState;
      try {
        state = await readTaskState(token);
      } catch {
        yield {
          status: 'generating_report' as const,
          reportGenerated: false,
        };
        await new Promise((resolve) =>
          setTimeout(resolve, PROGRESS_INTERVAL_MS),
        );
        continue;
      }

      yield {
        status: state.status,
        reportGenerated: state.reportGenerated ?? false,
      };

      // If ready or completed, stop polling
      if (state.status === 'ready' || state.status === 'completed') {
        return;
      }

      await sleep(PROGRESS_INTERVAL_MS);
    }
  });
