/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
export const SUPPORTED_LOCALES = [
  'en',
  'ja',
  'zh-CN',
  'zh-TW',
  'ko',
  'es',
  'de',
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export interface LocaleOption {
  readonly id: SupportedLocale;
  readonly text: string;
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { id: 'en', text: 'English' },
  { id: 'ja', text: '日本語' },
  { id: 'zh-CN', text: '简体中文' },
  { id: 'zh-TW', text: '繁體中文' },
  { id: 'ko', text: '한국어' },
  { id: 'es', text: 'Español' },
  { id: 'de', text: 'Deutsch' },
] as const;

export const LOCALE_STORAGE_KEY = 'mat-language';

export const DEFAULT_LOCALE: SupportedLocale = 'en';

export const NAMESPACES = [
  'common',
  'engines',
  'migrations',
  'tasks',
  'workflows',
  'help',
  'bpmn-properties',
  'bpmn-viewer',
  'system-admin',
  'metrics',
  'resources',
  'role-templates',
] as const;

export type Namespace = (typeof NAMESPACES)[number];
