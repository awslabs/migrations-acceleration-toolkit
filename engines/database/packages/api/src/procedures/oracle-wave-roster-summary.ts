/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { errorMessage } from '../utils/errors.js';
import {
  WaveRosterSummaryInputSchema,
  WaveRosterSummaryOutputSchema,
} from '../schema/oracle-wave-roster-summary.js';
import { resolveExecutionRecords } from '../execution-runtime/resolve-record.js';
import { ensureWaveRoster } from '../execution-runtime/wave-roster-store.js';
import { NO_WAVE_ID } from '../execution-runtime/wave-files.js';
import {
  ORACLE_EXECUTION_ROUTE,
  countEligible,
} from '../execution-runtime/oracle-execution-route.js';

/**
 * waveRosterSummary (sync). Placed before each gateway in
 * oracle.execution.bpmn that the wave may skip a branch at (R1 at the entry,
 * R2 after A2), it counts from the wave roster how many databases still need
 * each branch. A wave can hold both Paths, so these gateways no longer pick a
 * Path for the whole wave: they run a branch when any database needs it.
 *
 * Sync, so the count is read when the gateway is reached — including when a
 * failed A1 sends the wave back to the entry, where only the failed
 * databases' Paths are offered again. It is also the first task to read the
 * roster in a run, so it creates it.
 *
 * It never fails. A sync task has no retry boundary, so an error here ends the
 * whole wave (the instance goes `terminated`, leaving only "Re-run wave"),
 * where the same error in A1 would only send the wave back to a User Task. So
 * when the roster cannot be counted — a database missing from the inventory,
 * for one — it answers that every branch is needed: the wave goes on to UB1
 * and UA1, the operator sees the cause on A1, which hits it too, and fixes it
 * from there.
 */
export const waveRosterSummary = publicProcedure
  .input(WaveRosterSummaryInputSchema)
  .output(WaveRosterSummaryOutputSchema)
  .mutation(async (opts) => {
    const { input, migrationId, waveId } = opts.input;
    try {
      const records = await resolveExecutionRecords(
        migrationId,
        input.entityIds,
      );
      const roster = await ensureWaveRoster(
        migrationId,
        waveId,
        records,
        ORACLE_EXECUTION_ROUTE.pathOf,
      );
      return {
        eligible: countEligible(
          roster,
          records.map((r) => r.dbIdentifier),
        ),
      };
    } catch (error) {
      const message = errorMessage(error);
      console.error(
        `[waveRosterSummary] Could not count the roster of wave ${waveId ?? NO_WAVE_ID} (migration ${migrationId}); sending the wave down every branch:`,
        error,
      );
      return {
        eligible: { UB1: 1, UA1: 1, AB3: 1, A1: 1, AQ7: 1 },
        rosterError: message,
      };
    }
  });
