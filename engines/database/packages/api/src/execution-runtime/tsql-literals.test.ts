/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  databaseIdentifier,
  databaseNameLiteral,
  safeSqlString,
} from './tsql-literals.js';

describe('names and literals', () => {
  it.each([
    "O'Brien",
    'Oʼ; DROP DATABASE x',
    'db$(x)',
    '[db]',
    '',
    '.',
    '..',
    'Sales.',
  ])('refuses the database name %j', (databaseName) => {
    expect(() => databaseIdentifier(databaseName)).toThrow(`"${databaseName}"`);
    expect(() => databaseNameLiteral(databaseName)).toThrow(
      `"${databaseName}"`,
    );
  });

  // sqlcmd expands $(name) even inside a literal, and a line reading GO ends the batch.
  it('doubles the quotes in a literal, and refuses what sqlcmd would read as a variable or a new line', () => {
    expect(safeSqlString("O'Brien")).toBe("N'O''Brien'");
    expect(() => safeSqlString('a$(b)')).toThrow();
    expect(() => safeSqlString('a\nGO')).toThrow();
  });
});
