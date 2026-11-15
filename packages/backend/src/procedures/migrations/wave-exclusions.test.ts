/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { Wave } from '../../schema/migrations.js';
import { applyWaveExclusions } from './wave-exclusions.js';

function wave(overrides: Partial<Wave> = {}): Wave {
  return {
    id: 'wave-1',
    name: 'Wave 1',
    order: 1,
    entityIds: ['db-1', 'db-2', 'db-3'],
    status: 'executing',
    ...overrides,
  } as Wave;
}

const T1 = '2026-10-16T01:00:00.000Z';
const T2 = '2026-10-16T02:00:00.000Z';

describe('applyWaveExclusions', () => {
  it('records newly excluded entities with when each was excluded', () => {
    const w = wave();

    const change = applyWaveExclusions(w, { 'db-2': T1 });

    expect(change).toEqual({ excluded: ['db-2'], restored: [] });
    expect(w.excludedEntities).toEqual({ 'db-2': T1 });
  });

  it('reports only what changed, keeping earlier exclusions', () => {
    const w = wave({ excludedEntities: { 'db-2': T1 } });

    const change = applyWaveExclusions(w, { 'db-2': T1, 'db-3': T2 });

    expect(change).toEqual({ excluded: ['db-3'], restored: [] });
    expect(w.excludedEntities).toEqual({ 'db-2': T1, 'db-3': T2 });
  });

  it('keeps an entity moved to another wave excluded when the report drops it', () => {
    const w = wave({
      excludedEntities: { 'db-2': T1 },
      movedEntities: { 'db-2': { toWaveId: 'wave-2', movedAt: T1 } },
    });

    expect(applyWaveExclusions(w, {})).toBeNull();
    expect(w.excludedEntities).toEqual({ 'db-2': T1 });
  });

  it('restores an entity the report no longer lists, and clears an empty set', () => {
    const w = wave({ excludedEntities: { 'db-2': T1 } });

    const change = applyWaveExclusions(w, {});

    expect(change).toEqual({ excluded: [], restored: ['db-2'] });
    expect(w).not.toHaveProperty('excludedEntities');
  });

  it('ignores ids that are not on the wave', () => {
    const w = wave();

    expect(applyWaveExclusions(w, { 'db-9': T1 })).toBeNull();
    expect(w).not.toHaveProperty('excludedEntities');
  });

  it('records nothing when the report repeats what the wave holds', () => {
    const w = wave({ excludedEntities: { 'db-2': T1 } });

    expect(applyWaveExclusions(w, { 'db-2': T2 })).toBeNull();
    expect(w.excludedEntities).toEqual({ 'db-2': T1 });
  });

  it.each([undefined, ['db-1'], { 'db-1': 5 }])(
    'records nothing for a malformed report (%j)',
    (reported) => {
      const w = wave({ excludedEntities: { 'db-2': T1 } });

      expect(applyWaveExclusions(w, reported)).toBeNull();
      expect(w.excludedEntities).toEqual({ 'db-2': T1 });
    },
  );
});
