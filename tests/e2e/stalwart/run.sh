#!/bin/bash
#
# Runs the SMTP+OAUTH E2E tests against a Stalwart mail server.
# See README.md in this directory.
#
# Usage: tests/e2e/stalwart/run.sh [playwright options]
#
set -e -u -o pipefail

ENGINE="${CONTAINER_ENGINE:-podman}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
WORK_DIR="$SCRIPT_DIR/.work"

PREFIX="${E2E_PREFIX:-glpi-stalwart-e2e-$(basename "$ROOT_DIR")}"
NETWORK="$PREFIX"
DB_CONTAINER="$PREFIX-db"
APP_CONTAINER="$PREFIX-app"
STALWART_CONTAINER="$PREFIX-stalwart"
STALWART_VOLUME="$PREFIX-stalwart-data"

PHP_IMAGE="${PHP_IMAGE:-ghcr.io/glpi-project/githubactions-php-apache:8.3}"
PHP_PLATFORM="${PHP_PLATFORM:-linux/amd64}"
DB_IMAGE="${DB_IMAGE:-docker.io/library/mariadb:11.8}"
STALWART_IMAGE="${STALWART_IMAGE:-docker.io/stalwartlabs/stalwart:v1.2.2}"
STALWART_CLI_IMAGE="${STALWART_CLI_IMAGE:-docker.io/stalwartlabs/cli:2.0.1}"

STALWART_ADMIN_PASSWORD="admin-e2e-pass"
GLPI_URL="http://glpi:8090"

log() {
    echo -e "\n\033[1m==> $*\033[0m"
}

remove_containers() {
    $ENGINE rm -f "$APP_CONTAINER" "$STALWART_CONTAINER" "$DB_CONTAINER" > /dev/null 2>&1 || true
    $ENGINE volume rm -f "$STALWART_VOLUME" > /dev/null 2>&1 || true
    $ENGINE network rm "$NETWORK" > /dev/null 2>&1 || true
}

cleanup() {
    if [[ "${KEEP:-0}" = "1" ]]; then
        log "Containers kept (KEEP=1), GLPI is available on http://localhost:${GLPI_PORT:-8090}"
        return
    fi
    log "Removing containers"
    remove_containers
}

# Wait until the given command succeeds.
wait_for() {
    local description="$1"
    shift
    for _ in $(seq 1 60); do
        if "$@" > /dev/null 2>&1; then
            return 0
        fi
        sleep 2
    done
    echo "Timeout while waiting for $description" >&2
    exit 1
}

app_exec() {
    $ENGINE exec -w /var/www/glpi "$APP_CONTAINER" "$@"
}

stalwart_cli() {
    $ENGINE run --rm -i --network "$NETWORK" \
        -e STALWART_URL="http://$STALWART_CONTAINER:8080" \
        -e STALWART_USER=admin \
        -e STALWART_PASSWORD="$STALWART_ADMIN_PASSWORD" \
        "$STALWART_CLI_IMAGE" --no-color "$@"
}

start_stalwart() {
    $ENGINE rm -f "$STALWART_CONTAINER" > /dev/null 2>&1 || true
    $ENGINE run -d --name "$STALWART_CONTAINER" --network "$NETWORK" \
        --network-alias mail.example.org \
        -v "$WORK_DIR/stalwart-etc:/etc/stalwart" \
        -v "$STALWART_VOLUME:/var/lib/stalwart" \
        "$@" \
        "$STALWART_IMAGE" > /dev/null
}

trap cleanup EXIT

mkdir -p "$WORK_DIR/home" "$WORK_DIR/certs" "$WORK_DIR/stalwart-etc"

log "Starting containers"
remove_containers
$ENGINE network create "$NETWORK" > /dev/null
$ENGINE run -d --name "$DB_CONTAINER" --network "$NETWORK" --network-alias db \
    -e MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=yes \
    "$DB_IMAGE" > /dev/null
