/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Header, SpaceBetween } from '@cloudscape-design/components';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MetricBuilder } from '../components/MetricBuilder';
import { INITIAL_WIDGET } from './metric-builder.helpers';
import type { Widget } from ':mat/backend';

export const Route = createFileRoute('/metrics')({
  component: RouteComponent,
});

function RouteComponent() {
  const [widget, setWidget] = useState<Widget>(INITIAL_WIDGET);
  const { t } = useTranslation('metrics');

  return (
    <SpaceBetween size="l">
      <Header variant="awsui-h1-sticky" description={t('page.description')}>
        {t('page.title')}
      </Header>

      <MetricBuilder widget={widget} onWidgetChange={setWidget} />
    </SpaceBetween>
  );
}
