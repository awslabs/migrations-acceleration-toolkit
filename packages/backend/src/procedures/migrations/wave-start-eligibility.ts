/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { MigrationStatus, WaveStatus } from '../../schema/migrations.js';

/**
 * What `startWave` is allowed to do with a wave in a given state.
 *
 * Extracted from the procedure so the rule is testable — the procedure itself
 * needs a store, an orchestrator and the registry ingest to run, and this is
 * the part of it that has actually been wrong (I-37: `failed` was rejected,
 * leaving a wave that died mid-execution with no path forward except editing
 * the migration JSON by hand).
 */
export type WaveStartEligibility =
  | { startable: true; isRerun: boolean }
  | { startable: false; reason: string };

export function evaluateWaveStart(
  waveStatus: WaveStatus,
  migrationStatus: MigrationStatus,
): WaveStartEligibility {
  if (waveStatus === 'planned') {
    return { startable: true, isRerun: false };
  }

  if (waveStatus === 'failed') {
    // A cancelled migration stays cancelled: `cancelMigration` marks its
    // executing waves failed on the way out, and those are not an invitation
    // to start them again.
    if (migrationStatus === 'cancelled') {
      return {
        startable: false,
        reason: 'migration is cancelled',
      };
    }
    return { startable: true, isRerun: true };
  }

  // `executing` is already running, `completed` has nothing to do, `skipped`
  // and `cancelled` were deliberate operator decisions.
  return { startable: false, reason: `status: ${waveStatus}` };
}
