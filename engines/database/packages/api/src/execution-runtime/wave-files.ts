/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { join } from 'path';
import { getMigrationSettingsDir } from '../procedures/inventory-io.js';

/** Stands in for the wave of a task started without one, so it still gets a folder of its own. */
export const NO_WAVE_ID = 'no-wave';

// The wave id becomes a directory name, so it must be one path segment.
const WAVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function wavesDir(migrationId: string): string {
  return join(getMigrationSettingsDir(migrationId), 'waves');
}

/** Waves of one migration can run at the same time, so each has its own folder. */
export function wavePath(
  migrationId: string,
  waveId: string | undefined,
  ...parts: string[]
): string {
  const wave = waveId ?? NO_WAVE_ID;
  if (!WAVE_ID_RE.test(wave)) {
    throw new Error(
      `Wave id '${wave}' cannot be used as a store directory name.`,
    );
  }
  return join(wavesDir(migrationId), wave, ...parts);
}
