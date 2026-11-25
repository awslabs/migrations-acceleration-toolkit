/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
  loadProcess,
  reachableFrom,
  type IBpmnFlowElement,
  type IBpmnSequenceFlow,
} from './bpmn.test-support.js';

const NATIVE_BACKUP_STEPS = [
  'Activity_ConnectTarget',
  'Activity_SetUp',
  'Activity_CheckServers',
  'Activity_Restore',
  'Activity_RetryRestore',
  'Activity_RestoreLogs',
  'Activity_RetryRestoreLogs',
  'Activity_PrepareRdsNative',
  'Activity_ReadyToCutOver',
  'Activity_FinishRestore',
  'Activity_RetryFinishRestore',
];
const MAT_BACKUP_STEPS = [
  'Activity_FullBackup',
  'Activity_RetryFullBackup',
  'Activity_FinalLogBackup',
  'Activity_RetryFinalLogBackup',
];
const YOUR_BACKUP_STEPS = [
  'Activity_ManualFullBackup',
  'Activity_ManualFinalLogBackup',
];
const OTHER_STRATEGY_STEPS = [
  'Activity_MigrateToCutover',
  'Activity_PrepareRdsOther',
  'Activity_FinishMigration',
];
const PREPARE_RDS_STEPS = [
  'Activity_PrepareRdsNative',
  'Activity_PrepareRdsOther',
];
const WAVE_STEPS = [
  'Activity_ConfigureExecution',
  'Activity_GenerateIac',
  'Activity_Deploy',
  'Activity_StopApplications',
  'Activity_SwitchApplications',
  'Activity_CleanUp',
];

let xml: string;
let flowElements: IBpmnFlowElement[];
let elements: Map<string, IBpmnFlowElement>;
let flows: IBpmnSequenceFlow[];

beforeAll(async () => {
  ({ xml, flowElements, elements, flows } = await loadProcess(
    'sqlserver.execution.bpmn',
  ));
});

function targetsOf(id: string): string[] {
  return flows
    .filter((flow) => flow.sourceRef.id === id)
    .map((flow) => flow.targetRef.id);
}

