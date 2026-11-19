/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Every callback reloads its workflow from disk, changes it and saves it.
 * These workflows reach the two places that once broke: the steps after a
 * fork whose untaken flows used up item numbers, and two callbacks arriving
 * together at a join.
 */
import { describe, it, expect } from 'vitest';
import { workflowHarness } from './workflow-harness.test-support.js';

const ENGINE = 'mat-test';

function userTask(
  id: string,
  task: string,
  incoming: string,
  outgoing: string,
) {
  return `<bpmn:userTask id="${id}" implementation="${ENGINE}:${task}">
      <bpmn:incoming>${incoming}</bpmn:incoming>
      <bpmn:outgoing>${outgoing}</bpmn:outgoing>
    </bpmn:userTask>`;
}

function flow(id: string, source: string, target: string, condition?: string) {
  return condition
    ? `<bpmn:sequenceFlow id="${id}" sourceRef="${source}" targetRef="${target}">
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${condition}</bpmn:conditionExpression>
    </bpmn:sequenceFlow>`
    : `<bpmn:sequenceFlow id="${id}" sourceRef="${source}" targetRef="${target}" />`;
}

function definitions(body: string, messages = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_1"
  targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="true">
    ${body}
  </bpmn:process>
  ${messages}
</bpmn:definitions>`;
}

/** A fork that takes one of four flows, then two steps one after the other. */
const FORK_THEN_STEPS = definitions(`
    <bpmn:startEvent id="Start"><bpmn:outgoing>Flow_Start</bpmn:outgoing></bpmn:startEvent>
    ${userTask('Activity_First', 'first', 'Flow_Start', 'Flow_First')}
    <bpmn:inclusiveGateway id="Gateway_Fork">
      <bpmn:incoming>Flow_First</bpmn:incoming>
      <bpmn:outgoing>Flow_Taken</bpmn:outgoing>
      <bpmn:outgoing>Flow_Skip1</bpmn:outgoing>
      <bpmn:outgoing>Flow_Skip2</bpmn:outgoing>
      <bpmn:outgoing>Flow_Skip3</bpmn:outgoing>
    </bpmn:inclusiveGateway>
    ${userTask('Activity_Second', 'second', 'Flow_Taken', 'Flow_Second')}
    ${userTask('Activity_Third', 'third', 'Flow_Second', 'Flow_Third')}
    <bpmn:inclusiveGateway id="Gateway_Join">
      <bpmn:incoming>Flow_Third</bpmn:incoming>
      <bpmn:incoming>Flow_Skip1</bpmn:incoming>
      <bpmn:incoming>Flow_Skip2</bpmn:incoming>
      <bpmn:incoming>Flow_Skip3</bpmn:incoming>
      <bpmn:outgoing>Flow_Join</bpmn:outgoing>
    </bpmn:inclusiveGateway>
    <bpmn:endEvent id="End"><bpmn:incoming>Flow_Join</bpmn:incoming></bpmn:endEvent>
    ${flow('Flow_Start', 'Start', 'Activity_First')}
    ${flow('Flow_First', 'Activity_First', 'Gateway_Fork')}
    ${flow('Flow_Taken', 'Gateway_Fork', 'Activity_Second', 'true')}
    ${flow('Flow_Skip1', 'Gateway_Fork', 'Gateway_Join', 'false')}
    ${flow('Flow_Skip2', 'Gateway_Fork', 'Gateway_Join', 'false')}
    ${flow('Flow_Skip3', 'Gateway_Fork', 'Gateway_Join', 'false')}
    ${flow('Flow_Second', 'Activity_Second', 'Activity_Third')}
    ${flow('Flow_Third', 'Activity_Third', 'Gateway_Join')}
    ${flow('Flow_Join', 'Gateway_Join', 'End')}`);

const WORK_MESSAGE = `Message_${ENGINE}:work_Activity_Work`;

/** A step and an async task side by side, meeting at a join. */
const STEP_BESIDE_TASK = definitions(
  `
    <bpmn:startEvent id="Start"><bpmn:outgoing>Flow_Start</bpmn:outgoing></bpmn:startEvent>
    <bpmn:parallelGateway id="Gateway_Fork">
      <bpmn:incoming>Flow_Start</bpmn:incoming>
      <bpmn:outgoing>Flow_ToReady</bpmn:outgoing>
      <bpmn:outgoing>Flow_ToWork</bpmn:outgoing>
    </bpmn:parallelGateway>
    ${userTask('Activity_Ready', 'ready', 'Flow_ToReady', 'Flow_Ready')}
    <bpmn:sendTask id="Activity_Work" implementation="${ENGINE}:work" messageRef="${WORK_MESSAGE}">
      <bpmn:incoming>Flow_ToWork</bpmn:incoming>
      <bpmn:outgoing>Flow_Work</bpmn:outgoing>
    </bpmn:sendTask>
    <bpmn:receiveTask id="Activity_WorkDone" implementation="Activity_Work" messageRef="${WORK_MESSAGE}">
      <bpmn:incoming>Flow_Work</bpmn:incoming>
      <bpmn:outgoing>Flow_WorkDone</bpmn:outgoing>
    </bpmn:receiveTask>
    <bpmn:parallelGateway id="Gateway_Join">
      <bpmn:incoming>Flow_Ready</bpmn:incoming>
      <bpmn:incoming>Flow_WorkDone</bpmn:incoming>
      <bpmn:outgoing>Flow_Join</bpmn:outgoing>
    </bpmn:parallelGateway>
    ${userTask('Activity_Next', 'next', 'Flow_Join', 'Flow_Next')}
    <bpmn:endEvent id="End"><bpmn:incoming>Flow_Next</bpmn:incoming></bpmn:endEvent>
    ${flow('Flow_Start', 'Start', 'Gateway_Fork')}
    ${flow('Flow_ToReady', 'Gateway_Fork', 'Activity_Ready')}
    ${flow('Flow_ToWork', 'Gateway_Fork', 'Activity_Work')}
    ${flow('Flow_Ready', 'Activity_Ready', 'Gateway_Join')}
    ${flow('Flow_Work', 'Activity_Work', 'Activity_WorkDone')}
    ${flow('Flow_WorkDone', 'Activity_WorkDone', 'Gateway_Join')}
    ${flow('Flow_Join', 'Gateway_Join', 'Activity_Next')}
    ${flow('Flow_Next', 'Activity_Next', 'End')}`,
  `<bpmn:message id="${WORK_MESSAGE}" name="${WORK_MESSAGE}" />`,
);

const { orchestrator, waitForItem, proceed } = workflowHarness({
  engine: ENGINE,
  workflows: {
    'fork-then-steps': FORK_THEN_STEPS,
    'step-beside-task': STEP_BESIDE_TASK,
  },
});

describe('a workflow reloaded for each callback', () => {
  // The fork's three untaken flows used up item numbers, so the second step
  // after it once resumed from the wrong item and failed.
  it('runs the steps after a fork whose other flows were not taken', async () => {
    const { instanceId } = await orchestrator().startWorkflow(
      'fork-then-steps',
      '1.0.0',
      { migrationId: 'mig-1' },
    );

    await proceed(instanceId, 'Activity_First');
    await proceed(instanceId, 'Activity_Second');
    await proceed(instanceId, 'Activity_Third');

    await expect
      .poll(
        async () =>
          (await orchestrator().getExecutionInstance(instanceId)).status,
        { timeout: 10_000 },
      )
      .toBe('end');
  });

  // Both callbacks once loaded the same state, and the later save undid the
  // other's change.
  it('keeps both callbacks that arrive together at a join', async () => {
    const { instanceId } = await orchestrator().startWorkflow(
      'step-beside-task',
      '1.0.0',
      { migrationId: 'mig-1' },
    );
    const ready = await waitForItem(instanceId, 'Activity_Ready');
    await waitForItem(instanceId, 'Activity_WorkDone');

    await Promise.all([
      orchestrator().invokeItem(instanceId, ready, {}),
      orchestrator().deliverMessage(instanceId, WORK_MESSAGE, {}),
    ]);

    await waitForItem(instanceId, 'Activity_Next');
  });
});
