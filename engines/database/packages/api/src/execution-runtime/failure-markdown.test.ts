/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { serverFailureMarkdown, withCommands } from './failure-markdown.js';

describe('serverFailureMarkdown', () => {
  it('gives the databases a problem is the same for one item, with all their commands under it', () => {
    const markdown = serverFailureMarkdown(
      [
        {
          databaseName: 'Ops',
          message: withCommands('Not in S3.', ['upload Ops']),
        },
        {
          databaseName: 'Reporting',
          message: withCommands('Not in S3.', ['upload Reporting']),
        },
        { databaseName: 'Hr', message: 'Not restoring.' },
      ],
      ['Slow.'],
    );

    const items = markdown.split('\n').filter((line) => line.startsWith('- '));
    expect(items).toHaveLength(3);
    expect(items[0]).toContain('Ops, Reporting:');
    expect(markdown).toMatch(/\n {6}upload Ops\n {6}upload Reporting\n/);
    expect(items[1]).toContain('Hr:');
  });

  it('keeps the commands of each database whole when they share lines', () => {
    const connected = (databaseName: string) => ({
      databaseName,
      message: withCommands('Still connected.', [
        'begin',
        `end ${databaseName}`,
      ]),
    });

    const markdown = serverFailureMarkdown([
      connected('Ops'),
      connected('Hr'),
      { ...connected('Ops'), databaseName: 'Sales' },
    ]);

    expect(
      markdown
        .split('\n')
        .filter((line) => line.startsWith('    '))
        .map((line) => line.trim()),
    ).toEqual(['begin', 'end Ops', 'begin', 'end Hr']);
  });

  it('escapes a backslash markdown would take from the text, and none in the commands', () => {
    const markdown = serverFailureMarkdown([
      {
        databaseName: 'Ops',
        message: withCommands('\\\\nas01\\sqlbackups is full.', [
          'dir \\\\nas01\\sqlbackups',
        ]),
      },
    ]);

    expect(markdown).toContain(' \\\\\\nas01\\sqlbackups ');
    expect(markdown).toContain('dir \\\\nas01\\sqlbackups');
  });

  it("leaves a server failure's problems after a code block out of it", () => {
    const failure = [
      withCommands('Agent stopped.', ['start agent']),
      'Version too old.',
    ].join('\n\n');

    expect(serverFailureMarkdown([{ message: failure }])).toBe(failure);
  });
});
