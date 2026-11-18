/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';
import { escapeRegExp, workflowOptionPattern } from '../helpers/selectors';
import { gotoApp } from '../helpers/navigation';

/**
 * Platform-shell navigation: create a migration and open its workflow tasks.
 *
 * The MAT shell is NOT part of the database engine, so it has no `data-testid`
 * hooks — these methods locate elements by role + visible text (the create form
 * and Kanban task cards). The task cards render as `role="button"` with the task
 * name as their accessible name, and clicking one navigates to `/tasks/<token>`
 * where the engine pilet renders full-page.
 */
export class MigrationsPage {
  constructor(private readonly page: Page) {}

  /**
   * Create a migration for the given workflow and return its migration id
   * (the `/migrations/<uuid>` path segment). Navigates to `/migrations/create`
   * directly — the list page "New" button is known to be flaky.
   */
  async createMigration(workflowName: string, name: string): Promise<string> {
    await gotoApp(this.page, '/migrations/create');

    // Workflow selector — a Cloudscape Select renders as a button whose
    // accessible name includes "Select a workflow". Open it and pick the option.
    await this.page
      .getByRole('button', { name: /select a workflow/i })
      .click({ timeout: 30_000 });
    // Match the engine-registered workflow exactly — see
    // workflowOptionPattern for why the version suffix is part of the match.
    await this.page
      .getByRole('option', { name: workflowOptionPattern(workflowName) })
      .click();

    // Migration name (labelled textbox). The field is prefilled with a
    // generated default and is required, so fill() must replace it with ours.
    await this.page.getByRole('textbox', { name: 'Migration name' }).fill(name);

    // Submit — the primary "Create migration" button becomes enabled once a
    // workflow is selected. It sits below the fold (the workflow's "Migration
    // settings" section and the "Migration details" container come first), so
    // scroll it into view; a single off-screen click can fail to register, so
    // retry until the URL navigates to the created migration.
    const submit = this.page
      .getByRole('button', { name: /^create migration$/i })
      .last();
    await expect(submit).toBeEnabled({ timeout: 30_000 });

    const createdUrl = /\/migrations\/[0-9a-f-]{36}/i;
    const deadline = Date.now() + 90_000;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        await submit.scrollIntoViewIfNeeded();
        await submit.click({ timeout: 15_000 });
        await this.page.waitForURL(createdUrl, { timeout: 15_000 });
        return this.currentMigrationId();
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(
      `createMigration: did not navigate to a migration after clicking ` +
        `"Create migration" (still at ${this.page.url()}). ` +
        `Last error: ${lastError instanceof Error ? lastError.message : lastError}`,
    );
  }

  /** The migration UUID from the current URL. */
  currentMigrationId(): string {
    const m = this.page.url().match(/\/migrations\/([0-9a-f-]{36})/i);
    if (!m) throw new Error(`Not on a migration page: ${this.page.url()}`);
    return m[1];
  }

  async gotoMigration(migrationId: string): Promise<void> {
    await gotoApp(this.page, `/migrations/${migrationId}`);
  }

  /**
   * Open the migration's "Edit migration" page from its details page. The action
   * sits left of "Cancel migration" in the page header.
   */
  async openEditMigration(migrationId: string): Promise<void> {
    await this.gotoMigration(migrationId);
    const edit = this.page.getByRole('button', { name: 'Edit migration' });
    await expect(edit).toBeVisible({ timeout: 60_000 });
    await edit.click();
    await this.page.waitForURL(`**/migrations/${migrationId}/edit`, {
      timeout: 60_000,
    });
  }

  /**
   * The migration's name, as the details page heading shows it.
   *
   * While the details route's migration query is in flight it renders
   * "Loading selected migration..." as its OWN `h1`, so a bare read right after
   * arriving on the page returns that placeholder instead of the name. Wait it
   * out here rather than leaving every caller to remember to poll — reading the
   * placeholder is never what a caller means.
   *
   * Callers that need the name to reflect a *change* they just made should still
   * poll on top of this (the heading renders from the migration entity, which
   * the page refetches on an interval).
   */
  async migrationName(): Promise<string> {
    const heading = this.page.getByRole('heading', { level: 1 }).first();
    await expect(heading).toBeVisible({ timeout: 60_000 });
    await expect(heading).not.toHaveText(/^loading selected migration/i, {
      timeout: 60_000,
    });
    return (await heading.textContent())?.trim() ?? '';
  }

  /**
   * The description shown under the heading. A migration without one shows a
   * generic placeholder instead, which this returns as-is.
   */
  async migrationDescription(): Promise<string> {
    return this.page.evaluate(() => {
      // Cloudscape's Header keeps its description in a `*_description_*` element
      // inside the same block as the h1 — the heading's own siblings are the
      // actions, not the description.
      const heading = document.querySelector('h1');
      const header = heading?.closest('[class*="header"]');
      const description = header?.querySelector('[class*="_description_"]');
      return description?.textContent?.trim() ?? '';
    });
  }

