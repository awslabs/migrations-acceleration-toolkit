/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as docker from './docker-client.js';
import * as fs from 'fs';
import * as path from 'path';

import {
  ENGINE_API_PORT,
  ENGINE_MCP_PORT,
  networkStrategy,
} from './networking-strategy.js';
import { MAT_INSTANCE_ID, atomicWriteFileSync, matDataPath } from ':mat/common';

import { createHash } from 'crypto';
import type { EngineDimension } from ':mat/orchestrator';
import type { Dashboard } from '../schema/metrics.js';
import { engineEvents } from './engine-events.js';
import { parseImageRepo } from './engine-images.js';
import { error } from 'console';

const ENGINES_DIR = matDataPath('engines');

// Re-export port constants for backward compatibility
export { ENGINE_API_PORT, ENGINE_MCP_PORT };

export interface MigrationEngine {
  id: string;
  /** Display name - initially set to docker image name, updated from metadata after discovery */
  name: string;
  description?: string;
  version: string;
  createdAt: string;
  dockerImageName: string;
  /** Engine name from /.mat/metadata - persisted after discovery */
  engineMetadataName?: string;
  /** Resource-registry dimensions declared by the engine at discovery. */
  dimensions?: EngineDimension[];
  /** Default dashboard the engine ships, persisted at discovery. */
  defaultDashboard?: Dashboard;
  /** Migration-scoped dashboard the engine ships, persisted at discovery. */
  migrationDashboard?: Dashboard;
  /** High-level engine status - persisted to track update state */
  engineStatus?: EngineStatus;
  /** Error message if engineStatus is 'error' */
  errorMessage?: string;
}

/** Input for registering a new engine - only docker image and version required */
export interface RegisterEngineInput {
  dockerImageName: string;
  version: string;
}

/**
 * Container status - tracks the Docker container lifecycle
 */
export type ContainerStatus =
  | 'pending'
  | 'pulling'
  | 'pulled'
  | 'deploying'
  | 'running'
  | 'pull_failed'
  | 'deploy_failed'
  | 'stopped';

/**
 * Engine status - high-level status of the migration engine
 * - ready: Engine is running and tasks have been discovered
 * - updating: Engine is being registered, started, or reloaded
 * - stopped: Engine container is stopped
 * - error: Engine encountered an error during setup
 */
export type EngineStatus = 'ready' | 'updating' | 'stopped' | 'error';

export interface PortStatus {
  exposed: boolean;
  hostPort: number | null;
}

export async function registerEngine(
  engineData: RegisterEngineInput,
): Promise<string> {
  try {
    // Check for an existing engine from the same image repository. Engines are
    // pushed under both a semver tag and `latest`, so we match on the repo
    // (tag stripped) to prevent registering the same engine twice under
    // different versions — which would spin up two containers for one engine.
    const existingEngines = readEngines();
    const targetRepo = parseImageRepo(engineData.dockerImageName);
    const duplicate = existingEngines.find(
      (e) => parseImageRepo(e.dockerImageName) === targetRepo,
    );
    if (duplicate) {
      if (duplicate.dockerImageName === engineData.dockerImageName) {
        throw new DuplicateEngineError(
          `An engine with the docker image name "${engineData.dockerImageName}" is already registered (id: ${duplicate.id}).`,
        );
      }
      throw new DuplicateEngineError(
        `Engine "${targetRepo}" is already registered at version "${duplicate.version}" (id: ${duplicate.id}). ` +
          `Delete the existing engine before registering version "${engineData.version}".`,
      );
    }

    const newEngine: MigrationEngine = {
      id: createHash('sha256')
        .update(engineData.dockerImageName)
        .digest('base64url'),
      // Use docker image name as initial display name until metadata is fetched
      name: engineData.dockerImageName,
      version: engineData.version,
      dockerImageName: engineData.dockerImageName,
      createdAt: new Date().toISOString(),
      // Set initial engine status to 'updating'
      engineStatus: 'updating',
    };

    // pull and launch the container, don't await
    // this needs revising in the future, quick and dirty for now
    docker.pullAndRunImage(
      newEngine.id,
      newEngine.dockerImageName,
      generateContainerName(newEngine.id),
    );

    writeEngine(newEngine);

    return newEngine.id;
  } catch (e) {
    console.log(`Failed to register engine: `, e);
    throw e;
  }
}