function inputMapping(
  activityId: string,
  parameter: string,
): string | undefined {
  const start = xml.indexOf(`id="${activityId}"`);
  const end = Math.min(
    ...['</bpmn:userTask>', '</bpmn:sendTask>']
      .map((tag) => xml.indexOf(tag, start))
      .filter((index) => index >= 0),
  );
  return new RegExp(
    `<camunda:inputParameter name="${parameter}">\\s*(?:<camunda:script>)?([^<]*)<`,
  )
    .exec(xml.slice(start, end))?.[1]
    .trim();
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function evaluate(expression: string, data: unknown): unknown {
  return new Function('data', `return (${unescapeXml(expression)});`)(data);
}

function wave(
  automated: string[],
  manualBackup: string[],
  otherStrategy: string[] = [],
) {
  return {
    $input: {
      entities: [...automated, ...manualBackup, ...otherStrategy].map((id) => ({
        id,
      })),
    },
    Activity_ConfigureExecution: {
      output: {
        nativeBackupEntityIds: [...automated, ...manualBackup],
        automatedEntityIds: automated,
        manualBackupEntityIds: manualBackup,
        otherStrategyEntityIds: otherStrategy,
      },
    },
  };
}

describe('sqlserver.execution.bpmn', () => {
  // Without one, a failed step would end the workflow, and the wave with it.
  it('sends each failed MAT step to a step that shows why, then runs it again', () => {
    const completions = [...elements.values()].filter(
      (element) =>
        element.$type === 'bpmn:ReceiveTask' &&
        elements
          .get(element.implementation!)
          ?.implementation?.startsWith('mat-database:sqlServer'),
    );
    expect(completions.length).toBeGreaterThan(0);
    for (const completion of completions) {
      const retry = [...elements.values()].find(
        (element) =>
          element.$type === 'bpmn:BoundaryEvent' &&
          element.attachedToRef?.id === completion.id,
      );
      // Every error, not only one of them.
      const [definition] = retry?.eventDefinitions ?? [];
      expect(definition?.$type, completion.id).toBe(
        'bpmn:ErrorEventDefinition',
      );
      expect(definition?.errorRef, completion.id).toBeUndefined();
      const [step] = targetsOf(retry!.id);
      expect(targetsOf(step), completion.id).toEqual([
        completion.implementation,
      ]);
      expect(
        evaluate(inputMapping(step, 'failure')!, {
          [completion.id]: { error: 'it failed' },
        }),
        step,
      ).toBe('it failed');
    }
  });

  it('heads each retry with the step it runs again', () => {
    for (const element of elements.values()) {
      if (element.implementation !== 'mat-database:sqlServerRetryStep')
        continue;
      const header = new RegExp(
        `id="${element.id}"[^>]*sqlServerRetryStep\\.stepHeaders\\.(\\w+)"`,
      ).exec(xml)?.[1];
      expect(header, element.id).toBeDefined();
      expect(inputMapping(element.id, 'retriedStep'), element.id).toBe(header);
    }
  });

  it('prepares RDS on every path before the cutover, and on the native paths while the logs restore', () => {
    for (const id of [
      'Activity_FullBackup',
      'Activity_ManualFullBackup',
      'Activity_Restore',
      'Activity_RestoreLogs',
      'Activity_MigrateToCutover',
      'Activity_ReadyToCutOver',
      'Activity_StopApplications',
      ...PREPARE_RDS_STEPS,
    ]) {
      expect(elements.has(id), id).toBe(true);
    }
    const withoutPreparing = (start: string) =>
      reachableFrom(
        flowElements,
        start,
        (flow) => !PREPARE_RDS_STEPS.includes(flow.targetRef.id),
      );
    for (const start of ['Activity_FullBackup', 'Activity_ManualFullBackup']) {
      const reached = withoutPreparing(start);
      expect(reached.has('Activity_ReadyToCutOver'), start).toBe(false);
      expect(reached.has('Activity_RestoreLogs'), start).toBe(true);
    }
    expect(
      withoutPreparing('Activity_MigrateToCutover').has(
        'Activity_StopApplications',
      ),
    ).toBe(false);
    expect(
      reachableFrom(flowElements, 'Activity_RestoreLogs').has(
        'Activity_PrepareRdsNative',
      ),
    ).toBe(false);
  });

  it('stops the applications on the native paths only once Ready to cut over and the log restores have both ended', () => {
    const [join] = targetsOf('Activity_ReadyToCutOver');
    const joined = elements.get(join);

    expect(joined?.$type).toBe('bpmn:ParallelGateway');
    expect(
      (joined?.incoming ?? []).map((flow) => flow.sourceRef.id).sort(),
    ).toEqual(['Activity_ReadyToCutOver', 'Activity_RestoreLogsDone']);
    expect(
      reachableFrom(flowElements, join).has('Activity_StopApplications'),
    ).toBe(true);
    expect(
      reachableFrom(
        flowElements,
        'Activity_Restore',
        (flow) => flow.targetRef.id !== join,
      ).has('Activity_StopApplications'),
    ).toBe(false);
  });

  it('gives each step the servers it is for, and the wave-wide steps every server', () => {
    const data = wave(['sql1'], ['sql2'], ['sql3']);
    const expectServers = (ids: string[], servers: string[]) => {
      for (const id of ids) {
        expect(evaluate(inputMapping(id, 'entityIds')!, data), id).toEqual(
          servers,
        );
      }
    };
    expectServers(NATIVE_BACKUP_STEPS, ['sql1', 'sql2']);
    expectServers(MAT_BACKUP_STEPS, ['sql1']);
    expectServers(YOUR_BACKUP_STEPS, ['sql2']);
    expectServers(OTHER_STRATEGY_STEPS, ['sql3']);
    expectServers(WAVE_STEPS, ['sql1', 'sql2', 'sql3']);
  });
});
