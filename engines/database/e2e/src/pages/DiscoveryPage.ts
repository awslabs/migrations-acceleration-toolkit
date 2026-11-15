/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';
import * as s from '../helpers/selectors';
import { waitForSubmit } from '../helpers/mutations';

/**
 * The database engine's "Discover inventory" task: upload a CSV, add the
 * mandatory comment, and submit the inventory.
 */
export class DiscoveryPage {
  constructor(private readonly page: Page) {}

  /**
   * Upload an inventory CSV and confirm the mandatory upload comment. The file
   * input is hidden (`display:none`) so we set files on it directly rather than
   * clicking the visible control.
   */
  async uploadInventory(csvAbsPath: string, comment: string): Promise<void> {
    const fileInput = this.page.getByTestId(s.INPUT_INVENTORY_FILE);
    await fileInput.waitFor({ state: 'attached', timeout: 60_000 });
    await fileInput.setInputFiles(csvAbsPath);

    // The "Upload CSV — Add Comment" modal requires a comment before upload.
    const modal = this.page.getByTestId(s.MODAL_UPLOAD_COMMENT);
    await expect(modal).toBeVisible({ timeout: 30_000 });
    // Cloudscape forwards data-testid to the component root (a wrapper span for
    // Textarea), so target the inner textarea element to fill.
    await this.page
      .getByTestId(s.INPUT_UPLOAD_COMMENT)
      .locator('textarea')
      .fill(comment);
    await this.page.getByTestId(s.BTN_UPLOAD_CONFIRM).click();
    await expect(modal).toBeHidden({ timeout: 60_000 });
  }

  /** Assert the inventory grid populated with the expected identifiers. */
  async expectRows(ids: string[]): Promise<void> {
    for (const id of ids) {
      await expect(
        this.page.getByText(id, { exact: false }).first(),
      ).toBeVisible({ timeout: 60_000 });
    }
  }

  /**
   * Submit the inventory, returning only once the `submit` mutation has
   * responded. Callers navigate straight to the next task, which would cancel a
   * still-in-flight request and leave the workflow parked here. See
   * `waitForSubmit`.
   */
  async submitInventory(): Promise<void> {
    await waitForSubmit(this.page, 'discovery.submit', async () => {
      await this.page.getByTestId(s.BTN_SUBMIT_INVENTORY).click();
    });
  }
}
