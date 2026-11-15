/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { useMemo } from 'react';
import { TopNavigationProps } from '@cloudscape-design/components';
import { useLanguage, LOCALE_OPTIONS, type SupportedLocale } from '../../i18n';

/**
 * Returns a TopNavigation utility definition for the language selector dropdown.
 * Designed to be spread into the TopNavigation `utilities` prop.
 */
export function useLanguageSelectorUtility(): TopNavigationProps.MenuDropdownUtility {
  const { locale, changeLanguage } = useLanguage();

  const currentLabel = useMemo(
    () => LOCALE_OPTIONS.find((opt) => opt.id === locale)?.text ?? 'English',
    [locale],
  );

  const items = useMemo(
    () =>
      LOCALE_OPTIONS.map((opt) => ({
        id: opt.id,
        text: opt.text,
      })),
    [],
  );

  return useMemo(
    () => ({
      type: 'menu-dropdown' as const,
      text: currentLabel,
      title: currentLabel,
      iconName: 'globe' as const,
      items,
      onItemClick: ({ detail }: { detail: { id: string } }) => {
        changeLanguage(detail.id as SupportedLocale);
      },
    }),
    [currentLabel, items, changeLanguage],
  );
}
