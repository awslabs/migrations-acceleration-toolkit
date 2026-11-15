/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import PermissionList from './index';

/**
 * A role's permissions in a table cell.
 *
 * What was wrong: `permissions.join(', ')` produced one unbroken line, and since a table
 * sizes a column to its content, a role with twenty permissions took the width of the window
 * and squeezed every other column out of it. The fix has to be two things at once — each
 * permission separately readable, and the whole allowed to wrap — so both are asserted.
 */

const MANY = [
  'migration:details.view',
  'migration:details.edit',
  'migration:note.view',
  'migration:note.create',
  'mat-database:discovery',
  'mat-database:reviewInventory',
];

describe('PermissionList', () => {
  it('renders each permission as its own element rather than one joined line', () => {
    render(<PermissionList permissions={MANY} />);

    for (const permission of MANY) {
      expect(screen.getByText(permission), permission).toBeDefined();
    }
    // The defect in one assertion: nothing in the cell is the comma-joined whole.
    expect(screen.queryByText(MANY.join(', '))).toBeNull();
  });

  it('lays them out so they wrap instead of extending the column', () => {
    const { container } = render(<PermissionList permissions={MANY} />);

    const list = container.firstElementChild as HTMLElement;
    expect(list.style.display).toBe('flex');
    expect(list.style.flexWrap).toBe('wrap');
    // Permission keys are long single words; without this they set the column's minimum
    // width and wrapping the *list* would not be enough.
    expect(list.style.overflowWrap).toBe('anywhere');
  });

  it('orders them predictably, so a role reads the same on every visit', () => {
    render(<PermissionList permissions={['migration:z', 'migration:a']} />);

    const rendered = screen
      .getAllByText(/^migration:/)
      .map((node) => node.textContent);
    expect(rendered).toEqual(['migration:a', 'migration:z']);
  });

  it('shows a placeholder for a role that grants nothing', () => {
    render(<PermissionList permissions={[]} />);

    expect(screen.getByText('—')).toBeDefined();
  });

  it('takes a caller-supplied placeholder', () => {
    render(<PermissionList permissions={[]} empty="none yet" />);

    expect(screen.getByText('none yet')).toBeDefined();
  });
});
