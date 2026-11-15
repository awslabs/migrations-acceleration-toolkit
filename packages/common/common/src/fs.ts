/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { writeFileSync, renameSync, rmSync } from 'fs';
import { randomUUID } from 'crypto';

// Date.now() alone collides when two writers land in the same millisecond: both
// pick the same temp path, and whichever renames second fails with ENOENT.
function tempPathFor(filePath: string): string {
  return `${filePath}.${randomUUID()}.tmp`;
}

/**
 * Atomically write a file by writing to a temporary file first, then renaming.
 *
 * `fs.writeFile` truncates the target file to 0 bytes before writing new content.
 * If a concurrent reader calls `fs.readFile` during that window, it will see an
 * empty or partially-written file.
 * This function avoids that by writing to a uniquely named `.tmp` sibling file
 * first, then using `fs.rename` to replace the target file. Readers always see
 * either the complete old content or the complete new content.
 *
 * @param filePath - The target file path
 * @param data - The content to write
 * @param encoding - The file encoding (default: 'utf-8')
 */
export async function atomicWriteFile(
  filePath: string,
  data: string,
  encoding: BufferEncoding = 'utf-8',
): Promise<void> {
  const tmpPath = tempPathFor(filePath);
  try {
    await fs.writeFile(tmpPath, data, encoding);
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Synchronous version of {@link atomicWriteFile}.
 *
 * Uses `writeFileSync` + `renameSync` for the same atomic write guarantee.
 *
 * @param filePath - The target file path
 * @param data - The content to write
 * @param encoding - The file encoding (default: 'utf-8')
 */
export function atomicWriteFileSync(
  filePath: string,
  data: string,
  encoding: BufferEncoding = 'utf-8',
): void {
  const tmpPath = tempPathFor(filePath);
  try {
    writeFileSync(tmpPath, data, encoding);
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Leaving a stray temp file behind must not mask the original error.
    }
    throw error;
  }
}
