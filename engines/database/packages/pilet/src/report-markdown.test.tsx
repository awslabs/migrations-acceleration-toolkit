/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the report's markdown component overrides.
 *
 * These pin the heading LEVEL MAPPING, which is the part that regresses
 * silently: the report renders inside a Container whose header is a
 * `variant="h2"` (20px) section title, so every markdown heading must resolve to
 * a Cloudscape variant *below* h2 or the report's own headings outgrow the title
 * containing them. Cloudscape is mocked out — only the mapping is under test,
 * the rendered sizes are verified in-browser.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';

vi.mock('@cloudscape-design/components/box', () => ({
  default: ({
    variant,
    children,
  }: {
    variant?: string;
    children?: React.ReactNode;
  }) => React.createElement('div', { 'data-variant': variant }, children),
}));

vi.mock('./report-chart', () => ({
  markdownCodeRenderer: () => null,
}));

import { reportMarkdownComponents } from './report-markdown';

/** The Cloudscape `Box` variant a given markdown heading renders through. */
function variantFor(tag: 'h1' | 'h2' | 'h3' | 'h4'): string | undefined {
  const Component = reportMarkdownComponents[tag] as React.FC<{
    children?: React.ReactNode;
  }>;
  const element = Component({ children: 'x' }) as React.ReactElement<{
    variant?: string;
  }>;
  return element.props.variant;
}

describe('reportMarkdownComponents', () => {
  it('keeps every heading below the h2 section title', () => {
    for (const tag of ['h1', 'h2', 'h3', 'h4'] as const) {
      // h1/h2 are the largest permitted; nothing may resolve to h1 or h2.
      expect(['h3', 'h4', 'h5']).toContain(variantFor(tag));
    }
  });

  it('maps report sections to h3 and subsections to h4', () => {
    expect(variantFor('h2')).toBe('h3');
    expect(variantFor('h3')).toBe('h4');
    expect(variantFor('h4')).toBe('h5');
  });

  it('caps a stray markdown H1 at the section level (h3)', () => {
    // The report's leading H1 is lifted into the section header, so an H1 here
    // is unexpected — it must still not outrank the section title.
    expect(variantFor('h1')).toBe('h3');
  });

  it('keeps the chart-aware code renderer wired up', () => {
    expect(reportMarkdownComponents.code).toBeTypeOf('function');
  });
});
