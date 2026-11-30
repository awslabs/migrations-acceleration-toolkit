/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Does `pathname` match a single route `pattern`?
 *
 * Stands in for `matchByPath`, which `@tanstack/react-router` removed in 1.170
 * without a replacement export. It covers only what the callers here need:
 *
 * - static segments, compared case-insensitively — the old matcher's default,
 *   which lower-cased both sides unless asked for `caseSensitive`;
 * - `$name` params, each taking exactly one non-empty segment;
 * - a whole-path match, so `/migrations/a/b` does not match
 *   `/migrations/$executionId`. The old matcher needed `fuzzy` for that, and no
 *   caller here asked for it.
 *
 * Wildcards (`$`), optional params and prefix/suffix segments are deliberately
 * unsupported: no pattern in this app uses them, and quietly half-matching them
 * would be a worse answer than reporting no match.
 *
 * Being a single-pattern matcher, this knows nothing about the route tree — it
 * cannot tell that `/migrations/create` is a route in its own right rather than
 * an `$executionId`. That distinction is why `AppLayout` reads ids from the
 * router's own match (`useParams`) instead of from here. Callers that only need
 * a pattern lookup must order their patterns so a static one is tried before the
 * param pattern it shadows.
 */
export const matchesRoutePattern = (
  pathname: string,
  pattern: string,
): boolean => {
  const pathSegments = pathname.split('/').filter(Boolean);
  const patternSegments = pattern.split('/').filter(Boolean);

  if (pathSegments.length !== patternSegments.length) return false;

  return patternSegments.every((patternSegment, i) => {
    const pathSegment = pathSegments[i];
    return patternSegment.startsWith('$')
      ? pathSegment.length > 0
      : patternSegment.toLowerCase() === pathSegment.toLowerCase();
  });
};
