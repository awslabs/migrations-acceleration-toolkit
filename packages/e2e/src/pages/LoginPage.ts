/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, type Page } from '@playwright/test';

/**
 * Drives the AWS Cognito Hosted UI login for a deployed MAT instance.
 *
 * A near-copy of the database-engine suite's page object. Duplicated on purpose: that
 * suite belongs to `engines/database`, an independent workspace that shares no code with
 * the platform, so importing across the boundary is not allowed. The login form is
 * Cognito's, not MAT's, so this is stable — but if Cognito's markup changes, both copies
 * need the same edit.
 *
 * MAT itself has no login screen — the ALB (AuthenticateCognitoAction) redirects
 * unauthenticated requests to the Cognito Managed Login page. After a successful
 * login the ALB sets the `mat-session` cookie and redirects back to the app
 * origin; that cookie is what authorises all later requests.
 *
 * The Managed Login markup is a standard hosted form. To stay resilient to minor
 * markup differences between Cognito UI versions we locate fields by input type /
 * name / accessible name rather than brittle ids.
 */
export class LoginPage {
  constructor(private readonly page: Page) {}

  /**
   * Navigate the base URL, complete the Cognito Hosted UI login, and wait until
   * we are redirected back to the app origin. Handles the first-login
   * force-change-password prompt if it appears.
   */
  async login(
    baseUrl: string,
    username: string,
    password: string,
  ): Promise<void> {
    const appOrigin = new URL(baseUrl).origin;

    await this.page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    // If we're already authenticated (valid session), the ALB serves the app
    // directly and there is no login form — nothing to do.
    if (new URL(this.page.url()).origin === appOrigin) return;

    // The ALB redirected us to the Cognito Hosted UI (Managed Login is a React
    // app, so fields/handlers attach after load). Fill, then click "Sign in" and
    // retry until we actually navigate off the Cognito origin — an early click,
    // before the form's JS handlers attach, is a silent no-op that otherwise
    // leaves us stuck on the login page (and every later /engines poll then sees
    // the login page, not the app).
    const usernameField = this.usernameField();
    const passwordField = this.passwordField();
    await expect(usernameField).toBeVisible({ timeout: 60_000 });
    // Managed Login attaches its handlers after the fields render, and a fill that lands
    // in between is discarded on the next re-render — which showed up as the *second*
    // cast member of a run failing while the first sailed through.
    await this.page.waitForTimeout(700);

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await usernameField.fill(username);
      await passwordField.fill(password);
      // Confirm the values actually stuck (a re-render can clear an early fill).
      if ((await usernameField.inputValue()) !== username) continue;
      if ((await passwordField.inputValue()) !== password) continue;

      const submit = this.submitButton();
      await expect(submit).toBeEnabled({ timeout: 10_000 });
      await submit.click();

      // A brand-new user may be forced to change the temporary password.
      await this.handleForceChangePassword(password);

      try {
        // `commit` rather than the default `load`: being back on the app origin is what
        // authentication means, and the ALB has set the session cookie by then. Waiting
        // for the SPA to finish loading as well made a slow first paint look like a
        // failed login.
        await this.page.waitForURL((url) => url.origin === appOrigin, {
          timeout: 20_000,
          waitUntil: 'commit',
        });
        return; // authenticated — back on the app origin
      } catch {
        // Still on Cognito (click didn't register / re-rendered). Re-fill + retry
        // unless the form is simply gone (navigation in flight).
        if ((await usernameField.count()) === 0) {
          await this.page.waitForURL((url) => url.origin === appOrigin, {
            timeout: 30_000,
            waitUntil: 'commit',
          });
          return;
        }
      }
    }
    throw new Error(
      `Cognito login did not return to ${appOrigin} within timeout ` +
        `(still at ${this.page.url()}). Check MAT_E2E_USERNAME / MAT_E2E_PASSWORD.`,
    );
  }

  private usernameField() {
    // Cognito Managed Login uses name="username"; fall back to a text/email input.
    return this.page
      .locator(
        'input[name="username"], input[type="email"], input[autocomplete="username"]',
      )
      .first();
  }

  private passwordField() {
    return this.page
      .locator('input[type="password"], input[name="password"]')
      .first();
  }

  private submitButton() {
    return this.page
      .getByRole('button', { name: /sign in|log in|submit|continue/i })
      .first();
  }

  /**
   * If the hosted UI presents a "change password" / "new password" form after
   * the first login, set the new password to the same value (the account is
   * then already usable for subsequent runs). No-op when the form is absent.
   */
  private async handleForceChangePassword(password: string): Promise<void> {
    const newPasswordField = this.page
      .locator(
        'input[name="new_password"], input[placeholder*="New" i][type="password"]',
      )
      .first();
    try {
      await newPasswordField.waitFor({ state: 'visible', timeout: 5_000 });
    } catch {
      return; // no force-change prompt
    }
    await newPasswordField.fill(password);
    const confirmField = this.page
      .locator(
        'input[name="confirm_password"], input[placeholder*="Confirm" i][type="password"]',
      )
      .first();
    if (await confirmField.count()) {
      await confirmField.fill(password);
    }
    await this.page
      .getByRole('button', { name: /change|submit|continue|send|confirm/i })
      .first()
      .click();
  }
}
