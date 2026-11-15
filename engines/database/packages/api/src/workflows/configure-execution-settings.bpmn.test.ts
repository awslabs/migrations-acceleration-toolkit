/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Structural checks for where the configureExecutionSettings user task sits:
 * first in each wave's execution workflow, before IaC generation and fed the
 * same entity ids, and no longer in the Assessment workflow, whose "Confirmed"
 * branch goes straight to its end event again.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadProcess, type IBpmnProcess } from './bpmn.test-support.js';

const CONFIGURE_ID = 'Activity_ConfigureExecution';
const GENERATE_IAC_ID = 'Activity_GenerateIac';
const EXECUTION_WORKFLOWS = [
  'oracle.execution.bpmn',
  'mixed.execution.bpmn',
  'sqlserver.execution.bpmn',
];

// bpmn-moddle without the camunda descriptor keeps extension elements as
// generic XML, so the input mapping is read from the activity's own XML.
function entityIdsMapping(xml: string, activityId: string): string | undefined {
  const start = xml.indexOf(`id="${activityId}"`);
  if (start < 0) return undefined;
  const ends = ['</bpmn:userTask>', '</bpmn:sendTask>']
    .map((tag) => xml.indexOf(tag, start))
    .filter((i) => i >= 0);
  const block = xml.slice(start, Math.min(...ends));
  const match = block.match(
    /<camunda:inputParameter name="entityIds">\s*<camunda:script>([^<]*)<\/camunda:script>/,
  );
  return match?.[1].trim();
}

describe.each(EXECUTION_WORKFLOWS)(
  '%s configureExecutionSettings task',
  (fileName) => {
    let model: IBpmnProcess;

    beforeAll(async () => {
      model = await loadProcess(fileName);
    });

    it('is a user task bound to the engine task', () => {
      const task = model.elements.get(CONFIGURE_ID);
      expect(task?.$type).toBe('bpmn:UserTask');
      expect(task?.implementation).toBe(
        'mat-database:configureExecutionSettings',
      );
    });

    it('is the first step after the start event and leads to IaC generation', () => {
      const start = [...model.elements.values()].find(
        (el) => el.$type === 'bpmn:StartEvent',
      );
      const fromStart = model.flows.filter(
        (f) => f.sourceRef?.id === start?.id,
      );
      expect(fromStart.map((f) => f.targetRef?.id)).toEqual([CONFIGURE_ID]);
      const fromConfigure = model.flows.filter(
        (f) => f.sourceRef?.id === CONFIGURE_ID,
      );
      expect(fromConfigure.map((f) => f.targetRef?.id)).toEqual([
        GENERATE_IAC_ID,
      ]);
      const intoGenerate = model.flows.filter(
        (f) => f.targetRef?.id === GENERATE_IAC_ID,
      );
      expect(intoGenerate.map((f) => f.sourceRef?.id)).toEqual([CONFIGURE_ID]);
    });

    it("receives the wave's entity ids the same way IaC generation does", () => {
      const mapping = entityIdsMapping(model.xml, CONFIGURE_ID);
      expect(mapping).toBeDefined();
      expect(mapping).toBe(entityIdsMapping(model.xml, GENERATE_IAC_ID));
    });

    it('has a diagram shape for the task and both of its flows', () => {
      const ids = [
        CONFIGURE_ID,
        ...model.flows
          .filter(
            (f) =>
              f.sourceRef?.id === CONFIGURE_ID ||
              f.targetRef?.id === CONFIGURE_ID,
          )
          .map((f) => f.id),
      ];
      for (const id of ids) {
        expect(model.diagramElementIds.has(id), `${id} has DI`).toBe(true);
      }
    });
  },
);

describe('oracle.assessment.bpmn', () => {
  it('no longer contains the task, and "Confirmed" ends the assessment', async () => {
    const model = await loadProcess('oracle.assessment.bpmn');
    expect(model.elements.has(CONFIGURE_ID)).toBe(false);
    expect(model.xml).not.toContain('configureExecutionSettings');
    const gateway = model.elements.get('Gateway_0rgfq99');
    const confirmed = model.flows.find((f) => f.id === gateway?.default?.id);
    expect(model.elements.get(confirmed?.targetRef?.id ?? '')?.$type).toBe(
      'bpmn:EndEvent',
    );
  });
});