  /**
   * The tag badges the migrations list shows for a migration, by its name. Each
   * tag renders as its own badge, so they are read per badge rather than by
   * splitting the cell's text (adjacent badges concatenate without a separator).
   */
  async listedTags(migrationName: string): Promise<string[]> {
    await gotoApp(this.page, '/migrations');
    const row = this.page.getByRole('row', {
      name: new RegExp(escapeRegExp(migrationName)),
    });
    await expect(row.first()).toBeVisible({ timeout: 60_000 });
    return this.page.evaluate((name) => {
      const target = Array.from(document.querySelectorAll('tr')).find((tr) =>
        tr.textContent?.includes(name),
      );
      // Columns are Name, Type, Tags, Status.
      const tagCell = target?.children[2];
      return Array.from(
        tagCell?.querySelectorAll('[class*="badge"]') ?? [],
      ).map((badge) => badge.textContent?.trim() ?? '');
    }, migrationName);
  }

  /**
   * Open a workflow task by its board name (e.g. "Discover inventory",
   * "Review inventory", "Review recommended migration", "Review assessment
   * issues"). Always starts from the migration board (task views are full-page,
   * so after finishing one task we must return to the board to pick the next),
   * clicks the Kanban card (role=button, accessible name starts with the task
   * name), and waits for the task view to load.
   *
   * The card's accessible name includes trailing timing text (e.g.
   * "Review inventory 1m 57s Started …"), so we match on a leading-name regex.
   */
  async openTask(migrationId: string, taskName: string): Promise<void> {
    await this.gotoMigration(migrationId);
    const card = this.page
      .getByRole('button', {
        name: new RegExp(`^\\s*${escapeRegExp(taskName)}`, 'i'),
      })
      .first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.click();
    // The shell may navigate to /tasks/<token> or open a side panel exposing an
    // "Open Task" affordance — follow it when present.
    const openTaskLink = this.page.getByRole('button', { name: /open task/i });
    if (await openTaskLink.count()) {
      await openTaskLink
        .first()
        .click()
        .catch(() => {});
    }
  }

  /** Navigate back to the migration board (from a full-page task view). */
  async backToBoard(migrationId: string): Promise<void> {
    await this.gotoMigration(migrationId);
  }