/**
 * Thrown when attempting to register an engine whose docker image name is
 * already in use by an existing engine.
 */
export class DuplicateEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateEngineError';
  }
}

export async function getAllEnginesWithPortStatus(): Promise<
  (MigrationEngine & {
    status: EngineStatus;
    containerStatus: ContainerStatus;
    containerId?: string;
    portStatus?: { api: PortStatus | null; mcp: PortStatus | null };
    engineUrl: string;
    mcpUrl: string;
  })[]
> {
  try {
    const engines = readEngines();

    const getStatusTasks = engines.map(async (x) => {
      return getEngineWithPortStatus(x.id);
    });

    return (await Promise.all(getStatusTasks))
      .filter((x) => x !== null)
      .map((x) => x);
  } catch (e) {
    console.error('Failed to get engines with port status: ', e);
    return [];
  }
}

export async function getEngineWithPortStatus(engineId: string): Promise<
  | (MigrationEngine & {
      status: EngineStatus;
      containerStatus: ContainerStatus;
      containerId?: string;
      portStatus?: { api: PortStatus | null; mcp: PortStatus | null };
      engineUrl: string;
      mcpUrl: string;
    })
  | null
> {
  try {
    const engine = readEngine(engineId);

    if (!engine) {
      return null;
    }

    const containerStatusResult = await getContainerStatus(engine.id);
    // Derive engine status from persisted value and container status
    const engineStatus = deriveEngineStatus(
      engine,
      containerStatusResult.status,
    );

    // Only resolve URLs for engines that are ready (container running + tasks discovered)
    const isReady = engineStatus === 'ready';
    const resolvedUrls = isReady
      ? resolvePublicEngineUrls(engine.id, {
          api: containerStatusResult.api,
          mcp: containerStatusResult.mcp,
        })
      : undefined;

    return {
      ...engine,
      status: engineStatus,
      containerStatus: containerStatusResult.status,
      containerId: containerStatusResult.containerId,
      portStatus: {
        api: networkStrategy.normalizePortStatus(containerStatusResult.api),
        mcp: networkStrategy.normalizePortStatus(containerStatusResult.mcp),
      },
      engineUrl: resolvedUrls?.api ?? '',
      mcpUrl: resolvedUrls?.mcp ?? '',
    };
  } catch (e) {
    console.error(`Failed to get engine with port status for ${engineId}: `, e);
    return null;
  }
}

/**
 * Derive the high-level engine status from persisted status and container status.
 * Priority:
 * 1. If persisted status is 'updating', keep it (until discovery completes)
 * 2. If persisted status is 'stopped', keep it (user explicitly stopped)
 * 3. If persisted status is 'error', keep it (error occurred during setup)
 * 4. Otherwise derive from container status
 */
function deriveEngineStatus(
  engine: MigrationEngine,
  containerStatus: ContainerStatus,
): EngineStatus {
  // If explicitly set to updating, keep it
  if (engine.engineStatus === 'updating') {
    return 'updating';
  }

  // If explicitly set to stopped, keep it (user stopped the engine)
  if (engine.engineStatus === 'stopped') {
    return 'stopped';
  }

  // If explicitly set to error, keep it
  if (engine.engineStatus === 'error') {
    return 'error';
  }

  // Derive from container status
  if (
    containerStatus === 'pull_failed' ||
    containerStatus === 'deploy_failed'
  ) {
    return 'error';
  }

  if (containerStatus === 'stopped') {
    return 'stopped';
  }

  if (containerStatus === 'running') {
    return 'ready';
  }

  // For pending/pulling/pulled/deploying states, it's updating
  return 'updating';
}

