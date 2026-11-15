/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { applyEntityScope, countFilteredEntities } from './entity-scope';
import { extractTaskElements } from '../../utils/bpmn-xml-utils';
import type { XmlTaskElement } from '../../utils/bpmn-xml-utils';
import type { BoardTask, BoardTaskStatus } from './types';

const PATH_B = 'recMigrationStrategy=oracle-data-pump-and-aws-dms';
const PATH_A = 'recMigrationStrategy!=oracle-data-pump-and-aws-dms';
const METADATA = {
  a1: { recMigrationStrategy: 'oracle-data-pump' },
  a2: { recMigrationStrategy: 'oracle-data-pump' },
  b1: { recMigrationStrategy: 'oracle-data-pump-and-aws-dms' },
};

describe('countFilteredEntities', () => {
  it('counts what an equality or an inequality selects, and everything without a filter', () => {
    const ids = ['a1', 'a2', 'b1'];
    expect(countFilteredEntities(ids, METADATA, PATH_B)).toBe(1);
    expect(countFilteredEntities(ids, METADATA, PATH_A)).toBe(2);
    expect(countFilteredEntities(ids, METADATA, undefined)).toBe(3);
  });

  it('treats an entity with no metadata as not matching the value', () => {
    expect(countFilteredEntities(['x'], {}, PATH_B)).toBe(0);
    expect(countFilteredEntities(['x'], {}, PATH_A)).toBe(1);
  });
});

describe('applyEntityScope', () => {
  const defs: XmlTaskElement[] = [
    {
      id: 'Activity_UA1',
      name: 'UA1',
      type: 'bpmn:UserTask',
      entityFilter: PATH_A,
      entityFilterLabel: 'Path A',
    },
    {
      id: 'Activity_AB3',
      name: 'AB3',
      type: 'bpmn:SendTask',
      entityFilter: PATH_B,
      entityFilterLabel: 'Path B',
    },
    { id: 'Activity_A1', name: 'A1', type: 'bpmn:SendTask' },
  ];
  const card = (elementId: string, status: BoardTaskStatus): BoardTask =>
    ({
      id: elementId,
      elementId,
      name: elementId,
      elementType: 'bpmn:UserTask',
      status,
      swimlaneId: 'w',
    }) as BoardTask;

  it('drops a card for a Path none of the wave is on while it has not run, and counts the rest', () => {
    const cards = applyEntityScope(
      [
        card('Activity_UA1', 'backlog'),
        card('Activity_AB3', 'backlog'),
        card('Activity_A1', 'inProgress'),
      ],
      ['a1', 'a2'],
      defs,
      METADATA,
    );

    expect(
      cards.map((c) => [c.elementId, c.entityCount, c.entityScopeLabel]),
    ).toEqual([
      ['Activity_UA1', 2, 'Path A'],
      ['Activity_A1', 2, undefined],
    ]);
  });

  it('keeps a card that ran even when no database of the wave is on its Path', () => {
    const cards = applyEntityScope(
      [card('Activity_AB3', 'completed')],
      ['a1'],
      defs,
      METADATA,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].entityCount).toBe(0);
  });

  it('leaves out of each card only the databases excluded before it started', () => {
    // a2 excluded at UA1, after UA1 started; b1 excluded later, after A1.
    const excluded = {
      a2: '2026-10-16T01:05:00.000Z',
      b1: '2026-10-16T02:05:00.000Z',
    };
    const started = (
      elementId: string,
      status: BoardTaskStatus,
      startedAt?: string,
    ) => ({ ...card(elementId, status), startedAt });
    const cards = applyEntityScope(
      [
        started('Activity_UA1', 'completed', '2026-10-16T01:00:00.000Z'),
        started('Activity_A1', 'completed', '2026-10-16T02:00:00.000Z'),
        started('Activity_AB3', 'backlog'),
      ],
      ['a1', 'a2', 'b1'],
      defs,
      METADATA,
      excluded,
    );

    expect(cards.map((c) => [c.elementId, c.entityCount])).toEqual([
      // Ran on a1 and a2: a2 was excluded during it.
      ['Activity_UA1', 2],
      // Ran on a1 and b1: a2 was already off, b1 left afterwards.
      ['Activity_A1', 2],
      // Not started: b1, its only database, is excluded, so it is dropped.
    ]);
  });

  it('drops a skipped card of a finished wave the same way', () => {
    expect(
      applyEntityScope(
        [card('Activity_AB3', 'skipped')],
        ['a1'],
        defs,
        METADATA,
      ),
    ).toEqual([]);
  });
});

describe('extractTaskElements', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:mat="http://mat/schema" id="d">
  <bpmn:process id="p" isExecutable="true">
    <bpmn:serviceTask id="Activity_R1" name="R1" mat:boardHidden="true" implementation="mat-database:waveRosterSummary" />
    <bpmn:userTask id="Activity_UB1" name="UB1" mat:entityFilter="${PATH_B}" mat:entityFilterLabel="Path B" implementation="mat-database:ub1SourceDdl" />
  </bpmn:process>
</bpmn:definitions>`;

  it('reads the entity filter and leaves out a task hidden from the board', async () => {
    const elements = await extractTaskElements(xml);

    expect(elements.map((e) => e.id)).toEqual(['Activity_UB1']);
    expect(elements[0]).toMatchObject({
      entityFilter: PATH_B,
      entityFilterLabel: 'Path B',
    });
  });
});
