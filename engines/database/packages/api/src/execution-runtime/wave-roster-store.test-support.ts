/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IRosterEntity } from '../schema/wave-roster.js';
import { newWaveRoster, updateWaveRoster } from './wave-roster-store.js';

/**
 * A database on the wave's roster, active in Hybrid mode on none of the
 * route's paths unless told otherwise, with `succeeded` as its finished steps.
 */
export function rosterEntity(
  dbIdentifier: string,
  {
    succeeded = [],
    ...entity
  }: Partial<IRosterEntity> & { succeeded?: readonly string[] } = {},
): IRosterEntity {
  return {
    dbIdentifier,
    path: '',
    mode: 'hybrid',
    state: 'active',
    ...entity,
    steps: {
      ...Object.fromEntries(
        succeeded.map((step) => [step, { status: 'succeeded', attempts: 1 }]),
      ),
      ...entity.steps,
    },
  };
}

/** The wave's roster as the tasks before would have left it. */
export async function saveWaveRoster(
  migrationId: string,
  waveId: string | undefined,
  entities: IRosterEntity[],
): Promise<void> {
  await updateWaveRoster(migrationId, waveId, () => ({
    ...newWaveRoster(migrationId, waveId),
    entities: Object.fromEntries(
      entities.map((entity) => [entity.dbIdentifier, entity]),
    ),
  }));
}
