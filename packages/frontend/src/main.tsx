/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@cloudscape-design/global-styles/index.css';

import { LanguageProvider, i18nInstance } from './i18n';

import BackendClientProvider from './components/BackendClientProvider';
import { UserProvider } from './components/UserProvider';
import { I18nextProvider } from 'react-i18next';
import KiroAgentClientProvider from './components/KiroAgentClientProvider';
import { PiralApp } from './piral';
import QueryClientProvider from './components/QueryClientProvider';
import { Suspense } from 'react';
import { createRoot } from 'react-dom/client';

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export type RouterProviderContext = {};

const root = document.getElementById('root');
root &&
  createRoot(root).render(
    <I18nextProvider i18n={i18nInstance}>
      <Suspense fallback={null}>
        <LanguageProvider>
          <QueryClientProvider>
            <BackendClientProvider>
              <UserProvider>
                <KiroAgentClientProvider>
                  <PiralApp />
                </KiroAgentClientProvider>
              </UserProvider>
            </BackendClientProvider>
          </QueryClientProvider>
        </LanguageProvider>
      </Suspense>
    </I18nextProvider>,
  );
