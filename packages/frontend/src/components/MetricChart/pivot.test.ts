/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  groupedSeries,
  isStackable,
  joinKeys,
  stackedSeries,
  type MetricSeries,
} from './pivot';

const twoDim: MetricSeries[] = [
  {
    label: 'Resource by execution_id, status',
    data: [
      { keys: ['mig-1', 'completed'], value: 3 },
      { keys: ['mig-1', 'running'], value: 1 },
      { keys: ['mig-2', 'completed'], value: 2 },
    ],
  },
];

describe('isStackable', () => {
  it('is true for one metric with a 2-dim breakdown', () => {
    expect(isStackable(twoDim)).toBe(true);
  });

  it('is false for a single-dimensional metric', () => {
    expect(
      isStackable([{ label: 'x', data: [{ keys: ['a'], value: 1 }] }]),
    ).toBe(false);
  });

  it('is false for multiple metrics', () => {
    expect(
      isStackable([
        { label: 'a', data: [{ keys: ['x', 'y'], value: 1 }] },
        { label: 'b', data: [{ keys: ['x', 'y'], value: 1 }] },
      ]),
    ).toBe(false);
  });
});

describe('stackedSeries', () => {
  it('makes the last key the series and the rest the x category, filling gaps', () => {
    expect(stackedSeries(twoDim)).toEqual([
      {
        title: 'completed',
        data: [
          { x: 'mig-1', y: 3 },
          { x: 'mig-2', y: 2 },
        ],
      },
      {
        title: 'running',
        data: [
          { x: 'mig-1', y: 1 },
          { x: 'mig-2', y: 0 },
        ],
      },
    ]);
  });

  it('joins all leading keys into the x category for 3 dimensions', () => {
    const [series] = stackedSeries([
      { label: 'm', data: [{ keys: ['a', 'b', 'c'], value: 5 }] },
    ]);
    expect(series).toEqual({ title: 'c', data: [{ x: 'a / b', y: 5 }] });
  });
});

describe('groupedSeries', () => {
  it('keeps each metric a series and joins multi-dim keys into the category', () => {
    expect(groupedSeries(twoDim)).toEqual([
      {
        title: 'Resource by execution_id, status',
        data: [
          { x: 'mig-1 / completed', y: 3 },
          { x: 'mig-1 / running', y: 1 },
          { x: 'mig-2 / completed', y: 2 },
        ],
      },
    ]);
  });

  it('unions categories across metrics, filling missing cells with 0', () => {
    expect(
      groupedSeries([
        { label: 'a', data: [{ keys: ['x'], value: 1 }] },
        { label: 'b', data: [{ keys: ['y'], value: 2 }] },
      ]),
    ).toEqual([
      {
        title: 'a',
        data: [
          { x: 'x', y: 1 },
          { x: 'y', y: 0 },
        ],
      },
      {
        title: 'b',
        data: [
          { x: 'x', y: 0 },
          { x: 'y', y: 2 },
        ],
      },
    ]);
  });

  it('falls back to the series label for a keyless datum', () => {
    expect(joinKeys([], 'Total')).toBe('Total');
    expect(
      groupedSeries([{ label: 'Total', data: [{ keys: [], value: 7 }] }]),
    ).toEqual([{ title: 'Total', data: [{ x: 'Total', y: 7 }] }]);
  });
});
