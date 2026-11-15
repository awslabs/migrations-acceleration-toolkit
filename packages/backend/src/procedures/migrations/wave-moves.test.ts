/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { Wave } from '../../schema/migrations.js';
import {
  applyWaveMoves,
  entityIdsToStart,
  retargetMovedEntities,
  wavePlanInputError,
} from './wave-moves.js';

function wave(overrides: Partial<Wave> & { id: string }): Wave {
  return {
    name: overrides.id,
    order: 1,
    entityIds: [],
    status: 'planned',
    ...overrides,
  } as Wave;
}

const NOW = '2026-10-30T01:00:00.000Z';

function plan(): Wave[] {
  return [
    wave({
      id: 'w1',
      name: 'Wave 1',
      order: 1,
      status: 'executing',
      entityIds: ['a', 'b', 'c'],
    }),
    wave({ id: 'w2', name: 'Wave 2', order: 2, entityIds: ['d'] }),
    wave({
      id: 'w3',
      name: 'Wave 3',
      order: 3,
      status: 'completed',
      entityIds: ['e'],
    }),
  ];
}

describe('applyWaveMoves', () => {
  it('adds the entity to the planned wave picked and records the move on the source', () => {
    const waves = plan();

    const result = applyWaveMoves(
      waves,
      waves[0],
      { b: 'w2' },
      {
        now: NOW,
        newWaveId: () => 'unused',
      },
    );

    expect(result).toEqual({ moved: [{ entityId: 'b', toWaveId: 'w2' }] });
    expect(waves[0].entityIds).toEqual(['a', 'b', 'c']);
    expect(waves[0].movedEntities).toEqual({
      b: { toWaveId: 'w2', movedAt: NOW },
    });
    expect(waves[1].entityIds).toEqual(['d', 'b']);
  });

  it('puts every entity sent to a new wave into one wave placed last', () => {
    const waves = plan();

    const result = applyWaveMoves(
      waves,
      waves[0],
      { a: 'new', c: 'new' },
      {
        now: NOW,
        newWaveId: () => 'w4',
      },
    );

    expect(result?.createdWave).toMatchObject({
      id: 'w4',
      name: 'Wave 1 – moved',
      order: 4,
      status: 'planned',
      entityIds: ['a', 'c'],
    });
    expect(waves).toHaveLength(4);
  });

  it('falls back to a new wave when the one picked has started or is gone', () => {
    const waves = plan();

    const result = applyWaveMoves(
      waves,
      waves[0],
      { a: 'w3', b: 'missing' },
      { now: NOW, newWaveId: () => 'w4' },
    );

    expect(result?.moved).toEqual([
      { entityId: 'a', toWaveId: 'w4' },
      { entityId: 'b', toWaveId: 'w4' },
    ]);
    expect(waves[2].entityIds).toEqual(['e']);
  });

  it('gives a new wave a name no other wave has', () => {
    const waves = [
      ...plan(),
      wave({ id: 'w4', name: 'Wave 1 – moved', order: 4, entityIds: ['f'] }),
    ];

    const result = applyWaveMoves(
      waves,
      waves[0],
      { a: 'new' },
      {
        now: NOW,
        newWaveId: () => 'w5',
      },
    );

    expect(result?.createdWave?.name).toBe('Wave 1 – moved (2)');
    expect(result?.createdWave?.order).toBe(5);
  });

  it('ignores entities not on the wave and ones already moved', () => {
    const waves = plan();
    waves[0].movedEntities = { a: { toWaveId: 'w2', movedAt: NOW } };

    const result = applyWaveMoves(
      waves,
      waves[0],
      { a: 'w2', z: 'w2' },
      {
        now: NOW,
        newWaveId: () => 'unused',
      },
    );

    expect(result).toBeNull();
  });

  it('does nothing for an output without moves', () => {
    const waves = plan();

    expect(
      applyWaveMoves(waves, waves[0], undefined, {
        now: NOW,
        newWaveId: () => 'unused',
      }),
    ).toBeNull();
  });
});

describe('wavePlanInputError', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];

  function movedPlan(): Wave[] {
    const waves = plan();
    waves[0].movedEntities = { b: { toWaveId: 'w2', movedAt: NOW } };
    waves[1].entityIds = ['d', 'b'];
    return waves;
  }

  it('accepts a moved entity listed in its started wave and in the wave it went to', () => {
    const existing = movedPlan();

    expect(
      wavePlanInputError(
        ids,
        existing.map((w) => ({ ...w })),
        existing,
      ),
    ).toBeUndefined();
  });

  it('refuses a moved entity that no wave holds any more', () => {
    const existing = movedPlan();
    const input = existing.map((w) =>
      w.id === 'w2' ? { ...w, entityIds: ['d'] } : { ...w },
    );

    expect(wavePlanInputError(ids, input, existing)).toBe(
      '1 entity(ies) not assigned to any wave: b',
    );
  });

  it('still refuses an entity in two waves that did not move it', () => {
    const existing = plan();
    const input = existing.map((w) =>
      w.id === 'w2' ? { ...w, entityIds: ['d', 'a'] } : { ...w },
    );

    expect(wavePlanInputError(ids, input, existing)).toBe(
      "Entity 'a' is assigned to multiple waves",
    );
  });

  it('still refuses changing the entities of a started wave', () => {
    const existing = movedPlan();
    const input = existing.map((w) =>
      w.id === 'w1' ? { ...w, entityIds: ['a', 'c'] } : { ...w },
    );

    expect(wavePlanInputError(ids, input, existing)).toBe(
      "Cannot modify entities in wave 'Wave 1' — it has already been started (status: executing)",
    );
  });
});

describe('retargetMovedEntities', () => {
  it('points a move at the planned wave the entity was dragged on to', () => {
    const waves = [
      ...plan(),
      wave({ id: 'w4', name: 'Wave 4', order: 4, entityIds: ['b'] }),
    ];
    waves[0].movedEntities = { b: { toWaveId: 'w2', movedAt: NOW } };

    retargetMovedEntities(waves);

    expect(waves[0].movedEntities).toEqual({
      b: { toWaveId: 'w4', movedAt: NOW },
    });
  });
});

describe('entityIdsToStart', () => {
  it('leaves out the entities moved to another wave', () => {
    const [w1] = plan();
    w1.movedEntities = { b: { toWaveId: 'w2', movedAt: NOW } };

    expect(entityIdsToStart(w1)).toEqual(['a', 'c']);
  });
});
