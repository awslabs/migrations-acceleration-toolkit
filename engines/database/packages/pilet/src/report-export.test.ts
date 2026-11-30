/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the recommendation-report export helpers.
 *
 * The heavy browser-only libraries (`html2canvas-pro`, `jsPDF`) and the DOM /
 * URL globals are mocked so these run in the node test environment. The PDF
 * pagination maths and filename slugging are asserted here; visual fidelity of
 * the capture is validated in-browser.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mocks for the browser-only libraries ────────────────────────────────────
const addImage = vi.fn();
const addPage = vi.fn();
const save = vi.fn();
const text = vi.fn();
const setFont = vi.fn();
const setFontSize = vi.fn();
// Mirrors jsPDF: wraps to width and returns one entry per line. 8pt/char at the
// mocked 18pt title size is close enough for the pagination maths under test.
const splitTextToSize = vi.fn((s: string, width: number) => {
  const perLine = Math.max(1, Math.floor(width / 8));
  const out: string[] = [];
  for (let i = 0; i < s.length; i += perLine) out.push(s.slice(i, i + perLine));
  return out.length ? out : [''];
});

vi.mock('html2canvas-pro', () => ({
  default: vi.fn(async () => ({
    width: 1000,
    // 3000px tall source → taller than one A4 content height once scaled,
    // so pagination must add at least one extra page.
    height: 3000,
    toDataURL: () => 'data:image/png;base64,AAAA',
  })),
}));

vi.mock('jspdf', () => ({
  // `function`, not an arrow: `jsPDF` is called with `new`, and as of Vitest 4
  // a mock whose implementation is an arrow is not constructable.
  jsPDF: vi.fn(function () {
    return {
      internal: {
        pageSize: { getWidth: () => 595.28, getHeight: () => 841.89 }, // A4 pt
      },
      addImage,
      addPage,
      save,
      text,
      setFont,
      setFontSize,
      splitTextToSize,
    };
  }),
}));

import html2canvas from 'html2canvas-pro';
import {
  downloadReportMarkdown,
  downloadReportPdf,
  splitReportTitle,
} from './report-export';

// ── DOM / URL stubs ─────────────────────────────────────────────────────────
let lastAnchor: { href?: string; download?: string; click: () => void } | null;
let createdBlob: { parts: unknown[]; type?: string } | null;

beforeEach(() => {
  addImage.mockClear();
  addPage.mockClear();
  save.mockClear();
  text.mockClear();
  setFont.mockClear();
  setFontSize.mockClear();
  lastAnchor = null;
  createdBlob = null;

  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal(
    'Blob',
    class {
      parts: unknown[];
      type?: string;
      constructor(parts: unknown[], opts?: { type?: string }) {
        this.parts = parts;
        this.type = opts?.type;
        createdBlob = this;
      }
    },
  );
  const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        // Minimal per-page slice canvas used by the PDF paginator.
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '',
            fillRect: vi.fn(),
            drawImage: vi.fn(),
          }),
          toDataURL: () => 'data:image/png;base64,SLICE',
        };
      }
      lastAnchor = anchor;
      return anchor;
    },
    body: { appendChild: vi.fn() },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('splitReportTitle', () => {
  it('takes the leading H1 as the title and returns the body without it', () => {
    const { title, body } = splitReportTitle(
      '# Database migration assessment report\n\n## Executive summary\n\nprose',
    );
    expect(title).toBe('Database migration assessment report');
    expect(body).toBe('## Executive summary\n\nprose');
  });

  it('leaves deeper headings in the body', () => {
    const { title, body } = splitReportTitle('## Executive summary\n\nprose');
    expect(title).toBeUndefined();
    expect(body).toBe('## Executive summary\n\nprose');
  });

  it('only strips the FIRST H1, so a later one survives', () => {
    const { title, body } = splitReportTitle('# One\n\nbody\n\n# Two\n');
    expect(title).toBe('One');
    expect(body).toBe('body\n\n# Two\n');
  });

  it('returns an empty body for empty input', () => {
    expect(splitReportTitle('')).toEqual({ body: '' });
  });
});

describe('downloadReportMarkdown', () => {
  it('downloads the raw markdown verbatim with a slugged .md filename', () => {
    const filename = downloadReportMarkdown('# Report\n\nhello', 'MIG 42/x');
    expect(filename).toBe('recommendation-summary-MIG-42-x.md');
    expect(lastAnchor?.download).toBe('recommendation-summary-MIG-42-x.md');
    expect(createdBlob?.parts).toEqual(['# Report\n\nhello']);
    expect(createdBlob?.type).toContain('text/markdown');
  });

  it('falls back to "export" when no migration id is given', () => {
    const filename = downloadReportMarkdown('x', '');
    expect(filename).toBe('recommendation-summary-export.md');
  });
});

describe('downloadReportPdf', () => {
  const fakeEl = () =>
    ({
      getBoundingClientRect: () => ({ height: 500 }),
    }) as unknown as HTMLElement;

  it('captures the element and paginates a tall report across pages', async () => {
    const filename = await downloadReportPdf(fakeEl(), 'mig-1');
    expect(html2canvas).toHaveBeenCalledOnce();
    // First addImage on page 1, then ≥1 addPage + addImage for the overflow.
    expect(addImage.mock.calls.length).toBeGreaterThan(1);
    expect(addPage.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(save).toHaveBeenCalledWith('recommendation-summary-mig-1.pdf');
    expect(filename).toBe('recommendation-summary-mig-1.pdf');
  });

  it('draws the title as PDF text on page 1 only, above the capture', async () => {
    await downloadReportPdf(fakeEl(), 'mig-1', 'Database migration report');

    expect(text).toHaveBeenCalledWith(
      'Database migration report',
      24, // left margin
      expect.any(Number),
    );
    expect(setFontSize).toHaveBeenCalledWith(18);

    // Page 1's capture is pushed below the title block; later pages start at the
    // plain top margin again.
    const tops = addImage.mock.calls.map((c) => c[3] as number);
    expect(tops[0]).toBeGreaterThan(24);
    expect(tops.slice(1).every((y) => y === 24)).toBe(true);

    // The title is drawn once, not repeated on every page.
    expect(text).toHaveBeenCalledTimes(1);
  });

  it('starts the capture at the top margin when no title is given', async () => {
    await downloadReportPdf(fakeEl(), 'mig-1');
    expect(text).not.toHaveBeenCalled();
    expect(addImage.mock.calls.every((c) => c[3] === 24)).toBe(true);
  });

  it('gives page 1 a shorter capture than the untitled case', async () => {
    await downloadReportPdf(fakeEl(), 'mig-1');
    const untitledFirstSlice = addImage.mock.calls[0][5] as number;

    addImage.mockClear();
    await downloadReportPdf(fakeEl(), 'mig-1', 'A title');
    const titledFirstSlice = addImage.mock.calls[0][5] as number;

    expect(titledFirstSlice).toBeLessThan(untitledFirstSlice);
  });

  it('throws when the element has no rendered height', async () => {
    const empty = {
      getBoundingClientRect: () => ({ height: 0 }),
    } as unknown as HTMLElement;
    await expect(downloadReportPdf(empty, 'mig-1')).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });
});
