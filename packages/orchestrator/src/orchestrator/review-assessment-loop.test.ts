/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Drives the real oracle assessment BPMN through the review-assessment gateway
 * to verify that submitting with inventoryEdited=true loops back to the
 * assessment send task instead of taking the default ("Confirmed") flow.
 */
import { describe, it, expect } from 'vitest';
import {
  readDatabaseWorkflow,
  workflowHarness,
} from './workflow-harness.test-support.js';

const REVIEW_ASSESSMENT_ELEMENT = 'Activity_18uhevh';
const SEND_ASSESSMENT_ELEMENT = 'Activity_0tk79g3';
const RECEIVE_ASSESSMENT_ELEMENT = 'Activity_1adkvw5';
const DISCOVERY_ELEMENT = 'Activity_1o8rnpx';
const REVIEW_INVENTORY_ELEMENT = 'Activity_0z2v3cg';

const { orchestrator, waitForItem, proceed, finish, inputsTo } =
  workflowHarness({
    workflows: {
      'oracle-assessment-test': readDatabaseWorkflow('oracle.assessment.bpmn'),
    },
  });

/** Runs the workflow up to the "Review Recommended Migration" user task. */
async function runToReviewAssessment(): Promise<string> {
  const started = await orchestrator().startWorkflow(
    'oracle-assessment-test',
    '1.0.0',
    { migrationId: 'mig-1' },
    { name: 'loop test' },
  );
  const instanceId = started.instanceId;

  await proceed(instanceId, DISCOVERY_ELEMENT, {
    inventoryRevisionId: 'rev-1',
    entities: [],
  });
  await proceed(instanceId, REVIEW_INVENTORY_ELEMENT, {
    inventoryRevisionId: 'rev-1',
    entities: [],
  });
  await finish(instanceId, RECEIVE_ASSESSMENT_ELEMENT, {
    inventoryRevisionId: 'rev-2',
    failureCountTotal: 0,
    entities: [],
  });

  await waitForItem(instanceId, REVIEW_ASSESSMENT_ELEMENT);
  return instanceId;
}

const assessmentRuns = () => inputsTo('assessment').length;

describe('review assessment gateway', () => {
  it('loops back to assessment when inventoryEdited is true', async () => {
    const instanceId = await runToReviewAssessment();
    const runsBefore = assessmentRuns();

    const itemId = await waitForItem(instanceId, REVIEW_ASSESSMENT_ELEMENT);
    await orchestrator().invokeItem(instanceId, itemId, {
      inventoryRevisionId: 'rev-3',
      inventoryEdited: true,
      entities: [],
    });

    // The loop-back re-invokes the assessment send task on the engine.
    await expect.poll(assessmentRuns, { timeout: 15_000 }).toBe(runsBefore + 1);

    const instance = await orchestrator().getExecutionInstance(instanceId);
    const data = instance.data as Record<string, any>;

    expect(data[REVIEW_ASSESSMENT_ELEMENT]?.output?.inventoryEdited).toBe(true);
    expect(instance.status).not.toBe('end');
    expect(
      instance.items.some(
        (i) => i.elementId === SEND_ASSESSMENT_ELEMENT && i.status === 'end',
      ),
    ).toBe(true);
  }, 60_000);

  it('completes the workflow when inventoryEdited is false', async () => {
    const instanceId = await runToReviewAssessment();
    const itemId = await waitForItem(instanceId, REVIEW_ASSESSMENT_ELEMENT);
    await orchestrator().invokeItem(instanceId, itemId, {
      inventoryRevisionId: 'rev-3',
      inventoryEdited: false,
      entities: [],
    });

    await expect
      .poll(
        async () =>
          (await orchestrator().getExecutionInstance(instanceId)).status,
        { timeout: 15_000 },
      )
      .toBe('end');
  }, 60_000);
});
