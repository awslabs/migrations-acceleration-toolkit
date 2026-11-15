/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Alert, SpaceBetween, Textarea } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';

export function JsonTab({
  draft,
  error,
  onChange,
}: {
  draft: string;
  error: string | null;
  onChange: (text: string) => void;
}) {
  const { t } = useTranslation('metrics');
  return (
    <SpaceBetween size="s">
      <Textarea
        value={draft}
        onChange={({ detail }) => onChange(detail.value)}
        rows={18}
        spellcheck={false}
      />
      {error && (
        <Alert type="error" header={t('json.invalidWidget')}>
          {error}
        </Alert>
      )}
    </SpaceBetween>
  );
}
