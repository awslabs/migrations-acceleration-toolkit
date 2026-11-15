/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  deleteEngine,
  getEngineWithPortStatus,
  readEngines,
  registerEngine,
  reloadEngine,
  startEngine,
} from './container-manager.js';
import { discoverEngineTasks } from '../procedures/engines.js';

/**
 * Version tag for the MAT core engine image.
 */
export const MAT_CORE_ENGINE_VERSION =
  process.env.MAT_CORE_ENGINE_VERSION || 'latest';

/**
 * Docker image name for the MAT core engine. The core engine provides
 * a suite of reusable tasks (add, wait, approve, concat, ...) that any
 * migration workflow can leverage.
 *
 * The `name:tag` form matches what Docker reports as RepoTags, so the
 * frontend's discovered-vs-registered deduplication (which compares
 * engine.dockerImageName to image.fullName) can match them up.
 */
export const MAT_CORE_ENGINE_IMAGE =
  process.env.MAT_CORE_ENGINE_IMAGE ||
  `mat-engines-core:${MAT_CORE_ENGINE_VERSION}`;

/**
 * Ensure the MAT core engine is registered and running.
 *
 * On mat launch we always want the core engine tasks to be available, so
 * this checks whether an engine for the core docker image is already
 * registered. If not, it registers one (which pulls/starts the container)
 * and kicks off task discovery so the tasks become available.
 *
 * If the engine is already registered, relaunchRegisteredEngines (called
 * elsewhere during server startup) handles restarting its container.
 */
async function runDiscovery(engineId: string): Promise<void> {
  try {
    await discoverEngineTasks(engineId);
  } catch (error) {
    console.error(
      `[CoreEngine] Background task discovery failed for core engine ${engineId}:`,
      error,
    );
  }
}

/**
 * Strip the tag from a docker image reference, being careful not to confuse
 * a registry port (e.g. `registry.example.com:5000/name`) with a tag. A tag
 * is the last `:`-separated segment only if it comes after the final `/`.
 */
function stripImageTag(image: string): string {
  const lastColon = image.lastIndexOf(':');
  const lastSlash = image.lastIndexOf('/');
  return lastColon > lastSlash ? image.slice(0, lastColon) : image;
}

/**
 * One-time migration: earlier versions of auto-registration stored the core
 * engine under its untagged image name (e.g. `mat-engines-core`). The
 * frontend's discovered-vs-registered dedupe keys on the docker `name:tag`
 * RepoTag, so those records produced a ghost "not running" card alongside
 * the real one. If such a stale record exists, delete it so the tagged
 * version can be registered cleanly.
 *
 * TODO(2026-11-07): Remove six months after release once all dev installs
 * have picked this up.
 */
async function removeLegacyUntaggedCoreEngine(): Promise<void> {
  const legacyBareName = stripImageTag(MAT_CORE_ENGINE_IMAGE);
  if (legacyBareName === MAT_CORE_ENGINE_IMAGE) {
    return;
  }
  const legacy = readEngines().find(
    (e) => e.dockerImageName === legacyBareName,
  );
  if (!legacy) {
    return;
  }
  console.log(
    `[CoreEngine] Removing legacy core engine record '${legacyBareName}' (id: ${legacy.id}) so it can be re-registered as '${MAT_CORE_ENGINE_IMAGE}'`,
  );
  try {
    await deleteEngine(legacy.id);
  } catch (e) {
    console.warn(
      `[CoreEngine] Failed to remove legacy core engine record ${legacy.id}:`,
      e,
    );
  }
}

export async function ensureCoreEngineRegistered(): Promise<void> {
  try {
    await removeLegacyUntaggedCoreEngine();

    const existing = readEngines().find(
      (e) => e.dockerImageName === MAT_CORE_ENGINE_IMAGE,
    );

    if (existing) {
      console.log(
        `[CoreEngine] Core engine already registered (id: ${existing.id})`,
      );

      const status = await getEngineWithPortStatus(existing.id);
      const containerStatus = status?.containerStatus;

      // Already running or in an active transition — nothing to do; other
      // startup paths (relaunchRegisteredEngines) handle those cases.
      if (
        containerStatus === 'running' ||
        containerStatus === 'pulling' ||
        containerStatus === 'pulled' ||
        containerStatus === 'deploying'
      ) {
        return;
      }

      // No container exists for this record (e.g. manually removed, first
      // boot after a restart where relaunch skipped it). Pull/run from scratch.
      if (!containerStatus || containerStatus === 'pending') {
        console.log(
          `[CoreEngine] Core engine container missing, pulling and running it...`,
        );
        await reloadEngine(existing.id);
        void runDiscovery(existing.id);
        return;
      }

      // Container is stopped or in a failed state — start/recreate it so
      // core tasks become available again.
      console.log(
        `[CoreEngine] Core engine container not running (status: ${containerStatus}), starting it...`,
      );
      if (
        containerStatus === 'pull_failed' ||
        containerStatus === 'deploy_failed'
      ) {
        await reloadEngine(existing.id);
      } else {
        await startEngine(existing.id);
      }
      void runDiscovery(existing.id);
      return;
    }

    console.log('[CoreEngine] Core engine not registered, registering now...');
    // containerManager.registerEngine only creates the engine record and
    // kicks off pullAndRunImage — it does NOT run task discovery, so we
    // trigger that ourselves (same pattern as the registerEngine tRPC
    // procedure in procedures/engines.ts).
    const engineId = await registerEngine({
      dockerImageName: MAT_CORE_ENGINE_IMAGE,
      version: MAT_CORE_ENGINE_VERSION,
    });

    // Run discovery in the background (no await) so we don't block startup.
    void runDiscovery(engineId);
  } catch (e) {
    console.error(
      '[CoreEngine] Failed to ensure core engine is registered:',
      e,
    );
  }
}
