/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { TRPCError } from '@trpc/server';
import { validateFilePath } from './iac-files.js';

describe('validateFilePath', () => {
  it('returns a path inside the base directory', () => {
    expect(validateFilePath('src/main.ts', '/data/iac')).toBe(
      '/data/iac/src/main.ts',
    );
  });

  it.each(['../secret', '../iac-other/main.ts', '/etc/passwd'])(
    'refuses %s, which is outside the base directory',
    (filePath) => {
      expect(() => validateFilePath(filePath, '/data/iac')).toThrow(TRPCError);
    },
  );
});
