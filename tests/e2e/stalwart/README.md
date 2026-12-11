# SMTP+OAUTH E2E tests with Stalwart

These tests check the `SMTP+OAUTH` way of sending emails against a real
[Stalwart](https://stalw.art) mail server, used both as the OAuth 2.0 / OpenID
Connect provider and as the SMTP submission server (`AUTH XOAUTH2`).

They cover the case of [glpi-project/glpi#18796](https://github.com/glpi-project/glpi/issues/18796):
an account whose login differs from its email address, like an Entra ID
account whose UPN differs from its primary SMTP address.

| Stalwart account | Value |
|---|---|
| Primary address (`email` claim of the tokens) | `suport@example.org` |
| Alias, used to sign in and as SMTP login | `glpi@example.org` |
| Password | `suport-e2e-pass` |
| Other account, used to check a change of account | `other@example.org` / `other-e2e-pass` |
| OAuth client | `glpi-e2e` / `glpi-e2e-secret` |

## Running the tests

Requirements: `podman` (or `docker`, with `CONTAINER_ENGINE=docker`).

```sh
tests/e2e/stalwart/run.sh
```

The script:

1. starts MariaDB 11.8, Stalwart and the GLPI CI PHP image in a dedicated network;
2. builds the dependencies when `vendor/` or `node_modules/` are missing (`BUILD=1` forces it);
3. generates a test CA and the Stalwart certificate, and makes GLPI trust the CA
   (the certificate is always checked in `SMTP+OAUTH` mode);
4. configures Stalwart with `stalwart-cli apply` (see `make-plan.php`);
5. installs the `e2e_testing` database and runs
   `tests/e2e/specs/Setup/smtp_oauth_stalwart.spec.isolated.ts` with Playwright;
6. removes the containers (`KEEP=1` keeps them, GLPI is then exposed on
   `http://localhost:8090`, or `GLPI_PORT`).

Extra arguments are given to `playwright test`, e.g. `run.sh --reporter=line`.

Images can be changed with `PHP_IMAGE`, `DB_IMAGE`, `STALWART_IMAGE` and
`STALWART_CLI_IMAGE`.

## How it works

GLPI only proposes the Azure and Google providers, but it uses any class
implementing `Glpi\Mail\SMTP\OauthProvider\ProviderInterface`. The tests use
`Glpi\Tests\Mail\SMTP\StalwartOauthProvider` (see `tests/src/`), a generic
OAuth provider using the Stalwart endpoints, that is added to the provider
dropdown by the test itself.

The test reads the SMTP transcript displayed by the "Send a test email to the
administrator" button and decodes the `AUTH XOAUTH2` command to check the
`user` value actually sent by GLPI.

Note: Stalwart identifies the account from the access token and ignores the
`user` value of `AUTH XOAUTH2`, unlike Microsoft 365 that rejects a value that
does not match the account (see #18796). This is why the test checks the value sent by GLPI
instead of relying on a server rejection.
