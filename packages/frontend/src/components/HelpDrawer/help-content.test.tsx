/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { getHelpContent, getHelpTopicContent } from './help-content';

/**
 * The per-topic help panels — what an info icon next to a tab opens.
 *
 * The Access tab shipped without one: it was the only tab on the migration page with a plain
 * text label, so it had no info icon and nothing to open. A missing topic fails silently
 * (the icon falls back to the page's own panel, or there is no icon at all), so the useful
 * test is the completeness one below: every topic the app asks for has to exist here.
 */

const here = dirname(fileURLToPath(import.meta.url));

/** Every `topic="…"` the app passes to an info icon, read from the source. */
function topicsUsedInSource(): string[] {
  const sources = [
    resolve(here, '../../routes/migrations/$executionId/index.tsx'),
    resolve(here, '../../routes/migrations/index.tsx'),
    resolve(here, '../MigrationDashboard/index.tsx'),
  ];
  const found = new Set<string>();
  for (const path of sources) {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue; // a page moved; the others still cover the invariant
    }
    for (const match of text.matchAll(/topic="([^"]+)"/g)) found.add(match[1]);
  }
  return [...found].sort();
}

describe('help topics', () => {
  it('has content for the migration Access tab', () => {
    // The reported gap.
    expect(getHelpTopicContent('migration.access')).toBeDefined();
  });

  it('has content for every topic the app asks for', () => {
    const missing = topicsUsedInSource().filter(
      (topic) => !getHelpTopicContent(topic),
    );

    expect(
      missing,
      `these info icons would open nothing: ${missing.join(', ')}`,
    ).toEqual([]);
  });

  it('finds a topic for each tab on the migration page', () => {
    // Named explicitly as well, so deleting a `topic=` attribute (which would make the
    // completeness test pass by having nothing to check) still fails.
    for (const topic of [
      'migration.taskBoard',
      'migration.workflow',
      'migration.resources',
      'migration.access',
      'migration.dashboards',
    ]) {
      expect(getHelpTopicContent(topic), topic).toBeDefined();
    }
  });

  it('returns undefined for an unknown topic, so the caller can fall back', () => {
    expect(getHelpTopicContent('migration.nonesuch')).toBeUndefined();
  });

  it('still resolves page-level help by path', () => {
    expect(getHelpContent('/migrations/abc123')).toBeDefined();
    expect(getHelpContent('/nowhere-in-particular')).toBeDefined();
  });
});
