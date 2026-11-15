/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type Page } from '@playwright/test';

export type AssessmentOutcome = 'review-recommended' | 'review-issues';

/**
 * Waits for an assessment to finish. The assessment runs asynchronously with a
 * multi-minute simulated delay, so we poll the migration board (re-navigating to
 * refresh task state) until either the success task ("Review Recommended
 * Migration") or the failure task ("Review assessment issues") appears.
 */
export class AssessmentPage {
  constructor(private readonly page: Page) {}

  // Board task names — BPMN uses newlines in the labels, which render as spaces;
  // match loosely on the significant words.
  private readonly reviewRecommended = /review\s+recommended\s+migration/i;
  private readonly reviewIssues = /review\s+assessment\s+issues/i;

  /**
   * Poll the board until a review task appears and return which one.
   *
   * `preferRecommended` (used after a re-assessment): a just-triggered re-assess
   * leaves the previous "Review assessment issues" card on the board for a beat
   * while the new assessment runs, so returning on the first sighting would read
   * a stale outcome. When set, we keep polling through a transient issues card
   * and only return `review-issues` if the recommended task has NOT appeared by
   * the time the deadline is reached.
   */
  async waitForOutcome(
    migrationId: string,
    // Default 8 min: on the deployed instance a multi-row assessment (e.g. the
    // 8-row Oracle inventory hitting live AWS APIs across regions) can take well
    // over 5 min. Overridable per call.
    timeoutMs = 8 * 60 * 1000,
    opts: { preferRecommended?: boolean } = {},
  ): Promise<AssessmentOutcome> {
    const deadline = Date.now() + timeoutMs;
    let sawIssues = false;
    const recommended = this.page
      .getByRole('button', { name: this.reviewRecommended })
      .first();
    const issues = this.page
      .getByRole('button', { name: this.reviewIssues })
      .first();

    while (Date.now() < deadline) {
      // NOTE: navigate with domcontentloaded only — do NOT waitForLoadState
      // 'networkidle'. The migration board holds long-lived status connections
      // (task polling / SSE), so networkidle may never fire and would block for
      // the full navigation timeout on every poll iteration, burning the budget.
      await this.page.goto(`/migrations/${migrationId}`, {
        waitUntil: 'domcontentloaded',
      });

      // The board's task cards render asynchronously (SPA + tRPC query) after
      // domcontentloaded, so an immediate .count() would race the render and
      // miss a task that IS present. Wait (up to 20s) for either review task to
      // appear before deciding; this both lets the board render and detects the
      // outcome. A plain timeout when neither appears just advances the poll.
      await Promise.race([
        recommended.waitFor({ state: 'visible', timeout: 20_000 }),
        issues.waitFor({ state: 'visible', timeout: 20_000 }),
      ]).catch(() => {});

      if (await recommended.count()) return 'review-recommended';
      if (await issues.count()) {
        sawIssues = true;
        if (!opts.preferRecommended) return 'review-issues';
      }

      // A dead workflow can never produce a review task, so stop rather than
      // spending the rest of the budget polling for one.
      const dead = await this.deadReason(migrationId);
      if (dead)
        throw new Error(`Assessment for migration ${migrationId} ${dead}`);

      await this.page.waitForTimeout(5_000);
    }
    if (sawIssues) return 'review-issues';
    throw new Error(
      `Assessment for migration ${migrationId} did not reach a review task within ${timeoutMs}ms`,
    );
  }

  /**
   * Describe why the migration is beyond reaching a review task, or undefined
   * while it is still viable. Reads the migration over tRPC rather than the board
   * so the reason (e.g. an expired-credentials error on the assessment task) is
   * reported instead of a bare timeout.
   */
  private async deadReason(migrationId: string): Promise<string | undefined> {
    const input = encodeURIComponent(JSON.stringify({ 0: { migrationId } }));
    const res = await this.page.request
      .get(`/api/migrations.get?batch=1&input=${input}`)
      .catch(() => undefined);
    if (!res?.ok()) return undefined;

    const body = await res.json().catch(() => undefined);
    const migration = body?.[0]?.result?.data?.migration;
    const status = migration?.status;
    if (!status || !['failed', 'cancelled'].includes(status)) return undefined;

    return `is ${status}: ${migration.statusReason ?? 'no reason recorded'}`;
  }
}
