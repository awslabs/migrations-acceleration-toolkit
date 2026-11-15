/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export { default as i18nInstance } from './config';
export { LanguageProvider, LanguageContext } from './LanguageContext';
export { useLanguage } from './useLanguage';
export {
  SUPPORTED_LOCALES,
  LOCALE_OPTIONS,
  LOCALE_STORAGE_KEY,
  DEFAULT_LOCALE,
  NAMESPACES,
  type SupportedLocale,
  type Namespace,
  type LocaleOption,
} from './types';
