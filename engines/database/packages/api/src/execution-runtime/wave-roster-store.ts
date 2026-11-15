/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import type { IInventoryRecord } from '../schema/inventory.js';
import { MigrationExecutionSettingsSchema } from '../schema/execution-settings.js';
import {
  WaveRosterSchema,
  type IRosterEntity,
  type IRosterStepResult,
  type IWaveRoster,
} from '../schema/wave-roster.js';
import { loadExecutionSettings } from '../procedures/inventory-io.js';
import { oneAtATimePerKey } from '../utils/concurrency.js';
import { readJsonFile, writeJsonFile } from './json-file.js';
import { NO_WAVE_ID, wavePath } from './wave-files.js';
import type { IExecutionRoute } from './execution-route.js';

export function waveRosterPath(
  migrationId: string,
  waveId: string | undefined,
): string {
  return wavePath(migrationId, waveId, 'roster.json');
}

/**
 * `entityIds` less the databases Data Migration Settings moved to another
 * wave. For the tasks that take the wave's databases from its fixed
 * `entityIds` rather than the roster; without a wave there is nothing moved.
 */
export async function withoutMovedOut(
  migrationId: string,
  waveId: string | undefined,
  entityIds: string[],
): Promise<string[]> {
  if (!waveId) return entityIds;
  const roster = await readWaveRoster(migrationId, waveId);
  if (!roster) return entityIds;
  return entityIds.filter((id) => !roster.entities[id]?.movedOut);
}

export async function readWaveRoster(
  migrationId: string,
  waveId: string | undefined,
): Promise<IWaveRoster | null> {
  const roster = await readJsonFile(waveRosterPath(migrationId, waveId));
  return roster === undefined ? null : WaveRosterSchema.parse(roster);
}

// The databases of one task run side by side, and each one records its own
// result in the same file.
const inTurn = oneAtATimePerKey();

/**
 * Read, change and save the roster as one step: updates of the same roster run
 * one at a time, so one database's result never saves over another's. `update`
 * gets `null` when there is no roster yet, and returning `null` deletes it.
 */
export async function updateWaveRoster(
  migrationId: string,
  waveId: string | undefined,
  update: (current: IWaveRoster | null) => IWaveRoster | null,
): Promise<IWaveRoster | null> {
  const path = waveRosterPath(migrationId, waveId);
  return inTurn(path, async () => {
    const next = update(await readWaveRoster(migrationId, waveId));
    if (next === null) {
      await fs.rm(path, { force: true });
      return null;
    }
    await writeJsonFile(path, next);
    return next;
  });
}

export function newWaveRoster(
  migrationId: string,
  waveId: string | undefined,
): IWaveRoster {
  return {
    migrationId,
    waveId: waveId ?? NO_WAVE_ID,
    createdAt: new Date().toISOString(),
    entities: {},
  };
}

export function newRosterEntity(
  record: IInventoryRecord,
  mode: IRosterEntity['mode'],
  pathOf: IExecutionRoute['pathOf'],
): IRosterEntity {
  return {
    dbIdentifier: record.dbIdentifier,
    path: pathOf(record, mode),
    mode,
    ...(record.sourceHost ? { sourceHost: record.sourceHost } : {}),
    state: 'active',
    steps: {},
  };
}

/**
 * The wave's roster, created on first use from the wave's records and each
 * database's execution settings, with the path `pathOf` gives it. A database
 * the roster does not know yet is added; one it already knows keeps its
 * recorded state, mode and path — and takes the current mode, and the path
 * that goes with it, if it is active and no task has run for it yet.
 * Configure execution settings offers no re-run choice for such a database
 * (previousRun), so its settings may have changed with nothing done in the
 * old mode, and the roster takes the current one, as for a database new to
 * the wave.
 */
export async function ensureWaveRoster(
  migrationId: string,
  waveId: string | undefined,
  records: IInventoryRecord[],
  pathOf: IExecutionRoute['pathOf'],
): Promise<IWaveRoster> {
  const modes = new Map<string, IRosterEntity['mode']>();
  for (const record of records) {
    const settings =
      (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
      MigrationExecutionSettingsSchema.parse({ migrationId });
    modes.set(record.dbIdentifier, settings.executionMode);
  }

  const roster = await updateWaveRoster(migrationId, waveId, (current) => {
    const next = current ?? newWaveRoster(migrationId, waveId);
    for (const record of records) {
      const known = next.entities[record.dbIdentifier];
      const mode = modes.get(record.dbIdentifier) ?? 'hybrid';
      if (known) {
        if (known.state === 'active' && Object.keys(known.steps).length === 0) {
          known.mode = mode;
          known.path = pathOf(record, mode);
        }
        continue;
      }
      next.entities[record.dbIdentifier] = newRosterEntity(
        record,
        mode,
        pathOf,
      );
    }
    return next;
  });
  // updateWaveRoster only returns null when `update` does.
  return roster as IWaveRoster;
}

/** Merge `patch` into one database's result for task `step`. */
export async function updateRosterStep(
  migrationId: string,
  waveId: string | undefined,
  entityId: string,
  step: string,
  patch: Partial<IRosterStepResult>,
): Promise<IRosterStepResult> {
  let result: IRosterStepResult | undefined;
  await updateWaveRoster(migrationId, waveId, (current) => {
    const entity = current?.entities[entityId];
    if (!current || !entity) {
      throw new Error(
        `Database ${entityId} is not on the roster${waveId ? ` of wave ${waveId}` : ''} (migration ${migrationId}).`,
      );
    }
    result = {
      ...(entity.steps[step] ?? { status: 'pending', attempts: 0 }),
      ...patch,
    };
    entity.steps[step] = result;
    return current;
  });
  return result as IRosterStepResult;
}
