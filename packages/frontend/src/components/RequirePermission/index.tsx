/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { FC, PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import { useCurrentUser } from '../UserProvider';

/**
 * Gate a page on a permission (R12).
 *
 * Hiding a nav link is not enough: a bookmark, a shared URL or a typed path must
 * not render an administrative page either. Without this the page would mount and
 * its queries would fail one by one, which reads as a broken app rather than as a
 * boundary.
 *
 * This is **presentation**. Every endpoint the page would call refuses
 * independently (R9), so what this changes is what the user is *shown*, never what
 * they are able to do. The permission named here is the same key the backend's
 * policy table uses for that page's content, so the two cannot drift into
 * disagreeing about what the page needs.
 */
export const RequirePermission: FC<
  PropsWithChildren<{ permission: string }>
> = ({ permission, children }) => {
  const { t } = useTranslation();
  const user = useCurrentUser();

  // Still loading: render nothing rather than flashing the no-access message at a
  // user who turns out to be allowed.
  if (!user) return null;

  if (user.can(permission)) return <>{children}</>;

  return (
    <ContentLayout header={<Header variant="h1">{t('noAccess.title')}</Header>}>
      <Alert type="info" header={t('noAccess.header')}>
        <Box variant="p">{t('noAccess.body')}</Box>
      </Alert>
    </ContentLayout>
  );
};

export default RequirePermission;
