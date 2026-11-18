/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Which inline code the guidance sets apart as a command or a file name, that
 * code blocks and commands get a copy button, which code blocks say to edit
 * them before running, and which headings fold their sections. Cloudscape is
 * mocked out — only the choice of element is under test; the look is checked
 * in-browser.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@cloudscape-design/components/copy-to-clipboard', () => ({
  default: ({ variant, textToCopy }: { variant: string; textToCopy: string }) =>
    React.createElement('copy-button', { 'data-variant': variant }, textToCopy),
}));
vi.mock('@cloudscape-design/code-view', () => ({
  CodeView: ({
    content,
    actions,
    highlight,
  }: {
    content: string;
    actions: React.ReactNode;
    highlight?: unknown;
  }) =>
    React.createElement(
      'code-view',
      { 'data-highlighted': highlight ? 'yes' : 'no' },
      content,
      actions,
    ),
}));
vi.mock('@cloudscape-design/code-view/highlight/sh', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/code-view/highlight/json', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/code-view/highlight/typescript', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/code-view/highlight', () => ({
  createHighlight: () => () => null,
}));
vi.mock('@cloudscape-design/components/alert', () => ({
  default: ({ type, children }: { type: string; children: React.ReactNode }) =>
    React.createElement('alert', { 'data-type': type }, children),
}));
vi.mock('@cloudscape-design/components/expandable-section', () => ({
  default: ({
    headerText,
    headingTagOverride,
    defaultExpanded,
    children,
  }: {
    headerText: React.ReactNode;
    headingTagOverride: string;
    defaultExpanded: boolean;
    children: React.ReactNode;
  }) =>
    React.createElement(
      'expandable-section',
      {
        'data-heading-tag': headingTagOverride,
        'data-expanded': String(defaultExpanded),
      },
      React.createElement('header', null, headerText),
      children,
    ),
}));
vi.mock('@cloudscape-design/components/box', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

import { codeFence } from '@mat/engine-database-api/dist/schema/guidance-code-fence.js';
import {
  FailureMarkdown,
  GuidanceMarkdown,
  isInlineCommand,
  isInlineFileName,
} from './guidance-markdown';

describe('isInlineCommand', () => {
  it.each([
    'ALTER SESSION SET CONTAINER = <pdb>;',
    'DROP USER <schema> CASCADE',
    'aws secretsmanager put-secret-value',
    'aws iam simulate-principal-policy',
  ])('takes %s as a command', (text) => {
    expect(isInlineCommand(text)).toBe(true);
  });

  it.each([
    'CREATE TABLE',
    'UNLIMITED TABLESPACE',
    'Grant succeeded',
    'ORA-31626: job does not exist',
    'DATA_PUMP_DIR',
    '{host, port, connectType, connectValue, username, password}',
  ])('leaves %s alone', (text) => {
    expect(isInlineCommand(text)).toBe(false);
  });
});

describe('isInlineFileName', () => {
  it.each([
    '<db-identifier>-<migration-id>.dmp',
    '.sha256',
    's3://<project>-datapump-<account>/',
    '<bucket>/*',
    '<project>-source-db-credentials',
  ])('takes %s as a file name or location', (text) => {
    expect(isInlineFileName(text)).toBe(true);
  });

  it.each(['s3:PutObject', 'DBMS_DATAPUMP.OPEN', 'DATA_PUMP_DIR', 'ORA-31626'])(
    'leaves %s alone',
    (text) => {
      expect(isInlineFileName(text)).toBe(false);
    },
  );
});

describe('GuidanceMarkdown', () => {
  const html = (markdown: string) =>
    renderToStaticMarkup(<GuidanceMarkdown markdown={markdown} />);

  it('frames a code block with a copy button, highlighted when its language has a highlighter', () => {
    const sql = html('```sql\nSELECT 1 FROM dual;\n```');
    expect(sql).toContain(
      '<code-view data-highlighted="yes">SELECT 1 FROM dual;',
    );
    expect(sql).toContain(
      '<copy-button data-variant="icon">SELECT 1 FROM dual;',
    );
    expect(sql).not.toContain('<pre>');

    expect(html('```xml\n<a/>\n```')).toContain('data-highlighted="no"');
  });

  it('frames a code block of one command with no language', () => {
    const out = html('Drop it:\n\n    DROP DATABASE [Ops]');

    expect(out).toContain(
      '<code-view data-highlighted="no">DROP DATABASE [Ops]',
    );
    expect(out).not.toContain('data-variant="inline"');
  });

  it('sets a command apart with an inline copy button, and a file name in bold', () => {
    const out = html(
      'Run `ALTER SESSION SET CONTAINER = <pdb>;`, upload `<db-identifier>-<migration-id>.dmp`, check `DATA_PUMP_DIR`.',
    );
    expect(out).toContain(
      '<copy-button data-variant="inline">ALTER SESSION SET CONTAINER = &lt;pdb&gt;;</copy-button>',
    );
    expect(out).toContain(
      '<code style="font-weight:700">&lt;db-identifier&gt;-&lt;migration-id&gt;.dmp</code>',
    );
    expect(out).toContain('<code>DATA_PUMP_DIR</code>');
  });

  it('warns above a code block whose fence says to edit it, naming the values it lists, and above no other', () => {
    const out = html(
      [
        codeFence(
          'json',
          '{ "host": "<source host>", "password": "<password>" }',
          ['<source host>', '<password>'],
        ),
        '',
        '```sql edit',
        'GRANT SELECT ON SCHEMA1.T TO migration_user;',
        '```',
        '',
        '```sql',
        'SELECT 2;',
        '```',
      ].join('\n'),
    );

    expect(
      [...out.matchAll(/<alert data-type="(\w+)">(.*?)<\/alert>/g)].map(
        ([, type, body]) => [type, body],
      ),
    ).toEqual([
      [
        'warning',
        'common.guidanceCodeEdit.editThese <code>&lt;source host&gt;</code> and <code>&lt;password&gt;</code>',
      ],
      ['warning', 'common.guidanceCodeEdit.edit'],
    ]);
  });

  it('folds each ## and ### section, the ### inside its ##, up to a rule, leaving the title, the lead, #### and the closing line as they are', () => {
    const out = html(
      [
        '# Data Migration',
        '',
        'Lead.',
        '',
        '## Set up each server',
        '',
        '### SQL01 · backs up to S3',
        '',
        '#### On Linux',
        '',
        "## The VPN's certificate",
        '',
        'Delete it.',
        '',
        '---',
        '',
        'Click **Proceed**.',
      ].join('\n'),
    );

    expect(out).toBe(
      [
        '<h1>Data Migration</h1>',
        '<p>Lead.</p>',
        '<expandable-section data-heading-tag="h2" data-expanded="true"><header>Set up each server</header>',
        '<expandable-section data-heading-tag="h3" data-expanded="true"><header>SQL01 · backs up to S3</header>',
        '<h4>On Linux</h4>',
        '</expandable-section></expandable-section><expandable-section data-heading-tag="h2" data-expanded="true"><header>The VPN&#x27;s certificate</header>',
        '<p>Delete it.</p>',
        '</expandable-section><hr/>',
        '<p>Click <strong>Proceed</strong>.</p>',
      ].join('\n'),
    );
  });

  it("leaves a section that isn't a heading's unfolded, such as the footnotes", () => {
    const out = html('See this.[^1]\n\n[^1]: A note.');

    expect(out).toContain('<section data-footnotes="true" class="footnotes">');
    expect(out).not.toContain('<expandable-section');
  });
});

describe('FailureMarkdown', () => {
  it('leaves links and images as text', () => {
    const out = renderToStaticMarkup(
      <FailureMarkdown markdown="Device [fix here](https://example.com) ![](https://example.com/x.png) https://example.com" />,
    );

    expect(out).not.toMatch(/<a |<img /);
    expect(out).toContain('Device fix here');
  });
});
