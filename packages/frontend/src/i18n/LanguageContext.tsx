/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { I18nProvider as CloudscapeI18nProvider } from '@cloudscape-design/components/i18n';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  type SupportedLocale,
} from './types';
import { loadLocaleResources } from './config';

type CloudscapeMessages = Parameters<
  typeof CloudscapeI18nProvider
>[0]['messages'][number];

const cloudscapeLocaleMap: Record<
  SupportedLocale,
  () => Promise<CloudscapeMessages>
> = {
  en: () =>
    import('@cloudscape-design/components/i18n/messages/all.en').then(
      (m) => m.default,
    ),
  ja: () =>
    import('@cloudscape-design/components/i18n/messages/all.ja').then(
      (m) => m.default,
    ),
  'zh-CN': () =>
    import('@cloudscape-design/components/i18n/messages/all.zh-CN').then(
      (m) => m.default,
    ),
  'zh-TW': () =>
    import('@cloudscape-design/components/i18n/messages/all.zh-TW').then(
      (m) => m.default,
    ),
  ko: () =>
    import('@cloudscape-design/components/i18n/messages/all.ko').then(
      (m) => m.default,
    ),
  es: () =>
    import('@cloudscape-design/components/i18n/messages/all.es').then(
      (m) => m.default,
    ),
  de: () =>
    import('@cloudscape-design/components/i18n/messages/all.de').then(
      (m) => m.default,
    ),
};

export interface LanguageContextValue {
  readonly locale: SupportedLocale;
  readonly changeLanguage: (locale: SupportedLocale) => Promise<void>;
}

export const LanguageContext = createContext<LanguageContextValue>({
  locale: DEFAULT_LOCALE,
  changeLanguage: async () => {},
});

interface LanguageProviderProps {
  readonly children: ReactNode;
}

export function LanguageProvider({ children }: LanguageProviderProps) {
  const { i18n } = useTranslation();

  const [locale, setLocale] = useState<SupportedLocale>(
    () => (i18n.language as SupportedLocale) || DEFAULT_LOCALE,
  );

  const [cloudscapeMessages, setCloudscapeMessages] = useState<
    CloudscapeMessages[]
  >([]);

  const loadCloudscapeMessages = useCallback(async (lang: SupportedLocale) => {
    try {
      const messages = await cloudscapeLocaleMap[lang]();
      setCloudscapeMessages([messages]);
    } catch {
      const fallback = await cloudscapeLocaleMap.en();
      setCloudscapeMessages([fallback]);
    }
  }, []);

  useEffect(() => {
    loadCloudscapeMessages(locale);
  }, [locale, loadCloudscapeMessages]);

  const changeLanguage = useCallback(
    async (newLocale: SupportedLocale) => {
      await loadLocaleResources(newLocale);
      await i18n.changeLanguage(newLocale);
      localStorage.setItem(LOCALE_STORAGE_KEY, newLocale);
      setLocale(newLocale);
    },
    [i18n],
  );

  // On mount, load translation resources for the current locale.
  // LanguageDetector may have already set i18n.language to a non-English
  // locale, but the lazy-loaded resource bundles won't exist yet.
  useEffect(() => {
    const initial = (localStorage.getItem(LOCALE_STORAGE_KEY) ??
      i18n.language) as SupportedLocale;
    if (initial && initial !== 'en') {
      loadLocaleResources(initial).then(() => {
        // Re-trigger a render so components pick up the loaded bundles
        i18n.changeLanguage(initial);
        setLocale(initial);
      });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo<LanguageContextValue>(
    () => ({ locale, changeLanguage }),
    [locale, changeLanguage],
  );

  const cloudscapeLocale =
    locale === 'zh-CN' || locale === 'zh-TW' ? locale : locale.split('-')[0];

  return (
    <LanguageContext.Provider value={value}>
      <CloudscapeI18nProvider
        locale={cloudscapeLocale}
        messages={cloudscapeMessages}
      >
        {children}
      </CloudscapeI18nProvider>
    </LanguageContext.Provider>
  );
}
