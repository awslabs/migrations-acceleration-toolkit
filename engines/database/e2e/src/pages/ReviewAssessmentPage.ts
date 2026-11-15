/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';
import * as s from '../helpers/selectors';
import { parseMoney } from '../helpers/money';
import { waitForSubmit } from '../helpers/mutations';
import { parseTrail, type TrailValues } from '../helpers/trail';
import { EditModal } from './EditModal';

/**
 * The "Review recommended migration" screen (ReviewAssessment pilet). Cells are
 * addressed directly by `cell-<fieldKey>-<dbId>` testids, so no per-row scoping
 * is needed — every value is uniquely locatable by database identifier.
 */
export class ReviewAssessmentPage {
  constructor(private readonly page: Page) {}

  async waitLoaded(): Promise<void> {
    await expect(this.page.getByTestId(s.ASSESSMENT_RESULTS_TABLE)).toBeVisible(
      { timeout: 90_000 },
    );
  }

  /** Raw text of a recommendation/cost cell for a database row. */
  async cellText(dbId: string, fieldKey: string): Promise<string> {
    const cell = this.page.getByTestId(s.cellId(fieldKey, dbId));
    await expect(cell).toBeVisible({ timeout: 30_000 });
    return (await cell.innerText()).trim();
  }

  /**
   * Wait for a cell to hold the expected value. Never reloads — reloading a
   * completed task disarms the shell's auto-navigation to the next task, which
   * is how the page reaches the post-re-assessment revision.
   */
  async waitForCell(
    dbId: string,
    fieldKey: string,
    expected: string | RegExp,
    timeoutMs = 120_000,
  ): Promise<void> {
    // useInnerText: toHaveText defaults to textContent, which counts hidden
    // descendant text (history markers, popover bodies) that the user never sees.
    await expect(this.page.getByTestId(s.cellId(fieldKey, dbId))).toHaveText(
      expected,
      { timeout: timeoutMs, useInnerText: true },
    );
  }

  /** Parsed numeric dollar value of a cost cell. */
  async costValue(dbId: string, fieldKey: string): Promise<number> {
    return parseMoney(await this.cellText(dbId, fieldKey));
  }

  /** Assert whether a row is still included in the migration. */
  async expectIncluded(dbId: string, included: boolean): Promise<void> {
    const toggle = this.page.getByTestId(s.toggleIncludedId(dbId));
    await expect(toggle).toBeVisible({ timeout: 30_000 });
    await expect(toggle.locator('input')).toBeChecked({ checked: included });
  }

  /**
   * Flip a row's include/exclude switch and don't return until the write has
   * responded — the switch goes through the same `updateRecord` mutation an
   * edit does, so a navigation before the response would cancel it.
   *
   * The click targets the Cloudscape Toggle's `input`, not the testid wrapper:
   * clicking the wrapper lands outside the control and silently does nothing.
   * The input is `opacity: 0` but has a real box, hence `force`. Same mechanics
   * as `ReviewAssessmentIssuesPage.setIncluded` — the two screens share one
   * control (`packages/pilet/src/included-toggle.tsx`).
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
      'reviewAssessment.updateRecord',
      async () => {
        await input.click({ force: true });
      },
    );
    await expect(input).toBeChecked({ checked: included });
  }

  /** The row's database-identifier cell — present whether or not it is excluded. */
  rowIdentifierCell(dbId: string) {
    return this.page.getByTestId(s.dbIdCellId(dbId));
  }

  /**
   * The rendered opacity of a row's identifier cell. An excluded row is dimmed
   * rather than removed, so this is how "marked off" is observed.
   */
  async rowOpacity(dbId: string): Promise<number> {
    const cell = this.rowIdentifierCell(dbId);
    await expect(cell).toBeVisible({ timeout: 30_000 });
    return Number(
      await cell.evaluate((el) => getComputedStyle(el).opacity || '1'),
    );
  }

  /** Assert whether the include/exclude switch can still be operated. */
  async expectIncludeEditable(dbId: string, editable: boolean): Promise<void> {
    const input = this.page
      .getByTestId(s.toggleIncludedId(dbId))
      .locator('input');
    await expect(input).toBeAttached({ timeout: 30_000 });
    if (editable) await expect(input).toBeEnabled();
    else await expect(input).toBeDisabled();
  }

  /**
   * The rendered report's own text.
   *
   * Scoped to the report body, not the whole container: the container also
   * holds the "report is out of date" warning, which the screen can show as
   * soon as a refetched inventory disagrees with the recorded inclusion set —
   * before the regeneration has even started. Reading the container would then
   * see the text change and call that a new report.
   */
  async reportText(): Promise<string> {
    const body = this.page.getByTestId(s.REPORT_BODY);
    await expect(body).toBeVisible({ timeout: 30_000 });
    return (await body.innerText()).trim();
  }

  /**
   * The report body's text, or null when it isn't on the page.
   *
   * The non-asserting twin of {@link reportText}, for use *inside* a poll.
   * While a report regenerates the body is swapped out for the generating
   * spinner, so an assertion in a poll callback would either eat a whole poll
   * attempt waiting for it or throw and end the poll — in the middle of a
   * regeneration that was going fine. A missing body has to read as "not yet",
   * not as an error.
   */
  private async reportTextOrNull(): Promise<string | null> {
    const body = this.page.getByTestId(s.REPORT_BODY);
    try {
      if ((await body.count()) === 0) return null;
      return (await body.innerText()).trim();
    } catch {
      // Detached between the count and the read — same as "not yet".
      return null;
    }
  }

