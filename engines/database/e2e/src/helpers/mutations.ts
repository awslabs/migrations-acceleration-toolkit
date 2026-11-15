/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';

/**
 * Run `action` (the clicks that hand a task back to the workflow) and don't
 * return until the engine's `<route>` mutation has actually responded.
 *
 * Why this exists: the pilet's submit handlers dismiss their confirmation modal
 * and re-enable their button *synchronously*, before the network work they kick
 * off has finished. `handleConfirmReassess`
 * (packages/pilet/src/ReviewAssessmentIssues.tsx) closes the modal, then awaits
 * one `updateRecord` write per still-incomplete row, and only then fires
 * `submit`. A page object that treats "the modal closed" as proof of submission
 * therefore returns while the writes are still in flight — and the caller's next
 * `page.goto` (e.g. AssessmentPage's poll loop) tears the page down, cancelling
 * them so `submit` is never reached at all. The workflow stays parked on the task
 * and the failure surfaces minutes later as a bogus "the workflow never moved
 * on".
 *
 * Waiting for the submit RESPONSE is what actually proves the workflow was handed
 * the task, so nothing can be lost to a navigation afterwards. Arming the wait
 * before `action` runs is essential — a response can land before we start
 * listening — so that ordering is enforced here rather than left to call sites.
 *
 * The budget is generous because the work behind one click scales with the
 * inventory: `excludeIncomplete` writes each incomplete row sequentially (each
 * write rebases onto the latest revision) before submitting.
 */
export async function waitForSubmit(
  page: Page,
  route: string,
  action: () => Promise<void>,
  timeoutMs = 120_000,
): Promise<void> {
  const pending = page.waitForResponse(
    (res) =>
      res.url().includes(`/api/${route}`) && res.request().method() === 'POST',
    { timeout: timeoutMs },
  );
  try {
    await action();
  } catch (error) {
    // `action` never got as far as submitting, so nothing will ever answer
    // `pending`. Swallow its eventual timeout rejection: left unhandled it
    // surfaces minutes later as an unhandled rejection attributed to whatever
    // test is running by then, burying the real error re-thrown here.
    void pending.catch(() => {});
    throw error;
  }
  const response = await pending;
  expect(
    response.ok(),
    `${route} responded ${response.status()} — the task was not submitted`,
  ).toBeTruthy();
}