export async function stopEngine(engineId: string): Promise<void> {
  // Set status to updating immediately for UI feedback
  updateEngineStatus(engineId, 'updating');

  // Emit stopping event
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'stopping',
    message: 'Stopping container...',
  });

  const containerName = generateContainerName(engineId);
  const container = await docker.getContainerByName(containerName);

  if (container) {
    if (container.State === 'running') {
      await docker.stopContainer(container.Id);
    }
  }

  // Update engine status to stopped after operation completes
  updateEngineStatus(engineId, 'stopped');

  // Emit stopped event
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'stopped',
    message: 'Container stopped',
  });
}

export async function startEngine(engineId: string): Promise<void> {
  // Set status to updating before starting
  updateEngineStatus(engineId, 'updating');

  // Emit deploying event (reusing existing container)
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'deploying',
    message: 'Starting container...',
  });

  const containerName = generateContainerName(engineId);
  await docker.startContainer(containerName);

  // Emit running event
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'running',
    message: 'Container is running',
  });
}

export async function reloadEngine(engineId: string): Promise<void> {
  const engine = readEngine(engineId);

  if (!engine) {
    throw new Error(`Engine with id ${engineId} not found`);
  }

  // Set status to updating before reloading
  updateEngineStatus(engineId, 'updating');

  // Stop and remove existing container, then pull latest image and recreate
  // This uses pullAndRunImage which handles the full lifecycle
  await docker.pullAndRunImage(
    engineId,
    engine.dockerImageName,
    generateContainerName(engineId),
  );
}

/**
 * Repoint a registered engine at a different image version, then recreate its
 * container from that image.
 *
 * The engine's `id` is deliberately left alone. It was derived from the image
 * name at registration, but the id also names the container and keys every
 * workflow, task and registry reference pointing at this engine — so rehashing
 * it on a version change would orphan all of them. Changing the version is an
 * update to an existing engine, not a new engine, so the id stays put and only
 * `dockerImageName`/`version` move.
 */
export async function changeEngineVersion(
  engineId: string,
  dockerImageName: string,
  version: string,
): Promise<void> {
  const engine = readEngine(engineId);

  if (!engine) {
    throw new Error(`Engine with id ${engineId} not found`);
  }

  // Only a different version of the *same* engine is a version change. Pointing
  // an engine at an unrelated repository would silently swap which engine this
  // record represents while keeping its id, workflows and tasks.
  const currentRepo = parseImageRepo(engine.dockerImageName);
  const targetRepo = parseImageRepo(dockerImageName);
  if (currentRepo !== targetRepo) {
    throw new Error(
      `Cannot change engine ${engineId} from "${currentRepo}" to "${targetRepo}": ` +
        `a version change must stay within the same image repository.`,
    );
  }

  engine.dockerImageName = dockerImageName;
  engine.version = version;
  engine.engineStatus = 'updating';
  writeEngine(engine);

  console.log(
    `[ChangeVersion] Engine ${engineId} repointed to ${dockerImageName} (version ${version})`,
  );

  // Recreate the container from the newly selected image.
  await docker.pullAndRunImage(
    engineId,
    dockerImageName,
    generateContainerName(engineId),
  );
}

/**
 * Parse the images this deployment manages from `MAT_MANAGED_ENGINE_IMAGES`, a
 * comma-separated list of `repo:tag` references.
 *
 * A deploy ships a specific build of its bundled engines and re-pushes the
 * `:latest` alias to it, so anything listed there should track that alias rather
 * than whatever tag happened to be current when the engine was first
 * registered. See `reconcileManagedEngineVersions`.
 */
function parseManagedEngineImages(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((image) => image.trim())
    .filter(Boolean);
}

/**
 * Work out which engines need repointing at the images this deploy ships.
 *
 * Split out from the file I/O so the matching rules can be tested directly.
 * Returns one entry per engine whose image reference should change; engines
 * already on their managed image, and engines this deploy doesn't manage, are
 * omitted.
 */
