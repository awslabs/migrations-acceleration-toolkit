/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import type { Wave } from '../../schema/migrations.js';

/**
 * A task callback's `output.movedEntities`: entity id → the wave it goes to,
 * or `new` for a wave created for it. Sent once, by the task that moved it.
 */
const ReportedMovesSchema = z.record(z.string(), z.string().min(1));

export const NEW_WAVE = 'new';

export interface WaveMoveResult {
  /** Each moved entity with the wave it went to. */
  moved: Array<{ entityId: string; toWaveId: string }>;
  /** The wave made for the entities sent to a new one, if any. */
  createdWave?: Wave;
}

/**
 * Moves the entities a task callback reports out of `source`, a wave that has
 * started, into the waves the operator picked. A destination must be a wave
 * that has not started; one that is gone or has started since the page was
 * opened is replaced by a new wave, since the task has already completed in
 * the engine and failing here could not be undone. All entities sent to a new
 * wave share one, placed last.
 *
 * The entities stay in `source.entityIds` (the running instance was handed
 * them) and are recorded in `source.movedEntities`. Ids not on the wave, and
 * ones already moved, are ignored. Mutates `waves`; returns null when the
 * output carries no moves.
 */
export function applyWaveMoves(
  waves: Wave[],
  source: Wave,
  reported: unknown,
  opts: { now: string; newWaveId: () => string },
): WaveMoveResult | null {
  const parsed = ReportedMovesSchema.safeParse(reported);
  if (!parsed.success) return null;

  const onWave = new Set(source.entityIds);
  const result: WaveMoveResult = { moved: [] };
  for (const [entityId, requested] of Object.entries(parsed.data)) {
    if (!onWave.has(entityId) || source.movedEntities?.[entityId]) continue;

    let target =
      requested === NEW_WAVE
        ? undefined
        : waves.find(
            (w) =>
              w.id === requested &&
              w.id !== source.id &&
              w.status === 'planned',
          );
    if (!target) {
      if (!result.createdWave) {
        result.createdWave = newWaveFor(waves, source, opts.newWaveId());
        waves.push(result.createdWave);
      }
      target = result.createdWave;
    }
    if (!target.entityIds.includes(entityId)) target.entityIds.push(entityId);
    source.movedEntities = {
      ...source.movedEntities,
      [entityId]: { toWaveId: target.id, movedAt: opts.now },
    };
    result.moved.push({ entityId, toWaveId: target.id });
  }
  return result.moved.length > 0 ? result : null;
}

/** A planned wave after every other one, named after the wave the entities
 * came from. */
function newWaveFor(waves: Wave[], source: Wave, id: string): Wave {
  const base = `${source.name} – moved`;
  const taken = new Set(waves.map((w) => w.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
  return {
    id,
    name,
    order: Math.max(0, ...waves.map((w) => w.order)) + 1,
    entityIds: [],
    status: 'planned',
  };
}

/** One wave of a wave plan as `planWaves` / `draftWavePlan` receive it. */
export interface WavePlanInputWave {
  id?: string;
  name: string;
  entityIds: string[];
}

/**
 * Why a proposed wave plan cannot be saved, or undefined when it can. Every
 * entity must be in exactly one wave, no wave may be empty, and a wave that
 * has started keeps its entities. An entity moved out of a started wave stays
 * listed there, so it is counted only where it now lives: the one wave that
 * holds it without having moved it on.
 */
export function wavePlanInputError(
  migrationEntityIds: readonly string[],
  inputWaves: readonly WavePlanInputWave[],
  existingWaves: readonly Wave[],
): string | undefined {
  const known = new Set(migrationEntityIds);
  const existingById = new Map(existingWaves.map((w) => [w.id, w]));
  const holders = new Map<string, string[]>();

  for (const wave of inputWaves) {
    if (wave.entityIds.length === 0)
      return `Wave '${wave.name}' has no entities`;
    const moved = (wave.id && existingById.get(wave.id)?.movedEntities) || {};
    for (const eid of wave.entityIds) {
      if (!known.has(eid))
        return `Entity '${eid}' not found in migration entities`;
      if (eid in moved) continue;
      holders.set(eid, [...(holders.get(eid) ?? []), wave.name]);
    }
  }

  for (const [eid, names] of holders) {
    if (names.length > 1)
      return `Entity '${eid}' is assigned to multiple waves`;
  }
  const orphans = migrationEntityIds.filter((id) => !holders.has(id));
  if (orphans.length > 0) {
    return `${orphans.length} entity(ies) not assigned to any wave: ${orphans.join(', ')}`;
  }

  for (const existing of existingWaves) {
    if (existing.status === 'planned') continue;
    const inputWave = inputWaves.find((w) => w.id === existing.id);
    if (!inputWave) {
      return `Cannot remove wave '${existing.name}' — it has already been started (status: ${existing.status})`;
    }
    const inputIds = new Set(inputWave.entityIds);
    if (
      existing.entityIds.length !== inputIds.size ||
      !existing.entityIds.every((id) => inputIds.has(id))
    ) {
      return `Cannot modify entities in wave '${existing.name}' — it has already been started (status: ${existing.status})`;
    }
  }
  return undefined;
}

/**
 * Points each started wave's `movedEntities` at the wave that holds the
 * entity now, after a plan in which the operator dragged it on to another
 * planned wave. Mutates `waves`.
 */
export function retargetMovedEntities(waves: Wave[]): void {
  const holderOf = new Map<string, string>();
  for (const wave of waves) {
    for (const eid of wave.entityIds) {
      if (!wave.movedEntities?.[eid]) holderOf.set(eid, wave.id);
    }
  }
  for (const wave of waves) {
    if (!wave.movedEntities) continue;
    for (const [eid, move] of Object.entries(wave.movedEntities)) {
      const holder = holderOf.get(eid);
      if (holder && holder !== move.toWaveId) {
        wave.movedEntities[eid] = { ...move, toWaveId: holder };
      }
    }
  }
}

/** The entities a wave's instance is started with: all of them, less the ones
 * moved to another wave. */
export function entityIdsToStart(wave: Wave): string[] {
  const moved = wave.movedEntities ?? {};
  return wave.entityIds.filter((id) => !(id in moved));
}
