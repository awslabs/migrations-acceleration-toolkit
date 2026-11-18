/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Element, ElementContent, Root } from 'hast';
import Alert from '@cloudscape-design/components/alert';
import Box, { type BoxProps } from '@cloudscape-design/components/box';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import { CodeView } from '@cloudscape-design/code-view';
import { createHighlight } from '@cloudscape-design/code-view/highlight';
import jsonHighlight from '@cloudscape-design/code-view/highlight/json';
import shHighlight from '@cloudscape-design/code-view/highlight/sh';
import typescriptHighlight from '@cloudscape-design/code-view/highlight/typescript';
import { BatchFileHighlightRules } from 'ace-code/src/mode/batchfile_highlight_rules';
import { IniHighlightRules } from 'ace-code/src/mode/ini_highlight_rules';
import { SqlHighlightRules as SqlServerHighlightRules } from 'ace-code/src/mode/sqlserver_highlight_rules';
import { findEditPlaceholders } from '@mat/engine-database-api/dist/schema/guidance-code-fence.js';

// `code-view` ships no SQL, batch or ini highlighter, so those come from the
// Ace rules it is built on. Ace's SQL Server rules colour Oracle's SQL as well as
// its own PL/SQL rules do, and T-SQL better than its generic ones.
const HIGHLIGHTS: Record<string, typeof shHighlight> = {
  bash: shHighlight,
  sh: shHighlight,
  shell: shHighlight,
  sql: createHighlight(new SqlServerHighlightRules()),
  bat: createHighlight(new BatchFileHighlightRules()),
  ini: createHighlight(new IniHighlightRules()),
  json: jsonHighlight,
  ts: typescriptHighlight,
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

/** The placeholders as code, separated as the reader's language lists things. */
function listedAsCode(placeholders: string[], language: string) {
  return new Intl.ListFormat(language, { type: 'conjunction' })
    .formatToParts(placeholders)
    .map((part, index) =>
      part.type === 'element' ? (
        <code key={index}>{part.value}</code>
      ) : (
        part.value
      ),
    );
}

const CodeBlock: React.FC<{
  text: string;
  language?: string;
  meta?: string | null;
}> = ({ text, language, meta }) => {
  const { t, i18n } = useTranslation('engine-database');
  const placeholders = findEditPlaceholders(meta);
  return (
    <div style={{ margin: '8px 0' }}>
      {placeholders && (
        <Box margin={{ bottom: 'xxs' }}>
          <Alert type="warning">
            {placeholders.length > 0 ? (
              <>
                {t('common.guidanceCodeEdit.editThese')}{' '}
                {listedAsCode(placeholders, i18n.language)}
              </>
            ) : (
              t('common.guidanceCodeEdit.edit')
            )}
          </Alert>
        </Box>
      )}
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

const COLLAPSIBLE_HEADING_SIZES = {
  h2: 'heading-l',
  h3: 'heading-s',
} as const satisfies Record<string, BoxProps.FontSize>;

type CollapsibleHeadingTag = keyof typeof COLLAPSIBLE_HEADING_SIZES;
type CollapsibleHeading = Element & { tagName: CollapsibleHeadingTag };

const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

const isCollapsibleHeadingTag = (tag: unknown): tag is CollapsibleHeadingTag =>
  typeof tag === 'string' && Object.hasOwn(COLLAPSIBLE_HEADING_SIZES, tag);

const isCollapsibleHeading = (
  node: ElementContent,
): node is CollapsibleHeading =>
  node.type === 'element' && isCollapsibleHeadingTag(node.tagName);

function endsSection(node: ElementContent, heading: CollapsibleHeading) {
  if (node.type !== 'element') return false;
  if (node.tagName === 'hr') return true;
  const level = HEADING_TAGS.indexOf(node.tagName);
  return level !== -1 && level <= HEADING_TAGS.indexOf(heading.tagName);
}

const plainTextOf = (node: ElementContent): string => {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(plainTextOf).join('');
  return '';
};

const collapsibleSection = (
  heading: CollapsibleHeading,
  body: ElementContent[],
): Element => ({
  type: 'element',
  tagName: 'section',
  properties: { heading: plainTextOf(heading), headingTag: heading.tagName },
  children: body,
});

function groupSections(nodes: ElementContent[]): ElementContent[] {
  const [first, ...rest] = nodes;
  if (first === undefined) return [];
  if (!isCollapsibleHeading(first)) return [first, ...groupSections(rest)];
  const end = rest.findIndex((node) => endsSection(node, first));
  const [body, after] =
    end === -1 ? [rest, []] : [rest.slice(0, end), rest.slice(end)];
  return [
    collapsibleSection(first, groupSections(body)),
    ...groupSections(after),
  ];
}

/**
 * Puts each `##` and `###` heading in a `section` with what follows it, up to
 * the next heading of its level or higher, or a `---` rule. What comes before
 * the first one, such as the page's lead paragraph, and after a rule, such as
 * its closing line, stays outside.
 */
const groupHeadedSections = () => (tree: Root) => {
  tree.children = groupSections(
    tree.children.filter((node) => node.type !== 'doctype'),
  );
};

const COMPONENTS: Components = {
  section: ({ node, children, ...props }) => {
    const headingTag = node?.properties.headingTag;
    // Not one of ours, such as the footnotes' section.
    if (!isCollapsibleHeadingTag(headingTag)) {
      return <section {...props}>{children}</section>;
    }
    const heading = String(node?.properties.heading);
    return (
      // Keyed by its heading, so a refresh that adds a section above this one
      // does not hand it that section's fold.
      <ExpandableSection
        key={heading}
        defaultExpanded
        headingTagOverride={headingTag}
        headerText={
          <Box variant="span" fontSize={COLLAPSIBLE_HEADING_SIZES[headingTag]}>
            {heading}
          </Box>
        }
      >
        {children}
      </ExpandableSection>
    );
  },
  // Code inside a <pre> is a block, even a one-line one with no language. Its
  // frame replaces the <pre>, which would nest one.
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== 'element') return <pre>{children}</pre>;
    const classNames = (code.properties.className ?? []) as string[];
    return (
      <CodeBlock
        text={plainTextOf(code).replace(/\n$/, '')}
        language={classNames
          .find((name) => name.startsWith('language-'))
          ?.slice('language-'.length)}
        meta={code.data?.meta}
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
 * page alone. A code block whose fence says to edit it first warns so above
 * it. Each `##` and `###` section can be folded away once done, up to a `---`.
 */
export const GuidanceMarkdown: React.FC<{ markdown: string }> = ({
  markdown,
}) => (
  <Markdown
    remarkPlugins={[remarkGfm]}
    rehypePlugins={[groupHeadedSections]}
    components={COMPONENTS}
  >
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
