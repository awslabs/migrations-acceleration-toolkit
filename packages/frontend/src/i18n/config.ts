/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  NAMESPACES,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './types';

import commonEn from './locales/en/common.json';
import enginesEn from './locales/en/engines.json';
import migrationsEn from './locales/en/migrations.json';
import tasksEn from './locales/en/tasks.json';
import workflowsEn from './locales/en/workflows.json';
import helpEn from './locales/en/help.json';
import bpmnPropertiesEn from './locales/en/bpmn-properties.json';
import bpmnViewerEn from './locales/en/bpmn-viewer.json';
import systemAdminEn from './locales/en/system-admin.json';
import metricsEn from './locales/en/metrics.json';
import resourcesEn from './locales/en/resources.json';
import roleTemplatesEn from './locales/en/role-templates.json';

const enResources = {
  common: commonEn,
  engines: enginesEn,
  migrations: migrationsEn,
  tasks: tasksEn,
  workflows: workflowsEn,
  help: helpEn,
  'bpmn-properties': bpmnPropertiesEn,
  'bpmn-viewer': bpmnViewerEn,
  'system-admin': systemAdminEn,
  metrics: metricsEn,
  resources: resourcesEn,
  'role-templates': roleTemplatesEn,
};

type LocaleModule = { default: Record<string, unknown> };

const localeLoaders: Record<
  string,
  () => Record<string, () => Promise<LocaleModule>>
> = {
  ja: () => ({
    common: () => import('./locales/ja/common.json'),
    engines: () => import('./locales/ja/engines.json'),
    migrations: () => import('./locales/ja/migrations.json'),
    tasks: () => import('./locales/ja/tasks.json'),
    workflows: () => import('./locales/ja/workflows.json'),
    help: () => import('./locales/ja/help.json'),
    'bpmn-properties': () => import('./locales/ja/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/ja/bpmn-viewer.json'),
    metrics: () => import('./locales/ja/metrics.json'),
    resources: () => import('./locales/ja/resources.json'),
    'system-admin': () => import('./locales/ja/system-admin.json'),
    'role-templates': () => import('./locales/ja/role-templates.json'),
  }),
  'zh-CN': () => ({
    common: () => import('./locales/zh-CN/common.json'),
    engines: () => import('./locales/zh-CN/engines.json'),
    migrations: () => import('./locales/zh-CN/migrations.json'),
    tasks: () => import('./locales/zh-CN/tasks.json'),
    workflows: () => import('./locales/zh-CN/workflows.json'),
    help: () => import('./locales/zh-CN/help.json'),
    'bpmn-properties': () => import('./locales/zh-CN/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/zh-CN/bpmn-viewer.json'),
    metrics: () => import('./locales/zh-CN/metrics.json'),
    resources: () => import('./locales/zh-CN/resources.json'),
    'system-admin': () => import('./locales/zh-CN/system-admin.json'),
    'role-templates': () => import('./locales/zh-CN/role-templates.json'),
  }),
  'zh-TW': () => ({
    common: () => import('./locales/zh-TW/common.json'),
    engines: () => import('./locales/zh-TW/engines.json'),
    migrations: () => import('./locales/zh-TW/migrations.json'),
    tasks: () => import('./locales/zh-TW/tasks.json'),
    workflows: () => import('./locales/zh-TW/workflows.json'),
    help: () => import('./locales/zh-TW/help.json'),
    'bpmn-properties': () => import('./locales/zh-TW/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/zh-TW/bpmn-viewer.json'),
    metrics: () => import('./locales/zh-TW/metrics.json'),
    resources: () => import('./locales/zh-TW/resources.json'),
    'system-admin': () => import('./locales/zh-TW/system-admin.json'),
    'role-templates': () => import('./locales/zh-TW/role-templates.json'),
  }),
  ko: () => ({
    common: () => import('./locales/ko/common.json'),
    engines: () => import('./locales/ko/engines.json'),
    migrations: () => import('./locales/ko/migrations.json'),
    tasks: () => import('./locales/ko/tasks.json'),
    workflows: () => import('./locales/ko/workflows.json'),
    help: () => import('./locales/ko/help.json'),
    'bpmn-properties': () => import('./locales/ko/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/ko/bpmn-viewer.json'),
    metrics: () => import('./locales/ko/metrics.json'),
    resources: () => import('./locales/ko/resources.json'),
    'system-admin': () => import('./locales/ko/system-admin.json'),
    'role-templates': () => import('./locales/ko/role-templates.json'),
  }),
  es: () => ({
    common: () => import('./locales/es/common.json'),
    engines: () => import('./locales/es/engines.json'),
    migrations: () => import('./locales/es/migrations.json'),
    tasks: () => import('./locales/es/tasks.json'),
    workflows: () => import('./locales/es/workflows.json'),
    help: () => import('./locales/es/help.json'),
    'bpmn-properties': () => import('./locales/es/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/es/bpmn-viewer.json'),
    metrics: () => import('./locales/es/metrics.json'),
    resources: () => import('./locales/es/resources.json'),
    'system-admin': () => import('./locales/es/system-admin.json'),
    'role-templates': () => import('./locales/es/role-templates.json'),
  }),
  de: () => ({
    common: () => import('./locales/de/common.json'),
    engines: () => import('./locales/de/engines.json'),
    migrations: () => import('./locales/de/migrations.json'),
    tasks: () => import('./locales/de/tasks.json'),
    workflows: () => import('./locales/de/workflows.json'),
    help: () => import('./locales/de/help.json'),
    'bpmn-properties': () => import('./locales/de/bpmn-properties.json'),
    'bpmn-viewer': () => import('./locales/de/bpmn-viewer.json'),
    metrics: () => import('./locales/de/metrics.json'),
    resources: () => import('./locales/de/resources.json'),
    'system-admin': () => import('./locales/de/system-admin.json'),
    'role-templates': () => import('./locales/de/role-templates.json'),
  }),
};

// Create and initialise the i18n instance before defining loadLocaleResources
// so the instance is available when the function is called at runtime.
const i18nInstance = i18n.createInstance();

i18nInstance
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: enResources,
    },
    supportedLngs: [...SUPPORTED_LOCALES],
    fallbackLng: DEFAULT_LOCALE,
    defaultNS: 'common',
    ns: [...NAMESPACES],
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: LOCALE_STORAGE_KEY,
      caches: ['localStorage'],
    },
    react: {
      useSuspense: true,
    },
  });

/**
 * Lazily loads translation resources for a non-English locale and adds them
 * to the shared i18nInstance.
 */
export async function loadLocaleResources(
  locale: SupportedLocale,
): Promise<void> {
  if (locale === 'en') return;

  const loaderFactory = localeLoaders[locale];
  if (!loaderFactory) return;

  const loaders = loaderFactory();

  const results = await Promise.all(
    NAMESPACES.map(async (ns) => {
      const loader = loaders[ns];
      if (!loader) return null;
      const mod = await loader();
      return { ns, data: mod.default };
    }),
  );

  for (const result of results) {
    if (result) {
      i18nInstance.addResourceBundle(
        locale,
        result.ns,
        result.data,
        true,
        true,
      );
    }
  }
}

export default i18nInstance;
