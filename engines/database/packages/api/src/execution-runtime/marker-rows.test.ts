/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { markerRows } from './marker-rows.js';

describe('markerRows', () => {
  it('reads the last column to the end of the line, bars and all', () => {
    expect(
      markerRows('MAT_ROW:1|done|a | b\nMAT_ROW:2|x|y\n', 'MAT_ROW:', [
        'id',
        'status',
        'info',
      ]),
    ).toEqual([
      { id: '1', status: 'done', info: 'a | b' },
      { id: '2', status: 'x', info: 'y' },
    ]);
  });
});