  /**
   * Wait for the recommendation report to be on screen (no generating spinner,
   * some rendered prose). Used both for the first report and after a
   * regeneration.
   */
  async waitForReport(timeoutMs = 240_000): Promise<string> {
    await expect(this.page.getByTestId(s.REPORT_GENERATING)).toBeHidden({
      timeout: timeoutMs,
    });
    const body = this.page.getByTestId(s.REPORT_BODY);
    await expect(body).toContainText(/executive summary/i, {
      timeout: timeoutMs,
    });
    return (await body.innerText()).trim();
  }

  /**
   * Wait for the report to be regenerated and return its new text.
   *
   * The spinner is NOT waited for first: a regeneration can finish before
   * Playwright's next poll, so requiring the spinner to appear would flake on a
   * fast engine. What is actually asserted is the outcome — the report on
   * screen stops being the pre-flip one — so this works either way. The caller
   * passes the text it read before flipping the switch.
   */
  async waitForReportChanged(
    previous: string,
    timeoutMs = 240_000,
  ): Promise<string> {
    await expect
      .poll(
        async () => {
          const text = await this.reportTextOrNull();
          return text !== null && text !== previous;
        },
        { timeout: timeoutMs, intervals: [1000, 2000, 5000] },
      )
      .toBe(true);
    const report = await this.waitForReport(timeoutMs);
    // The regenerated report must also *cover* the current selection. If the
    // out-of-date warning is still up, the engine recorded a report for a
    // different inclusion set and the body changing was not the regeneration
    // this was waiting for.
    await expect(
      this.page.getByTestId(s.REPORT_OUTDATED_WARNING),
      'the report on screen does not cover the current include/exclude set',
    ).toBeHidden({ timeout: 30_000 });
    return report;
  }

  /**
   * Wait for a row to be dimmed as excluded.
   *
   * Polled: `setIncluded` returns on the `updateRecord` response, while the
   * dimming lands when React re-renders from the refetched record (and through
   * any opacity transition), so a single read can still see 1.
   */
  async expectRowDimmed(dbId: string): Promise<void> {
    await expect
      .poll(() => this.rowOpacity(dbId), {
        timeout: 30_000,
        intervals: [200, 500, 1000],
      })
      .toBeLessThan(1);
  }

  /**
   * Read the Assessment Event Trail for a row into structured values. Hovers the
   * text-trigger popover, reads the content, then dismisses it.
   */
  async readTrail(dbId: string): Promise<TrailValues> {
    const trigger = this.page.getByTestId(s.trailTriggerId(dbId));
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    // Cloudscape text-trigger popovers open on click (not hover). The content
    // renders in a portal but keeps its data-testid.
    await trigger.click();
    const content = this.page.getByTestId(s.trailContentId(dbId));
    await expect(content).toBeVisible({ timeout: 15_000 });
    const lines = (await content.innerText())
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    // Dismiss the popover.
    await this.page.keyboard.press('Escape').catch(() => {});
    return parseTrail(lines);
  }

  /** Open the edit modal for a row and return the EditModal helper. */
  async openEdit(dbId: string): Promise<EditModal> {
    await this.page.getByTestId(s.editRecordBtnId(dbId)).click();
    const modal = new EditModal(this.page);
    await modal.waitOpen();
    return modal;
  }

  /**
   * Trigger a re-assessment, returning only once the `submit` mutation has
   * responded — a bare click returns while the request is still in flight, where
   * any navigation by the caller would cancel it and leave the workflow parked on
   * this task. See `waitForSubmit`.
   */
  async reAssess(): Promise<void> {
    await waitForSubmit(this.page, 'reviewAssessment.submit', async () => {
      await this.page.getByTestId(s.BTN_REASSESS).click();
    });
  }

  async accept(): Promise<void> {
    await this.page.getByTestId(s.BTN_ACCEPT).click();
  }

  /**
   * Finalize the assessment, returning only once the `submit` mutation has
   * responded (see `waitForSubmit` — the button re-enables before the request
   * lands, so a navigation after a bare click would cancel it).
   *
   * Clicking Finalize while the report is still generating raises a
   * "skip report generation?" confirmation; it is answered Yes, because the
   * report is not what finalizing is being tested for here.
   */
  async finalize(): Promise<void> {
    await waitForSubmit(this.page, 'reviewAssessment.submit', async () => {
      await this.page.getByTestId(s.BTN_ACCEPT).click();
      const confirm = this.page.getByTestId(s.SKIP_REPORT_CONFIRM);
      if (
        await confirm
          .waitFor({ state: 'visible', timeout: 5_000 })
          .then(() => true)
          .catch(() => false)
      ) {
        await this.page.getByTestId(s.BTN_SKIP_REPORT_YES).click();
      }
    });
  }

  /**
   * Wait until the screen has actually re-rendered as the finalized, read-only
   * review — the submitted banner is up, the results table says read-only, and
   * the per-row edit affordance is gone.
   *
   * `finalize()` only waits for the submit response, which is a moment before
   * the task-state refetch flips the UI. Anything asserting post-finalize state
   * has to wait for the render, not the response — and the table heading is the
   * marker that proves `isCompleted` reached the table that owns the switches.
   */
  async waitFinalized(): Promise<void> {
    await expect(
      this.page.getByText('Review submitted', { exact: false }).first(),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      this.page.getByTestId(s.ASSESSMENT_RESULTS_TABLE),
    ).toContainText(/read only/i, { timeout: 60_000 });
  }

  async undoEdits(): Promise<void> {
    await this.page.getByTestId(s.BTN_UNDO_EDITS).click();
  }
}
