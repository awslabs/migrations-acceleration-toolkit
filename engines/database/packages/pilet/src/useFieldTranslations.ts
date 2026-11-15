/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useTranslation } from 'react-i18next';
import { NAMESPACE } from './i18n';
import type { FieldDef, FieldGroup } from './inventory-fields';

/**
 * Hook that provides translated labels and descriptions for inventory fields
 * and field groups, using the engine-database i18n namespace.
 */
export function useFieldTranslations() {
  const { t } = useTranslation(NAMESPACE);

  return {
    getLabel: (field: FieldDef): string => t(field.labelKey),
    getDescription: (field: FieldDef): string => t(field.descriptionKey),
    getGroupTitle: (group: FieldGroup): string => t(group.titleKey),
    getGroupDescription: (group: FieldGroup): string =>
      group.descriptionKey ? t(group.descriptionKey) : '',
  };
}
