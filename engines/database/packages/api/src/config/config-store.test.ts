/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  configEvents,
  readConfigValues,
  writeConfigValues,
} from './config-store.js';
import type { SettingDef } from './config-schema.js';

const TEST_SETTINGS: SettingDef[] = [
  { key: 'flag', type: 'boolean', label: 'Flag', default: false },
  { key: 'label', type: 'text', label: 'Label', default: 'hello' },
  {
    key: 'tier',
    type: 'select',
    label: 'Tier',
    default: 'balanced',
    options: [
      { label: 'Low', value: 'low' },
      { label: 'Balanced', value: 'balanced' },
    ],
  },
];

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(join(tmpdir(), 'mat-config-'));
  process.env.DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('config-store', () => {
  it('returns declared defaults when no file exists', async () => {
    const values = await readConfigValues(TEST_SETTINGS);
    expect(values).toEqual({ flag: false, label: 'hello', tier: 'balanced' });
  });

  it('persists an update and reads it back', async () => {
    await writeConfigValues({ flag: true, label: 'world' }, TEST_SETTINGS);
    const values = await readConfigValues(TEST_SETTINGS);
    expect(values.flag).toBe(true);
    expect(values.label).toBe('world');
    // Untouched key keeps its default.
    expect(values.tier).toBe('balanced');
  });

  it('merges partial updates over previously persisted values', async () => {
    await writeConfigValues({ flag: true }, TEST_SETTINGS);
    await writeConfigValues({ label: 'changed' }, TEST_SETTINGS);
    const values = await readConfigValues(TEST_SETTINGS);
    expect(values).toEqual({ flag: true, label: 'changed', tier: 'balanced' });
  });

  it('drops unknown keys and rejects wrong-typed values', async () => {
    const persisted = await writeConfigValues(
      // wrong type for flag, unknown key, valid label
      { flag: 'nope', bogus: 'x', label: 'ok' } as Record<string, unknown>,
      TEST_SETTINGS,
    );
    expect(persisted).not.toHaveProperty('bogus');
    expect(persisted.flag).toBe(false); // fell back to default
    expect(persisted.label).toBe('ok');
  });

  it('rejects a select value outside its declared options', async () => {
    const persisted = await writeConfigValues({ tier: 'ultra' }, TEST_SETTINGS);
    expect(persisted.tier).toBe('balanced'); // invalid option → default
  });

  it('reconciles a corrupt file to defaults', async () => {
    await fs.mkdir(join(dataDir, 'config'), { recursive: true });
    await fs.writeFile(join(dataDir, 'config', 'settings.json'), '{not json');
    const values = await readConfigValues(TEST_SETTINGS);
    expect(values).toEqual({ flag: false, label: 'hello', tier: 'balanced' });
  });

  it('emits a change event with the persisted values on write', async () => {
    const events: Array<Record<string, unknown>> = [];
    const listener = (v: Record<string, unknown>) => events.push(v);
    configEvents.on('change', listener);
    try {
      await writeConfigValues({ flag: true }, TEST_SETTINGS);
    } finally {
      configEvents.off('change', listener);
    }
    expect(events).toHaveLength(1);
    expect(events[0].flag).toBe(true);
  });
});
