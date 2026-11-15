/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Migration, Wave } from '../../schema/migrations.js';
import {
  ResourceRegistryIngest,
  type EngineNameLookup,
} from './resource-registry-ingest.js';

// A spy store exposing only the two methods the ingest funnels through.
function makeStore() {
  return {
    processInventory: vi.fn().mockReturnValue(1),
    setWaveStatus: vi.fn().mockReturnValue(1),
  };
}

const ENGINE = 'engine-database';
const MIGRATION_ID = 'mig-42';

function migration(overrides: Partial<Migration> = {}): Migration {
  return {
    id: MIGRATION_ID,
    name: 'Test migration',
    engineName: ENGINE,
    workflowId: 'engine-database:oracle',
    workflowVersion: '1.0.0',
    phase: 'assessment',
    status: 'running',
    entities: [],
    createdAt: '2026-06-23T10:00:00Z',
    updatedAt: '2026-06-23T10:00:00Z',
    ...overrides,
  } as Migration;
}

function wave(overrides: Partial<Wave> = {}): Wave {
  return {
    id: 'wave-1',
    name: 'Wave 1',
    order: 1,
    entityIds: ['db-1', 'db-2'],
    status: 'executing',
    ...overrides,
  } as Wave;
}

const ITEM = {
  resource_id: 'db-1',
  resource_type: 'database',
  name: 'orders',
  status: 'assessed' as const,
  metadata: { storageUsedGb: 500 },
};

let store: ReturnType<typeof makeStore>;
let lookup: ReturnType<typeof vi.fn<EngineNameLookup>>;

beforeEach(() => {
  store = makeStore();
  lookup = vi.fn().mockResolvedValue(ENGINE);
});

describe('resolveEngineName', () => {
  it('prefers the engine persisted on the migration (no lookup)', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    const name = await ingest.resolveEngineName(migration());
    expect(name).toBe(ENGINE);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('falls back to the workflow lookup when the migration has no engine', async () => {
    lookup.mockResolvedValue('looked-up-engine');
    const ingest = new ResourceRegistryIngest(store, lookup);
    const name = await ingest.resolveEngineName(
      migration({ engineName: undefined }),
    );
    expect(lookup).toHaveBeenCalledWith('engine-database:oracle');
    expect(name).toBe('looked-up-engine');
  });
});

describe('ingestAssessmentInventory', () => {
  it('keys the write by engine_name and execution_id = migration id', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.ingestAssessmentInventory(migration(), { entities: [ITEM] });

    expect(store.processInventory).toHaveBeenCalledTimes(1);
    expect(store.processInventory).toHaveBeenCalledWith({
      context: {
        source: 'engine',
        engine_name: ENGINE,
        execution_id: MIGRATION_ID,
      },
      inventory: [ITEM],
      replace: true,
    });
  });

  it('treats a submission as authoritative (replace) by default', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.ingestAssessmentInventory(migration(), { entities: [ITEM] });
    expect(store.processInventory).toHaveBeenCalledWith(
      expect.objectContaining({ replace: true }),
    );
  });

  it('lets an engine opt into additive inventory with additive: true', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.ingestAssessmentInventory(migration(), {
      entities: [ITEM],
      additive: true,
    });
    expect(store.processInventory).toHaveBeenCalledWith(
      expect.objectContaining({ replace: false }),
    );
  });

  it('does not write when the output carries no entities', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.ingestAssessmentInventory(migration(), {});
    expect(store.processInventory).not.toHaveBeenCalled();
  });

  it('does not write when no engine can be resolved', async () => {
    lookup.mockResolvedValue(undefined);
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.ingestAssessmentInventory(
      migration({ engineName: undefined }),
      { entities: [ITEM] },
    );
    expect(store.processInventory).not.toHaveBeenCalled();
  });
});

