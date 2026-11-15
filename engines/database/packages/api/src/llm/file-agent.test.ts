/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import {
  PathNotAllowedError,
  resolveAllowedPath,
  scopedFileTools,
} from './file-agent.js';

let project: string;
let outside: string;

beforeEach(async () => {
  const base = join(tmpdir(), `file-agent-${randomUUID()}`);
  project = join(base, 'iac-refined');
  outside = join(base, 'elsewhere');
  await fs.mkdir(join(project, 'lib'), { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(join(project, 'lib', 'stack.ts'), 'export const a = 1;');
  await fs.writeFile(join(outside, 'secret.txt'), 'nope');
});

afterEach(async () => {
  await fs.rm(join(project, '..'), { recursive: true, force: true });
});

describe('resolveAllowedPath', () => {
  it('accepts a path inside the project', async () => {
    const resolved = await resolveAllowedPath(
      join(project, 'lib', 'stack.ts'),
      [project],
    );
    expect(resolved).toBe(join(project, 'lib', 'stack.ts'));
  });

  it('accepts a file that does not exist yet', async () => {
    const resolved = await resolveAllowedPath(join(project, 'new', 'file.ts'), [
      project,
    ]);
    expect(resolved).toBe(join(project, 'new', 'file.ts'));
  });

  it('takes a relative path relative to the project root', async () => {
    const resolved = await resolveAllowedPath('lib/stack.ts', [project]);
    expect(resolved).toBe(join(project, 'lib', 'stack.ts'));
  });

  it('rejects a path outside the project', async () => {
    await expect(
      resolveAllowedPath(join(outside, 'secret.txt'), [project]),
    ).rejects.toBeInstanceOf(PathNotAllowedError);
  });

  it('rejects a ".." escape', async () => {
    await expect(
      resolveAllowedPath(join(project, '..', 'elsewhere', 'secret.txt'), [
        project,
      ]),
    ).rejects.toBeInstanceOf(PathNotAllowedError);
  });

  it('rejects a sibling directory sharing the project prefix', async () => {
    await fs.mkdir(`${project}-other`, { recursive: true });
    await expect(
      resolveAllowedPath(`${project}-other/x.ts`, [project]),
    ).rejects.toBeInstanceOf(PathNotAllowedError);
  });

  it('rejects a symlink that points outside the project', async () => {
    await fs.symlink(outside, join(project, 'link'));
    await expect(
      resolveAllowedPath(join(project, 'link', 'secret.txt'), [project]),
    ).rejects.toBeInstanceOf(PathNotAllowedError);
  });
});

describe('scopedFileTools', () => {
  it('lists, reads and writes inside the project', async () => {
    const { listDirectory, readFile, writeFile } = await scopedFileTools([
      project,
    ]);

    const listed = await listDirectory.invoke({ path: project });
    expect(listed).toEqual(['lib/']);

    const content = await readFile.invoke({
      path: join(project, 'lib', 'stack.ts'),
    });
    expect(content).toBe('export const a = 1;');

    await writeFile.invoke({
      path: join(project, 'lib', 'new', 'extra.ts'),
      content: 'export const b = 2;',
    });
    const written = await fs.readFile(
      join(project, 'lib', 'new', 'extra.ts'),
      'utf-8',
    );
    expect(written).toBe('export const b = 2;');
  });

  it('refuses to write outside the project', async () => {
    const { writeFile } = await scopedFileTools([project]);
    await expect(
      writeFile.invoke({ path: join(outside, 'x.ts'), content: '' }),
    ).rejects.toBeInstanceOf(PathNotAllowedError);
    await expect(fs.stat(join(outside, 'x.ts'))).rejects.toThrow();
  });
});
