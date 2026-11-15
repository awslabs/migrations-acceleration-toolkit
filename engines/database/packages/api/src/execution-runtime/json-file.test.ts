/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import {
  readJsonFile,
  writeJsonFile,
  writeJsonFileEntry,
} from './json-file.js';
import { useTaskTestEnv } from '../procedures/task-state-store.test-support.js';

const env = useTaskTestEnv();

describe('writeJsonFile', () => {
  it('leaves no temporary file behind', async () => {
    const dir = join(env.dataDir, 'store');

    await writeJsonFile(join(dir, 'value.json'), { value: '1' });

    expect(await fs.readdir(dir)).toEqual(['value.json']);
  });
});

describe('writeJsonFileEntry', () => {
  it('keeps every entry of writes to one file that overlap', async () => {
    const path = join(env.dataDir, 'entries.json');

    await Promise.all(
      ['a', 'b', 'c'].map((key) => writeJsonFileEntry(path, key, key)),
    );

    expect(await readJsonFile(path)).toEqual({ a: 'a', b: 'b', c: 'c' });
  });
});
