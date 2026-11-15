/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Export utilities for the recommendation-summary report.
 *
 * The report is delivered to the UI as a single Markdown string and rendered
 * to HTML by `react-markdown`. Two export formats are supported from the
 * report toolbar:
 *
 *   - Markdown — downloads the raw report Markdown verbatim, so every heading,
 *     GFM table, bullet list and image reference is preserved exactly.
 *   - PDF — rasterises the *rendered* report DOM node (headings, tables,
 *     images and any inline SVG charts) with `html2canvas-pro` and lays the
 *     capture across A4 pages with `jsPDF`, so the on-screen formatting and
 *     imagery are preserved in a one-click downloadable `.pdf`.
 *
 * `html2canvas-pro` (rather than the original `html2canvas`) is used because
 * Cloudscape's design tokens emit modern CSS colour functions (`color-mix`,
 * `oklch`) that the original parser rejects.
 */
import html2canvas from 'html2canvas-pro';
import { jsPDF } from 'jspdf';

/**
 * Split a report's leading H1 off its body.
 *
 * The page shows that title as the report section's own heading instead of
 * repeating it inside the rendered report, so the body starts at the first
 * section. Both halves are returned rather than the title being discarded:
 * exports still carry it, so a downloaded report is self-describing.
 *
 * Only a leading level-1 heading is taken — `## Executive summary` and friends
 * stay in the body — and a report with no H1 is returned unchanged.
 */
export function splitReportTitle(markdown: string): {
  title?: string;
  body: string;
} {
  const source = markdown ?? '';
  const match = /^\s*#[ \t]+(.+?)[ \t]*(?:\n|$)/.exec(source);
  if (!match) return { body: source };
  return {
    title: match[1].trim(),
    body: source.slice(match[0].length).replace(/^\n+/, ''),
  };
}

/** Slugify the migration id into a safe filename stem. */
function reportFileStem(migrationId: string): string {
  const safe = (migrationId || 'export').replace(/[^a-zA-Z0-9._-]+/g, '-');
  return `recommendation-summary-${safe}`;
}

/** Trigger a browser download for a Blob under the given filename. */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Download the recommendation report as a Markdown (`.md`) file. The raw
 * Markdown is emitted verbatim so all formatting and image references are
 * preserved. Returns the filename used.
 */
export function downloadReportMarkdown(
  markdown: string,
  migrationId: string,
): string {
  const filename = `${reportFileStem(migrationId)}.md`;
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8;' });
  downloadBlob(blob, filename);
  return filename;
}

/** Title block laid out above the capture on page 1, in PDF points. */
const TITLE_FONT_PT = 18;
const TITLE_LINE_PT = 22;
const TITLE_GAP_PT = 14;

/**
 * Render the given report DOM element to a multi-page PDF and download it.
 *
 * The element is rasterised at 2× for crisp text/imagery, then the resulting
 * canvas is sliced across as many A4 portrait pages as needed. A white
 * background is forced so the capture is legible regardless of the app theme.
 *
 * `title` is drawn as real (selectable, searchable) PDF text at the top of page
 * 1, above the capture. The page shows the report's title as its section heading
 * rather than inside the report DOM, so the capture does not contain it — but a
 * downloaded PDF has no surrounding page to explain itself, so the title is put
 * back here. Pass the report's own H1 (see {@link splitReportTitle}) so the PDF
 * and the Markdown export are titled identically.
 *
 * Returns the filename used. Rejects if the element is empty or the capture
 * fails so the caller can surface an error to the user.
 */
export async function downloadReportPdf(
  element: HTMLElement,
  migrationId: string,
  title?: string,
): Promise<string> {
  if (!element || element.getBoundingClientRect().height === 0) {
    throw new Error('Report content is not available to export.');
  }

  const canvas = await html2canvas(element, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
    logging: false,
  });

  // `compress` Flate-compresses the image streams — without it jsPDF stores the
  // raw RGB pixels, bloating a text-on-white report to tens of MB.
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();

  // Uniform margin; the capture is scaled to the remaining content width.
  const margin = 24;
  const contentWidth = pageWidth - margin * 2;

  // Source canvas pixels per PDF point of laid-out width — the scale factor
  // between the capture and the page.
  const pxPerPt = canvas.width / contentWidth;

  // Wrap the title to the content width up front: the line count decides how
  // much of page 1 the capture gets.
  let titleLines: string[] = [];
  if (title) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(TITLE_FONT_PT);
    const wrapped = pdf.splitTextToSize(title, contentWidth);
    titleLines = Array.isArray(wrapped) ? wrapped : [wrapped];
  }
  const titleBlockPt = titleLines.length
    ? titleLines.length * TITLE_LINE_PT + TITLE_GAP_PT
    : 0;

  // We slice the tall capture into per-page sub-canvases and embed ONLY each
  // slice on its page — placing the full image on every page (repositioned)
  // makes jsPDF re-embed the whole image per page, bloating the file.
  let offsetPx = 0;
  let pageIndex = 0;
  while (offsetPx < canvas.height) {
    if (pageIndex > 0) pdf.addPage();

    // Page 1 gives up the top of its content area to the title block.
    let top = margin;
    if (pageIndex === 0 && titleLines.length) {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(TITLE_FONT_PT);
      titleLines.forEach((line, i) => {
        pdf.text(line, margin, margin + TITLE_FONT_PT + i * TITLE_LINE_PT);
      });
      top += titleBlockPt;
    }

    const availablePt = pageHeight - margin - top;
    const currentSlicePx = Math.min(
      Math.max(Math.floor(availablePt * pxPerPt), 1),
      canvas.height - offsetPx,
    );

    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = canvas.width;
    pageCanvas.height = currentSlicePx;
    const ctx = pageCanvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      ctx.drawImage(
        canvas,
        0,
        offsetPx,
        canvas.width,
        currentSlicePx,
        0,
        0,
        canvas.width,
        currentSlicePx,
      );
    }

    const sliceData = pageCanvas.toDataURL('image/png');
    const sliceHeightPt = (currentSlicePx * contentWidth) / canvas.width;

    pdf.addImage(sliceData, 'PNG', margin, top, contentWidth, sliceHeightPt);

    offsetPx += currentSlicePx;
    pageIndex += 1;
  }

  const filename = `${reportFileStem(migrationId)}.pdf`;
  pdf.save(filename);
  return filename;
}
