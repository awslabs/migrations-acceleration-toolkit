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
   * Clean up a test migration: cancel it (if still running) so it becomes
   * terminal, then delete it. "Cancel migration" is only offered while running
   * and requires a Justification; "Delete migration" is only offered once the
   * migration is terminal. Best-effort — used in teardown for passing tests, so
   * it tolerates a migration that is already terminal / already gone.
   */
  async cancelAndDelete(migrationId: string): Promise<void> {
    await this.gotoMigration(migrationId);
    // The checks below use count(), which does not wait, so wait for whichever
    // action this migration's state offers before probing for it.
    await expect(
      this.page
        .getByRole('button', { name: /cancel migration|delete migration/i })
        .first(),
    ).toBeVisible({ timeout: 60_000 });

    // Cancel if the running-only "Cancel migration" button is present.
    const cancelBtn = this.page.getByRole('button', {
      name: 'Cancel migration',
    });
    if (await cancelBtn.count()) {
      await cancelBtn.first().click();
      // Cancel modal: Justification is mandatory.
      const reason = this.page.getByRole('textbox').first();
      await reason.fill('e2e cleanup');
      await this.page.getByRole('button', { name: 'Confirm' }).first().click();
      // Wait until the migration reaches a terminal state (Delete appears).
      await expect(
        this.page.getByRole('button', { name: 'Delete migration' }),
      ).toBeVisible({ timeout: 90_000 });
    }

    // Delete (only offered once terminal).
    //
    // The button renders for everyone but is `disabled` unless the signed-in
    // user can call `migrations.delete`, which the policy table makes a GLOBAL
    // action (`platform:migration.delete`, granted only by a system-scoped role
    // such as Migration Manager) — owning the migration does not grant it. The
    // deployed suite runs as a plain Cognito user with no admin permission *by
    // design* (see global-setup's waitForEngineReady), so there it is never
    // enabled; locally, where auth is bypassed, it is.
    //
    // Probing with `count()` alone therefore found a visible-but-disabled button
    // and handed it to `click()`, which retried until the full 30s action
    // timeout expired — on EVERY teardown, passing tests included, so no
    // migration was ever deleted and each spec paid 30s for the privilege. Wait
    // for it to actually become enabled, briefly, and otherwise leave the
    // migration cancelled: it is terminal, which is the most this role can do.
    const deleteBtn = this.page
      .getByRole('button', { name: 'Delete migration' })
      .first();
    if (!(await deleteBtn.count())) return;

    const deletable = await expect(deleteBtn)
      .toBeEnabled({ timeout: 10_000 })
      .then(() => true)
      .catch(() => false);

    if (!deletable) {
      console.warn(
        `[cleanup] "Delete migration" stayed disabled for ${migrationId} — ` +
          `left cancelled (this role has no platform:migration.delete grant)`,
      );
      return;
    }

    await deleteBtn.click();
    await this.page.getByRole('button', { name: 'Confirm' }).first().click();
    // Deletion navigates back to the migrations list.
    await this.page
      .waitForURL(/\/migrations\/?($|\?)/, { timeout: 60_000 })
      .catch(() => {});
  }
}
