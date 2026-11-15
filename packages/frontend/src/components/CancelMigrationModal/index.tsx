/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Button,
  FormField,
  Modal,
  SpaceBetween,
  Textarea,
} from '@cloudscape-design/components';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useBackend } from '../../hooks/useBackend';
import { useTranslation } from 'react-i18next';

interface CancelMigrationModalProps {
  migrationId: string;
  visible: boolean;
  onDismiss: () => void;
  onSuccess?: () => void;
}

export function CancelMigrationModal({
  migrationId,
  visible,
  onDismiss,
  onSuccess,
}: CancelMigrationModalProps) {
  const { t } = useTranslation('migrations');
  const backend = useBackend();
  const [reason, setReason] = useState('');
  const [errorText, setErrorText] = useState('');

  const cancelMutation = useMutation({
    ...backend.migrations.update.mutationOptions(),
    onSuccess: () => {
      setReason('');
      setErrorText('');
      onDismiss();
      onSuccess?.();
    },
  });

  const handleConfirm = () => {
    if (!reason.trim()) {
      setErrorText(t('execution.cancelModal.reasonRequired'));
      return;
    }
    setErrorText('');
    cancelMutation.mutate({
      migrationId,
      status: 'cancelled',
      statusReason: reason.trim(),
    });
  };

  return (
    <Modal
      visible={visible}
      onDismiss={onDismiss}
      header={t('execution.cancelModal.title')}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={onDismiss}>
              {t('planWaves.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={cancelMutation.isPending}
              onClick={handleConfirm}
            >
              {t('execution.cancelModal.confirm')}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      <FormField
        label={t('execution.cancelModal.reasonLabel')}
        errorText={errorText}
      >
        <Textarea
          value={reason}
          onChange={({ detail }) => {
            setReason(detail.value);
            if (detail.value.trim()) setErrorText('');
          }}
          placeholder={t('execution.cancelModal.reasonPlaceholder')}
          rows={3}
        />
      </FormField>
    </Modal>
  );
}
