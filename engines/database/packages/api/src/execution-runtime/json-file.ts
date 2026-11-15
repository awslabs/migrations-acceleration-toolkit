/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { dirname } from 'path';
import { oneAtATimePerKey } from '../utils/concurrency.js';

const inTurn = oneAtATimePerKey();

export async function readJsonFile<T>(path: string): Promise<T | undefined> {
  let content: string;
  try {
    content = await fs.readFile(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    return JSON.parse(content) as T;
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${(error as Error).message}`);
  }
}

/** Through a temporary file, so a reader never sees half of it. */
export async function writeJsonFile(
  path: string,
  value: unknown,
): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.${randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf-8');
  await fs.rename(tmpPath, path);
}

/** In turn with writeJsonFileEntry, so a write already under way cannot bring it back. */
export async function removeJsonFile(path: string): Promise<void> {
  await inTurn(path, () => fs.rm(path, { force: true }));
}

/** Sets one entry of a file that holds an object of entries. */
export async function writeJsonFileEntry<T>(
  path: string,
  key: string,
  value: T,
): Promise<void> {
  await inTurn(path, async () => {
    const entries = (await readJsonFile<Record<string, T>>(path)) ?? {};
    await writeJsonFile(path, { ...entries, [key]: value });
  });
}
