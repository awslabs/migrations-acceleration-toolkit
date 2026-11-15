/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Which inline code the guidance sets apart as a command or a file name, and
 * that code blocks and commands get a copy button. Cloudscape is mocked out —
 * only the choice of element is under test; the look is checked in-browser.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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

  it('frames a code block with a copy button, highlighting shell only', () => {
    const sql = html('```sql\nSELECT 1 FROM dual;\n```');
    expect(sql).toContain(
      '<code-view data-highlighted="no">SELECT 1 FROM dual;',
    );
    expect(sql).toContain(
      '<copy-button data-variant="icon">SELECT 1 FROM dual;',
    );
    expect(sql).not.toContain('<pre>');

    expect(html('```bash\naws s3 ls\n```')).toContain('data-highlighted="yes"');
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
