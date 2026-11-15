/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { dirname, join } from 'path';

import {
  ENGINE_SETTINGS,
  SettingValueSchema,
  defaultConfigValues,
  type SettingDef,
  type SettingValue,
} from './config-schema.js';

/**
 * Emits a `change` event with the freshly-persisted values whenever the config
 * is written. A tRPC subscription bridges this to the pilet so an open browser
 * reflects a setting change immediately. Bounded listeners are expected (one per
 * active subscription), but raise the cap so many open tabs don't warn.
 */
export const configEvents = new EventEmitter();
configEvents.setMaxListeners(100);

// Read DATA_DIR at call time (not module load) so tests can point it at a temp
// dir, matching the convention in task-state-store.ts.
function getConfigFilePath(): string {
  return join(process.env.DATA_DIR || '/data', 'config', 'settings.json');
}

/**
 * Coerce/validate a raw persisted map against the declared settings: unknown
 * keys are dropped, values with the wrong type fall back to the declared
 * default, and missing keys are filled from defaults. This keeps a stored file
 * valid across schema changes (added/removed/retyped settings).
 */
function reconcileValues(
  raw: Record<string, unknown>,
  settings: SettingDef[],
): Record<string, SettingValue> {
  const result: Record<string, SettingValue> = {};
  for (const setting of settings) {
    const candidate = raw[setting.key];
    const parsed = SettingValueSchema.safeParse(candidate);
    // A select value must be one of its declared options; otherwise default.
    const isValidForType =
      parsed.success &&
      (setting.type !== 'select' ||
        (setting.options ?? []).some((o) => o.value === parsed.data)) &&
      typeof parsed.data ===
        (setting.type === 'boolean' ? 'boolean' : 'string');
    result[setting.key] = isValidForType
      ? (parsed.data as SettingValue)
      : setting.default;
  }
  return result;
}

/**
 * Read the persisted config values, merged over the declared defaults. Returns
 * defaults when no file exists yet (so a fresh engine reports its defaults —
 * e.g. the demo boolean OFF).
 */
export async function readConfigValues(
  settings: SettingDef[] = ENGINE_SETTINGS,
): Promise<Record<string, SettingValue>> {
  try {
    const content = await fs.readFile(getConfigFilePath(), 'utf-8');
    const raw = JSON.parse(content) as Record<string, unknown>;
    return reconcileValues(raw ?? {}, settings);
  } catch {
    // ENOENT (never written) or unreadable/corrupt → fall back to defaults.
    return defaultConfigValues(settings);
  }
}

/**
 * Persist config values. Incoming values are reconciled against the schema
 * first (unknown keys dropped, invalid/missing filled from current-or-default),
 * then written atomically. Returns the persisted, reconciled values.
 */
export async function writeConfigValues(
  incoming: Record<string, unknown>,
  settings: SettingDef[] = ENGINE_SETTINGS,
): Promise<Record<string, SettingValue>> {
  // Merge over what's already stored so a partial update only changes the keys
  // it carries.
  const current = await readConfigValues(settings);
  const merged = reconcileValues({ ...current, ...incoming }, settings);

  const filePath = getConfigFilePath();
  await fs.mkdir(dirname(filePath), { recursive: true });
  // Atomic write: write to a temp sibling then rename, so a concurrent reader
  // never observes a truncated file.
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(merged, null, 2), 'utf-8');
  await fs.rename(tmpPath, filePath);
  // Notify live subscribers (e.g. the pilet) of the new values.
  configEvents.emit('change', merged);
  return merged;
}
