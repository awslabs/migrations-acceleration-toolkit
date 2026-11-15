/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { ContentLayout, Header } from '@cloudscape-design/components';
import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import RequirePermission from '../components/RequirePermission';
import RoleTemplates from '../components/RoleTemplates';

export const Route = createFileRoute('/role-templates')({
  component: GuardedRoleTemplatesPage,
});

/**
 * R12: an administrative page, gated on the permission its content needs. Reading is
 * `platform:roleTemplate.view`; the controls inside ask separately for the manage
 * permission, so a viewer sees the templates and cannot change them.
 */
function GuardedRoleTemplatesPage() {
  return (
    <RequirePermission permission="platform:roleTemplate.view">
      <RoleTemplatesPage />
    </RequirePermission>
  );
}

function RoleTemplatesPage() {
  const { t } = useTranslation('role-templates');

  return (
    <ContentLayout
      header={
        <Header variant="h1" description={t('pageDescription')}>
          {t('pageTitle')}
        </Header>
      }
    >
      <RoleTemplates />
    </ContentLayout>
  );
}
