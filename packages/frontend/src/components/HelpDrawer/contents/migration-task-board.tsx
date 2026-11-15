/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import HelpPanel from '@cloudscape-design/components/help-panel';
import { useTranslation } from 'react-i18next';

export default function MigrationTaskBoardHelp() {
  const { t } = useTranslation('help');
  return (
    <HelpPanel header={<h2>{t('migrationTaskBoard.title')}</h2>}>
      <p>{t('migrationTaskBoard.description')}</p>
      <p>{t('migrationTaskBoard.rows')}</p>
      <p>{t('migrationTaskBoard.columns')}</p>
    </HelpPanel>
  );
}
