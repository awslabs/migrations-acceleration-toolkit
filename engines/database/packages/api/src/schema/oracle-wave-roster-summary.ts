/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/** waveRosterSummary: the sync task before each Oracle gateway that may skip a branch. */
export const WaveRosterSummaryInputSchema = z.object({
  input: z.object({
    entityIds: z
      .array(z.string())
      .optional()
      .describe("The wave's databases, from its $input.entities."),
  }),
  token: z.string(),
  activityId: z.string().optional(),
  migrationId: z.string().uuid(),
  waveId: z.string().optional(),
});

/** How many of the wave's databases still need each branch the workflow can
 * skip. The gateways after the summary take a branch only when its count is
 * above 0. */
export const WaveRosterSummaryOutputSchema = z.object({
  eligible: z.object({
    /** Path B databases UB1 is for now: not exported yet (its Source DDL),
     * or back from a failed Export or AB3. */
    UB1: z.number().int().min(0),
    /** Path A databases UA1 is for now: not exported yet (it stops their
     * app), or back from a failed Export. */
    UA1: z.number().int().min(0),
    /** Path B databases whose CDC section (AB3 to AF1) is not done yet. */
    AB3: z.number().int().min(0),
    /** Databases whose Export is not done: after UA3, the ones sent back to
     * export again (R4). */
    A1: z.number().int().min(0),
    /** Path B databases whose readiness report UQ7 asked for again (R3). */
    AQ7: z.number().int().min(0),
  }),
  /** Set when the roster could not be counted, in which case every count is 1:
   * the wave goes on to each entry, and the next Async Task reports the same
   * error through its retry boundary. */
  rosterError: z.string().optional(),
});
export type IWaveRosterSummaryOutput = z.TypeOf<
  typeof WaveRosterSummaryOutputSchema
>;
