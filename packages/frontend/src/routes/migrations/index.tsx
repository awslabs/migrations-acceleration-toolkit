/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createFileRoute } from '@tanstack/react-router';
import { MigrationDashboard } from '../../components/MigrationDashboard';

export const Route = createFileRoute('/migrations/')({
  component: MigrationDashboard,
});
