/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Locator, type Page } from '@playwright/test';
import * as s from '../helpers/selectors';

/**
 * The Edit Inventory / Recommendation modal. Fields are addressed by
 * `field-<fieldKey>` testids; the control type inside determines how a value is
 * set. A comment is mandatory before saving.
 *
 * Only the open tab's fields are in the DOM, so a field that lives on another
 * tab needs its `goTo*Tab()` first. Edits already made are kept — the modal
 * holds them above the tabs — so tabs can be switched freely before saving.
 */
export class EditModal {
  constructor(private readonly page: Page) {}

  private modal(): Locator {
    return this.page.getByTestId(s.EDIT_MODAL);
  }

  async waitOpen(): Promise<void> {
    await expect(this.modal()).toBeVisible({ timeout: 30_000 });
  }

  /** Switch to the "Recommendations" tab (lever overrides). */
  async goToRecommendationsTab(): Promise<void> {
    await this.page.getByRole('tab', { name: /recommendation/i }).click();
    await expect(
      this.page.getByTestId(s.EDIT_TAB_RECOMMENDATIONS),
    ).toBeVisible();
  }

  /** Switch to the "User questionnaire" tab (the questions the user answers). */
  async goToQuestionnaireTab(): Promise<void> {
    await this.page.getByRole('tab', { name: /questionnaire/i }).click();
  }

  /** Switch back to the "General info" tab (the collected source data). */
  async goToGeneralInfoTab(): Promise<void> {
    await this.page.getByRole('tab', { name: /general info/i }).click();
  }

  private field(fieldKey: string): Locator {
    return this.page.getByTestId(s.fieldId(fieldKey));
  }

  /**
   * Set a field value, dispatching on the control type inside the FormField:
   *  - text/number → fill (clear-then-type; number inputs need an empty fill
   *    first to clear, mirroring the agent-browser learning)
   *  - enum Select  → open + pick option by text
   *  - boolean      → click the Yes/No radio
   */
  async setField(
    fieldKey: string,
    value: string,
    kind: 'text' | 'number' | 'enum' | 'boolean' = 'text',
  ): Promise<void> {
    const field = this.field(fieldKey);
    await expect(field).toBeVisible({ timeout: 15_000 });

    if (kind === 'enum') {
      await field.getByRole('button').first().click();
      await this.page
        .getByRole('option', { name: value, exact: false })
        .click();
      return;
    }
    if (kind === 'boolean') {
      const label = /^(y|yes|true)$/i.test(value) ? 'Yes' : 'No';
      await field.getByText(label, { exact: true }).click();
      return;
    }
    const input = field.locator('input, textarea').first();
    if (kind === 'number') {
      await input.fill(''); // clear (Cloudscape number inputs append otherwise)
    }
    await input.fill(value);
    await expect(input).toHaveValue(value);
  }

  /** Fill the mandatory edit comment. */
  async setComment(comment: string): Promise<void> {
    // data-testid is on the Cloudscape Textarea root; fill the inner textarea.
    await this.page
      .getByTestId(s.INPUT_EDIT_COMMENT)
      .locator('textarea')
      .fill(comment);
  }

  /** Save the edit (sets comment first). */
  async save(comment: string): Promise<void> {
    await this.setComment(comment);
    await this.page.getByTestId(s.BTN_EDIT_SAVE).click();
    await expect(this.modal()).toBeHidden({ timeout: 60_000 });
  }

  async cancel(): Promise<void> {
    await this.page.getByTestId(s.BTN_EDIT_CANCEL).click();
    await expect(this.modal()).toBeHidden();
  }
}
