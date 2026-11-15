/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EngineImageSchema, MigrationEngineSchema } from ':mat/backend';
import { z } from 'zod';

// Type for discovered engine images (matches backend EngineImageSchema).
// Each entry is one engine collapsed across its tags, defaulting to `latest`.
type EngineImage = z.infer<typeof EngineImageSchema>;
type EngineImageVersion = EngineImage['versions'][number];

type MigrationEngine = z.infer<typeof MigrationEngineSchema>;

/**
 * Extract the repository portion of a docker image reference, stripping the
 * trailing `:tag`. Mirrors the backend `parseImageRepo` so dedup between a
 * registered engine (possibly pinned to a semver) and a discovered image
 * (defaulting to `latest`) matches on the underlying repository.
 */
export function parseImageRepo(dockerImageName: string): string {
  const lastSlash = dockerImageName.lastIndexOf('/');
  const lastColon = dockerImageName.lastIndexOf(':');
  if (lastColon > lastSlash) {
    return dockerImageName.slice(0, lastColon);
  }
  return dockerImageName;
}

/**
 * Unified engine card data type
 * Discriminated union for discovered vs registered engines
 */
export type EngineCardData =
  | {
      type: 'discovered';
      dockerImageName: string;
      version: string;
      name: string;
      description?: string;
      created: string;
      /** Selectable versions for this engine, newest first */
      versions: EngineImageVersion[];
    }
  | {
      type: 'registered';
      id: string;
      name: string;
      description?: string;
      version: string;
      dockerImageName: string;
      status: MigrationEngine['status'];
      portStatus?: MigrationEngine['portStatus'];
      createdAt: string;
      /**
       * The newest version available for this engine, when it is not already
       * running it. Undefined when the engine is up to date, or when discovery
       * found no image for it (e.g. pruned from the registry) — in both cases
       * no upgrade is offered.
       */
      upgrade?: EngineImageVersion;
    };

/**
 * Decide whether a registered engine has a newer version to upgrade to.
 *
 * Returns the newest available version, or undefined when the engine is already
 * up to date (or nothing was discovered for it).
 *
 * Two ways an engine can already be current:
 *  - it is registered on the exact image reference of the newest entry; or
 *  - it tracks a moving tag (`latest`) that resolves to the newest version.
 * The second matters because an engine on `latest` is current by construction,
 * even though the newest entry is listed under its semver tag.
 */
function resolveUpgrade(
  engine: MigrationEngine,
  image: EngineImage | undefined,
): EngineImageVersion | undefined {
  const newest = image?.versions[0];
  if (!newest) return undefined;

  if (engine.dockerImageName === newest.dockerImageName) return undefined;

  // Already tracking the tag that the newest version resolves to.
  const engineTag = imageTag(engine.dockerImageName);
  if (engineTag && engineTag === image.tag) return undefined;

  // Reported version already matches the newest — covers an engine on `latest`
  // whose record has been refreshed to the real semver by discovery.
  if (engine.version && engine.version === newest.version) return undefined;

  return newest;
}

/**
 * Extract the tag from a docker image reference, or undefined when untagged.
 * Mirrors `parseImageRepo`'s care over registry host ports.
 */
function imageTag(dockerImageName: string): string | undefined {
  const lastSlash = dockerImageName.lastIndexOf('/');
  const lastColon = dockerImageName.lastIndexOf(':');
  return lastColon > lastSlash
    ? dockerImageName.slice(lastColon + 1)
    : undefined;
}

/**
 * Merges discovered Docker images and registered engines into a unified card data format.
 * Deduplicates by removing discovered images that are already registered.
 *
 * @param discoveredImages - Engine images discovered from Docker/ECR (one entry per engine)
 * @param registeredEngines - Array of engines already registered in the system
 * @returns Array of unified engine card data with registered engines first, then discovered images
 *
 * Requirements: 2.1, 2.2
 */
export function mergeEngineData(
  discoveredImages: EngineImage[],
  registeredEngines: MigrationEngine[],
): EngineCardData[] {
  // Dedup discovered images against registered engines by repository, so an
  // engine registered at a pinned version still hides its `latest` card.
  const registeredRepos = new Set(
    registeredEngines.map((engine) => parseImageRepo(engine.dockerImageName)),
  );

  // Index discovered images by repository so a registered engine can be
  // compared against the newest build available for it.
  const imagesByRepo = new Map(
    discoveredImages.map((image) => [
      parseImageRepo(image.dockerImageName),
      image,
    ]),
  );

  // Convert registered engines to card data
  const registeredCards: EngineCardData[] = registeredEngines.map((engine) => ({
    type: 'registered',
    id: engine.id,
    name: engine.engineMetadataName || engine.name,
    description: engine.description,
    version: engine.version,
    dockerImageName: engine.dockerImageName,
    status: engine.status,
    portStatus: engine.portStatus,
    createdAt: engine.createdAt,
    upgrade: resolveUpgrade(
      engine,
      imagesByRepo.get(parseImageRepo(engine.dockerImageName)),
    ),
  }));

  // Convert discovered images to card data, excluding already-registered repos
  const discoveredCards: EngineCardData[] = discoveredImages
    .filter(
      (image) => !registeredRepos.has(parseImageRepo(image.dockerImageName)),
    )
    .map((image) => ({
      type: 'discovered',
      dockerImageName: image.dockerImageName,
      version: image.version,
      name: image.name,
      description: image.description,
      created: image.created,
      versions: image.versions,
    }));

  // Return registered engines first, then discovered images
  return [...registeredCards, ...discoveredCards];
}
