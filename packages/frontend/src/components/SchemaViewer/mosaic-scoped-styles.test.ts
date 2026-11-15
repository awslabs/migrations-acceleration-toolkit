/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import { remapRootSelectors } from './mosaic-scoped-styles';

describe('remapRootSelectors', () => {
  it('remaps a leading :root rule to :scope', () => {
    expect(remapRootSelectors(':root{--font-ui:Inter}')).toBe(
      ':scope{--font-ui:Inter}',
    );
  });

  it('remaps html and body rules to :scope', () => {
    expect(remapRootSelectors('html{font-family:var(--font-ui)}')).toBe(
      ':scope{font-family:var(--font-ui)}',
    );
    expect(remapRootSelectors('body{margin:0}')).toBe(':scope{margin:0}');
  });

  it('remaps root selectors mid-stylesheet (after a closing brace)', () => {
    expect(remapRootSelectors('a{color:red}html{line-height:1.5}')).toBe(
      'a{color:red}:scope{line-height:1.5}',
    );
  });

  it('remaps each part of a comma-separated selector list', () => {
    // Leading whitespace after the comma is collapsed, which is
    // insignificant in a selector list.
    expect(
      remapRootSelectors(':root, :root .sl-inverted {color:var(--c)}'),
    ).toBe(':scope,:scope .sl-inverted {color:var(--c)}');
  });

  it('does not touch element selectors that merely start with html/body text', () => {
    // `.html-thing` and `bodybuilder` must be left alone.
    const css = '.html-thing{color:red} .bodybuilder{color:blue}';
    expect(remapRootSelectors(css)).toBe(css);
  });

  it('does not touch descendant html/body (only document-root positions)', () => {
    // A bare `html`/`body` only appears at the document root; nested component
    // selectors like `.sl-prose td` are untouched.
    const css = '.mat .sl-prose td{padding:8px}';
    expect(remapRootSelectors(css)).toBe(css);
  });

  it('leaves unrelated selectors unchanged', () => {
    const css = 'button{font-family:var(--font-ui)} .sl-flex{display:flex}';
    expect(remapRootSelectors(css)).toBe(css);
  });
});
