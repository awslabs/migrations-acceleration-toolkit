/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Migration tags on the wire are flat strings — either `key:value` or a bare
 * label — while the Cloudscape TagEditor works in key/value pairs. These
 * convert between the two, and supply the editor's (long) i18n string bundle so
 * the create and edit pages don't each carry a copy.
 */
import type { TagEditorProps } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

/**
 * Turn stored tag strings into editor rows. Tags are marked as new rather than
 * existing so every part of them — key included — stays editable.
 */
export function parseMigrationTags(
  tags: string[] | undefined,
): TagEditorProps.Tag[] {
  return (tags ?? []).map((tag) => {
    const separator = tag.indexOf(':');
    return separator === -1
      ? { key: tag, value: '', existing: false }
      : {
          key: tag.slice(0, separator),
          value: tag.slice(separator + 1),
          existing: false,
        };
  });
}

/**
 * Turn editor rows back into stored tag strings, dropping keyless and removed
 * rows. A tag with no value stays a bare label rather than gaining a `:`.
 */
export function formatMigrationTags(tags: TagEditorProps.Tag[]): string[] {
  return tags
    .filter((tag) => tag.key && !tag.markedForRemoval)
    .map((tag) => (tag.value ? `${tag.key}:${tag.value}` : tag.key));
}

/** The TagEditor's i18n strings, from the shared `common:tags` bundle. */
export function useTagEditorI18nStrings(): TagEditorProps.I18nStrings {
  const { t } = useTranslation('common');
  return {
    keyPlaceholder: t('tags.keyPlaceholder'),
    valuePlaceholder: t('tags.valuePlaceholder'),
    addButton: t('tags.addButton'),
    removeButton: t('tags.removeButton'),
    undoButton: t('tags.undoButton'),
    undoPrompt: t('tags.undoPrompt'),
    loading: t('tags.loading'),
    keyHeader: t('tags.keyHeader'),
    valueHeader: t('tags.valueHeader'),
    optional: t('tags.optional'),
    keySuggestion: t('tags.keySuggestion'),
    valueSuggestion: t('tags.valueSuggestion'),
    emptyTags: t('tags.emptyTags'),
    tagLimit: (availableTags) => t('tags.tagLimit', { count: availableTags }),
    tagLimitReached: (tagLimit) =>
      t('tags.tagLimitReached', { count: tagLimit }),
    tagLimitExceeded: (tagLimit) =>
      t('tags.tagLimitExceeded', { count: tagLimit }),
    enteredKeyLabel: (key) => t('tags.enteredKeyLabel', { key }),
    enteredValueLabel: (value) => t('tags.enteredValueLabel', { value }),
  };
}