export function planManagedEngineVersionChanges(
  engines: Pick<MigrationEngine, 'id' | 'dockerImageName'>[],
  managedImages: string[],
): { id: string; from: string; to: string; version: string }[] {
  const managedByRepo = new Map(
    managedImages.map((image) => [parseImageRepo(image), image]),
  );

  const changes: { id: string; from: string; to: string; version: string }[] =
    [];

  for (const engine of engines) {
    const managedImage = managedByRepo.get(
      parseImageRepo(engine.dockerImageName),
    );
    if (!managedImage || managedImage === engine.dockerImageName) {
      continue;
    }
    changes.push({
      id: engine.id,
      from: engine.dockerImageName,
      to: managedImage,
      // The tag stands in as the version until the engine comes up and
      // discovery replaces it with the version the engine reports about
      // itself — for a `latest` image the tag alone would be meaningless.
      version: managedImage.slice(managedImage.lastIndexOf(':') + 1),
    });
  }

  return changes;
}

/**
 * Repoint deploy-managed engines at the version this deployment ships.
 *
 * Engines are registered against an immutable, build-specific tag (e.g.
 * `database-engine:0.12.5-7-gdabdb70`) so that a pinned version stays pinned.
 * That pin is persisted on the data volume, which outlives instance
 * replacement — so for engines the deploy itself manages, the pin would
 * otherwise survive every subsequent deploy and the engine would run
 * indefinitely against the build it was first registered with, even though the
 * newer image is already on the host. Reload does not rescue it either: it
 * re-pulls the same pinned tag.
 *
 * Run this before `relaunchRegisteredEngines` so the relaunch picks up the
 * updated reference and does the pull, rather than pulling twice.
 *
 * Only the persisted record is rewritten here; no containers are touched.
 */
export function reconcileManagedEngineVersions(): void {
  const managedImages = parseManagedEngineImages(
    process.env.MAT_MANAGED_ENGINE_IMAGES,
  );
  if (managedImages.length === 0) {
    return;
  }

  const engines = readEngines();
  const changes = planManagedEngineVersionChanges(engines, managedImages);
  const byId = new Map(engines.map((engine) => [engine.id, engine]));

  for (const change of changes) {
    const engine = byId.get(change.id);
    if (!engine) continue;

    engine.dockerImageName = change.to;
    engine.version = change.version;
    writeEngine(engine);

    console.log(
      `[ReconcileVersions] Engine ${engine.id} repointed from "${change.from}" ` +
        `to deploy-managed "${change.to}"`,
    );
  }
}

export async function deleteEngine(engineId: string): Promise<void> {
  const engine = readEngine(engineId);

  if (!engine) {
    throw new Error(`Engine with id ${engineId} not found`);
  }

  // Emit deleting event
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'deleting',
    message: 'Deleting engine...',
  });

  // Stop and remove the container first.
  // When the engine is in an error state the container may not exist or may
  // already be stopped/dead, so we swallow any stop/remove errors and proceed
  // with deleting the engine record regardless.
  const containerName = generateContainerName(engineId);
  try {
    await docker.removeExistingContainer(containerName);
  } catch (stopError) {
    console.warn(
      `[DeleteEngine] Failed to stop/remove container for engine ${engineId} (proceeding with deletion):`,
      stopError,
    );
  }

  // Remove the engine file
  removeEngine(engineId);

  // Emit deleted event
  engineEvents.emitProgressEvent({
    engineId,
    eventType: 'deleted',
    message: 'Engine deleted',
  });

  console.log(`Successfully deleted engine ${engineId}`);
}

/**
 * Wait for an engine to be ready by polling its /.mat/ready endpoint.
 * Returns the engine URL when ready.
 *
 * @param engineId - The engine ID
 * @param maxRetries - Maximum number of retries (default: 30)
 * @param retryDelayMs - Delay between retries in ms (default: 2000)
 * @returns The engine URL when ready
 * @throws Error if engine doesn't become ready within the retry limit
 */
