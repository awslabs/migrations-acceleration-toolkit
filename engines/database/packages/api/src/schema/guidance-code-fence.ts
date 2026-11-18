/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A guidance code block. Its fence names the placeholders its reader fills in
 * before running it, if any: ```` ```bash edit="<IaC folder>, <password>" ````.
 */
export function codeFence(
  language: string,
  code: string,
  placeholders: readonly string[] = [],
): string {
  const mark = placeholders.length > 0 ? ` ${editMark(placeholders)}` : '';
  return `\`\`\`${language}${mark}\n${code}\n\`\`\``;
}

/** CommonMark decodes `\` and `&` in a fence's info string, and ends it at a backtick. */
function editMark(placeholders: readonly string[]): string {
  const unfit = placeholders.find(
    (placeholder) =>
      placeholder.trim() === '' || /[",`\\&\n]/.test(placeholder),
  );
  if (unfit !== undefined) {
    throw new Error(
      `A code fence can't name a placeholder that is empty or holds a quote, a comma, a backtick, a backslash, an ampersand or a line break: ${JSON.stringify(unfit)}`,
    );
  }
  return `edit="${placeholders.join(', ')}"`;
}

const EDIT_MARK = /(?:^|\s)edit(?:="([^"]*)")?(?=\s|$)/;

/**
 * What a fence's info string says to fill in before running its block: nothing
 * when it doesn't say to edit it, and an empty list when it doesn't name the
 * values.
 */
export function findEditPlaceholders(
  meta: string | null | undefined,
): string[] | undefined {
  const match = meta ? EDIT_MARK.exec(meta) : null;
  if (!match) return undefined;
  return (match[1] ?? '')
    .split(',')
    .map((placeholder) => placeholder.trim())
    .filter(Boolean);
}
