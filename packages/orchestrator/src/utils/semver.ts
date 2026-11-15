/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Semver Utilities
 *
 * Internal utility functions for semantic versioning.
 * Used by the workflow store for version management.
 */

/**
 * Parsed semantic version for comparison
 */
export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
}

/**
 * Parse a semantic version string
 */
export function parseSemVer(version: string): ParsedSemVer {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid semantic version: ${version}`);
  }
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
  };
}

/**
 * Format a parsed semantic version back to string
 */
export function formatSemVer(parsed: ParsedSemVer): string {
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/**
 * Increment a semantic version
 */
export function incrementSemVer(
  version: string,
  type: 'major' | 'minor' | 'patch',
): string {
  const parsed = parseSemVer(version);

  switch (type) {
    case 'major':
      return formatSemVer({ major: parsed.major + 1, minor: 0, patch: 0 });
    case 'minor':
      return formatSemVer({
        major: parsed.major,
        minor: parsed.minor + 1,
        patch: 0,
      });
    case 'patch':
      return formatSemVer({
        major: parsed.major,
        minor: parsed.minor,
        patch: parsed.patch + 1,
      });
  }
}

/**
 * Compare two semantic versions
 * Returns: -1 if a < b, 0 if a === b, 1 if a > b
 */
export function compareSemVer(a: string, b: string): number {
  const parsedA = parseSemVer(a);
  const parsedB = parseSemVer(b);

  if (parsedA.major !== parsedB.major) {
    return parsedA.major < parsedB.major ? -1 : 1;
  }
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor < parsedB.minor ? -1 : 1;
  }
  if (parsedA.patch !== parsedB.patch) {
    return parsedA.patch < parsedB.patch ? -1 : 1;
  }
  return 0;
}