export async function waitForEngineReady(
  engineId: string,
  maxRetries = 30,
  retryDelayMs = 2000,
): Promise<string> {
  // Set up a promise that rejects immediately when a terminal failure event is
  // emitted for this engine (pull_failed / deploy_failed). This races against
  // the polling loop so we don't wait 30 × 2 s when the image never existed.
  let failureEventHandler:
    | ((event: {
        engineId: string;
        eventType: string;
        message?: string;
        error?: string;
      }) => void)
    | null = null;
  const failurePromise = new Promise<never>((_, reject) => {
    failureEventHandler = (event) => {
      if (
        event.engineId === engineId &&
        (event.eventType === 'pull_failed' ||
          event.eventType === 'deploy_failed')
      ) {
        reject(
          new Error(
            event.error ??
              event.message ??
              `Engine ${engineId} failed to start (${event.eventType})`,
          ),
        );
      }
    };
    engineEvents.on('progress', failureEventHandler);
  });

  const cleanup = () => {
    if (failureEventHandler) {
      engineEvents.off('progress', failureEventHandler);
      failureEventHandler = null;
    }
  };

  const poll = async (): Promise<string> => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      // Get the engine with port status
      const engine = await getEngineWithPortStatus(engineId);

      if (!engine) {
        console.log(
          `[WaitForReady] Engine ${engineId} not found, attempt ${attempt}/${maxRetries}`,
        );
        await sleep(retryDelayMs);
        continue;
      }

      // Also abort on terminal states already persisted in the engine record
      if (
        engine.containerStatus === 'pull_failed' ||
        engine.containerStatus === 'deploy_failed'
      ) {
        throw new Error(
          `Engine ${engineId} failed to start (containerStatus: ${engine.containerStatus}). Aborting wait.`,
        );
      }

      if (engine.containerStatus !== 'running') {
        console.log(
          `[WaitForReady] Engine ${engineId} not running (containerStatus: ${engine.containerStatus}), attempt ${attempt}/${maxRetries}`,
        );
        await sleep(retryDelayMs);
        continue;
      }

      const engineUrls = resolveEngineUrls(
        engineId,
        engine.portStatus ?? undefined,
      );

      console.log(engineUrls);

      if (!engineUrls.api) {
        console.log(
          `[WaitForReady] Engine ${engineId} API URL not available, attempt ${attempt}/${maxRetries}`,
        );
        await sleep(retryDelayMs);
        continue;
      }

      // Check if the engine is ready
      try {
        const readyResponse = await fetch(`${engineUrls.api}/.mat/ready`);
        if (!readyResponse.ok) {
          console.log(
            `[WaitForReady] Engine ${engineId} not ready (status: ${readyResponse.status}), attempt ${attempt}/${maxRetries}`,
          );
          await sleep(retryDelayMs);
          continue;
        }

        const readyData = (await readyResponse.json()) as { ready?: boolean };
        if (!readyData.ready) {
          console.log(
            `[WaitForReady] Engine ${engineId} ready endpoint returned false, attempt ${attempt}/${maxRetries}`,
          );
          await sleep(retryDelayMs);
          continue;
        }

        console.log(
          `[WaitForReady] Engine ${engineId} is ready at ${engineUrls.api}`,
        );
        return engineUrls.api;
      } catch (fetchError) {
        console.log(
          `[WaitForReady] Failed to check engine ${engineId} readiness, attempt ${attempt}/${maxRetries}:`,
          fetchError,
        );
        await sleep(retryDelayMs);
        continue;
      }
    }

    throw new Error(
      `Engine ${engineId} did not become ready after ${maxRetries} attempts`,
    );
  };

  try {
    return await Promise.race([poll(), failurePromise]);
  } finally {
    cleanup();
  }
}

/**
 * Update the engine metadata name.
 * This is called after task discovery to persist the engine name from /.mat/metadata.
 *
 * @param engineId - The engine ID
 * @param metadataName - The engine name from /.mat/metadata
 */