# The PHP image runs Apache as an unprivileged user on the ports 80 and 8090.
$ENGINE run -d --name "$APP_CONTAINER" --platform "$PHP_PLATFORM" --network "$NETWORK" --network-alias glpi \
    --sysctl net.ipv4.ip_unprivileged_port_start=0 \
    -p "${GLPI_PORT:-8090}:8090" \
    -v "$ROOT_DIR:/var/www/glpi" \
    -v "$WORK_DIR/home:/home/www-data" \
    "$PHP_IMAGE" > /dev/null

if [[ ! -d "$ROOT_DIR/vendor" || ! -d "$ROOT_DIR/node_modules" || "${BUILD:-0}" = "1" ]]; then
    log "Building dependencies"
    app_exec .github/actions/init_build.sh
fi

log "Generating the TLS certificates of Stalwart"
app_exec bash -c '
    set -e
    cd tests/e2e/stalwart/.work/certs
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=GLPI E2E Test CA" \
        -keyout ca.key -out ca.crt 2> /dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=mail.example.org" \
        -keyout stalwart.key -out stalwart.csr 2> /dev/null
    printf "subjectAltName=DNS:mail.example.org\nextendedKeyUsage=serverAuth\n" > ext.cnf
    openssl x509 -req -in stalwart.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 30 \
        -extfile ext.cnf -out stalwart.crt 2> /dev/null
'
# GLPI must trust the Stalwart certificate: the certificate is always checked in SMTP+OAUTH mode.
$ENGINE cp "$WORK_DIR/certs/ca.crt" "$APP_CONTAINER:/usr/local/share/ca-certificates/glpi-e2e-ca.crt"
$ENGINE exec -u root "$APP_CONTAINER" update-ca-certificates > /dev/null

log "Configuring Stalwart"
app_exec php tests/e2e/stalwart/make-plan.php tests/e2e/stalwart/.work/certs \
    "$GLPI_URL/front/smtp_oauth2_callback.php" > "$WORK_DIR/plan.ndjson"
echo '{"@type":"RocksDb","path":"/var/lib/stalwart/"}' > "$WORK_DIR/stalwart-etc/config.json"
$ENGINE volume create "$STALWART_VOLUME" > /dev/null
# The recovery mode exposes the management API without any other configuration.
start_stalwart -e STALWART_RECOVERY_MODE=1 -e STALWART_RECOVERY_ADMIN="admin:$STALWART_ADMIN_PASSWORD"
wait_for "Stalwart management API" stalwart_cli query Domain
stalwart_cli apply --stdin < "$WORK_DIR/plan.ndjson"
start_stalwart

log "Installing the GLPI E2E database"
wait_for "MariaDB" $ENGINE exec "$DB_CONTAINER" mariadb-admin ping -uroot --silent
app_exec bin/console database:install \
    --ansi --no-interaction --force --reconfigure \
    --db-name=glpi_e2e --db-host=db --db-user=root --db-password="" \
    --strict-configuration --env=e2e_testing
app_exec bin/console config:set url_base "$GLPI_URL" --env=e2e_testing

log "Waiting for services"
wait_for "Stalwart" app_exec curl -sf https://mail.example.org/.well-known/openid-configuration
# The first requests are slow (cache warmup), especially when the PHP image is emulated.
wait_for "GLPI" app_exec curl -sf -o /dev/null http://localhost:8090/
app_exec curl -s -o /dev/null http://localhost:8090/front/central.php || true

log "Running Playwright tests"
PLAYWRIGHT_VERSION="$(sed -n 's/^ *"version": "\(.*\)",$/\1/p' "$ROOT_DIR/node_modules/@playwright/test/package.json")"
set +e
$ENGINE run --rm --network "$NETWORK" \
    -v "$ROOT_DIR:/glpi" -w /glpi \
    -e E2E_BASE_URL="$GLPI_URL" \
    -e STALWART_E2E=1 \
    "mcr.microsoft.com/playwright:v$PLAYWRIGHT_VERSION-noble" \
    npx playwright test -c playwright.isolated.config.ts \
        tests/e2e/specs/Setup/smtp_oauth_stalwart.spec.isolated.ts "$@"
status=$?
set -e

exit $status
