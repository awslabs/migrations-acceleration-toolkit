/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { parseInternalHref } from './parse-internal-href';

describe('parseInternalHref', () => {
  it('splits a note consolePath into pathname and search', () => {
    expect(parseInternalHref('/migrations/mig-1?noteId=note-1')).toEqual({
      to: '/migrations/mig-1',
      search: { noteId: 'note-1' },
    });
  });

  it('omits search when the href has no query string', () => {
    expect(parseInternalHref('/migrations/mig-1')).toEqual({
      to: '/migrations/mig-1',
    });
  });

  it('keeps every param when the href has several', () => {
    expect(parseInternalHref('/tasks?migrationName=a&status=started')).toEqual({
      to: '/tasks',
      search: { migrationName: 'a', status: 'started' },
    });
  });

  it('keeps a later "?" inside the query rather than truncating there', () => {
    expect(parseInternalHref('/migrations/mig-1?a=1?b=2')).toEqual({
      to: '/migrations/mig-1',
      search: { a: '1?b=2' },
    });
  });

  it('decodes percent-encoded values', () => {
    expect(parseInternalHref('/migrations/mig-1?noteId=a%26b%3Dc%20d')).toEqual(
      {
        to: '/migrations/mig-1',
        search: { noteId: 'a&b=c d' },
      },
    );
  });

  it('keeps a usable pathname for a query-only href', () => {
    expect(parseInternalHref('?noteId=note-1')).toEqual({
      to: '/',
      search: { noteId: 'note-1' },
    });
  });

  it('drops a fragment instead of gluing it onto the last param', () => {
    expect(parseInternalHref('/migrations/mig-1?noteId=note-1#top')).toEqual({
      to: '/migrations/mig-1',
      search: { noteId: 'note-1' },
    });
  });

  it('resolves a relative path against the root', () => {
    expect(parseInternalHref('migrations/mig-1')).toEqual({
      to: '/migrations/mig-1',
    });
  });

  it('returns "/" for an empty href rather than an empty pathname', () => {
    expect(parseInternalHref('')).toEqual({ to: '/' });
  });
});
