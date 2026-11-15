/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Icon, SpaceBetween } from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import { useAppLayout } from '../../hooks/useAppLayout';

export interface TabLabelWithInfoProps {
  /** The tab's title. */
  text: string;
  /** Help topic to show in the info drawer when the icon is chosen. */
  topic: string;
}

/**
 * A tab title with an info icon that opens the topic's help panel.
 *
 * The icon lives inside the tab's own trigger, so it is a plain span rather than
 * a Button — nesting one button inside another is invalid markup. Selecting the
 * tab is left to bubble up; only the panel is opened here.
 */
export function TabLabelWithInfo({ text, topic }: TabLabelWithInfoProps) {
  const { t } = useTranslation('common');
  const { openHelpTopic } = useAppLayout();

  const open = () => openHelpTopic(topic);

  return (
    <SpaceBetween direction="horizontal" size="xxs">
      <span>{text}</span>
      <span
        role="button"
        tabIndex={-1}
        aria-label={t('drawer.infoFor', { name: text })}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
          }
        }}
        style={{ cursor: 'pointer' }}
      >
        <Icon name="status-info" variant="link" size="small" />
      </span>
    </SpaceBetween>
  );
}
