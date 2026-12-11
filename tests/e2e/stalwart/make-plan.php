<?php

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

/**
 * Generates the Stalwart configuration plan used by the E2E tests (see `run.sh`).
 *
 * Usage: php make-plan.php <certificates directory> <GLPI SMTP OAuth callback URL>
 *
 * The plan is written on the standard output, using the NDJSON format expected
 * by the `stalwart-cli apply` command.
 */

if ($argc !== 3) {
    fwrite(STDERR, "Usage: php make-plan.php <certificates directory> <callback URL>\n");
    exit(1);
}

[, $certs_dir, $callback_url] = $argv;

$operations = [
    [
        '@type'   => 'upsert',
        'object'  => 'Domain',
        'matchOn' => ['name'],
        'value'   => [
            'domain' => [
                'name'                  => 'example.org',
                'certificateManagement' => ['@type' => 'Manual'],
                'dkimManagement'        => ['@type' => 'Manual'],
                'dnsManagement'         => ['@type' => 'Manual'],
            ],
        ],
    ],
    [
        '@type'  => 'create',
        'object' => 'Certificate',
        'value'  => [
            'certificate' => [
                'certificate' => ['@type' => 'Text', 'value' => file_get_contents($certs_dir . '/stalwart.crt')],
                'privateKey'  => ['@type' => 'Text', 'secret' => file_get_contents($certs_dir . '/stalwart.key')],
            ],
        ],
    ],
    [
        '@type'  => 'update',
        'object' => 'SystemSettings',
        'value'  => [
            'defaultHostname'      => 'mail.example.org',
            'defaultDomainId'      => '#domain',
            'defaultCertificateId' => '#certificate',
        ],
    ],
    [
        '@type'   => 'upsert',
        'object'  => 'NetworkListener',
        'matchOn' => ['name'],
        'value'   => [
            // OAuth endpoints, the issuer is `https://mail.example.org`
            'https' => [
                'name'        => 'https',
                'protocol'    => 'http',
                'bind'        => ['[::]:443' => true],
                'implicitTls' => true,
            ],
            // Management API, used by `stalwart-cli`
            'http' => [
                'name'     => 'http',
                'protocol' => 'http',
                'bind'     => ['[::]:8080' => true],
            ],
            // SMTP submission with STARTTLS, XOAUTH2 is only offered over TLS
            'submission' => [
                'name'     => 'submission',
                'protocol' => 'smtp',
                'bind'     => ['[::]:587' => true],
                'useTls'   => true,
            ],
        ],
    ],
    [
        // `suport@example.org` is the primary address, returned in the `email` claim.
        // `glpi@example.org` is an alias that can be used to sign in, like an Entra ID UPN
        // that differs from the primary SMTP address.
        '@type'   => 'upsert',
        'object'  => 'Account',
        'matchOn' => ['name'],
        'value'   => [
            'account' => [
                '@type'       => 'User',
                'name'        => 'suport',
                'domainId'    => '#domain',
                'credentials' => (object) ['0' => ['@type' => 'Password', 'secret' => 'suport-e2e-pass']],
                'roles'       => ['@type' => 'User'],
            ],
        ],
    ],
    [
        // Aliases can not be defined when the account is created.
        '@type'  => 'update',
        'object' => 'Account',
        'id'     => '#account',
        'value'  => [
            'aliases' => (object) ['0' => ['name' => 'glpi', 'domainId' => '#domain', 'enable' => true]],
        ],
    ],
    [
        // Another account, used to check that the authorized account can be changed.
        '@type'   => 'upsert',
        'object'  => 'Account',
        'matchOn' => ['name'],
        'value'   => [
            'other' => [
                '@type'       => 'User',
                'name'        => 'other',
                'domainId'    => '#domain',
                'credentials' => (object) ['0' => ['@type' => 'Password', 'secret' => 'other-e2e-pass']],
                'roles'       => ['@type' => 'User'],
            ],
        ],
    ],
    [
        '@type'   => 'upsert',
        'object'  => 'OAuthClient',
        'matchOn' => ['clientId'],
        'value'   => [
            'client' => [
                'clientId'     => 'glpi-e2e',
                'secret'       => 'glpi-e2e-secret',
                'redirectUris' => [$callback_url => true],
                'grantTypes'   => ['authorizationCode' => true, 'refreshToken' => true],
                'scopes'       => ['mail' => true],
            ],
        ],
    ],
];

// Note: Stalwart lists are maps indexed by position, hence the `(object)` casts above.
foreach ($operations as $operation) {
    echo json_encode($operation, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
}
