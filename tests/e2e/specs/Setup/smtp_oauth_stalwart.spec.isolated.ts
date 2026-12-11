/**
 * ---------------------------------------------------------------------
 *
 * GLPI - Gestionnaire Libre de Parc Informatique
 *
 * http://glpi-project.org
 *
 * @copyright 2015-2026 Teclib' and contributors.
 * @licence   https://www.gnu.org/licenses/gpl-3.0.html
 *
 * ---------------------------------------------------------------------
 *
 * LICENSE
 *
 * This file is part of GLPI.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * ---------------------------------------------------------------------
 */

import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/glpi_fixture';
import { GlpiPage } from '../../pages/GlpiPage';
import { Profiles } from '../../utils/Profiles';

/**
 * SMTP+OAUTH mode tested against a real Stalwart mail server, used both as the
 * OAuth 2.0 / OpenID Connect provider and as the SMTP submission server.
 * See `tests/e2e/stalwart/README.md` to run these tests.
 *
 * The Stalwart account primary address is `suport@example.org`: this is the
 * value of the `email` claim of its tokens. The account also has a
 * `glpi@example.org` alias that is used to sign in. This mimics an Entra ID
 * account whose UPN differs from its primary SMTP address.
 */
const PROVIDER_CLASS = 'Glpi\\Tests\\Mail\\SMTP\\StalwartOauthProvider';
const SMTP_HOST      = process.env.STALWART_E2E_SMTP_HOST ?? 'mail.example.org';
const LOGIN          = 'glpi@example.org';
const EMAIL          = 'suport@example.org';
const PASSWORD       = process.env.STALWART_E2E_PASSWORD ?? 'suport-e2e-pass';
const OTHER_EMAIL    = 'other@example.org';
const OTHER_PASSWORD = process.env.STALWART_E2E_OTHER_PASSWORD ?? 'other-e2e-pass';
const CLIENT_ID      = process.env.STALWART_E2E_CLIENT_ID ?? 'glpi-e2e';
const CLIENT_SECRET  = process.env.STALWART_E2E_CLIENT_SECRET ?? 'glpi-e2e-secret';

// Values set by the installer in the `e2e_testing` env.
const INITIAL_CONFIG = {
    'use_notifications'    : '0',
    'notifications_mailing': '0',
    'admin_email'          : 'admsys@localhost',
    'smtp_mode'            : '0', // MAIL_MAIL
    'smtp_host'            : '',
    'smtp_port'            : '25',
    'smtp_username'        : '',
    'smtp_sender'          : '',
};

/**
 * The Stalwart provider is only available in the tests, it is not part of the
 * providers proposed by the dropdown, even when it is the configured one.
 */
async function doSelectStalwartProvider(page: Page): Promise<void>
{
    // eslint-disable-next-line playwright/no-raw-locators
    await page.locator('select[name="smtp_oauth_provider"]').evaluate(
        (select: HTMLSelectElement, provider: string) => {
            select.add(new Option(provider, provider, true, true));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        },
        PROVIDER_CLASS
    );
}

async function doConfigureSmtpOauth(glpi_page: GlpiPage, smtp_login: string): Promise<void>
{
    const page = glpi_page.page;
    await page.goto('/front/notificationmailingsetting.form.php');

    await page.getByRole('textbox', { name: 'Administrator email address', exact: true }).fill(EMAIL);
    await glpi_page.doSetDropdownValue(
        glpi_page.getDropdownByLabel('Way of sending emails'),
        'SMTP+OAUTH'
    );

    await doSelectStalwartProvider(page);

    await page.getByLabel('Client ID').fill(CLIENT_ID);
    await page.getByLabel('Client secret').fill(CLIENT_SECRET);
    await page.getByLabel('SMTP host').fill(SMTP_HOST);
    await page.getByLabel('Port', { exact: true }).fill('587');
    // The name of the field also contains its helper, and other fields names
    // start with "Email sender".
    await page.getByRole('textbox', { name: /^Email sender(?! (address|name))/ }).fill(EMAIL);

    // The SMTP login must be available in the SMTP+OAUTH mode.
    await expect(page.getByLabel('SMTP login (optional)')).toBeVisible();
    await page.getByLabel('SMTP login (optional)').fill(smtp_login);

    // Not exact, the name of the button also contains its icon.
    await page.getByRole('button', { name: 'Save' }).click();
}

async function doAuthorizeOnStalwart(page: Page, username: string, password: string = PASSWORD): Promise<void>
{
    // GLPI redirects to the Stalwart authorization page.
    await expect(page).toHaveURL(/\/login\?/);
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    // Consent screen, not displayed when the application was already allowed.
    const allow_button = page.getByRole('button', { name: 'Allow', exact: true });
    const glpi_form_url = /\/front\/notificationmailingsetting\.form\.php/;
    await expect(allow_button.or(page.getByLabel('Way of sending emails'))).toBeVisible();
    if (await allow_button.isVisible()) {
        await allow_button.click();
    }

    // Stalwart redirects to the GLPI callback, that redirects to the form.
    await expect(page).toHaveURL(glpi_form_url);
}

/**
 * Save the SMTP+OAUTH settings form again, with the given SMTP login, and
 * optionally force a new OAuth authorization.
 */
