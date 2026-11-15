/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import RequirePermission from './index';
import type { CurrentUser } from '../UserProvider';

// The user is supplied directly, so these tests are about the guard's decision
// rather than about how the current user is fetched (UserProvider's own tests).
let user: CurrentUser | null = null;

vi.mock('../UserProvider', () => ({
  useCurrentUser: () => user,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function withPermissions(permissions: string[]): CurrentUser {
  return {
    name: 'user',
    claims: {},
    groups: [],
    systemRoles: [],
    permissions,
    can: (permission: string) => permissions.includes(permission),
  };
}

function renderGuard() {
  return render(
    <RequirePermission permission="platform:engine.view">
      <div>engine administration</div>
    </RequirePermission>,
  );
}

describe('RequirePermission', () => {
  it('renders the page for a caller holding the permission', () => {
    user = withPermissions(['platform:engine.view']);

    renderGuard();

    expect(screen.getByText('engine administration')).toBeDefined();
    expect(screen.queryByText('noAccess.header')).toBeNull();
  });

  it('replaces the page with an explicit no-access state', () => {
    // R12: a bookmark or a typed path must not render the administrative page.
    // What it must also not do is render a raw error or a half-built page whose
    // every query fails, which is what happened before this guard.
    user = withPermissions(['platform:metric.view']);

    renderGuard();

    expect(screen.queryByText('engine administration')).toBeNull();
    expect(screen.getByText('noAccess.title')).toBeDefined();
    expect(screen.getByText('noAccess.header')).toBeDefined();
    expect(screen.getByText('noAccess.body')).toBeDefined();
  });

  it('renders nothing while the caller is unknown', () => {
    // Neither the page nor the refusal: showing "no access" to a user who turns
    // out to be allowed would be a lie for as long as the request takes.
    user = null;

    const { container } = renderGuard();

    expect(screen.queryByText('engine administration')).toBeNull();
    expect(screen.queryByText('noAccess.header')).toBeNull();
    expect(container.textContent).toBe('');
  });
});
