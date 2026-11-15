/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import HelpPanel from '@cloudscape-design/components/help-panel';
import { useTranslation } from 'react-i18next';

export default function MigrationCreateHelp() {
  const { t } = useTranslation('help');
  return (
    <HelpPanel header={<h2>{t('migrationCreate.title')}</h2>}>
      <p>{t('migrationCreate.description')}</p>
    </HelpPanel>
  );
}
