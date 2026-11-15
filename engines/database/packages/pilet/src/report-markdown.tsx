/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * `react-markdown` component overrides for the recommendation report.
 *
 * The report renders *inside* a Cloudscape Container whose header carries the
 * report's title as a `variant="h2"` Header (20px). Left alone, react-markdown
 * emits bare `<h2>`/`<h3>` elements that pick up the browser's default heading
 * sizes — 21px and 16.38px — so the report's own top-level headings came out
 * LARGER than the section title containing them and the title read as undersized.
 *
 * Mapping each markdown level onto a Cloudscape `Box` heading variant fixes two
 * things at once: the sizes descend from the section title
 * (20 → 18 → 16 → 14px) so the hierarchy reads correctly, and the headings use
 * the app's design tokens instead of browser defaults, so they match every other
 * heading in MAT.
 *
 * `Box variant="h3"` also renders a real `<h3>` element, so the document outline
 * stays meaningful for assistive technology.
 *
 * Level mapping: `##` (the report's sections) → h3, `###` (its subsections) → h4,
 * `####` → h5. A leading `#` is lifted out into the section header before render
 * (see `splitReportTitle`), so `h1` is not expected — it is mapped alongside `##`
 * defensively, so a stray H1 can never outrank the section title.
 */
import React from 'react';
import Box from '@cloudscape-design/components/box';

import { markdownCodeRenderer } from './report-chart';

type HeadingProps = { children?: React.ReactNode };

const heading =
  (variant: 'h3' | 'h4' | 'h5') =>
  ({ children }: HeadingProps) => <Box variant={variant}>{children}</Box>;

/**
 * The full `components` map for the report's `<Markdown>`: headings scaled to
 * sit under the section title, plus the chart-aware code renderer that turns
 * ```chart fences into Cloudscape charts.
 */
export const reportMarkdownComponents = {
  h1: heading('h3'),
  h2: heading('h3'),
  h3: heading('h4'),
  h4: heading('h5'),
  code: markdownCodeRenderer as never,
};
