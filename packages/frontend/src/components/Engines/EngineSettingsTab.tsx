/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Alert,
  Button,
  Container,
  FormField,
  Header,
  Input,
  Select,
  SpaceBetween,
  Spinner,
  Toggle,
} from '@cloudscape-design/components';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useBackend } from '../../hooks/useBackend';
import { useTranslation } from 'react-i18next';

type SettingValue = string | boolean;

interface EngineSettingsTabProps {
  engineId: string;
}

/**
 * Renders a schema-driven configuration form for a single engine. The setting
 * definitions and current values come from the engine (proxied by the MAT
 * backend via `engines.getEngineConfig`); saving proxies back through
 * `engines.updateEngineConfig`, and the engine owns persistence.
 */
export function EngineSettingsTab({ engineId }: EngineSettingsTabProps) {
  const { t } = useTranslation('engines');
  const api = useBackend();
  const queryClient = useQueryClient();

  const configQuery = useQuery({
    ...api.engines.getEngineConfig.queryOptions({ engineId }),
    // An engine with no `/.mat/config` answers NOT_FOUND, which is a definitive
    // answer — retrying it just leaves the tab spinning for seconds.
    retry: false,
  });

  // Local, editable copy of the values seeded from the server response.
  const [draft, setDraft] = useState<Record<string, SettingValue>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (configQuery.data) {
      setDraft(configQuery.data.values);
    }
  }, [configQuery.data]);

  const saveMutation = useMutation({
    ...api.engines.updateEngineConfig.mutationOptions(),
    onSuccess: (data) => {
      setDraft(data.values);
      setSaveSuccess(t('detail.settings.saved'));
      setSaveError(null);
      queryClient.invalidateQueries({
        queryKey: api.engines.getEngineConfig.queryKey({ engineId }),
      });
    },
    onError: (error) => {
      setSaveError(error.message);
      setSaveSuccess(null);
    },
  });

  const isDirty = useMemo(() => {
    const original = configQuery.data?.values ?? {};
    return Object.keys(draft).some((k) => draft[k] !== original[k]);
  }, [draft, configQuery.data]);

  if (configQuery.isLoading) {
    return <Spinner />;
  }

  if (configQuery.isError) {
    // A NOT_FOUND means the engine doesn't expose configuration; other errors
    // are surfaced too. The parent decides whether to render this tab at all,
    // but we degrade gracefully here regardless.
    return <Alert type="info">{t('detail.settings.unavailable')}</Alert>;
  }

  const settings = configQuery.data?.settings ?? [];

  if (settings.length === 0) {
    return <Alert type="info">{t('detail.settings.noSettings')}</Alert>;
  }

  const setValue = (key: string, value: SettingValue) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setSaveError(null);
    setSaveSuccess(null);
  };

  return (
    <SpaceBetween size="l">
      {saveSuccess && (
        <Alert
          type="success"
          dismissible
          onDismiss={() => setSaveSuccess(null)}
        >
          {saveSuccess}
        </Alert>
      )}
      {saveError && (
        <Alert type="error" dismissible onDismiss={() => setSaveError(null)}>
          {saveError}
        </Alert>
      )}
      <Container
        header={
          <Header
            variant="h2"
            actions={
              <Button
                variant="primary"
                loading={saveMutation.isPending}
                disabled={!isDirty}
                onClick={() => saveMutation.mutate({ engineId, values: draft })}
              >
                {t('detail.settings.saveButton')}
              </Button>
            }
          >
            {t('detail.settings.title')}
          </Header>
        }
      >
        <SpaceBetween size="l">
          {settings.map((setting) => {
            const value = draft[setting.key];
            if (setting.type === 'boolean') {
              return (
                <FormField
                  key={setting.key}
                  label={setting.label}
                  description={setting.description}
                >
                  <Toggle
                    checked={value === true}
                    onChange={({ detail }) =>
                      setValue(setting.key, detail.checked)
                    }
                  >
                    {value === true
                      ? t('detail.settings.on')
                      : t('detail.settings.off')}
                  </Toggle>
                </FormField>
              );
            }
            if (setting.type === 'select') {
              const options = (setting.options ?? []).map((o) => ({
                label: o.label,
                value: o.value,
              }));
              const selected = options.find((o) => o.value === value) ?? null;
              return (
                <FormField
                  key={setting.key}
                  label={setting.label}
                  description={setting.description}
                >
                  <Select
                    selectedOption={selected}
                    options={options}
                    onChange={({ detail }) =>
                      setValue(
                        setting.key,
                        detail.selectedOption.value as string,
                      )
                    }
                  />
                </FormField>
              );
            }
            // text
            return (
              <FormField
                key={setting.key}
                label={setting.label}
                description={setting.description}
              >
                <Input
                  value={typeof value === 'string' ? value : ''}
                  onChange={({ detail }) => setValue(setting.key, detail.value)}
                />
              </FormField>
            );
          })}
        </SpaceBetween>
      </Container>
    </SpaceBetween>
  );
}
