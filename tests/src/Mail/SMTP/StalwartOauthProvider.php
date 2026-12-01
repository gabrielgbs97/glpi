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

namespace Glpi\Tests\Mail\SMTP;

use Glpi\Mail\SMTP\OauthProvider\ProviderInterface;
use League\OAuth2\Client\Provider\GenericProvider;

/**
 * SMTP OAuth provider targeting the built-in OAuth 2.0 / OpenID Connect server of Stalwart.
 *
 * It is only used by the E2E tests (see `tests/e2e/stalwart/`), to test the SMTP XOAUTH2
 * authentication against a real mail server without relying on an external identity provider.
 */
final class StalwartOauthProvider extends GenericProvider implements ProviderInterface
{
    public function __construct(array $options = [], array $collaborators = [])
    {
        $base_url = rtrim($options['base_url'] ?? 'https://mail.example.org', '/');

        $options += [
            'urlAuthorize'            => $base_url . '/login',
            'urlAccessToken'          => $base_url . '/auth/token',
            'urlResourceOwnerDetails' => $base_url . '/auth/userinfo',
            'scopes'                  => [
                'openid',
                'offline_access',
                'urn:ietf:params:oauth:scope:mail',
            ],
            'scopeSeparator'          => ' ',
        ];

        parent::__construct($options, $collaborators);
    }

    public static function getName(): string
    {
        return 'Stalwart (E2E tests)';
    }

    public static function getAdditionalParameters(): array
    {
        return [];
    }
}
