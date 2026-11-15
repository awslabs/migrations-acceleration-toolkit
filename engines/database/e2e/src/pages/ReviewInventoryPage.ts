/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type Page } from '@playwright/test';
import { waitForSubmit } from '../helpers/mutations';

/**
 * The "Review Inventory" task that follows inventory submission. It has no
 * engine testids (a simple approve/reject screen), so we target the "Approve"
 * button by its visible text.
 */
export class ReviewInventoryPage {
  constructor(private readonly page: Page) {}

  /**
   * Approve the inventory, returning only once the `submit` mutation has
   * responded. The caller starts polling the board immediately, and its first
   * `page.goto` would cancel a still-in-flight approval — leaving the workflow
   * parked here with nothing running. See `waitForSubmit`.
   */
  async approve(): Promise<void> {
    await waitForSubmit(this.page, 'reviewInventory.submit', async () => {
      await this.page
        .getByRole('button', { name: 'Approve', exact: true })
        .first()
        .click();
    });
  }
}
