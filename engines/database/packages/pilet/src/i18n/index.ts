/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { i18n as I18nInstance } from 'i18next';
import enTranslations from './locales/en/engine-database.json';

export const NAMESPACE = 'engine-database';
const loadedLocales = new Set<string>(['en']);

/**
 * Registers the pilet's translation namespace with the shell's i18n instance.
 *
 * - English translations are bundled inline and registered synchronously.
 * - Other locales are fetched on demand from the engine's static file server.
 * - Returns a cleanup function that removes the language-change listener.
 */
export function initPiletI18n(
  i18n: I18nInstance,
  piletBaseUrl: string,
): () => void {
  i18n.addResourceBundle('en', NAMESPACE, enTranslations, true, true);

  const currentLang = i18n.language;
  if (currentLang && currentLang !== 'en' && !loadedLocales.has(currentLang)) {
    loadPiletLocale(i18n, piletBaseUrl, currentLang);
  }

  const onLanguageChanged = (locale: string) => {
    if (locale !== 'en' && !loadedLocales.has(locale)) {
      loadPiletLocale(i18n, piletBaseUrl, locale);
    }
  };
  i18n.on('languageChanged', onLanguageChanged);

  return () => {
    i18n.off('languageChanged', onLanguageChanged);
  };
}

async function loadPiletLocale(
  i18n: I18nInstance,
  baseUrl: string,
  locale: string,
): Promise<void> {
  try {
    const url = `${baseUrl}/.mat/locales/${locale}/${NAMESPACE}.json`;
    const response = await fetch(url);
    if (!response.ok) {
      console.warn(
        `[engine-database i18n] Failed to load locale "${locale}" from ${url} (HTTP ${response.status})`,
      );
      return;
    }
    const translations: Record<string, unknown> = await response.json();
    i18n.addResourceBundle(locale, NAMESPACE, translations, true, true);
    loadedLocales.add(locale);
    // Force useTranslation hooks to re-render so that pre-evaluated strings
    // (e.g. column headers) are recomputed with the newly loaded translations.
    // addResourceBundle alone only fires on the ResourceStore, which
    // react-i18next does not subscribe to.
    i18n.changeLanguage(locale);
  } catch (err) {
    console.warn(
      `[engine-database i18n] Error loading locale "${locale}":`,
      err,
    );
  }
}
