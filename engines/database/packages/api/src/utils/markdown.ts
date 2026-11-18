/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');
}

/**
 * A backslash before punctuation, `*`, `` ` ``, and an `_` that is not inside a
 * word, which is all markdown would take from plain text that is also shown
 * unrendered.
 */
const MARKDOWN_IN_PLAIN_TEXT_RE =
  /\\(?=[!-/:-@[-`{-~])|[*`]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;

export function escapeMarkdownSparingly(text: string): string {
  return text.replace(MARKDOWN_IN_PLAIN_TEXT_RE, '\\$&');
}

/** Text from outside MAT on one line, so it cannot start a block of its own, such as a command. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** A markdown list item of one or more paragraphs or blocks. */
export function listItem(text: string): string {
  const [first, ...rest] = text.split('\n');
  return [`- ${first}`, ...rest.map((line) => (line ? `  ${line}` : ''))].join(
    '\n',
  );
}

/** A rule that ends the guidance page's foldable sections, so what follows stays in view. */
export const END_OF_SECTIONS = '\n\n---\n\n';
