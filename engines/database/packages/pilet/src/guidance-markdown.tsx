/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import { CodeView } from '@cloudscape-design/code-view';
import shHighlight from '@cloudscape-design/code-view/highlight/sh';

// `code-view` has no SQL highlighter, so SQL blocks stay uncoloured.
const HIGHLIGHTS: Record<string, typeof shHighlight> = {
  bash: shHighlight,
  sh: shHighlight,
  shell: shHighlight,
};

const SQL_STATEMENT =
  /^(ALTER|SELECT|GRANT|REVOKE|CREATE|DROP|INSERT|UPDATE|DELETE|EXEC|EXECUTE|BEGIN|SHOW|SET)\b/;
const SHELL_COMMAND = /^(aws|sqlplus|expdp|impdp|rman|df|du|ls|sudo|psql|nc)\s/;

/**
 * Inline code that reads as a command to run: an upper-case SQL statement of
 * three words or more, or ending in `;` (so `CREATE TABLE`, the privilege, is
 * not one), or a known shell command followed by its arguments.
 */
export function isInlineCommand(text: string): boolean {
  const trimmed = text.trim();
  if (SHELL_COMMAND.test(trimmed)) return true;
  if (!SQL_STATEMENT.test(trimmed)) return false;
  return trimmed.endsWith(';') || trimmed.split(/\s+/).length >= 3;
}

/**
 * Inline code that names a file or where one goes: an S3 location, a path, a
 * lower-case extension (`.dmp`, `.sha256` — so `DBMS_DATAPUMP.OPEN` is not
 * one), or a name built from `<placeholders>`. `s3:PutObject`, an IAM action,
 * has none of these.
 */
export function isInlineFileName(text: string): boolean {
  return (
    text.startsWith('s3://') ||
    text.includes('/') ||
    /\.[a-z0-9]{2,8}$/.test(text) ||
    /<[\w-]+>/.test(text)
  );
}

const InlineCommand: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation('engine-database');
  return (
    <span
      style={{
        display: 'inline-block',
        background: '#f0f6ff',
        border: '1px solid #9ec4f5',
        borderRadius: '4px',
        padding: '0 4px',
        fontFamily: 'Monaco, Menlo, Consolas, monospace',
        fontWeight: 600,
        color: '#033160',
      }}
    >
      <CopyToClipboard
        variant="inline"
        textToCopy={text}
        copyButtonAriaLabel={t('common.guidanceCopy.copyCommand')}
        copySuccessText={t('common.guidanceCopy.copied')}
        copyErrorText={t('common.guidanceCopy.copyFailed')}
      />
    </span>
  );
};

const CodeBlock: React.FC<{ text: string; language?: string }> = ({
  text,
  language,
}) => {
  const { t } = useTranslation('engine-database');
  return (
    <div style={{ margin: '8px 0' }}>
      <CodeView
        content={text}
        highlight={language ? HIGHLIGHTS[language] : undefined}
        actions={
          <CopyToClipboard
            variant="icon"
            textToCopy={text}
            copyButtonAriaLabel={t('common.guidanceCopy.copyCode')}
            copySuccessText={t('common.guidanceCopy.copied')}
            copyErrorText={t('common.guidanceCopy.copyFailed')}
          />
        }
      />
    </div>
  );
};

type CodeElement = React.ReactElement<{
  className?: string;
  children?: React.ReactNode;
}>;

const COMPONENTS: Components = {
  // Code inside a <pre> is a block, even a one-line one with no language. Its
  // frame replaces the <pre>, which would nest one.
  pre: ({ children }) => {
    const { className, children: text } = (children as CodeElement).props;
    return (
      <CodeBlock
        text={String(text).replace(/\n$/, '')}
        language={/language-(\w+)/.exec(className ?? '')?.[1]}
      />
    );
  },
  code: ({ children }) => {
    const text = String(children);
    if (isInlineCommand(text)) return <InlineCommand text={text} />;
    if (isInlineFileName(text)) {
      return <code style={{ fontWeight: 700 }}>{children}</code>;
    }
    return <code>{children}</code>;
  },
};

/**
 * A task's guidance markdown, with each code block in a frame with a copy
 * button, a command in the text set apart with its own copy button, and a file
 * name or location in bold — so the operator can carry out the step from this
 * page alone.
 */
export const GuidanceMarkdown: React.FC<{ markdown: string }> = ({
  markdown,
}) => (
  <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
    {markdown}
  </Markdown>
);

/**
 * A failure, with its links and images left as text: an error can quote what
 * MAT read from the source, S3 or AWS.
 */
export const FailureMarkdown: React.FC<{ markdown: string }> = ({
  markdown,
}) => (
  <Markdown
    remarkPlugins={[remarkGfm]}
    components={COMPONENTS}
    disallowedElements={['a', 'img']}
    unwrapDisallowed
  >
    {markdown}
  </Markdown>
);
