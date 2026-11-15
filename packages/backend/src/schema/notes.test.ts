/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { noteConsolePath } from './notes.js';

describe('noteConsolePath', () => {
  it('points at the migration page with the note id', () => {
    expect(
      noteConsolePath({
        id: '7e24d19a-886c-4433-aada-a3e7b6d651ad',
        migrationId: 'c10a09d8-51d8-417e-9183-198ce1b9fd6a',
      }),
    ).toBe(
      '/migrations/c10a09d8-51d8-417e-9183-198ce1b9fd6a?noteId=7e24d19a-886c-4433-aada-a3e7b6d651ad',
    );
  });

  it('encodes ids so they cannot break out of the search param', () => {
    expect(noteConsolePath({ id: 'a&b=c d', migrationId: 'mig-1' })).toBe(
      '/migrations/mig-1?noteId=a%26b%3Dc%20d',
    );
  });
});