export function updateEngineMetadataName(
  engineId: string,
  metadataName: string,
  description?: string,
  dimensions?: EngineDimension[],
  defaultDashboard?: Dashboard,
  migrationDashboard?: Dashboard,
  metadataVersion?: string,
): void {
  const engine = readEngine(engineId);

  if (!engine) {
    console.warn(
      `[UpdateMetadata] Engine ${engineId} not found, cannot update metadata name`,
    );
    return;
  }

  engine.engineMetadataName = metadataName;
  // Also update the display name to the metadata name
  engine.name = metadataName;
  // Prefer the version the engine reports about itself over the tag it was
  // registered under: an engine tracking `latest` would otherwise display
  // "latest" forever instead of the build actually running.
  if (metadataVersion) {
    engine.version = metadataVersion;
  }
  if (description !== undefined) {
    engine.description = description;
  }
  if (dimensions !== undefined) {
    engine.dimensions = dimensions;
  }
  // Discovery is the authoritative refresh of the engine's dashboards, so an
  // absent one (never shipped, or dropped as invalid) clears any stale value —
  // otherwise an old-format dashboard outlives a schema change and breaks reads.
  engine.defaultDashboard = defaultDashboard;
  engine.migrationDashboard = migrationDashboard;
  writeEngine(engine);
  console.log(
    `[UpdateMetadata] Updated engine ${engineId} metadata name to: ${metadataName}`,
  );
}

/**
 * Get the persisted engine metadata name for an engine.
 *
 * @param engineId - The engine ID
 * @returns The engine metadata name or undefined if not set
 */
export function getEngineMetadataName(engineId: string): string | undefined {
  const engine = readEngine(engineId);
  return engine?.engineMetadataName;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read all engines from individual JSON files in the engines directory.
 */
export function readEngines(): MigrationEngine[] {
  try {
    if (!fs.existsSync(ENGINES_DIR)) {
      return [];
    }
    const files = fs.readdirSync(ENGINES_DIR);
    const engines: MigrationEngine[] = [];

    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const data = fs.readFileSync(path.join(ENGINES_DIR, file), 'utf8');
        const engine = JSON.parse(data) as MigrationEngine;
        engines.push(engine);
      } catch {
        // Skip invalid files
      }
    }

    return engines;
  } catch (e) {
    console.error('Error reading engine files: ', e);
    return [];
  }
}

/**
 * Read a single engine by ID.
 */
function readEngine(engineId: string): MigrationEngine | null {
  try {
    const filePath = path.join(ENGINES_DIR, `${engineId}.json`);
    const data = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(data) as MigrationEngine;
  } catch {
    return null;
  }
}

/**
 * Write a single engine to its own JSON file.
 */
function writeEngine(engine: MigrationEngine): void {
  try {
    if (!fs.existsSync(ENGINES_DIR)) {
      fs.mkdirSync(ENGINES_DIR, { recursive: true });
    }
    const filePath = path.join(ENGINES_DIR, `${engine.id}.json`);
    atomicWriteFileSync(filePath, JSON.stringify(engine, null, 2));
  } catch (e) {
    console.error(`Error writing engine file for ${engine.id}:`, e);
    throw e;
  }
}

/**
 * Remove an engine's JSON file.
 */
