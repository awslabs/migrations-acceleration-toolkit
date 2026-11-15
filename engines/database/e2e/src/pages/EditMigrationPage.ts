/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Locator, type Page } from '@playwright/test';

/** A tag row as the edit form holds it. */
export interface MigrationTag {
  key: string;
  value?: string;
}

/**
 * The platform shell's "Edit migration" page (`/migrations/<id>/edit`), reached
 * from the migration details page. Only name, description and tags are
 * editable; the workflow and version are rendered read-only.
 *
 * Like MigrationsPage, this is shell UI with no `data-testid` hooks, so
 * everything is located by role + visible text. Two Cloudscape details matter
 * here: each TagEditor row's key/value are Autosuggests (role `combobox`, named
 * "Tags Key" / "Tags Value - optional", one pair per row — hence `nth`), and a
 * row with an empty key is marked invalid, which blocks the form from
 * submitting. `addTag` therefore always fills the row it adds.
 */
export class EditMigrationPage {
  constructor(private readonly page: Page) {}

  /** Wait until the form is up and seeded from the migration. */
  async waitLoaded(): Promise<void> {
    await expect(
      this.page.getByRole('heading', { name: /^edit migration$/i }),
    ).toBeVisible({ timeout: 60_000 });
    // The name is seeded from the migration once it loads, so an empty box means
    // the form is not ready yet.
    await expect(this.nameInput()).not.toHaveValue('', { timeout: 60_000 });
  }

  nameInput(): Locator {
    return this.page.getByRole('textbox', { name: 'Migration name' });
  }

  descriptionInput(): Locator {
    return this.page.getByRole('textbox', { name: 'Migration description' });
  }

  private tagKeys(): Locator {
    return this.page.getByRole('combobox', { name: 'Tags Key' });
  }

  private tagValues(): Locator {
    return this.page.getByRole('combobox', { name: /^Tags Value/ });
  }

  async name(): Promise<string> {
    return this.nameInput().inputValue();
  }

  async description(): Promise<string> {
    return this.descriptionInput().inputValue();
  }

  async setName(name: string): Promise<void> {
    await this.nameInput().fill(name);
  }

  async setDescription(description: string): Promise<void> {
    await this.descriptionInput().fill(description);
  }

  /** Append a tag row and fill it. */
  async addTag(tag: MigrationTag): Promise<void> {
    const row = await this.tagKeys().count();
    await this.page.getByRole('button', { name: /^add tag$/i }).click();
    await expect(this.tagKeys()).toHaveCount(row + 1);
    await this.tagKeys().nth(row).fill(tag.key);
    if (tag.value !== undefined) {
      await this.tagValues().nth(row).fill(tag.value);
    }
    // The Autosuggest dropdown opens over the buttons below it while a row has
    // focus, so close it before the caller clicks Save.
    await this.page.keyboard.press('Escape');
  }

  /** The tag rows currently in the editor, in order. */
  async tags(): Promise<MigrationTag[]> {
    const count = await this.tagKeys().count();
    const tags: MigrationTag[] = [];
    for (let i = 0; i < count; i++) {
      tags.push({
        key: await this.tagKeys().nth(i).inputValue(),
        value: await this.tagValues().nth(i).inputValue(),
      });
    }
    return tags;
  }

  /**
   * Assert the workflow this migration runs is shown for context but cannot be
   * changed: its name and version are plain text, with none of the create
   * page's workflow/version pickers.
   */
  async expectWorkflowReadOnly(
    workflowName: string,
    version = '1.0.0',
  ): Promise<void> {
    await expect(this.page.getByText(workflowName).first()).toBeVisible();
    await expect(this.page.getByText(`v${version}`).first()).toBeVisible();
    await expect(
      this.page.getByRole('button', { name: /select a workflow/i }),
    ).toHaveCount(0);
    await expect(
      this.page.getByRole('button', { name: /select a version/i }),
    ).toHaveCount(0);
  }

  /** Save and wait for the redirect back to the migration details page. */
  async save(migrationId: string): Promise<void> {
    await this.page.getByRole('button', { name: /^save changes$/i }).click();
    await this.waitBackOnDetails(migrationId);
  }

  /** Leave without saving; also returns to the migration details page. */
  async cancel(migrationId: string): Promise<void> {
    await this.page.getByRole('button', { name: /^cancel$/i }).click();
    await this.waitBackOnDetails(migrationId);
  }

  /**
   * Wait until the details page has really replaced this form.
   *
   * The URL changes before the router swaps routes, and "Edit migration" is
   * itself an `h1` — so a caller that reads the details heading as soon as
   * `waitForURL` resolves can still see the form's heading. Waiting for that
   * heading to go makes the handover unambiguous.
   */
  private async waitBackOnDetails(migrationId: string): Promise<void> {
    await this.page.waitForURL(
      new RegExp(`/migrations/${migrationId}/?($|\\?)`),
      { timeout: 60_000 },
    );
    await expect(
      this.page.getByRole('heading', { name: /^edit migration$/i }),
    ).toBeHidden({ timeout: 60_000 });
  }
}
