/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import type { Wave } from '../../schema/migrations.js';

/** A task callback's `output.excludedEntities`: entity id → when excluded. */
const ReportedExclusionsSchema = z.record(z.string(), z.string());

export interface WaveExclusionChange {
  /** Newly excluded: their resources become `skipped`. */
  excluded: string[];
  /** Brought back (a re-run's Continue): they follow the wave's status again. */
  restored: string[];
}

/**
 * Records on `wave` the excluded entities a task callback reports. The engine
 * sends the whole set each time, so it replaces what the wave held; ids not on
 * the wave are ignored, and ones moved to another wave stay excluded. Returns
 * what changed, or null, leaving the wave as it was, when nothing did.
 */
export function applyWaveExclusions(
  wave: Wave,
  reported: unknown,
): WaveExclusionChange | null {
  const parsed = ReportedExclusionsSchema.safeParse(reported);
  if (!parsed.success) return null;

  const onWave = new Set(wave.entityIds);
  const next = Object.fromEntries(
    Object.entries(parsed.data).filter(([id]) => onWave.has(id)),
  );
  const previous = wave.excludedEntities ?? {};
  // One moved to another wave is never brought back here: it belongs to the
  // wave it went to.
  for (const id of Object.keys(wave.movedEntities ?? {})) {
    if (!(id in next) && id in previous) next[id] = previous[id];
  }
  const change: WaveExclusionChange = {
    excluded: Object.keys(next).filter((id) => !(id in previous)),
    restored: Object.keys(previous).filter((id) => !(id in next)),
  };
  if (change.excluded.length === 0 && change.restored.length === 0) {
    return null;
  }
  if (Object.keys(next).length > 0) wave.excludedEntities = next;
  else delete wave.excludedEntities;
  return change;
}