function removeEngine(engineId: string): void {
  try {
    const filePath = path.join(ENGINES_DIR, `${engineId}.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (e) {
    console.error(`Error removing engine file for ${engineId}:`, e);
  }
}

async function getContainerStatus(engineId: string): Promise<{
  containerId?: string;
  status: ContainerStatus;
  api?: PortStatus;
  mcp?: PortStatus;
  errorMessage?: string;
}> {
  try {
    const containerName = generateContainerName(engineId);
    const container = await docker.getContainerByName(containerName);

    if (!container) {
      return { status: 'pending' };
    }

    const containerInfo = await docker.getContainerInfo(container.Id);

    const dockerState = container.State?.toLowerCase();

    let containerStatus: ContainerStatus;
    let errorMessage: string | undefined;
    let exitCode: number | undefined = undefined;

    switch (dockerState) {
      case 'running':
      case 'paused':
        containerStatus = 'running';
        break;
      case 'exited':
        exitCode = containerInfo?.State.ExitCode;
        containerStatus = exitCode === 0 ? 'stopped' : 'deploy_failed';
        errorMessage = `Container exited with state: ${dockerState}`;
        break;
      case 'dead':
        containerStatus = 'deploy_failed';
        errorMessage = 'Container is dead';
        break;
      case 'created':
      case 'restarting':
        containerStatus = 'deploying';
        break;
      default:
        containerStatus = 'deploy_failed';
        errorMessage = `Unknown container state: ${dockerState}`;
    }

    // check port status for running containers
    if (containerStatus === 'running') {
      return {
        containerId: container.Id,
        status: containerStatus,
        api: await docker.checkPortBindings(
          container.Id,
          ENGINE_API_PORT,
          containerInfo,
        ),
        mcp: await docker.checkPortBindings(
          container.Id,
          ENGINE_MCP_PORT,
          containerInfo,
        ),
      };
    }

    return {
      status: containerStatus,
      containerId: container.Id,
      api: undefined,
      mcp: undefined,
      errorMessage,
    };
  } catch (e) {
    console.error(`Failed to get container status for ${engineId}: `, e);

    const errorMessage =
      error instanceof Error
        ? `Docker query failed: ${error.message}`
        : 'Failed to check container status - unknown error';

    return {
      status: 'deploy_failed',
      errorMessage,
    };
  }
}

function generateContainerName(engineId: string): string {
  // Namespace by instance id (when set) so multiple MAT instances on one host
  // don't collide on the shared host Docker daemon — both the container name and
  // its host data directory (derived from this name) become instance-specific.
  return MAT_INSTANCE_ID
    ? `mat-${MAT_INSTANCE_ID}-${engineId}`
    : `mat-${engineId}`;
}

/**
 * Update the engine status.
 *
 * @param engineId - The engine ID
 * @param status - The new engine status
 * @param errorMessage - Optional error message if status is 'error'
 */
export function updateEngineStatus(
  engineId: string,
  status: EngineStatus,
  errorMessage?: string,
): void {
  const engine = readEngine(engineId);

  if (!engine) {
    console.warn(
      `[UpdateStatus] Engine ${engineId} not found, cannot update status`,
    );
    return;
  }

  engine.engineStatus = status;
  if (errorMessage !== undefined) {
    engine.errorMessage = errorMessage;
  } else if (status !== 'error') {
    // Clear error message if not in error state
    delete engine.errorMessage;
  }
  writeEngine(engine);
  console.log(`[UpdateStatus] Updated engine ${engineId} status to: ${status}`);
}

export function resolveEngineUrls(
  engineId: string,
  portStatus?: { api?: PortStatus | null; mcp?: PortStatus | null },
): {
  api?: string;
  mcp?: string;
} {
  return networkStrategy.resolveUrls(
    engineId,
    generateContainerName(engineId),
    portStatus,
  );
}

/**
 * Resolve engine URLs for browser-facing API responses.
 * Uses PUBLIC_BASE_URL when set so the browser can reach engines through the ALB.
 */
export function resolvePublicEngineUrls(
  engineId: string,
  portStatus?: { api?: PortStatus | null; mcp?: PortStatus | null },
): {
  api?: string;
  mcp?: string;
} {
  return networkStrategy.resolvePublicUrls(
    engineId,
    generateContainerName(engineId),
    portStatus,
  );
}

export async function relaunchRegisteredEngines(): Promise<string[]> {
  console.log('Relaunching registered engines...');
  const engines = readEngines();
  const tasks = [];
  const relaunchedIds: string[] = [];
  for (const engine of engines) {
    console.log(`Engine ${engine.id} status: ${engine.engineStatus}`);
    if (engine.engineStatus === 'ready') {
      console.log(`Relaunching enabled engine: ${engine.id}`);
      relaunchedIds.push(engine.id);
      tasks.push(
        docker.pullAndRunImage(
          engine.id,
          engine.dockerImageName,
          generateContainerName(engine.id),
        ),
      );
    }
  }

  await Promise.allSettled(tasks);
  return relaunchedIds;
}
