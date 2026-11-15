/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { EngineCard } from './EngineCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// What the caller may call, per test. The component asks by procedure path now, so
// these are paths rather than permission names.
let allowedCalls: string[] = [];
vi.mock('../hooks/useCanCall', () => ({
  useCanCall: () => (path: string) => allowedCalls.includes(path),
}));

const onAction = vi.fn();

function renderRunningEngine() {
  onAction.mockReset();
  return render(
    <EngineCard
      name="MAT Database Engine"
      description="Database migrations"
      dockerImageName="mat-engines-database"
      version="1.0.0"
      state={{
        type: 'registered',
        id: 'engine-1',
        status: 'ready',
        createdAt: '2026-01-01T00:00:00Z',
      }}
      onAction={onAction}
    />,
  );
}

/** The action menu's items, once opened. */
async function openActions() {
  const trigger = screen.getByRole('button', { name: /actions/i });
  await userEvent.click(trigger);
  return screen.getAllByRole('menuitem');
}

describe('EngineCard action gating (design §9)', () => {
  it('offers stop and reload to an operator who holds them', async () => {
    allowedCalls = ['engines.stopEngine', 'engines.reloadEngine'];

    renderRunningEngine();
    const items = await openActions();

    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.getAttribute('aria-disabled')).not.toBe('true');
    }
  });

  it('disables them rather than hiding them for a viewer', async () => {
    // A missing Stop reads as a broken page; a greyed-out Stop reads as a
    // boundary. Either way the endpoint refuses on its own (R9).
    allowedCalls = [];

    renderRunningEngine();
    const items = await openActions();

    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.getAttribute('aria-disabled')).toBe('true');
    }
  });

  it('does not fire an action a viewer clicked on anyway', async () => {
    allowedCalls = [];

    renderRunningEngine();
    const items = await openActions();
    await userEvent.click(items[0]);

    expect(onAction).not.toHaveBeenCalled();
  });
});