  /**
   * Open the migration's "Phases" tab and wait for its three sections — the
   * phase details on top, the BPMN diagram in the middle, the task timeline
   * below. The diagram is only rendered once the tab is first opened, so this
   * waits for the diagram itself rather than for the tab becoming selected.
   *
   * Matched on a LEADING-name regex, like the task cards in `openTask`: the
   * shell decorates each tab label with an info affordance rendered inside the
   * tab trigger, so the tab's accessible name is "Phases Information about
   * Phases", not a bare "Phases". Anchoring the tail (`/^phases$/`) made
   * the spec break on a purely cosmetic shell change.
   */
  async openPhasesTab(migrationId: string): Promise<void> {
    await this.gotoMigration(migrationId);
    const tab = this.page.getByRole('tab', { name: /^\s*phases\b/i });
    await expect(tab).toBeVisible({ timeout: 60_000 });
    await tab.click();
    // The heading names the phase on show ("Phase details - Assessment"), so
    // assert the suffix is there rather than just the prefix.
    await expect(
      this.page.getByRole('heading', { name: /^phase details - \S/i }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      this.page.getByRole('heading', { name: /workflow diagram/i }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      this.page.getByRole('heading', { name: /task timeline/i }),
    ).toBeVisible({ timeout: 60_000 });
  }

  /**
   * The phase details shown on the Phases tab, keyed by their label
   * ("Status", "Workflow", "Version", "Execution ID", "Started", "Ended",
   * "Duration", "Tasks executed").
   *
   * Cloudscape renders each pair as a `dt`/`dd` inside the container's
   * definition list, so the pairs are read from the container whose heading
   * starts with "Phase details" (it continues with the selected phase's name,
   * e.g. "Phase details - Assessment") — scoping matters because the task board
   * tab stays mounted with key-value pairs of its own.
   */
  async phaseDetails(): Promise<Record<string, string>> {
    return this.page.evaluate(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find((h) =>
        /phase details/i.test(h.textContent ?? ''),
      );
      const root: ParentNode =
        heading?.closest('[class*="content-wrapper"]') ?? document;
      const details: Record<string, string> = {};
      for (const term of Array.from(root.querySelectorAll('dt'))) {
        const key = term.textContent?.trim();
        // The description of *this* term, not the first one under a shared
        // parent — a grouped list would otherwise report the same value twice.
        const description = term.nextElementSibling;
        if (description?.tagName !== 'DD') continue;
        const value = description.textContent?.trim();
        if (key && value) details[key] = value;
      }
      return details;
    });
  }

  /**
   * Assert the workflow diagram is NOT on the current (task) page: it lives on
   * the migration's Phases tab, not above every task.
   */
  async expectNoWorkflowDiagram(): Promise<void> {
    await expect(
      this.page.getByRole('heading', { name: /workflow diagram/i }),
    ).toHaveCount(0);
    await expect(
      this.page.getByRole('button', { name: /workflow diagram/i }),
    ).toHaveCount(0);
  }

  /**
   * One tRPC mutation over the page's session, in the plain batch protocol the
   * suite already uses to read a migration (`AssessmentPage.deadReason`).
   *
   * The generous timeout matters for `migrations.delete`, which cancels and
   * removes the migration server-side and is the slowest call the suite makes;
   * Playwright's 30s default is not enough for it on a deployed instance.
   */
  private async trpcMutate(
    proc: string,
    input: Record<string, unknown>,
  ): Promise<{
    ok: boolean;
    status: number;
    data?: { success?: boolean };
    /** The server's own message, so a refusal can be told from a fault. */
    error?: string;
  }> {
    const response = await this.page.request.post(`/api/${proc}?batch=1`, {
      headers: { 'content-type': 'application/json' },
      data: { 0: input },
      timeout: 90_000,
    });
    const body = (await response.json().catch(() => null)) as Array<{
      result?: { data?: { success?: boolean } };
      error?: { message?: string };
    }> | null;
    return {
      ok: response.ok(),
      status: response.status(),
      data: body?.[0]?.result?.data,
      error: body?.[0]?.error?.message,
    };
  }

  /**
   * Clean up a test migration: cancel it so it becomes terminal, then delete it.
   *
   * Done over tRPC rather than through the UI. The UI path drove
   * "Cancel migration" → Justification → Confirm and then waited up to 90s for
   * "Delete migration" to appear, which only renders once the migration is
   * *terminal*. On the deployed instance, unwinding a running assessment takes
   * longer than that, so the wait expired, the delete never happened, and every
   * such teardown burned the full 90s — 2-4 times per run (~4.5 min of the
   * 25-min job in run 44049123089) while the post-job sweep had to collect the
   * leftovers anyway. Nothing was broken, just slow: migrations that "failed"
   * this wait were already `terminated` by the time the sweep looked.
   *
   * The sweep (`scripts/cleanup-e2e-migrations.mjs`) does it over the API and
   * removes everything in seconds, so this now uses the same two calls. It also
   * drops a dependency on the details page rendering at all, which is the wrong
   * thing for teardown to be sensitive to.
   *
   * Best-effort by contract: the caller (the `tracker` fixture) logs and
   * continues, so a migration that is already gone or refuses to delete does not
   * fail an otherwise-green test — and the post-job sweep remains the backstop.
   */
  async cancelAndDelete(migrationId: string): Promise<void> {
    // Cancel first: `migrations.delete` refuses a migration that is still
    // running. The outcome is deliberately ignored — a migration that is already
    // terminal refuses the cancel, which is not a problem, and the delete below
    // is what actually has to succeed.
    //
    // No wait between the two, and none is needed: `updateMigration` persists
    // `status: 'cancelled'` BEFORE it unwinds the executions, specifically so
    // nothing observes a non-terminal status afterwards
    // (`packages/backend/src/procedures/migrations/migrations.ts`), and
    // `deleteMigration` gates on exactly that entity status. So the migration is
    // deletable the moment the cancel returns. What takes longer than 90s is the
    // EXECUTION unwinding — which is what the old UI path was really waiting on,
    // because the "Delete migration" button only appears once the details page
    // re-renders from it. That distinction is the whole point of this change.
    const cancel = (): Promise<unknown> =>
      this.trpcMutate('migrations.update', {
        migrationId,
        status: 'cancelled',
        statusReason: 'e2e cleanup',
      });

    await cancel().catch(() => undefined);

    let deleted = await this.trpcMutate('migrations.delete', { migrationId });

    // The status on the migration *entity* and on its execution instance can
    // diverge, so rather than guess which governs, let the server say: if the
    // delete is refused for still being live, cancel again and retry once.
    if (!deleted.ok && deleted.status === 400) {
      await cancel().catch(() => undefined);
      deleted = await this.trpcMutate('migrations.delete', { migrationId });
    }

    if (!deleted.ok || deleted.data?.success !== true) {
      // Carry the server's message, not just the status. The caller logs this
      // and moves on, so this string is the only account of what went wrong —
      // and "403 you lack platform:migration.delete" and "500 the store blew
      // up" want very different responses from whoever reads the log.
      throw new Error(
        `migrations.delete for ${migrationId} failed: HTTP ${deleted.status}` +
          `${deleted.error ? ` — ${deleted.error.split('\n')[0].slice(0, 200)}` : ''}`,
      );
    }
  }
}
