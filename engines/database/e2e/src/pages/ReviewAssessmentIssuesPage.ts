/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';
import * as s from '../helpers/selectors';
import { waitForSubmit } from '../helpers/mutations';
import { EditModal } from './EditModal';

/**
 * How long {@link ReviewAssessmentIssuesPage.reAssess} waits for an
 * exclude-incomplete confirmation before concluding none is coming. The modal is
 * a synchronous React state update on the click, so this only has to outlast a
 * render; it is generous so a loaded CI machine can't turn a real regression
 * into a pass.
 */
const CONFIRM_GRACE_MS = 10_000;

/**
 * The "Review assessment issues" screen — the specialist/blocker fix task that
 * failed rows are routed to. Lets a spec read a row's status and failure reason,
 * edit the offending inventory record, include/exclude a row, and re-assess.
 */
export class ReviewAssessmentIssuesPage {
  constructor(private readonly page: Page) {}

  async waitLoaded(): Promise<void> {
    await expect(this.page.getByTestId(s.ITEMS_TO_RESOLVE_TABLE)).toBeVisible({
      timeout: 90_000,
    });
  }

  /** The assessment status reason for a failed row. */
  async statusReason(dbId: string): Promise<string> {
    const cell = this.page.getByTestId(
      s.cellId('assessmentStatusReason', dbId),
    );
    await expect(cell).toBeVisible({ timeout: 30_000 });
    return (await cell.innerText()).trim();
  }

  /**
   * Wait for a row's assessment status to read `expected`.
   *
   * Retried rather than read once: a save resolves as soon as the modal closes,
   * while the status the table shows only changes once the `updateRecord` write
   * and the inventory refetch behind it have landed.
   */
  async expectStatus(dbId: string, expected: RegExp): Promise<void> {
    await expect(
      this.page.getByTestId(s.cellId('assessmentStatus', dbId)),
    ).toHaveText(expected, { timeout: 30_000 });
  }

  async openEdit(dbId: string): Promise<EditModal> {
    await this.page.getByTestId(s.editRecordBtnId(dbId)).click();
    const modal = new EditModal(this.page);
    await modal.waitOpen();
    return modal;
  }

  /**
   * Flip a row's "Included" toggle and don't return until the write has
   * responded. The toggle goes through the same `updateRecord` mutation as an
   * edit, so without the wait the caller can navigate away and cancel it.
   *
   * The click targets the Cloudscape Toggle's `input` rather than the testid
   * wrapper: clicking the wrapper lands outside the control and silently does
   * nothing. The input is `opacity: 0` but has a real box, hence `force`.
   */
  async setIncluded(dbId: string, included: boolean): Promise<void> {
    const toggle = this.page.getByTestId(s.toggleIncludedId(dbId));
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    const input = toggle.locator('input');
    await expect(input).toBeChecked({ checked: !included });
    // Waited for explicitly because the click below is forced, which turns off
    // Playwright's actionability checks — including "enabled". Every switch
    // renders disabled while a record write is in flight, and for a row whose
    // index cannot be resolved, so a forced click can land on a disabled input,
    // send nothing, and leave `waitForSubmit` to time out 120s later with a
    // misleading "not submitted". A disabled toggle still reports its checked
    // state, so the assertion above does not catch it.
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await waitForSubmit(
      this.page,
      'reviewAssessmentIssues.updateRecord',
      async () => {
        await input.click({ force: true });
      },
    );
    await expect(input).toBeChecked({ checked: included });
  }

  /**
   * Trigger the re-assessment, asserting it goes through WITHOUT the
   * "Exclude incomplete assessments?" confirmation.
   *
   * That confirmation only guards rows that are still unresolved — an assessment
   * ran, did not succeed, and the row is still included. A row the spec has
   * fixed is "Pending assessment" and a row it switched to "not included" is
   * explicitly excluded, so neither triggers it. Seeing it here therefore means
   * the product regressed to sweeping up corrected rows (it excluded the very
   * row the user just fixed), and the spec should fail rather than quietly click
   * through — which is what made the old "answer Yes if it shows up" version
   * hide this bug.
   *
   * "No confirmation appeared" is asserted by WAITING one out, not by reading the
   * DOM after the click. Playwright's negative assertions are "eventually", not
   * "always": `toBeHidden()` is satisfied by its first poll, which lands before
   * React has rendered a modal that is on its way — so it would pass on exactly
   * the regression it is here to catch. The wait is armed BEFORE the click for
   * the same reason. It costs {@link CONFIRM_GRACE_MS} on the happy path, which
   * is noise next to the two live assessment cycles the spec around it runs.
   *
   * Returns only once the `submit` mutation has responded. The button
   * re-enabling does NOT prove the submit happened, so relying on that let the
   * caller navigate away and cancel the whole thing. See `waitForSubmit`.
   */
  async reAssess(): Promise<void> {
    await waitForSubmit(
      this.page,
      'reviewAssessmentIssues.submit',
      async () => {
        const confirmationAppeared = this.page
          .getByTestId(s.MODAL_CONFIRM_REASSESS)
          .waitFor({ state: 'visible', timeout: CONFIRM_GRACE_MS })
          .then(() => true)
          .catch(() => false);

        await this.page.getByTestId(s.BTN_REASSESS).click();

        expect(
          await confirmationAppeared,
          'the exclude-incomplete confirmation appeared even though every row was corrected or de-included',
        ).toBe(false);
      },
    );
  }

  /**
   * Assert that Re-assess IS still guarded while a row is genuinely unresolved:
   * the confirmation appears, and answering **No** cancels the click outright so
   * nothing is submitted and nothing is excluded.
   *
   * This is the other half of `reAssess()` — together they pin the guard to
   * exactly the rows that need it. Answering No (rather than Yes) keeps the task
   * open, so a spec can assert the guard and then go on to resolve the rows
   * properly in the same run.
   *
   * The confirmation is waited for rather than probed with `isVisible()`: that
   * reads the DOM once, before React has rendered the modal, so it would report
   * "no confirmation" for one that is on its way.
   */
  async expectReassessGuarded(): Promise<void> {
    await this.page.getByTestId(s.BTN_REASSESS).click();

    const modal = this.page.getByTestId(s.MODAL_CONFIRM_REASSESS);
    await expect(
      modal,
      'expected the exclude-incomplete confirmation while a row is still unresolved',
    ).toBeVisible({ timeout: 30_000 });

    await this.page.getByTestId(s.BTN_CONFIRM_REASSESS_NO).click();
    await expect(modal).toBeHidden({ timeout: 30_000 });
  }

  /**
   * Assert whether the "Exclude incomplete assessments" action is offered. It is
   * enabled only while some row is still unresolved, so it reads the same gate
   * the Re-assess confirmation does — without having to click Re-assess.
   */
  async expectExcludeIncompleteEnabled(enabled: boolean): Promise<void> {
    const button = this.page.getByTestId(s.BTN_EXCLUDE_INCOMPLETE);
    await expect(button).toBeVisible({ timeout: 30_000 });
    if (enabled) {
      await expect(button).toBeEnabled();
    } else {
      await expect(button).toBeDisabled();
    }
  }
}
