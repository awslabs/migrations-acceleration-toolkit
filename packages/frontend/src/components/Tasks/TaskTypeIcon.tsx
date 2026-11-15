/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Icon } from '@cloudscape-design/components';
import type { IconProps } from '@cloudscape-design/components';

import './styles.css';

interface TaskTypeIconProps {
  type: string;
}

const TASK_TYPE_ICONS: Record<string, IconProps.Name> = {
  sync: 'arrow-right',
  async: 'envelope',
  user: 'user-profile',
};

export function TaskTypeIcon({ type }: TaskTypeIconProps) {
  const iconName = TASK_TYPE_ICONS[type];

  if (!iconName) {
    // Unknown task type - just display the type text without an icon
    return <span>{type}</span>;
  }

  return (
    <span className="task-type-icon">
      <Icon name={iconName} />
      <span>{type}</span>
    </span>
  );
}
