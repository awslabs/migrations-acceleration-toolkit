/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Box,
  Button,
  Modal,
  SpaceBetween,
  TagEditor,
  TagEditorProps,
} from '@cloudscape-design/components';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useBackend } from '../../hooks/useBackend';
import type { ResourceRow } from './index';

// Tag values are typed `unknown` in the registry, so one written as a non-string
// via the API is stringified when edited here. `existing` is false despite these
// tags existing: TagEditor ties key editability to it.
function toEditorTags(tags: Record<string, unknown>): TagEditorProps.Tag[] {
  return Object.entries(tags ?? {}).map(([key, value]) => ({
    key,
    value: String(value),
    existing: false,
  }));
}

function toTagMap(tags: TagEditorProps.Tag[]): Record<string, string> {
  return Object.fromEntries(
    tags
      .filter((tag) => tag.key && !tag.markedForRemoval)
      .map((tag) => [tag.key, tag.value]),
  );
}

// Upserts and removals rather than a replacement map, so a tag someone else adds
// while this modal is open survives.
function tagDelta(
  initial: Record<string, unknown>,
  edited: Record<string, string>,
) {
  const tags = Object.fromEntries(
    Object.entries(edited).filter(
      ([key, value]) => !(key in initial) || String(initial[key]) !== value,
    ),
  );
  const tagKeys = Object.keys(initial).filter((key) => !(key in edited));
  return { tags, tagKeys };
}

/**
 * Edits one resource's user tags. Engine-owned `engine_tags` are untouched.
 */
export function ResourceTagsModal({
  resource,
  onDismiss,
}: {
  resource: ResourceRow;
  onDismiss: () => void;
}) {
  const api = useBackend();
  const queryClient = useQueryClient();
  const { t } = useTranslation('resources');
  // The editor's starting point, held so the save can be expressed as a delta
  // against it.
  const [initialTags] = useState<Record<string, unknown>>(
    () => resource.user_tags ?? {},
  );
  const [tags, setTags] = useState<TagEditorProps.Tag[]>(() =>
    toEditorTags(resource.user_tags),
  );

  const identity = {
    executionId: resource.execution_id,
    engineName: resource.engine_name,
    resourceId: resource.resource_id,
  };

  const tagResource = useMutation(api.resources.tagResource.mutationOptions());
  const untagResource = useMutation(
    api.resources.untagResource.mutationOptions(),
  );

  const save = useMutation({
    mutationFn: async () => {
      const { tags: upserts, tagKeys } = tagDelta(initialTags, toTagMap(tags));
      if (tagKeys.length) {
        await untagResource.mutateAsync({ ...identity, tagKeys });
      }
      if (Object.keys(upserts).length) {
        await tagResource.mutateAsync({ ...identity, tags: upserts });
      }
    },
    onSuccess: async () => {
      // pathFilter matches every input and type under the path, where queryKey()
      // pins type: 'query' and so relies on partial matching.
      await Promise.all([
        queryClient.invalidateQueries(api.resources.list.pathFilter()),
        // A brand-new tag key becomes a `Resources/User` dimension, so the metric
        // builder's dimension list is stale until refetched.
        queryClient.invalidateQueries(
          api.resources.listDimensions.pathFilter(),
        ),
      ]);
      onDismiss();
    },
  });

  return (
    <Modal
      visible
      onDismiss={onDismiss}
      size="large"
      header={t('editTags.heading', { name: resource.name })}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={onDismiss}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              {t('editTags.save')}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      <SpaceBetween size="m">
        {save.isError && <Alert type="error">{save.error.message}</Alert>}
        <Box variant="p" color="text-body-secondary">
          {t('editTags.description')}
        </Box>
        <TagEditor
          tags={tags}
          onChange={({ detail }) => setTags([...detail.tags])}
          keysRequest={() => Promise.resolve([])}
          valuesRequest={() => Promise.resolve([])}
        />
      </SpaceBetween>
    </Modal>
  );
}
