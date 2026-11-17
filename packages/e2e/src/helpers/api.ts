/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type APIRequestContext, request } from '@playwright/test';
import { readFile } from 'node:fs/promises';

/**
 * A thin tRPC-over-HTTP client that carries **one user's** ALB session.
 *
 * Two jobs:
 *
 * 1. Setup — seeding roles as the administrator, which would be tedious and slow through
 *    the UI.
 * 2. Assertion — calling an endpoint *directly* as a given user. This is what makes the
 *    UI checks meaningful: hiding a control is presentation, and the claim that matters is
 *    that the endpoint refuses too (acceptance criterion 1). A spec that only clicked
 *    around could not tell the difference.
 */
/**
 * How long one API call may take.
 *
 * Playwright's default for a request context is 30s, and against the deployed
 * instance that is not enough: these calls go through the ALB to a backend that
 * may be cold, and `tasks.list` for a seeded migration has been observed taking
 * over 30s once and ~17s on the immediate retry. A plain timeout then surfaces
 * as `apiRequestContext.get: Timeout 30000ms exceeded` — which reads like a
 * broken endpoint rather than a slow one, and only a CI retry told the two
 * apart.
 *
 * Matched to the suite's `navigationTimeout` (playwright.config.ts): both are
 * "reach the deployed instance over the ALB" waits, so they should not disagree.
 * Comfortably inside the 3-minute per-test timeout, so a genuinely dead endpoint
 * still fails the test with its own error rather than a bare test timeout.
 */
const API_TIMEOUT_MS = 60_000;

export class MatApi {
  private constructor(
    private readonly context: APIRequestContext,
    readonly baseUrl: string,
  ) {}

  /** A client authenticated as whoever owns `storageStatePath`. */
  static async forUser(
    baseUrl: string,
    storageStatePath: string,
  ): Promise<MatApi> {
    // Playwright's storage state carries the ALB session cookie the login produced.
    const state = JSON.parse(await readFile(storageStatePath, 'utf8'));
    const context = await request.newContext({
      baseURL: baseUrl,
      storageState: state,
      // Applies to every request this context makes — query, mutate and raw.
      timeout: API_TIMEOUT_MS,
    });
    return new MatApi(context, baseUrl);
  }

  async dispose(): Promise<void> {
    await this.context.dispose();
  }

  /**
   * A tRPC query. Returns the HTTP status alongside the payload so a spec can assert on a
   * refusal as easily as on data — `403`/`404` *is* the result under test half the time.
   */
  async query<T = unknown>(
    path: string,
    input?: unknown,
  ): Promise<{ status: number; data?: T; error?: string }> {
    const query =
      input === undefined
        ? ''
        : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const response = await this.context.get(`/api/${path}${query}`);
    return this.unwrap<T>(response.status(), await response.text());
  }

  /** A tRPC mutation, with the same shape of answer. */
  async mutate<T = unknown>(
    path: string,
    input?: unknown,
  ): Promise<{ status: number; data?: T; error?: string }> {
    const response = await this.context.post(`/api/${path}`, {
      data: input ?? {},
      headers: { 'content-type': 'application/json' },
    });
    return this.unwrap<T>(response.status(), await response.text());
  }

  /**
   * A request to an arbitrary path with this user's session — used for **engine** traffic,
   * which does not live under `/api/` and is authorized by the gateway rather than by the
   * tRPC plugin. Returns the status only: what matters is whether it was allowed.
   */
  async raw(
    path: string,
    init?: { method?: 'GET' | 'POST'; data?: unknown },
  ): Promise<{ status: number; body: string }> {
    const response =
      (init?.method ?? 'GET') === 'GET'
        ? await this.context.get(path)
        : await this.context.post(path, {
            data: init?.data ?? {},
            headers: { 'content-type': 'application/json' },
          });
    return { status: response.status(), body: await response.text() };
  }

  private unwrap<T>(
    status: number,
    body: string,
  ): { status: number; data?: T; error?: string } {
    try {
      const parsed = JSON.parse(body);
      if (parsed?.error) {
        return { status, error: parsed.error.message ?? 'error' };
      }
      return { status, data: parsed?.result?.data as T };
    } catch {
      // A non-JSON body means the ALB answered instead of the app — almost always an
      // expired session redirecting to Cognito. Say so, rather than reporting a parse
      // error from somewhere deep in a spec.
      return {
        status,
        error:
          `Non-JSON response (${status}). The session has probably expired — ` +
          `delete the auth directory and re-run so global-setup logs in again.`,
      };
    }
  }
}

/** True when a call was refused for permission reasons, either way MAT expresses it. */
export function wasRefused(result: {
  status: number;
  error?: string;
}): boolean {
  // 403 when the caller may know the thing exists, 404 when confirming existence would
  // itself leak (the convention the policy table follows for migration scope).
  return result.status === 403 || result.status === 404;
}
