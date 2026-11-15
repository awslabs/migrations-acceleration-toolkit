/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * NotFound
 *
 * Rendered for any path the router cannot match. Without it, TanStack Router
 * shows a bare unstyled "Not Found" string with no way back, which is what a
 * stale or mistyped link lands on.
 */

import {
  Alert,
  Box,
  Button,
  ContentLayout,
  Header,
  SpaceBetween,
} from '@cloudscape-design/components';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

export default function NotFound() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <ContentLayout header={<Header variant="h1">{t('notFound.title')}</Header>}>
      <Alert type="warning" header={t('notFound.header')}>
        <SpaceBetween size="s">
          <Box>{t('notFound.description')}</Box>
          <Box variant="code" fontSize="body-s">
            {pathname}
          </Box>
          <Button onClick={() => navigate({ to: '/' })}>
            {t('notFound.goToMigrations')}
          </Button>
        </SpaceBetween>
      </Alert>
    </ContentLayout>
  );
}
