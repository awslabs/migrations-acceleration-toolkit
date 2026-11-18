/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IInstanceData } from 'bpmn-server';
import { FilesystemDataStore } from './filesystem-datastore.js';

describe('FilesystemDataStore execution logs', () => {
  let dir: string;
  let store: FilesystemDataStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'datastore-'));
    store = new FilesystemDataStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const instance = (id: string, logs: string[]) =>
    ({
      id,
      name: 'mat-database:oracle-db-migration:1.0.0',
      status: 'running',
      data: { $name: 'wave 1' },
      items: [],
      tokens: [],
      loops: [],
      logs,
    }) as unknown as IInstanceData;

  const readStored = async (id: string) =>
    JSON.parse(
      await fs.readFile(join(dir, 'instances', `${id}.json`), 'utf-8'),
    );

  it('saves an instance without its execution logs', async () => {
    await store.saveInstance(instance('a', ['..Saving instance a {...}']));

    const stored = await readStored('a');
    expect(stored.logs).toEqual([]);
    expect(stored.data).toEqual({ $name: 'wave 1' });
  });

  it('loads an instance with an empty logs array the engine can append to', async () => {
    await store.saveInstance(instance('a', ['one']));

    const loaded = await store.loadInstance('a');
    expect((loaded.instance as unknown as { logs: string[] }).logs).toEqual([]);
  });
});
