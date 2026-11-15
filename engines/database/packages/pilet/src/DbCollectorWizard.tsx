/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import OracleCollectorWizard from './OracleCollectorWizard';
import SqlServerCollectorWizard from './SqlServerCollectorWizard';

export type DbType = 'oracle' | 'sqlserver';

interface DbCollectorWizardProps {
  dbType: DbType;
  token: string;
  engineUrl: string;
  migrationId: string;
  onComplete: () => void;
  onCancel: () => void;
}

const DbCollectorWizard: React.FC<DbCollectorWizardProps> = ({
  dbType,
  token,
  engineUrl,
  migrationId,
  onComplete,
  onCancel,
}) => {
  const { t } = useTranslation('engine-database');

  const wizard =
    dbType === 'oracle' ? (
      <OracleCollectorWizard
        token={token}
        engineUrl={engineUrl}
        migrationId={migrationId}
        onComplete={onComplete}
        onCancel={onCancel}
      />
    ) : (
      <SqlServerCollectorWizard
        token={token}
        engineUrl={engineUrl}
        migrationId={migrationId}
        onComplete={onComplete}
        onCancel={onCancel}
      />
    );

  // The collector replaces the whole discovery view, so without a heading the
  // first thing on screen is the wizard's "Step 1 / Create user". Name the tool
  // and say up front that this connects to the source database — the manual
  // upload is the alternative for anyone who cannot. The migration and task
  // names are deliberately absent: the platform already shows them in the page
  // heading above this extension. No action button here either, the wizard
  // footer already renders Cancel wired to the same onCancel.
  const prefix = dbType === 'oracle' ? 'oracleCollector' : 'sqlServerCollector';

  return (
    <SpaceBetween size="m">
      <Header variant="h2" description={t(`${prefix}.wizard.description`)}>
        {t(`${prefix}.wizard.title`)}
      </Header>
      {wizard}
    </SpaceBetween>
  );
};

export default DbCollectorWizard;
