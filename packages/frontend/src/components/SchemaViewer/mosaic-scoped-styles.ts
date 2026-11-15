/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Mosaic's stylesheet (needed by the Stoplight JSON schema viewer) is a global
 * CSS reset — it restyles bare `html`/`body`/`button`/`table`/etc. and sets
 * `--font-ui: Inter`. Imported normally it leaks across the whole app.
 *
 * Vite's `?inline` gives the built CSS as a string, which we wrap in a single
 * `@scope (.mat-schema-viewer)` block and inject once. `@scope` confines every
 * rule (including bare-element selectors) to that subtree, so nothing leaks
 * into the Cloudscape app. Root selectors are remapped to `:scope` so Mosaic's
 * CSS variables and base styles land on the scope element rather than <html>
 * (which sits outside the scope). `@scope` can't wrap an `@import`, hence the
 * inlined text.
 */
import mosaicStyles from '@stoplight/mosaic/styles.css?inline';
import mosaicTheme from '@stoplight/mosaic/themes/default.css?inline';

export const SCHEMA_VIEWER_SCOPE_CLASS = 'mat-schema-viewer';

const STYLE_ELEMENT_ID = 'mat-schema-viewer-scoped-mosaic';

/**
 * Remap Mosaic's document-root selectors so their declarations apply to the
 * scope element instead of <html>/<body> (which are outside `@scope`):
 *   `:root`, `html`         -> `:scope`
 *   `body`                  -> `:scope`
 * Leaves all other selectors untouched — `@scope` confines them.
 *
 * Exported for unit testing.
 */
export function remapRootSelectors(css: string): string {
  return css.replace(
    /(^|[},])\s*(:root|html|body)(?=[\s,{])/g,
    (_match, sep: string) => `${sep}:scope`,
  );
}

/** Inject the scoped Mosaic stylesheet once per document. */
export function ensureScopedMosaicStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;

  const scoped = [mosaicStyles, mosaicTheme]
    .map(
      (css) =>
        `@scope (.${SCHEMA_VIEWER_SCOPE_CLASS}) {\n${remapRootSelectors(css)}\n}`,
    )
    .join('\n');

  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = scoped;
  document.head.appendChild(style);
}
