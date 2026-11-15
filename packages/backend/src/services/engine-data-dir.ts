/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as path from 'path';

import { createHash } from 'crypto';
import { matDataPath } from ':mat/common';
import { parseImageRepo } from './engine-images.js';

/**
 * Name of the host directory holding an engine's persistent `/data` volume.
 *
 * Keyed by the image *repository* (tag stripped) so the directory is stable
 * across version changes. The engine id — and therefore the container name —
 * is a hash of the full `repo:tag` reference, so keying the volume on it hands
 * every new version an empty `/data` and orphans the task state of any
 * in-flight migration.
 *
 * Only one engine per repository can be registered at a time (registerEngine
 * rejects duplicates by repository), so a repository uniquely identifies the
 * engine that owns this directory.
 */
export function engineDataDirName(dockerImageName: string): string {
  const repo = parseImageRepo(dockerImageName);
  return `repo-${createHash('sha256').update(repo).digest('base64url')}`;
}

/** Absolute host path of an engine's persistent data directory. */
export function engineDataDir(dockerImageName: string): string {
  return matDataPath('engines', engineDataDirName(dockerImageName), 'data');
}

/**
 * Absolute host path of the pre-repository-keyed data directory, which was
 * named after the container (and so after the image tag).
 */
export function legacyEngineDataDir(containerName: string): string {
  return matDataPath('engines', containerName, 'data');
}

/**
 * Resolve the host data directory to bind-mount at `/data`, adopting the
 * engine's legacy tag-keyed directory when one exists.
 *
 * Engines registered before the volume became repository-keyed hold their state
 * under the container-named path. Moving it across on first launch keeps their
 * in-flight tasks readable; without this the fix itself would lose the state it
 * exists to preserve. Both paths live under MAT_DATA_DIR, so the move is a
 * same-filesystem rename.
 *
 * @param dockerImageName - Full image reference (`repo:tag`) of the engine
 * @param containerName - Container name, used to locate the legacy directory
 * @returns The host directory to bind-mount, guaranteed to exist
 */
export function resolveEngineDataDir(
  dockerImageName: string,
  containerName: string,
): string {
  const dataDir = engineDataDir(dockerImageName);
  const legacyDir = legacyEngineDataDir(containerName);

  if (!fs.existsSync(dataDir) && fs.existsSync(legacyDir)) {
    try {
      fs.mkdirSync(path.dirname(dataDir), { recursive: true });
      fs.renameSync(legacyDir, dataDir);
      console.log(
        `[EngineDataDir] Migrated engine data from ${legacyDir} to ${dataDir}`,
      );
    } catch (e) {
      // Never block an engine launch on the migration — worst case the engine
      // starts with an empty volume, which is the pre-fix behaviour.
      console.warn(
        `[EngineDataDir] Failed to migrate engine data from ${legacyDir} to ${dataDir}:`,
        e,
      );
    }
  }

  // Create up front so Docker doesn't create it root-owned on bind mount.
  fs.mkdirSync(dataDir, { recursive: true });

  return dataDir;
}
