/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The routes through `oracle.execution.bpmn`, read from the XML with
 * bpmn-moddle rather than run: which tasks each Path reaches, where a failure
 * goes back to, and what each task is handed. The checks every execution
 * workflow passes are in execution.bpmn.test.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { EXECUTION_TASK_METADATA } from '../procedures/execution-task-metadata.js';
import {
  loadProcess,
  reachableFrom,
  type IBpmnFlowElement,
  type IBpmnSequenceFlow,
} from './bpmn.test-support.js';

describe('oracle.execution.bpmn structural validation', () => {
  let xml: string;
  let flowElements: IBpmnFlowElement[];
  let sequenceFlows: IBpmnSequenceFlow[];
  let startEventId: string;

  beforeAll(async () => {
    const bpmn = await loadProcess('oracle.execution.bpmn');
    xml = bpmn.xml;
    flowElements = bpmn.flowElements;
    sequenceFlows = bpmn.flows;

    const startEvent = flowElements.find((el) => el.$type === 'bpmn:StartEvent');
    if (!startEvent) throw new Error('Missing StartEvent');
    startEventId = startEvent.id;
  });

  it('loopback target Activity_A1 has at least 2 incoming flows', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    for (const id of ['Activity_A1']) {
      const node = byId.get(id);
      expect(node, `${id} exists`).toBeDefined();
      expect(
        (node!.incoming ?? []).length,
        `${id} incoming count`,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  // Hybrid data migration = No for the whole wave: MAT runs none of the
  // execution steps, so the wave leaves before R1 and goes through the
  // SQL Server workflow's two manual tasks.
  it('Gateway_Manual sends a manual wave to Migrate data and every other wave to R1', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    const flowsFrom = (id: string) =>
      sequenceFlows.filter((f) => f.sourceRef.id === id);
    expect(flowsFrom('Activity_Deploy').map((f) => f.targetRef.id)).toEqual([
      'Gateway_Manual',
    ]);
    const gateway = byId.get('Gateway_Manual');
    const manual = flowsFrom('Gateway_Manual').find(
      (f) => f.id !== gateway?.default?.id,
    );
    const other = flowsFrom('Gateway_Manual').find(
      (f) => f.id === gateway?.default?.id,
    );
    expect(manual?.targetRef.id).toBe('Activity_Migrate');
    expect(other?.targetRef.id).toBe('Activity_R1');
    expect(flowsFrom('Activity_Migrate').map((f) => f.targetRef.id)).toEqual([
      'Activity_Test',
    ]);
    expect(byId.get(flowsFrom('Activity_Test')[0].targetRef.id)?.$type).toBe(
      'bpmn:EndEvent',
    );

    const condition = (
      manual as unknown as { conditionExpression?: { body?: string } }
    ).conditionExpression?.body;
    expect(condition).toBeDefined();
    const isManual = (data: unknown) =>
      new Function('data', `return (${condition});`)(data) as boolean;
    expect(
      isManual({ Activity_ConfigureExecution: { output: { manual: true } } }),
    ).toBe(true);
    expect(
      isManual({ Activity_ConfigureExecution: { output: { manual: false } } }),
    ).toBe(false);
    // A wave whose task completed before `manual` existed stays automatic.
    expect(
      isManual({
        Activity_ConfigureExecution: { output: { databaseCount: 1 } },
      }),
    ).toBe(false);
    expect(isManual({})).toBe(false);
  });

  // Walks the graph as one path would: at every path gateway (R1, R1a, R2 — the
  // ones whose flows are named "DataPump only" / "DataPump + DMS") only that path's
  // flow is followed. Every other branch and every recovery is followed, so the
  // result is everything the path can ever reach.
  function reachableOnPath(
    path: 'DataPump only' | 'DataPump + DMS',
  ): Set<string> {
    return reachableFrom(
      flowElements,
      startEventId,
      ({ name }) =>
        (name !== 'DataPump only' && name !== 'DataPump + DMS') ||
        name === path,
    );
  }

  // Path A's Source is quiesced from UA1, so it has no CDC to report on (AQ7),
  // no second quiesce (UQ7Q) and no drain gate (AF1) — it validates and then
  // decides (UA3) before the switch at F2.
  it('Path A skips the CDC cutover tasks and validates before deciding to switch', () => {
    const pathA = reachableOnPath('DataPump only');
    for (const id of [
      'Activity_UB1',
      'Activity_UB2',
      'Activity_AB3',
      'Activity_AQ7',
      'Activity_UQ7',
      'Activity_UQ7Q',
      'Activity_AF1',
    ]) {
      expect(pathA.has(id), `${id} is not on Path A`).toBe(false);
    }
    for (const id of [
      'Activity_UA1',
      'Activity_UF2A',
      'Activity_AF3',
      'Activity_UA3',
      'Activity_F2',
      'Activity_UF4',
      'EndEvent_1',
    ]) {
      expect(pathA.has(id), `${id} is on Path A`).toBe(true);
    }
  });

  it('Path B never reaches the Path A entry task', () => {
    const pathB = reachableOnPath('DataPump + DMS');
    expect(pathB.has('Activity_UA1'), 'Activity_UA1 is not on Path B').toBe(
      false,
    );
    for (const id of [
      'Activity_UB2',
      'Activity_AQ7',
      'Activity_UQ7Q',
      'Activity_AF1',
      'Activity_AF3',
      'Activity_UA3',
      'Activity_F2',
      'Activity_UF4',
      'EndEvent_1',
    ]) {
      expect(pathB.has(id), `${id} is on Path B`).toBe(true);
    }
  });

  // Both paths validate and decide before F2, the point of no return: Path A
  // straight after the Import, Path B once AF1 has drained CDC. From AF3 on the
  // tail is shared. Checked on the flows themselves, not on reachability, which
  // loops would blur.
  it('both paths enter validation before F2 and share AF3 → UA3 → F2 → UF4', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    const intoAf3 = sequenceFlows
      .filter((flow) => flow.targetRef.id === 'Activity_AF3')
      .map((flow) => ({
        from: flow.sourceRef.id,
        name: (byId.get(flow.id) as { name?: string } | undefined)?.name,
      }));
    expect(intoAf3).toContainEqual({
      from: 'Gateway_R2',
      name: 'No DataPump + DMS database',
    });
    expect(intoAf3).toContainEqual({ from: 'Activity_AF1c', name: undefined });

    const targetsOf = (id: string) =>
      sequenceFlows
        .filter((flow) => flow.sourceRef.id === id)
        .map((flow) => flow.targetRef.id);
    expect(targetsOf('Activity_AF3c')).toEqual(['Activity_UA3']);
    expect(targetsOf('Activity_UA3')).toEqual(['Activity_R4']);
    expect(targetsOf('Activity_R4')).toEqual(['Gateway_Q2A']);
    expect(targetsOf('Gateway_Q2A').sort()).toEqual(
      ['Activity_A1', 'Activity_F2'].sort(),
    );
    expect(targetsOf('Activity_F2')).toEqual(['Activity_UF4']);
  });

  // The application-test branch (AT1 test snapshot → UT5) is gone, and with it
  // the U2 opt-in that selected it: AB3 goes straight to AQ7.
  it('Path B has no test-snapshot branch', () => {
    const ids = new Set(flowElements.map((el) => el.id));
    for (const id of [
      'Activity_AT1',
      'Activity_AT1c',
      'Activity_UT5',
      'Gateway_Q5',
      'Gateway_Q6',
    ]) {
      expect(ids.has(id), `${id} is removed`).toBe(false);
    }
    expect(
      sequenceFlows
        .filter((flow) => flow.sourceRef.id === 'Activity_AB3c')
        .map((flow) => flow.targetRef.id),
    ).toEqual(['Activity_AQ7']);
  });

  // Only Hybrid waves reach Path A or B, and in Hybrid mode AF3 reads the
  // Source itself — so UF2A has nothing to collect on the way in. It survives
  // only as the User Task a failed AF3 parks on.
  it('UF2A is reached only by a failed AF3, and leads back into AF3', () => {
    const into = sequenceFlows
      .filter((flow) => flow.targetRef.id === 'Activity_UF2A')
      .map((flow) => flow.sourceRef.id);
    expect(into).toEqual(['Event_Retry_AF3']);

    const out = sequenceFlows
      .filter((flow) => flow.sourceRef.id === 'Activity_UF2A')
      .map((flow) => flow.targetRef.id);
    expect(out).toEqual(['Activity_AF3']);
  });

  // I-36: every Async Task's receiveTask half carries a catch-all boundary
  // error event routing back into the process, so a failed step parks the wave
  // on a User Task instead of terminating the whole instance. The two properties
  // worth pinning are the ones a hand-edit gets wrong: a boundary event with an
  // `errorRef` (which stops catching everything) and a recovery flow pointed at
  // an Async Task (which retries automatically and loops on the external causes
  // these failures actually have).
  //
  // The landing may be R1, the roster count (a sync waveRosterSummary task),
  // and the gateways after it. Event_Retry_A1 needs that: A1 is shared by both
  // paths, so its recovery is re-dispatched to UB1 and/or UA1 by what the
  // databases that failed need — there is no single upstream User Task to
  // return to. Every branch a gateway takes because some database needs it
  // lands on a User Task; only a default ("no database needs this") goes on,
  // and the engine never takes every default after a failure, since a database
  // that failed always needs its Path's entry again. The invariant being
  // enforced is unchanged: a failure never re-enters an Async Task without a
  // human in between.
  it('every boundary event is a catch-all error event whose recovery flow reaches only User Tasks', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    const boundaryEvents = flowElements.filter(
      (el) => el.$type === 'bpmn:BoundaryEvent',
    );

    expect(boundaryEvents.length).toBeGreaterThan(0);

    for (const event of boundaryEvents) {
      const attachedTo = event.attachedToRef?.id;
      expect(attachedTo, `${event.id} declares attachedToRef`).toBeDefined();
      expect(byId.get(attachedTo!)?.$type, `${event.id} attaches to a receiveTask`).toBe(
        'bpmn:ReceiveTask',
      );

      const definitions = event.eventDefinitions ?? [];
      expect(definitions.length, `${event.id} has one event definition`).toBe(1);
      expect(definitions[0].$type, `${event.id} is an error event`).toBe(
        'bpmn:ErrorEventDefinition',
      );
      // No errorRef: the failure codes come from Async Task callbacks and are
      // not enumerated in this BPMN, so the handler has to catch by position.
      expect(
        definitions[0].errorRef,
        `${event.id} catches every error code`,
      ).toBeUndefined();

      const recoveries = sequenceFlows.filter(
        (flow) => flow.sourceRef.id === event.id,
      );
      expect(recoveries.length, `${event.id} has one recovery flow`).toBe(1);

      let target = byId.get(recoveries[0].targetRef.id);
      if (
        target?.$type === 'bpmn:ServiceTask' &&
        target.implementation === 'mat-database:waveRosterSummary'
      ) {
        const onward = sequenceFlows.filter((f) => f.sourceRef.id === target!.id);
        expect(onward.length, `${target.id} leads on to one gateway`).toBe(1);
        target = byId.get(onward[0].targetRef.id);
      }
      if (target?.$type === 'bpmn:ExclusiveGateway') {
        let conditional = 0;
        let gateway: typeof target | undefined = target;
        while (gateway?.$type === 'bpmn:ExclusiveGateway') {
          let next: typeof target | undefined;
          for (const flow of gateway.outgoing ?? []) {
            const onto = byId.get(flow.targetRef.id);
            if (flow.id === gateway.default?.id) {
              next = onto;
              continue;
            }
            conditional++;
            expect(
              onto?.$type,
              `${recoveries[0].id} routes via ${gateway.id}, whose ${flow.id} must land on a User Task`,
            ).toBe('bpmn:UserTask');
          }
          // A User Task on the way back to the next gateway (UB1 → R1a).
          if (next?.$type === 'bpmn:UserTask') {
            next = byId.get(next.outgoing?.[0]?.targetRef.id ?? '');
          }
          gateway = next?.$type === 'bpmn:ExclusiveGateway' ? next : undefined;
        }
        expect(
          conditional,
          `${recoveries[0].id} has User Tasks to dispatch the recovery to`,
        ).toBeGreaterThan(0);
        continue;
      }

      expect(
        target?.$type,
        `${recoveries[0].id} resumes the wave at a User Task, not straight back into an Async Task`,
      ).toBe('bpmn:UserTask');
    }
  });

  // A wave may hold both Paths (06 D-1, W). Its entry runs UB1 before UA1, so
  // Path A's downtime (from UA1) does not also cover UB1's work, and each runs
  // only when the roster count says some database needs it.
  it('a wave holding both Paths goes R1 → UB1 → UA1 → A1, then R2 → the CDC section → AF3', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    const flow = (id: string) => sequenceFlows.find((f) => f.id === id);
    const condition = (id: string) =>
      (byId.get(id) as { conditionExpression?: { body?: string } } | undefined)
        ?.conditionExpression?.body ?? '';

    expect(flow('Flow_R1_PathB')?.targetRef.id).toBe('Activity_UB1');
    expect(flow('Flow_UB1')?.targetRef.id).toBe('Gateway_R1a');
    expect(flow('Flow_R1_NoPathB')?.targetRef.id).toBe('Gateway_R1a');
    expect(flow('Flow_R1a_PathA')?.targetRef.id).toBe('Activity_UA1');
    expect(flow('Flow_UA1')?.targetRef.id).toBe('Activity_A1');
    expect(flow('Flow_R1a_NoPathA')?.targetRef.id).toBe('Activity_A1');
    expect(flow('Flow_Retry_A1')?.targetRef.id).toBe('Activity_R1');
    expect(condition('Flow_R1_PathB')).toContain('data.Activity_R1');
    expect(condition('Flow_R1_PathB')).toContain('.UB1');
    expect(condition('Flow_R1a_PathA')).toContain('.UA1');

    expect(flow('Flow_A2c')?.targetRef.id).toBe('Activity_R2');
    // UB2 pauses the Target's triggers and jobs before CDC starts.
    expect(flow('Flow_R2_PathB')?.targetRef.id).toBe('Activity_UB2');
    expect(flow('Flow_UB2')?.targetRef.id).toBe('Activity_AB3');
    expect(byId.get('Activity_UB2')?.$type).toBe('bpmn:UserTask');
    expect(flow('Flow_R2_NoPathB')?.targetRef.id).toBe('Activity_AF3');
    expect(condition('Flow_R2_PathB')).toContain('data.Activity_R2');
    expect(condition('Flow_R2_PathB')).toContain('.AB3');
    // No gateway picks one Path for the whole wave any more.
    expect(byId.has('Gateway_Q1')).toBe(false);
    expect(byId.has('Gateway_Q1b')).toBe(false);
  });

  it('the R* gateways take a branch exactly when its count is above 0', () => {
    const byId = new Map(flowElements.map((el) => [el.id, el]));
    const evaluate = (id: string, data: Record<string, unknown>) => {
      const body = (
        byId.get(id) as { conditionExpression?: { body?: string } } | undefined
      )?.conditionExpression?.body;
      return new Function('data', `return (${body});`)(data) as boolean;
    };
    const summary = (eligible: Record<string, number>) => ({
      Activity_R1: { output: { eligible } },
      Activity_R2: { output: { eligible } },
      Activity_R4: { output: { eligible } },
      Activity_R3: { output: { eligible } },
    });

    expect(evaluate('Flow_R1_PathB', summary({ UB1: 1, UA1: 0, AB3: 1 }))).toBe(true);
    expect(evaluate('Flow_R1_PathB', summary({ UB1: 0, UA1: 2, AB3: 0 }))).toBe(false);
    expect(evaluate('Flow_R1a_PathA', summary({ UB1: 1, UA1: 2, AB3: 1 }))).toBe(true);
    expect(evaluate('Flow_R1a_PathA', summary({ UB1: 1, UA1: 0, AB3: 1 }))).toBe(false);
    expect(evaluate('Flow_R2_PathB', summary({ UB1: 0, UA1: 0, AB3: 1 }))).toBe(true);
    expect(evaluate('Flow_R2_PathB', summary({ UB1: 0, UA1: 1, AB3: 0 }))).toBe(false);
    // R4: back to A1 while UA3 sent any database back to export again.
    expect(evaluate('Flow_Q2A_Refresh', summary({ UB1: 0, UA1: 1, AB3: 0, A1: 1 }))).toBe(true);
    expect(evaluate('Flow_Q2A_Refresh', summary({ UB1: 0, UA1: 0, AB3: 0, A1: 0 }))).toBe(false);
    // R3: back to AQ7 while UQ7 asked for any readiness report again.
    expect(evaluate('Flow_R3_Again', summary({ UB1: 0, UA1: 0, AB3: 1, A1: 0, AQ7: 1 }))).toBe(true);
    expect(evaluate('Flow_R3_Again', summary({ UB1: 0, UA1: 0, AB3: 1, A1: 0, AQ7: 0 }))).toBe(false);
    // Before R1 has run there is nothing to read: take no branch.
    expect(evaluate('Flow_R1_PathB', {})).toBe(false);
    expect(evaluate('Flow_Q2A_Refresh', {})).toBe(false);
    expect(evaluate('Flow_R3_Again', {})).toBe(false);
  });

  // Stage 4-6: UQ7 decides each database AQ7 failed for, and R3 takes the
  // ones checked again back to AQ7; a failed AB3 is counted again at R1, so a
  // mixed wave is not walked through a UA1 no database needs.
  it('UQ7 goes through R3 to AQ7 or UQ7Q, and a failed AB3 comes back through R1', () => {
    const targetsOf = (id: string) =>
      sequenceFlows
        .filter((flow) => flow.sourceRef.id === id)
        .map((flow) => flow.targetRef.id)
        .sort();

    expect(targetsOf('Activity_UQ7')).toEqual(['Activity_R3']);
    expect(targetsOf('Activity_R3')).toEqual(['Gateway_R3']);
    expect(targetsOf('Gateway_R3')).toEqual(['Activity_AQ7', 'Activity_UQ7Q']);
    expect(targetsOf('Event_Retry_AQ7')).toEqual(['Activity_UQ7']);
    expect(targetsOf('Event_Retry_AB3')).toEqual(['Activity_R1']);
  });

  // A execution User Task lists the wave's databases and takes a decision per
  // database (05 Stage 3-1), which it can only do if the workflow hands it the
  // wave's entityIds. Missing them, the page silently falls back to one
  // decision for the whole wave — which is how UA1/UB1/UQ7/UA3/F2/UF4 first
  // shipped.
  it('hands the wave entityIds to every execution User Task', () => {
    // SQL Server's User Tasks are in its own workflow.
    const userTaskNames = new Set(
      EXECUTION_TASK_METADATA.filter(
        (t) => t.type === 'user' && !t.name.startsWith('sqlServer'),
      ).map((t) => t.name),
    );
    const userTasks = flowElements.filter(
      (el) =>
        el.$type === 'bpmn:UserTask' &&
        userTaskNames.has((el.implementation ?? '').split(':')[1] ?? ''),
    );
    expect(userTasks.length).toBe(userTaskNames.size);
    // Read from the XML itself: without the camunda descriptor, bpmn-moddle
    // keeps <camunda:inputOutput> as untyped children.
    for (const task of userTasks) {
      const start = xml.indexOf(`<bpmn:userTask id="${task.id}"`);
      const body = xml.slice(start, xml.indexOf('</bpmn:userTask>', start));
      expect(body, `${task.id} receives entityIds`).toContain(
        '<camunda:inputParameter name="entityIds">',
      );
    }
  });

  it('every Async Task receiveTask has a boundary error event, except Activity_CompleteIac', () => {
    const attachedTo = new Set(
      flowElements
        .filter((el) => el.$type === 'bpmn:BoundaryEvent')
        .map((el) => el.attachedToRef?.id),
    );

    for (const recv of flowElements.filter(
      (el) => el.$type === 'bpmn:ReceiveTask',
    )) {
      // CompleteIac alone is deliberately unhandled: it fails before the wave
      // has created anything, so terminating costs nothing to recreate and
      // there is no User Task upstream that could safely be re-entered. See
      // the comment on it in the BPMN.
      const expected = recv.id !== 'Activity_CompleteIac';
      expect(attachedTo.has(recv.id), `${recv.id} has a boundary error event`).toBe(
        expected,
      );
    }
  });
});
