/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { createWriteStream } from 'fs';
import { join, extname, resolve, normalize } from 'path';
import archiver from 'archiver';
import { TRPCError } from '@trpc/server';

// ─── File Listing ────────────────────────────────────────────────────────────

export async function listFilesRecursive(
  dir: string,
): Promise<Array<{ path: string; size: number; isDirectory: boolean }>> {
  const entries: Array<{ path: string; size: number; isDirectory: boolean }> =
    [];

  async function walk(currentDir: string, prefix: string) {
    let items;
    try {
      items = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.endsWith('.zip')) continue;
      const relativePath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        entries.push({ path: relativePath, size: 0, isDirectory: true });
        await walk(join(currentDir, item.name), relativePath);
      } else {
        const stat = await fs.stat(join(currentDir, item.name));
        entries.push({
          path: relativePath,
          size: stat.size,
          isDirectory: false,
        });
      }
    }
  }

  await walk(dir, '');
  return entries;
}

// ─── File Count ──────────────────────────────────────────────────────────────

export async function countFiles(dir: string): Promise<number> {
  const files = await listFilesRecursive(dir);
  return files.filter((f) => !f.isDirectory).length;
}

// ─── Language Detection ──────────────────────────────────────────────────────

export function getLanguageFromExtension(ext: string): string {
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.json': 'json',
    '.md': 'markdown',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.tf': 'terraform',
    '.tfvars': 'json',
  };
  return map[ext] || 'plaintext';
}

// ─── Path Validation ─────────────────────────────────────────────────────────

export function validateFilePath(filePath: string, baseDir: string): string {
  const resolved = resolve(baseDir, filePath);
  const normalizedBase = normalize(baseDir);
  if (!resolved.startsWith(normalizedBase)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Invalid file path: path traversal detected',
    });
  }
  return resolved;
}

// ─── Zip Archive ─────────────────────────────────────────────────────────────

export async function createZipArchive(
  sourceDir: string,
  outputPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.glob('**/*', { cwd: sourceDir, ignore: ['*.zip'] });
    archive.finalize();
  });
}

// ─── Directory Copy ──────────────────────────────────────────────────────────

export async function copyDirectory(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(src, entry.name);
    const destPath = join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

// ─── File Content with Language ──────────────────────────────────────────────

export async function readFileWithLanguage(
  filePath: string,
): Promise<{ content: string; language: string }> {
  const content = await fs.readFile(filePath, 'utf-8');
  const language = getLanguageFromExtension(extname(filePath));
  return { content, language };
}
