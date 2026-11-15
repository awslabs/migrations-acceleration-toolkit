/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import type { Migration, Wave } from '../../schema/migrations.js';
import {
  InventoryItemSchema,
  type EventContext,
  type ResourceStatus,
} from '../../schema/resource-registry.js';
import {
  getResourceRegistryStore,
  type ResourceRegistryStore,
} from '../../services/resource-registry/index.js';
import { waveStatusToResourceStatus } from './wave-status-mapping.js';
import type { WaveExclusionChange } from './wave-exclusions.js';

type RegistryWriter = Pick<
  ResourceRegistryStore,
  'processInventory' | 'setWaveStatus'
>;

export type EngineNameLookup = (
  workflowId: string,
) => Promise<string | undefined>;

/**
 * Funnels migration/workflow activity into the resource registry. Dependencies
 * use the repo's constructor-default convention so the wiring is testable with a
 * spy store and stub lookup. The engine-name lookup is injected by
 * `migrations.ts` to keep this module free of orchestrator coupling; the default
 * resolves nothing, so callers needing workflow fallback must provide it.
 */
export class ResourceRegistryIngest {
  constructor(
    private readonly store: RegistryWriter = getResourceRegistryStore(),
    private readonly lookupEngineName: EngineNameLookup = async () => undefined,
  ) {}

  async engineNameForWorkflow(workflowId: string): Promise<string | undefined> {
    return this.lookupEngineName(workflowId);
  }

  /**
   * The registry is a reporting sideline, so a failed write must never fail the
   * workflow path that triggered it — a wave still starts even if its resources
   * cannot be marked in_progress. The projection re-converges on the next
   * inventory push or wave transition.
   */
  private async tryWrite(
    label: string,
    write: () => void | Promise<void>,
  ): Promise<void> {
    try {
      await write();
    } catch (err) {
      console.warn(
        `[Registry] ${label} skipped:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Prefers the value persisted on the migration, falling back to the engine
  // recorded on the workflow — so writes work however the migration was created.
  async resolveEngineName(migration: Migration): Promise<string | undefined> {
    return migration.engineName ?? this.lookupEngineName(migration.workflowId);
  }

  async ingestAssessmentInventory(
    migration: Migration,
    output: Record<string, unknown>,
  ): Promise<void> {
    await this.tryWrite(`inventory for migration ${migration.id}`, async () => {
      const engineName = await this.resolveEngineName(migration);
      if (!engineName) {
        console.warn(
          `[RegistryIngest] Migration ${migration.id} has no resolvable engineName; skipping inventory ingest`,
        );
        return;
      }

      const rawInventory = Array.isArray(output.entities)
        ? output.entities
        : [];
      if (rawInventory.length === 0) return;

      const inventory = z.array(InventoryItemSchema).parse(rawInventory);
      const context: EventContext = {
        source: 'engine',
        engine_name: engineName,
        execution_id: migration.id,
      };
      // A submitted assessment inventory is the authoritative full set for the
      // migration by default, so resources dropped between submissions are
      // removed. An engine that streams partial inventory can opt out with
      // `additive: true`.
      const replace = output.additive !== true;
      const applied = this.store.processInventory({
        context,
        inventory,
        replace,
      });
      console.log(
        `[RegistryIngest] Ingested ${inventory.length} inventory item(s) (${applied} event(s)) for migration ${migration.id}`,
      );
    });
  }

  // Derives the resource status from the wave's current `status` (set by the
  // caller before this runs); resources are the wave's `entityIds`, less the
  // ones its engine excluded, which stay `skipped`, and the ones moved to
  // another wave, which follow that wave. `only` narrows it to some of them,
  // for entities that have just joined the wave.
  async emitWaveStatus(
    migration: Migration,
    wave: Wave,
    opts: { only?: readonly string[] } = {},
  ): Promise<void> {
    const excluded = wave.excludedEntities ?? {};
    const moved = wave.movedEntities ?? {};
    const only = opts.only ? new Set(opts.only) : undefined;
    const resourceIds = wave.entityIds.filter(
      (id) => !(id in excluded) && !(id in moved) && (!only || only.has(id)),
    );
    if (resourceIds.length === 0) return;

    await this.tryWrite(`wave '${wave.id}' status`, async () => {
      const engineName = await this.resolveEngineName(migration);
      if (!engineName) return;

      const status = waveStatusToResourceStatus(wave.status);
      const context: EventContext = {
        source: 'platform',
        engine_name: engineName,
        execution_id: migration.id,
      };
      const applied = this.store.setWaveStatus({
        context,
        resource_ids: resourceIds,
        status,
        wave_id: wave.id,
      });
      console.log(
        `[RegistryWave] Wave '${wave.id}' → ${status}: ${applied} resource event(s) for migration ${migration.id}`,
      );
    });
  }

  // An entity its engine excluded from the wave is `skipped`; one brought back
  // on a re-run takes the wave's current status again.
  async emitWaveExclusions(
    migration: Migration,
    wave: Wave,
    change: WaveExclusionChange,
  ): Promise<void> {
    if (change.excluded.length === 0 && change.restored.length === 0) return;

    await this.tryWrite(`wave '${wave.id}' exclusions`, async () => {
      const engineName = await this.resolveEngineName(migration);
      if (!engineName) return;

      const context: EventContext = {
        source: 'platform',
        engine_name: engineName,
        execution_id: migration.id,
      };
      const writes: Array<[string[], ResourceStatus]> = [
        [change.excluded, 'skipped'],
        [change.restored, waveStatusToResourceStatus(wave.status)],
      ];
      for (const [resourceIds, status] of writes) {
        if (resourceIds.length === 0) continue;
        const applied = this.store.setWaveStatus({
          context,
          resource_ids: resourceIds,
          status,
          wave_id: wave.id,
        });
        console.log(
          `[RegistryWave] Wave '${wave.id}' ${resourceIds.join(', ')} → ${status}: ${applied} resource event(s) for migration ${migration.id}`,
        );
      }
    });
  }

  // Best-effort: a registry failure must not fail the callback that resumes the
  // workflow, so this swallows errors.
  ingestStepInventory(
    metadata: { migrationId?: string; engineName: string },
    output: Record<string, unknown> | undefined,
  ): void {
    const rawInventory = Array.isArray(output?.entities) ? output.entities : [];
    if (rawInventory.length === 0) return;
    if (!metadata.migrationId) {
      console.warn(
        `[RegistryStep] Task has no migrationId; skipping step inventory ingest`,
      );
      return;
    }

    try {
      const inventory = z.array(InventoryItemSchema).parse(rawInventory);
      const context: EventContext = {
        source: 'engine',
        engine_name: metadata.engineName,
        execution_id: metadata.migrationId,
      };
      const applied = this.store.processInventory({ context, inventory });
      console.log(
        `[RegistryStep] Ingested ${inventory.length} inventory item(s) (${applied} event(s)) for migration ${metadata.migrationId}`,
      );
    } catch (err) {
      console.warn(
        `[RegistryStep] Failed to ingest step inventory for migration ${metadata.migrationId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}
