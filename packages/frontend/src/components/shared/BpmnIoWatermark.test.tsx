/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { BpmnIoWatermark } from './BpmnIoWatermark';

describe('BpmnIoWatermark', () => {
  it('renders the bpmn.io logo as a link back to bpmn.io', () => {
    const { container } = render(<BpmnIoWatermark />);

    const link = container.querySelector('a.bjs-powered-by');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('http://bpmn.io');
    expect(link?.getAttribute('title')).toBe('Powered by bpmn.io');
    expect(link?.querySelector('svg')).not.toBeNull();
  });

  it('opens the bpmn.io lightbox on click instead of leaving the page', async () => {
    render(<BpmnIoWatermark />);

    await userEvent.click(screen.getByTitle('Powered by bpmn.io'));

    const lightbox = document.body.querySelector('.bjs-powered-by-lightbox');
    expect(lightbox).not.toBeNull();
    expect(lightbox?.textContent).toContain('bpmn.io');
  });
});
