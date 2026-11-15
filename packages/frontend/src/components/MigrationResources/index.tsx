/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { Box, Button, SpaceBetween } from '@cloudscape-design/components';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import { useCanCall } from '../../hooks/useCanCall';
import { RegistryStatusAlert } from '../RegistryStatusAlert';
import {
  EngineResourceTable,
  resourceKey,
  type ResourceRow,
} from '../ResourceTable';
import { ResourceTagsModal } from '../ResourceTable/ResourceTagsModal';

/**
 * This migration's resources, one table per contributing engine, with user tags
 * editable per resource.
 *
 * The registry stores a resource's `execution_id` as the migration id, so the
 * migration id is the list filter.
 */
export function MigrationResources({ migrationId }: { migrationId: string }) {
  const canCall = useCanCall(migrationId);
  const api = useBackend();
  const { t } = useTranslation('resources');
  // Held by key, not by row: the list refetches on a 5s poll and after a tag
  // write, so a stored row object would go stale and the editor would reopen
  // showing pre-save values.
  const [selectedKey, setSelectedKey] = useState<string>();
  const [editingKey, setEditingKey] = useState<string>();

  const { data, isLoading } = useQuery({
    ...api.resources.list.queryOptions({ executionId: migrationId }),
    refetchInterval: 5000,
  });

  const resources = data?.resources ?? [];
  const selected = resources.find(
    (resource) => resourceKey(resource) === selectedKey,
  );
  const editing = resources.find(
    (resource) => resourceKey(resource) === editingKey,
  );

  const byEngine = useMemo(() => {
    const groups = new Map<string, ResourceRow[]>();
    for (const resource of data?.resources ?? []) {
      const list = groups.get(resource.engine_name) ?? [];
      list.push(resource);
      groups.set(resource.engine_name, list);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [data?.resources]);

  // An unavailable registry reads as zero resources, so the alert has to sit
  // above the empty state rather than only alongside the tables.
  if (byEngine.length === 0) {
    return (
      <SpaceBetween size="l">
        <RegistryStatusAlert />
        <Box textAlign="center" padding={{ vertical: 'xxl' }}>
          <SpaceBetween size="m">
            <Box variant="h3">{t('noResources')}</Box>
            <Box variant="p" color="text-body-secondary">
              {t('noResourcesDescription')}
            </Box>
          </SpaceBetween>
        </Box>
      </SpaceBetween>
    );
  }

  return (
    <SpaceBetween size="l">
      {byEngine.map(([engineName, rows]) => (
        <EngineResourceTable
          key={engineName}
          engineName={engineName}
          rows={rows}
          loading={isLoading}
          hideMigrationColumn
          selectedResource={
            selected?.engine_name === engineName ? selected : undefined
          }
          onSelectionChange={(resource) =>
            setSelectedKey(resource ? resourceKey(resource) : undefined)
          }
          actions={
            <Button
              // Tagging is gated per migration (`resources.tagResource`), so a member
              // who may only view this migration's resources sees the control and that
              // it is not theirs.
              disabled={
                selected?.engine_name !== engineName ||
                !canCall('resources.tagResource')
              }
              onClick={() => setEditingKey(selectedKey)}
            >
              {t('editTags.action')}
            </Button>
          }
        />
      ))}

      {editing && (
        <ResourceTagsModal
          key={editingKey}
          resource={editing}
          onDismiss={() => setEditingKey(undefined)}
        />
      )}
    </SpaceBetween>
  );
}