describe('ingestStepInventory', () => {
  it('keys the write by the task metadata migrationId and engineName', () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    ingest.ingestStepInventory(
      { migrationId: MIGRATION_ID, engineName: ENGINE },
      { entities: [ITEM] },
    );
    expect(store.processInventory).toHaveBeenCalledWith({
      context: {
        source: 'engine',
        engine_name: ENGINE,
        execution_id: MIGRATION_ID,
      },
      inventory: [ITEM],
    });
  });

  it('no-ops when the step has no entities', () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    ingest.ingestStepInventory(
      { migrationId: MIGRATION_ID, engineName: ENGINE },
      { someOtherOutput: true },
    );
    expect(store.processInventory).not.toHaveBeenCalled();
  });

  it('no-ops when the task has no migrationId', () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    ingest.ingestStepInventory(
      { migrationId: undefined, engineName: ENGINE },
      { entities: [ITEM] },
    );
    expect(store.processInventory).not.toHaveBeenCalled();
  });

  it('swallows invalid inventory rather than throwing into the callback', () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    expect(() =>
      ingest.ingestStepInventory(
        { migrationId: MIGRATION_ID, engineName: ENGINE },
        { entities: [{ resource_id: 'db-1' /* missing required fields */ }] },
      ),
    ).not.toThrow();
    expect(store.processInventory).not.toHaveBeenCalled();
  });
});

describe('emitWaveStatus', () => {
  it("passes the wave's entityIds as resource_ids and maps executing → in_progress", async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(migration(), wave({ status: 'executing' }));

    expect(store.setWaveStatus).toHaveBeenCalledWith({
      context: {
        source: 'platform',
        engine_name: ENGINE,
        execution_id: MIGRATION_ID,
      },
      resource_ids: ['db-1', 'db-2'],
      status: 'in_progress',
      wave_id: 'wave-1',
    });
  });

  it('carries terminal wave statuses through unchanged', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(migration(), wave({ status: 'completed' }));
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'completed' }),
    );
  });

  it('no-ops for an empty wave', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(migration(), wave({ entityIds: [] }));
    expect(store.setWaveStatus).not.toHaveBeenCalled();
  });

  it('leaves out the entities the engine excluded, so they stay skipped', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(
      migration(),
      wave({
        status: 'completed',
        excludedEntities: { 'db-2': '2026-10-16T01:00:00.000Z' },
      }),
    );
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({ resource_ids: ['db-1'], status: 'completed' }),
    );
  });

  it('leaves out the entities moved to another wave, which follow that wave', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(
      migration(),
      wave({
        status: 'completed',
        movedEntities: {
          'db-2': { toWaveId: 'wave-2', movedAt: '2026-10-30T01:00:00.000Z' },
        },
      }),
    );
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({ resource_ids: ['db-1'], status: 'completed' }),
    );
  });

  it('narrows to `only` the entities that just joined the wave', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(migration(), wave({ status: 'planned' }), {
      only: ['db-2'],
    });
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_ids: ['db-2'],
        status: 'planned',
        wave_id: 'wave-1',
      }),
    );
  });

  it('no-ops when every entity is excluded', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveStatus(
      migration(),
      wave({
        status: 'failed',
        excludedEntities: { 'db-1': 'a', 'db-2': 'b' },
      }),
    );
    expect(store.setWaveStatus).not.toHaveBeenCalled();
  });
});

describe('emitWaveExclusions', () => {
  it('marks newly excluded entities skipped and restored ones in_progress', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveExclusions(
      migration(),
      wave({ status: 'executing' }),
      { excluded: ['db-1'], restored: ['db-2'] },
    );

    expect(store.setWaveStatus).toHaveBeenCalledTimes(2);
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_ids: ['db-1'],
        status: 'skipped',
        wave_id: 'wave-1',
      }),
    );
    expect(store.setWaveStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_ids: ['db-2'],
        status: 'in_progress',
      }),
    );
  });

  it('no-ops when nothing changed', async () => {
    const ingest = new ResourceRegistryIngest(store, lookup);
    await ingest.emitWaveExclusions(migration(), wave(), {
      excluded: [],
      restored: [],
    });
    expect(store.setWaveStatus).not.toHaveBeenCalled();
  });

  it('swallows a registry failure rather than failing the callback', async () => {
    store.setWaveStatus.mockImplementation(() => {
      throw new Error('db locked');
    });
    const ingest = new ResourceRegistryIngest(store, lookup);
    await expect(
      ingest.emitWaveExclusions(migration(), wave(), {
        excluded: ['db-1'],
        restored: [],
      }),
    ).resolves.toBeUndefined();
  });
});
