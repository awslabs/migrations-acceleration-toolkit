/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import HelpPanel from '@cloudscape-design/components/help-panel';
import { useTranslation } from 'react-i18next';

export default function RoleTemplatesHelp() {
  const { t } = useTranslation('help');
  return (
    <HelpPanel header={<h2>{t('roleTemplates.title')}</h2>}>
      <p>{t('roleTemplates.description')}</p>
      <p>{t('roleTemplates.default')}</p>
      <p>{t('roleTemplates.copies')}</p>
    </HelpPanel>
  );
}