async function doResaveSmtpOauth(
    glpi_page: GlpiPage,
    smtp_login: string,
    force_refresh: boolean,
    sender: string = EMAIL
): Promise<void>
{
    const page = glpi_page.page;
    // Sign in again on Stalwart, possibly with another account.
    await page.context().clearCookies({ domain: new URL(`https://${SMTP_HOST}`).hostname });

    await doSelectStalwartProvider(page);
    await page.getByLabel('SMTP login (optional)').fill(smtp_login);
    await page.getByRole('textbox', { name: /^Email sender(?! (address|name))/ }).fill(sender);
    if (force_refresh) {
        await page.getByLabel('Force OAuth authentication refresh').check();
    }
    await page.getByRole('button', { name: 'Save' }).click();
}

/**
 * Send a test email and return the `user` value sent in the `AUTH XOAUTH2` SMTP command.
 */
async function doSendTestEmailAndGetXoauth2User(glpi_page: GlpiPage): Promise<string>
{
    const page = glpi_page.page;
    await glpi_page.getButton('Send a test email to the administrator').click();

    const modal = page.getByRole('dialog', { name: 'Email sending test result' });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('Success', { exact: true })).toBeVisible();

    // The SMTP transcript is displayed in the modal.
    const smtp_log = await modal.textContent() ?? '';
    const matches = smtp_log.match(/AUTH XOAUTH2 ([A-Za-z0-9+/=]+)/);
    expect(matches, 'XOAUTH2 authentication not found in SMTP logs').not.toBeNull();

    // See https://developers.google.com/workspace/gmail/imap/xoauth2-protocol
    // Format: "user=<user>\x01auth=Bearer <token>\x01\x01"
    const [user_part, auth_part] = Buffer.from(matches![1], 'base64').toString().split('\x01');
    expect(user_part).toMatch(/^user=/);
    expect(auth_part).toMatch(/^auth=Bearer /);

    return user_part.substring('user='.length);
}

test.describe('SMTP+OAUTH with Stalwart', () => {
    // The Stalwart server is only available in the dedicated environment.
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(!process.env.STALWART_E2E, 'Stalwart is required, see tests/e2e/stalwart/README.md');

    // Stalwart uses a certificate signed by a test CA.
    test.use({ ignoreHTTPSErrors: true });

    test.beforeEach(async ({ profile, general_config }) => {
        await profile.set(Profiles.SuperAdmin);
        await general_config.set({
            'use_notifications'    : '1',
            'notifications_mailing': '1',
        });
    });

    test.afterEach(async ({ general_config }) => {
        await general_config.set(INITIAL_CONFIG);
    });

    test('XOAUTH2 uses the SMTP login when it differs from the email address', async ({ page }) => {
        const glpi_page = new GlpiPage(page);

        await doConfigureSmtpOauth(glpi_page, LOGIN);
        await doAuthorizeOnStalwart(page, LOGIN);

        // The SMTP login must not be replaced by the `email` claim of the token.
        await expect(page.getByLabel('SMTP login (optional)')).toHaveValue(LOGIN);
        expect(await doSendTestEmailAndGetXoauth2User(glpi_page)).toBe(LOGIN);
    });

    test('XOAUTH2 uses the token email address when no SMTP login is defined', async ({ page }) => {
        const glpi_page = new GlpiPage(page);

        await doConfigureSmtpOauth(glpi_page, '');
        await doAuthorizeOnStalwart(page, EMAIL);

        await expect(page.getByLabel('SMTP login (optional)')).toHaveValue(EMAIL);
        expect(await doSendTestEmailAndGetXoauth2User(glpi_page)).toBe(EMAIL);
    });

    test('Forcing a new authorization of the same account keeps the SMTP login', async ({ page }) => {
        const glpi_page = new GlpiPage(page);

        await doConfigureSmtpOauth(glpi_page, LOGIN);
        await doAuthorizeOnStalwart(page, LOGIN);

        // e.g. when the refresh token has been revoked
        await doResaveSmtpOauth(glpi_page, LOGIN, true);
        await doAuthorizeOnStalwart(page, LOGIN);

        await expect(page.getByLabel('SMTP login (optional)')).toHaveValue(LOGIN);
        expect(await doSendTestEmailAndGetXoauth2User(glpi_page)).toBe(LOGIN);
    });

    test('Emptying the SMTP login allows to authorize another account', async ({ page }) => {
        const glpi_page = new GlpiPage(page);

        await doConfigureSmtpOauth(glpi_page, '');
        await doAuthorizeOnStalwart(page, EMAIL);
        await expect(page.getByLabel('SMTP login (optional)')).toHaveValue(EMAIL);

        // An empty SMTP login triggers a new authorization.
        await doResaveSmtpOauth(glpi_page, '', false, OTHER_EMAIL);
        await doAuthorizeOnStalwart(page, OTHER_EMAIL, OTHER_PASSWORD);

        await expect(page.getByLabel('SMTP login (optional)')).toHaveValue(OTHER_EMAIL);
        expect(await doSendTestEmailAndGetXoauth2User(glpi_page)).toBe(OTHER_EMAIL);
    });

});
