/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Structural checks every execution workflow passes, read from the XML with
 * bpmn-moddle rather than run. They catch what hand-editing BPMN XML gets
 * wrong most: elements the diagram does not draw, dangling flows, unpaired
 * send/receive tasks, missing messages, tasks the engine does not declare,
 * gateways with no default branch, and unreachable nodes.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { EXECUTION_TASK_METADATA } from '../procedures/execution-task-metadata.js';
import {
  loadProcess,
  reachableFrom,
  type IBpmnProcess,
} from './bpmn.test-support.js';

// The tasks the execution workflows use that are not execution tasks.
const OTHER_KNOWN_TASKS = [
  'configureExecutionSettings',
  'generateIac',
  'reviewRefineIac',
  'deployInfrastructure',
  // The manual branch (Hybrid data migration = No).
  'dataMigration',
  'testValidate',
];

describe.each(['oracle.execution.bpmn', 'sqlserver.execution.bpmn'])(
  '%s structure',
  (fileName) => {
    let bpmn: IBpmnProcess;
    const ofType = (type: string) =>
      bpmn.flowElements.filter((el) => el.$type === type);

    beforeAll(async () => {
      bpmn = await loadProcess(fileName);
    });

    it('draws every flow element and sequenceFlow', () => {
      for (const el of bpmn.flowElements) {
        expect(bpmn.diagramElementIds.has(el.id), `${el.id} has DI`).toBe(true);
      }
    });

    it('resolves every sequenceFlow sourceRef/targetRef to a known element', () => {
      for (const flow of bpmn.flows) {
        expect(
          bpmn.elements.has(flow.sourceRef.id),
          `${flow.id} sourceRef`,
        ).toBe(true);
        expect(
          bpmn.elements.has(flow.targetRef.id),
          `${flow.id} targetRef`,
        ).toBe(true);
      }
    });

    it('pairs every sendTask with a receiveTask sharing its messageRef, backed by a declared message', () => {
      const sendTasks = ofType('bpmn:SendTask');
      const receiveTasks = ofType('bpmn:ReceiveTask');
      const messageIds = new Set(
        bpmn.rootElements
          .filter((el) => el.$type === 'bpmn:Message')
          .map((m) => m.id),
      );
      expect(sendTasks.length).toBeGreaterThan(0);
      for (const send of sendTasks) {
        const mref = send.messageRef?.id;
        expect(mref, `${send.id} has a messageRef`).toBeDefined();
        expect(messageIds.has(mref!), `${mref} is declared`).toBe(true);
        expect(
          receiveTasks.find((r) => r.messageRef?.id === mref),
          `${send.id} (messageRef ${mref}) has a matching receiveTask`,
        ).toBeDefined();
      }
      for (const recv of receiveTasks) {
        const mref = recv.messageRef?.id;
        expect(mref, `${recv.id} has a messageRef`).toBeDefined();
        expect(messageIds.has(mref!), `${mref} is declared`).toBe(true);
      }
    });

    it('binds every implementation="mat-database:X" to a task the engine declares', () => {
      const declared = new Set([
        ...EXECUTION_TASK_METADATA.map((task) => task.name),
        ...OTHER_KNOWN_TASKS,
      ]);
      const implementations = bpmn.flowElements
        .map((el) => el.implementation)
        .filter((impl): impl is string => !!impl?.startsWith('mat-database:'));
      expect(implementations.length).toBeGreaterThan(0);
      for (const impl of implementations) {
        expect(declared.has(impl.split(':')[1]), `${impl} is declared`).toBe(
          true,
        );
      }
    });

    it('gives every exclusiveGateway with more than one outgoing flow a default among them', () => {
      for (const gw of ofType('bpmn:ExclusiveGateway')) {
        const outgoing = gw.outgoing ?? [];
        if (outgoing.length <= 1) continue;
        expect(gw.default, `${gw.id} has a default flow`).toBeDefined();
        expect(
          outgoing.some((o) => o.id === gw.default!.id),
          `${gw.id}'s default is one of its own outgoing flows`,
        ).toBe(true);
      }
    });

    it('reaches every node and every EndEvent from the StartEvent', () => {
      const [start] = ofType('bpmn:StartEvent');
      const visited = reachableFrom(bpmn.flowElements, start.id);
      expect(ofType('bpmn:EndEvent').length).toBeGreaterThan(0);
      for (const el of bpmn.flowElements) {
        if (el.$type === 'bpmn:SequenceFlow') continue;
        expect(
          visited.has(el.id),
          `${el.id} is reachable from StartEvent`,
        ).toBe(true);
      }
    });
  },
);
