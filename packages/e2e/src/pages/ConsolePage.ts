/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type Locator, type Page, expect } from '@playwright/test';

/**
 * The MAT console as one signed-in user, expressed in the terms these specs argue in:
 * which navigation entries exist, which migrations are listed, whether a page is refused,
 * and whether a control is offered or merely shown.
 *
 * The offered/shown distinction is the point. MAT deliberately **disables** rather than
 * hides an action inside a page a user may see, so a spec that only asked "is the button
 * there?" would pass while the button sat there enabled and broken.
 */
export class ConsolePage {
  constructor(
    readonly page: Page,
    /** App origin, so a spec can build a URL with query parameters of its own. */
    readonly baseUrl: string,
    /** Which cast member this page is signed in as — used in failure messages. */
    readonly who: string,
  ) {}

  async goto(path = '/'): Promise<void> {
    await this.page.goto(`${this.baseUrl}${path}`, {
      waitUntil: 'domcontentloaded',
    });
    await this.waitForShell();
  }

  /**
   * Wait for the SPA to mount. A user with no permissions must still get a working shell
   * (design §9.1), so this is also the assertion that enforcement did not lock them out of
   * the app itself.
   */
  async waitForShell(): Promise<void> {
    await expect(
      this.page.getByRole('navigation', { name: /side navigation/i }),
      `${this.who}: the app shell never rendered — a user with no permissions must still ` +
        `get the console (design §9.1)`,
    ).toBeVisible({ timeout: 60_000 });
  }

  /** The navigation links this user is offered, by visible text. */
  async navEntries(): Promise<string[]> {
    const nav = this.page.getByRole('navigation', { name: /side navigation/i });
    await expect(nav).toBeVisible();
    const texts = await nav.getByRole('link').allInnerTexts();
    return texts.map((text) => text.trim()).filter(Boolean);
  }

  /** Whether the administrative section is present at all (R12). */
  async hasAdminSection(): Promise<boolean> {
    const entries = await this.navEntries();
    return ['Workflows', 'Migration Engines', 'System'].some((entry) =>
      entries.includes(entry),
    );
  }

  /** The migration names this user can see on the list page. */
  async visibleMigrations(): Promise<string[]> {
    await this.goto('/');
    const table = this.page.getByRole('table').first();
    await expect(table).toBeVisible({ timeout: 30_000 });
    // Body rows only. Scoping to the table as a whole also picks up the column-header
    // sort buttons ("Name", "Status", "Created by"), which then read as migrations.
    const rows = table.getByRole('rowgroup').last();
    // The table renders before its rows arrive, and on an instance with a few dozen
    // migrations that gap is long enough to read an empty list and call it "sees none".
    // Wait for the first row, unless the table says there are none to wait for.
    const emptyState = this.page.getByText(/no migrations/i);
    await Promise.race([
      rows.getByRole('button').first().waitFor({
        state: 'visible',
        timeout: 30_000,
      }),
      emptyState.waitFor({ state: 'visible', timeout: 30_000 }),
    ]).catch(() => {
      // Neither appeared: fall through and report what is there, so the spec's own
      // assertion produces the failure rather than this helper.
    });
    const names = await rows.getByRole('button').allInnerTexts();
    return names.map((name) => name.trim()).filter(Boolean);
  }

  /** Open a path and report whether MAT refused it with the no-access state. */
  async isRefused(path: string): Promise<boolean> {
    await this.page.goto(`${this.baseUrl}${path}`, {
      waitUntil: 'domcontentloaded',
    });
    const denied = this.page.getByRole('heading', { name: /access denied/i });
    try {
      // The same budget the shell gets elsewhere in this suite. A deployed instance takes
      // the better part of ten seconds to mount the SPA before it can refuse anything, and
      // under four-way parallelism that overran a 20s wait — reporting "not refused" for a
      // page that simply had not rendered yet.
      await denied.waitFor({ state: 'visible', timeout: 60_000 });
      return true;
    } catch {
      return false;
    }
  }

  /** A button by its accessible name, scoped to the main content. */
  button(name: string | RegExp): Locator {
    return this.page.getByRole('button', { name }).first();
  }

  /**
   * Assert a control is present but not usable — the shape MAT uses for an action a user
   * may see and may not perform.
   */
  async expectOfferedButDisabled(name: string | RegExp): Promise<void> {
    const control = this.button(name);
    await expect(
      control,
      `${this.who}: expected "${name}" to be visible (MAT disables rather than hides)`,
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      control,
      `${this.who}: expected "${name}" to be disabled — an enabled control whose call ` +
        `would be refused is the discrepancy these specs exist to catch`,
    ).toBeDisabled();
  }

  async expectUsable(name: string | RegExp): Promise<void> {
    const control = this.button(name);
    await expect(
      control,
      `${this.who}: expected "${name}" to be offered`,
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      control,
      `${this.who}: expected "${name}" to be enabled`,
    ).toBeEnabled();
  }

  /** Open a migration's page and wait for its heading. */
  async openMigration(migrationId: string, name: string): Promise<void> {
    await this.page.goto(`${this.baseUrl}/migrations/${migrationId}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(
      this.page.getByRole('heading', { name, exact: false }).first(),
      `${this.who}: the migration page never rendered its heading`,
    ).toBeVisible({ timeout: 60_000 });
  }

  /** The crumb trail's `nav` landmark. */
  breadcrumbTrail(): Locator {
    return this.page.getByRole('navigation', { name: /breadcrumbs/i });
  }

  /**
   * Assert the crumb trail contains `text`, **retrying until it does**.
   *
   * Web-first rather than a one-shot read, because the trail is where the shell
   * resolves an id in the URL to a display name: the `nav` landmark renders as soon
   * as the route does, but the name only arrives when the detail query resolves.
   * Snapshotting the list once (`allInnerTexts`) races that lookup — it can see the
   * raw id, a partial list or nothing at all, so the assertion would pass or fail on
   * timing rather than on behaviour.
   */
  async expectBreadcrumbToContain(text: string | RegExp): Promise<void> {
    await expect(
      this.breadcrumbTrail(),
      `${this.who}: the crumb trail never came to contain ${text}`,
    ).toContainText(text, { timeout: 60_000 });
  }

  /**
   * Assert the crumb trail does **not** contain `text`.
   *
   * Only meaningful *after* `expectBreadcrumbToContain` has waited for the resolved
   * state: a negative assertion passes trivially while the trail is still empty, so
   * on its own it would prove nothing. Pair them — wait for the name, then assert the
   * raw id it replaced is gone.
   */
  async expectBreadcrumbNotToContain(text: string | RegExp): Promise<void> {
    await expect(
      this.breadcrumbTrail(),
      `${this.who}: the crumb trail still shows ${text}`,
    ).not.toContainText(text, { timeout: 5_000 });
  }

  /** The crumb trail as text, for failure messages and evidence — never for waiting on. */
  async breadcrumbText(): Promise<string> {
    return (await this.breadcrumbTrail().innerText())
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** The tab labels offered on a migration page. */
  async migrationTabs(): Promise<string[]> {
    const tabs = await this.page.getByRole('tab').allInnerTexts();
    return tabs.map((t) => t.trim().split('\n')[0]).filter(Boolean);
  }
}
