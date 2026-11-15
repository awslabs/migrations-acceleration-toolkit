/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DockerImage } from './docker-client.js';

/**
 * A single selectable version of an engine image.
 */
export interface EngineImageVersion {
  /** The docker tag (e.g. "latest" or "1.4.0") */
  tag: string;
  /** The resolved semantic version (e.g. "1.4.0"). Falls back to the tag. */
  version: string;
  /** Full name used to register/pull this exact version (e.g. "repo:1.4.0") */
  dockerImageName: string;
  /** ISO datetime the image was created/pushed */
  created: string;
}

/**
 * An engine image collapsed across its tags. The default selection points at
 * the `latest` tag (or the highest semver when no `latest` tag exists), with
 * `version` carrying the real semver behind that tag. `versions` lists every
 * distinct selectable version, newest first.
 */
export interface EngineImage {
  /** Repository / image name (without tag) */
  name: string;
  /** Full name of the default selection — what gets registered by default */
  dockerImageName: string;
  /** Real semantic version of the default selection */
  version: string;
  /** Docker tag of the default selection (typically "latest") */
  tag: string;
  description?: string;
  /** ISO datetime of the default selection */
  created: string;
  /** Size in bytes of the default selection */
  size: number;
  /** Distinct selectable versions, newest first */
  versions: EngineImageVersion[];
}

/**
 * Extract the repository portion of a docker image reference, stripping the
 * trailing `:tag`. The tag is the segment after the last colon that appears
 * after the last slash (so registry host ports like `localhost:5000/img` are
 * not mistaken for tags).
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
 * Compare two semver-ish version strings. Returns a negative number when `a`
 * is older than `b`, positive when newer, so `versions.sort(compareVersions)`
 * yields ascending order. Handles bare semver (`1.4.0`) and the
 * `git describe` prerelease form (`1.4.0-7-gabcd123`), treating a build with a
 * prerelease suffix as older than the same release without one.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, ...preParts] = v.replace(/^v/, '').split('-');
    const nums = core.split('.').map((n) => parseInt(n, 10) || 0);
    return { nums, pre: preParts.join('-') };
  };

  const pa = parse(a);
  const pb = parse(b);

  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }

  // Equal core versions: a release (no prerelease) outranks a prerelease build.
  if (pa.pre && !pb.pre) return -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre !== pb.pre) return pa.pre < pb.pre ? -1 : 1;
  return 0;
}

/**
 * Resolve the real semantic version behind a discovered image entry.
 *
 * Each engine image is pushed under both its semver tag (e.g. `1.4.0`) and a
 * `latest` alias pointing at the same image. We prefer the version label baked
 * into the image (set locally via `org.opencontainers.image.version`), and
 * otherwise recover the semver from a sibling tag sharing the same image id —
 * which covers the ECR path where labels are not read.
 */
function resolveVersion(entry: DockerImage, siblings: DockerImage[]): string {
  if (
    entry.version &&
    entry.version !== 'latest' &&
    entry.version !== entry.tag
  ) {
    return entry.version;
  }

  const sibling = siblings.find(
    (s) =>
      s !== entry &&
      s.id === entry.id &&
      s.tag !== 'latest' &&
      s.tag !== entry.tag,
  );
  if (sibling) {
    return sibling.tag;
  }

  return entry.version && entry.version !== 'latest'
    ? entry.version
    : entry.tag;
}

/**
 * Collapse raw per-tag discovered images into one entry per engine.
 *
 * The default selection prefers the `latest` tag (so reloads track the newest
 * build) but always surfaces the real semver behind it. When no `latest` tag
 * exists the highest semver becomes the default. Redundant tags that resolve to
 * the same version are deduplicated in `versions`.
 */
export function groupEngineImages(images: DockerImage[]): EngineImage[] {
  const groups = new Map<string, DockerImage[]>();
  for (const image of images) {
    const repo = parseImageRepo(image.fullName);
    const group = groups.get(repo);
    if (group) {
      group.push(image);
    } else {
      groups.set(repo, [image]);
    }
  }

  const result: EngineImage[] = [];

  for (const [, group] of groups) {
    // Build the distinct, selectable versions (newest first), deduped by the
    // resolved semver. A bare `latest` tag is collapsed into the version it
    // resolves to rather than shown as its own option.
    const byVersion = new Map<string, EngineImageVersion>();
    for (const entry of group) {
      const version = resolveVersion(entry, group);
      const existing = byVersion.get(version);
      // Prefer a concrete semver tag over the floating `latest` tag for the
      // pinned option, so registering a pinned version pulls that exact tag.
      if (!existing || (existing.tag === 'latest' && entry.tag !== 'latest')) {
        byVersion.set(version, {
          tag: entry.tag,
          version,
          dockerImageName: entry.fullName,
          created: entry.created,
        });
      }
    }

    const versions = [...byVersion.values()].sort((a, b) =>
      compareVersions(b.version, a.version),
    );

    // Pick the default selection: the `latest` tag if present, else the
    // highest semver. `versions` is sorted newest-first, so its first entry is
    // the highest version — map it back to the underlying image for metadata.
    const latestEntry = group.find((e) => e.tag === 'latest');
    const newestVersion = versions[0];
    const defaultEntry =
      latestEntry ??
      group.find((e) => e.fullName === newestVersion?.dockerImageName) ??
      group[0];
    const defaultVersion = resolveVersion(defaultEntry, group);

    result.push({
      name: defaultEntry.name,
      dockerImageName: defaultEntry.fullName,
      version: defaultVersion,
      tag: defaultEntry.tag,
      description: group.find((e) => e.description)?.description,
      created: defaultEntry.created,
      size: defaultEntry.size,
      versions,
    });
  }

  return result;
}
