/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { escapeMarkdownSparingly, listItem } from '../utils/markdown.js';

/**
 * Indented rather than fenced: the platform's task page shows a step's error
 * as plain text too, where a fence would show as stray backticks.
 */
const CODE_INDENT = '    ';
/** The block a message ends with: a server's failure can have others before it. */
const CLOSING_CODE_BLOCK_RE = new RegExp(
  `\\n\\n((?:${CODE_INDENT}.*(?:\\n\\n?|$))+)$`,
);

/** What a failure says, then the commands that fix it, in a code block of their own. */
export function withCommands(
  text: string,
  commands: readonly string[],
): string {
  if (commands.length === 0) return text;
  return `${text}\n\n${codeBlock(commands)}`;
}

/** What went wrong, or what to look out for. */
export interface IDatabaseMessage {
  /** The database it is about, which the message does not name. */
  readonly databaseName?: string;
  readonly message: string;
}

/**
 * One message for each different one: the databases it is the same for are
 * named before it, and their commands are one block under it, each database's
 * commands whole.
 */
export function groupByDatabase(
  messages: readonly IDatabaseMessage[],
): string[] {
  const groups = new Map<string, { names: string[]; blocks: Set<string> }>();
  for (const { databaseName, message } of messages) {
    const { text, block } = splitClosingBlock(message);
    const group = groups.get(text) ?? { names: [], blocks: new Set() };
    if (databaseName) group.names.push(databaseName);
    if (block) group.blocks.add(block);
    groups.set(text, group);
  }
  return [...groups].map(([text, { names, blocks }]) =>
    withCommands(
      names.length > 0 ? `${names.join(', ')}: ${text}` : text,
      [...blocks].flatMap((block) => block.split('\n')),
    ),
  );
}

/** A server's failures, grouped by database, and its warnings under them. */
export function serverFailureMarkdown(
  failures: readonly IDatabaseMessage[],
  warnings: readonly string[] = [],
): string {
  const all = [
    ...groupByDatabase(failures).map(escapeText),
    ...warnings.map((warning) => `Warning: ${escapeText(warning)}`),
  ];
  return all.length === 1 ? all[0] : all.map(listItem).join('\n');
}

function splitClosingBlock(message: string): {
  text: string;
  block?: string;
} {
  const block = CLOSING_CODE_BLOCK_RE.exec(message);
  if (!block) return { text: message };
  return {
    text: message.slice(0, block.index),
    block: block[1]
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(CODE_INDENT.length))
      .join('\n'),
  };
}

/** Its code blocks are left as they are. */
function escapeText(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line.startsWith(CODE_INDENT) ? line : escapeMarkdownSparingly(line),
    )
    .join('\n');
}

function codeBlock(commands: readonly string[]): string {
  return commands.map((command) => `${CODE_INDENT}${command}`).join('\n');
}
