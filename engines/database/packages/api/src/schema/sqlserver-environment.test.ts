/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Tests that the SQL Server (and Oracle) inventory CSV exposes the deployment
 * Environment column and that its prod/non-prod values validate through the
 * record schema, so the field can be set from a CSV upload.
 */
import { describe, expect, it } from 'vitest';

import {
  SQLSERVER_CSV_FIELD_DEFS,
  SqlServerInventoryRecordSchema,
} from './sqlserver-inventory';
import { CSV_FIELD_DEFS, InventoryRecordSchema } from './inventory';

describe('Environment CSV column', () => {
  it('maps the SQL Server "Environment" header to the environment field', () => {
    expect(SQLSERVER_CSV_FIELD_DEFS['Environment']).toEqual({
      fieldName: 'environment',
      type: 'string',
      optional: true,
    });
  });

  it('maps the Oracle "Environment" header to the environment field', () => {
    expect(CSV_FIELD_DEFS['Environment']).toEqual({
      fieldName: 'environment',
      type: 'string',
      optional: true,
    });
  });

  it('accepts prod/non-prod on the SQL Server environment field', () => {
    const field = SqlServerInventoryRecordSchema.shape.environment;
    expect(field.parse('non-prod')).toBe('non-prod');
    expect(field.parse('prod')).toBe('prod');
  });

  it('rejects an invalid SQL Server environment value', () => {
    const field = SqlServerInventoryRecordSchema.shape.environment;
    expect(() => field.parse('staging')).toThrow();
  });

  it('leaves the environment field optional on both engines', () => {
    expect(
      SqlServerInventoryRecordSchema.shape.environment.parse(undefined),
    ).toBeUndefined();
    expect(
      InventoryRecordSchema.shape.environment.parse(undefined),
    ).toBeUndefined();
  });
});
