#!/bin/sh
set -eu
umask 077

# @release

ROOT=/opt/marquekey
ENV_FILE=$ROOT/.env
OPTIONS_FILE=$ROOT/installer.env
COMPOSE_FILE=$ROOT/compose.yml
CADDY_FILE=$ROOT/Caddyfile
DOCKER_DIR=$ROOT/.docker
BACKUP_DIR=$ROOT/backups
RESTORE_DIR=$ROOT/restore
RESTORE_MARKER=$ROOT/restore.pending
LOCK_DIR=$ROOT/.lock
ROTATION_FILE=$ROOT/kek-rotation
SELF=$ROOT/marquekey.sh
UPDATE_DIR=$ROOT/update
UPDATE_REQUESTS=$UPDATE_DIR/requests
UPDATE_CLAIMED=$UPDATE_DIR/claimed
UPDATE_STATUS_DIR=$UPDATE_DIR/status
UPDATE_DUMPS=$UPDATE_DIR/dumps
ADMIN_ERRORS=$UPDATE_DIR/admin-errors.log
STATUS_FILE=$UPDATE_STATUS_DIR/status.json
HOST_FILE=$UPDATE_STATUS_DIR/host.json
UNIT_DIR=/etc/systemd/system
SYSTEMD_RUN=/run/systemd/system
UPDATE_UNIT=marquekey-update.service
ROLLBACK_MIN_VERSION=0.0.0
REQUEST_MAX_BYTES=4096
# @constants
POST_STEPS_FAILED=10
WRAPPER=/usr/local/bin/marquekey-admin
SERVER_UID=10001
COSIGN_UID=65532
SERVER_PORT=4100
ASK_PORT=5555
COSIGN_LOG_LINES=20
WAIT_ATTEMPTS=90
WAIT_SECONDS=2
REGISTRY=ghcr.io
DOCKER_MIN_MAJOR=24
SECRET_MIN_LENGTH=40
OWNER_LOGIN=marquekey
RUNTIME_LOGIN=marquekey_app

ASSUME_YES=0
DOMAIN=""
HOSTS=""
PUBLIC_URL=""
WITH_CADDY=""
PUBLIC_PORT=""
REGISTRY_TOKEN=""
REGISTRY_TOKEN_FILE=""
REGISTRY_USER="marquekey"
RECOVERY_KEY=""
REPLACE=0
DATABASE_URL_OPTION=""
HOLDS_LOCK=0
TEMP_DIR=""
COSIGN_DIR=""
JOINING=0
ROOT_IS_NEW=0
ENV_SAVED=0
PREVIOUS_CADDY=""
AWAITING_CONFIRMATION=0
HA_NODE=""
HOST_OVERRIDES=""
STATUS_TARGET=""
U_ID=""
U_KEY=""
U_SOURCE=console
U_FROM=""
U_TO=""
U_STARTED=""
U_WARNINGS=""
U_STEP=""
U_DUMP=""

say() {
  printf '%s\n' "$*" >&2
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

step() {
  printf '==> %s\n' "$*" >&2
}

is_host() {
  case "$1" in
    '' | *[!a-z0-9.-]*) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
}

is_public_url() {
  case "$1" in
    '' | *[!a-z0-9.:/-]*) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^(https://[a-z0-9-]+(\.[a-z0-9-]+)*|http://(localhost|127\.0\.0\.1))(:[1-9][0-9]{0,4})?$' || return 1
  port=${1##*:}
  case "$port" in
    *[!0-9]* | '') return 0 ;;
  esac
  [ "$port" -le 65535 ]
}

is_database_url() {
  case "$1" in
    *[!A-Za-z0-9@:/._~%?\&=,+-]*) return 1 ;;
    postgres://?* | postgresql://?*) return 0 ;;
  esac
  return 1
}

is_local_url() {
  case "$1" in
    http://localhost | http://localhost:* | http://127.0.0.1 | http://127.0.0.1:*) return 0 ;;
  esac
  return 1
}

checked_secret() {
  [ "${#1}" -ge "$SECRET_MIN_LENGTH" ] || fail "could not generate a secret from /dev/urandom"
  printf '%s' "$1"
}

random_hex() {
  checked_secret "$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
}

random_base64() {
  checked_secret "$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
}

env_value() {
  [ -f "$2" ] || return 0
  sed -n "s/^$1=//p" "$2" | tail -n 1
}

write_private() {
  target=$1
  tmp="$target.tmp.$$"
  cat >"$tmp"
  chmod 600 "$tmp"
  sync "$tmp" 2>/dev/null || sync
  mv -f "$tmp" "$target"
}

restore_previous_env() {
  [ "$ENV_SAVED" = 1 ] || return 0
  ENV_SAVED=0
  [ ! -f "$ENV_FILE.previous" ] || mv -f "$ENV_FILE.previous" "$ENV_FILE"
}

cleanup() {
  close_abandoned_confirmation
  restore_previous_env
  [ "$JOINING" != 1 ] || undo_join
  [ -z "$TEMP_DIR" ] || rm -rf "$TEMP_DIR"
  if [ "$HOLDS_LOCK" = 1 ]; then
    [ -n "${MARQUEKEY_UPDATE_MODE:-}" ] || rm -f "$ADMIN_ERRORS"
    rm -rf "$LOCK_DIR"
  fi
}

close_abandoned_confirmation() {
  [ "$AWAITING_CONFIRMATION" = 1 ] || return 0
  AWAITING_CONFIRMATION=0
  write_status failed "" interrupted "The update was not confirmed; nothing changed"
}

trap cleanup EXIT
trap 'exit 130' INT TERM
trap 'exit 129' HUP

take_lock() {
  mkdir -p "$ROOT"
  holder=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && [ "$holder" = "${MARQUEKEY_LOCK_OWNER:-}" ]; then
    return 0
  fi
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    holder=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
    if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
      fail "another marquekey-admin command (process $holder) is changing this instance; wait for it to finish and run this again"
    fi
    say "Removing the lock of process ${holder:-unknown}, which is no longer running."
    rm -rf "$LOCK_DIR"
    mkdir "$LOCK_DIR" 2>/dev/null || fail "another marquekey-admin command took the lock first; run this again"
  fi
  HOLDS_LOCK=1
  printf '%s\n' "$$" >"$LOCK_DIR/pid"
}

version_number() {
  printf '%s' "$1" | awk -F. '{ printf "%05d%05d%05d", $1, $2, $3 }'
}

docker_cmd() {
  DOCKER_CONFIG="$DOCKER_DIR" docker "$@"
}

compose() {
  docker_cmd compose --project-name marquekey --project-directory "$ROOT" -f "$COMPOSE_FILE" "$@"
}

admin_in_container() {
  compose exec -T server marquekey-admin "$@"
}

admin_in_fresh_container() {
  compose run --rm -T server marquekey-admin "$@"
}

wait_until() {
  attempt=0
  until "$@" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt "$WAIT_ATTEMPTS" ] || return 1
    sleep "$WAIT_SECONDS"
  done
}

server_answers() {
  curl -fsS "http://127.0.0.1:$SERVER_PORT/readyz"
}

postgres_answers() {
  compose exec -T postgres pg_isready -U marquekey -d marquekey
}

confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  if ! (: </dev/tty) 2>/dev/null; then
    fail "there is no terminal to confirm; run again with --yes"
  fi
  printf '%s [y/N] ' "$1" >/dev/tty
  read -r answer </dev/tty || answer=""
  case "$answer" in
    y | Y | yes | YES) return 0 ;;
  esac
  fail "nothing changed"
}

add_problem() {
  problems="$problems
- $1"
}

check_docker() {
  if ! docker info >/dev/null 2>&1; then
    add_problem "start Docker: docker info fails"
    return 0
  fi
  major=$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)
  case "$major" in
    '' | *[!0-9]*) add_problem "Docker did not report its version" ;;
    *) [ "$major" -ge "$DOCKER_MIN_MAJOR" ] || add_problem "Docker Engine $major is too old: Marquekey needs $DOCKER_MIN_MAJOR or later" ;;
  esac
  docker compose version >/dev/null 2>&1 || add_problem "install the Docker Compose plugin (docker compose)"
}

check_requirements() {
  problems=""
  [ "$(id -u)" = 0 ] || add_problem "run it as root (for example with sudo)"
  if command -v docker >/dev/null 2>&1; then
    check_docker
  else
    add_problem "install Docker Engine $DOCKER_MIN_MAJOR or later: https://docs.docker.com/engine/install/"
  fi
  command -v curl >/dev/null 2>&1 || add_problem "install curl"
  if [ -n "$problems" ]; then
    printf 'error: this server cannot run Marquekey %s:%s\nNothing changed.\n' "$VERSION" "$problems" >&2
    exit 1
  fi
}

load_options() {
  [ -n "$DOMAIN" ] || DOMAIN=$(env_value DOMAIN "$OPTIONS_FILE")
  [ -n "$HOSTS" ] || HOSTS=$(env_value HOSTS "$OPTIONS_FILE")
  [ -n "$WITH_CADDY" ] || WITH_CADDY=$(env_value CADDY "$OPTIONS_FILE")
  if [ -z "$WITH_CADDY" ]; then
    if [ -n "$DOMAIN" ]; then WITH_CADDY=yes; else WITH_CADDY=no; fi
  fi
  if [ "$WITH_CADDY" = yes ] && [ -z "$DOMAIN" ]; then
    fail "Caddy needs --domain"
  fi
  [ -n "$PUBLIC_PORT" ] || PUBLIC_PORT=$(env_value PUBLIC_PORT "$OPTIONS_FILE")
  [ "$PUBLIC_PORT" = no ] || PUBLIC_PORT=yes
  [ -z "$DOMAIN" ] || is_host "$DOMAIN" || fail "the domain $DOMAIN is not a host name"
  for host in $HOSTS; do
    is_host "$host" || fail "--host $host is not a host name"
  done
  if [ -z "$PUBLIC_URL" ]; then
    if [ -n "$DOMAIN" ]; then PUBLIC_URL="https://$DOMAIN"; else PUBLIC_URL=$(env_value MARQUEKEY_PUBLIC_URL "$ENV_FILE"); fi
  fi
  [ -n "$PUBLIC_URL" ] || PUBLIC_URL="http://localhost:$SERVER_PORT"
  is_public_url "$PUBLIC_URL" || fail "the public URL $PUBLIC_URL must be https://<host> (http only for localhost)"
}

registry_login() {
  mkdir -p "$DOCKER_DIR"
  chmod 700 "$DOCKER_DIR"
  token=$REGISTRY_TOKEN
  if [ -n "$REGISTRY_TOKEN_FILE" ]; then
    [ -r "$REGISTRY_TOKEN_FILE" ] || fail "cannot read the token file $REGISTRY_TOKEN_FILE"
    token=$(cat "$REGISTRY_TOKEN_FILE")
  fi
  [ -n "$token" ] || return 0
  step "Signing in to $REGISTRY with the read-only token"
  printf '%s' "$token" | docker_cmd login --username "$REGISTRY_USER" --password-stdin "$REGISTRY" >/dev/null ||
    fail "the registry refused the token"
  chmod 600 "$DOCKER_DIR/config.json" 2>/dev/null || true
}

ensure_temp_dir() {
  if [ -z "$TEMP_DIR" ] || [ ! -d "$TEMP_DIR" ]; then
    TEMP_DIR=$(mktemp -d)
  fi
}

stage_for_cosign() {
  ensure_temp_dir
  COSIGN_DIR=$TEMP_DIR/cosign
  rm -rf "$COSIGN_DIR"
  mkdir -p "$COSIGN_DIR/docker" "$COSIGN_DIR/blob"
  [ ! -f "$DOCKER_DIR/config.json" ] || cp "$DOCKER_DIR/config.json" "$COSIGN_DIR/docker/config.json"
  for file in "$@"; do
    cp "$file" "$COSIGN_DIR/blob/"
  done
  chown -R "$COSIGN_UID:$COSIGN_UID" "$COSIGN_DIR"
  chmod -R u=rwX,go= "$COSIGN_DIR"
}

cosign() {
  if output=$(docker_cmd run --rm --user "$COSIGN_UID:$COSIGN_UID" -e DOCKER_CONFIG=/cosign/docker \
    -v "$COSIGN_DIR:/cosign:ro" "$COSIGN_IMAGE" "$@" 2>&1); then
    rm -rf "$COSIGN_DIR"
    return 0
  fi
  rm -rf "$COSIGN_DIR"
  printf '%s\n' "$output" | tail -n "$COSIGN_LOG_LINES" | redact | sed 's/^/cosign: /' >&2
  return 1
}

verify_image_signature() {
  stage_for_cosign
  cosign verify --certificate-identity-regexp "$SIGNER_IDENTITY" --certificate-oidc-issuer "$SIGNER_ISSUER" "$1"
}

verify_image() {
  step "Verifying the signature of $SERVER_IMAGE"
  docker_cmd pull --quiet "$SERVER_IMAGE" >/dev/null || fail "could not download $SERVER_IMAGE"
  if ! verify_image_signature "$SERVER_IMAGE"; then
    fail "the image $SERVER_IMAGE is not signed by the release workflow of Marquekey; nothing was installed"
  fi
}

tag_identity() {
  printf '%s%s' "$SIGNER_TAG_PREFIX" "$1"
}

verify_installer() {
  stage_for_cosign "$1/install.sh" "$1/install.sh.sigstore.json"
  cosign verify-blob --bundle /cosign/blob/install.sh.sigstore.json \
    --certificate-identity "$(tag_identity "$2")" --certificate-oidc-issuer "$SIGNER_ISSUER" \
    /cosign/blob/install.sh
}

write_env() {
  kek=$(env_value MARQUEKEY_KEK "$ENV_FILE")
  previous=$(env_value MARQUEKEY_KEK_PREVIOUS "$ENV_FILE")
  session=$(env_value MARQUEKEY_SESSION_SECRET "$ENV_FILE")
  store=$(env_value MARQUEKEY_STORE_SECRET "$ENV_FILE")
  password=$(env_value POSTGRES_PASSWORD "$ENV_FILE")
  ask=$(env_value MARQUEKEY_TLS_ASK_SECRET "$ENV_FILE")
  database=$(env_value DATABASE_URL "$ENV_FILE")
  migration=$(env_value DATABASE_MIGRATION_URL "$ENV_FILE")
  [ -n "$kek" ] || kek=$(random_base64)
  [ -n "$session" ] || session=$(random_hex)
  [ -n "$store" ] || store=$(random_hex)
  [ -n "$password" ] || password=$(random_hex)
  [ -n "$ask" ] || ask=$(random_hex)
  [ -n "$database" ] || database=$(own_database_url "$OWNER_LOGIN" "$password")
  {
    printf 'DATABASE_URL=%s\n' "$database"
    [ -z "$migration" ] || printf 'DATABASE_MIGRATION_URL=%s\n' "$migration"
    printf 'POSTGRES_PASSWORD=%s\n' "$password"
    printf 'MARQUEKEY_KEK=%s\n' "$kek"
    [ -z "$previous" ] || printf 'MARQUEKEY_KEK_PREVIOUS=%s\n' "$previous"
    printf 'MARQUEKEY_SESSION_SECRET=%s\n' "$session"
    printf 'MARQUEKEY_STORE_SECRET=%s\n' "$store"
    printf 'MARQUEKEY_PUBLIC_URL=%s\n' "$PUBLIC_URL"
    printf 'MARQUEKEY_TLS_ASK_SECRET=%s\n' "$ask"
  } | write_private "$ENV_FILE"
  separate_runtime_login
}

own_database_url() {
  printf 'postgres://%s:%s@postgres:5432/marquekey' "$1" "$2"
}

separate_runtime_login() {
  [ -z "$(env_value DATABASE_MIGRATION_URL "$ENV_FILE")" ] || return 0
  owner_url=$(own_database_url "$OWNER_LOGIN" "$(env_value POSTGRES_PASSWORD "$ENV_FILE")")
  [ "$(env_value DATABASE_URL "$ENV_FILE")" = "$owner_url" ] || return 0
  set_env_line DATABASE_MIGRATION_URL "$owner_url"
  set_env_line DATABASE_URL "$(own_database_url "$RUNTIME_LOGIN" "$(random_hex)")"
}

unset_env_line() {
  { grep -v "^$1=" "$ENV_FILE" || true; } | write_private "$ENV_FILE"
}

set_keks() {
  {
    grep -v -e '^MARQUEKEY_KEK=' -e '^MARQUEKEY_KEK_PREVIOUS=' "$ENV_FILE" || true
    printf 'MARQUEKEY_KEK=%s\n' "$1"
    [ -z "$2" ] || printf 'MARQUEKEY_KEK_PREVIOUS=%s\n' "$2"
  } | write_private "$ENV_FILE"
}

set_env_line() {
  {
    grep -v "^$1=" "$ENV_FILE" || true
    printf '%s=%s\n' "$1" "$2"
  } | write_private "$ENV_FILE"
}

host_range() {
  case "$1" in
    UPDATE_KEEP_DUMPS) echo "3 1 10" ;;
    UPDATE_DUMP_MAX_DAYS) echo "30 1 365" ;;
    UPDATE_SPACE_FACTOR) echo "2 1 5" ;;
    UPDATE_LOCK_WAIT_SECONDS) echo "600 60 3600" ;;
    UPDATE_START_TIMEOUT_SECONDS) echo "$START_TIMEOUT_DEFAULT $START_TIMEOUT_MIN $START_TIMEOUT_MAX" ;;
    *) return 1 ;;
  esac
}

HOST_KEYS="UPDATE_KEEP_DUMPS UPDATE_DUMP_MAX_DAYS UPDATE_SPACE_FACTOR UPDATE_LOCK_WAIT_SECONDS UPDATE_START_TIMEOUT_SECONDS"

clamp() {
  value=$1
  case "$value" in '' | *[!0-9]* | 0?*) value=$2 ;; esac
  [ "${#value}" -le 6 ] || value=$4
  [ "$value" -ge "$3" ] || value=$3
  [ "$value" -le "$4" ] || value=$4
  printf '%s' "$value"
}

host_value() {
  read -r default low high <<RANGE
$(host_range "$1")
RANGE
  value=$(printf '%s\n' "$HOST_OVERRIDES" | sed -n "s/^$1=//p" | tail -n 1)
  [ -n "$value" ] || value=$(env_value "$1" "$OPTIONS_FILE")
  clamp "$value" "$default" "$low" "$high"
}

write_options() {
  [ -n "$HA_NODE" ] || HA_NODE=$(env_value HA "$OPTIONS_FILE")
  [ -n "$PUBLIC_PORT" ] || PUBLIC_PORT=$(env_value PUBLIC_PORT "$OPTIONS_FILE")
  {
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'HOSTS=%s\n' "$HOSTS"
    printf 'CADDY=%s\n' "$WITH_CADDY"
    printf 'PUBLIC_PORT=%s\n' "$PUBLIC_PORT"
    printf 'PROXY_HOPS_CADDY=%s\n' "$PREVIOUS_CADDY"
    printf 'HA=%s\n' "$HA_NODE"
    for key in $HOST_KEYS; do
      printf '%s=%s\n' "$key" "$(host_value "$key")"
    done
  } | write_private "$OPTIONS_FILE"
}

has_own_postgres() {
  case "$(env_value DATABASE_URL "$ENV_FILE")" in
    *@postgres:5432/*) return 0 ;;
  esac
  return 1
}

write_postgres_service() {
  cat <<YAML
  postgres:
    image: $POSTGRES_IMAGE
    restart: unless-stopped
    environment:
      POSTGRES_USER: marquekey
      POSTGRES_DB: marquekey
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes:
      - postgres:/var/lib/postgresql
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "marquekey", "-d", "marquekey"]
      interval: 2s
      retries: 60
YAML
}

write_compose() {
  if [ "$WITH_CADDY" = yes ] || [ "$PUBLIC_PORT" = no ] || is_local_url "$PUBLIC_URL"; then bind="127.0.0.1:$SERVER_PORT:$SERVER_PORT"; else bind="$SERVER_PORT:$SERVER_PORT"; fi
  [ ! -f "$COMPOSE_FILE" ] || cp "$COMPOSE_FILE" "$COMPOSE_FILE.previous"
  {
    printf 'name: marquekey\nservices:\n'
    if has_own_postgres; then
      write_postgres_service
    fi
    cat <<YAML
  server:
    image: $SERVER_IMAGE
    command: ["marquekey-server", "all"]
    restart: unless-stopped
    env_file: .env
YAML
    if has_own_postgres; then
      printf '    depends_on:\n      postgres:\n        condition: service_healthy\n'
    fi
    cat <<YAML
    ports:
      - "$bind"
    volumes:
      - ./backups:/var/lib/marquekey/backups
      - ./update/requests:/var/lib/marquekey/update/requests
      - ./update/status:/var/lib/marquekey/update/status:ro
YAML
    if [ "$WITH_CADDY" = yes ]; then
      cat <<YAML
  caddy:
    image: $CADDY_IMAGE
    restart: unless-stopped
    depends_on:
      - server
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
YAML
    fi
    if has_own_postgres || [ "$WITH_CADDY" = yes ]; then printf 'volumes:\n'; fi
    if has_own_postgres; then printf '  postgres:\n'; fi
    [ "$WITH_CADDY" != yes ] || printf '  caddy_data:\n  caddy_config:\n'
  } | write_private "$COMPOSE_FILE"
}

write_caddyfile() {
  if [ "$WITH_CADDY" != yes ]; then
    rm -f "$CADDY_FILE"
    return 0
  fi
  ask=$(env_value MARQUEKEY_TLS_ASK_SECRET "$ENV_FILE")
  sites=$DOMAIN
  for host in $HOSTS; do sites="$sites, $host"; done
  cat <<CADDY | write_private "$CADDY_FILE"
{
	on_demand_tls {
		ask http://127.0.0.1:$ASK_PORT/v1/internal/tls-allowed
	}
}

(pq_tls) {
	tls {
		curves x25519mlkem768 x25519 secp256r1
	}
}

http://127.0.0.1:$ASK_PORT {
	bind 127.0.0.1
	reverse_proxy server:$SERVER_PORT {
		header_up marquekey-internal "$ask"
	}
}

$sites {
	import pq_tls
	reverse_proxy server:$SERVER_PORT
}

https:// {
	import pq_tls
	tls {
		on_demand
	}
	reverse_proxy server:$SERVER_PORT
}
CADDY
}

write_configuration() {
  write_options
  write_compose
  write_caddyfile
}

prepare_directories() {
  mkdir -p "$ROOT" "$BACKUP_DIR" "$UPDATE_REQUESTS" "$UPDATE_CLAIMED" "$UPDATE_STATUS_DIR" "$UPDATE_DUMPS"
  chmod 711 "$ROOT" "$UPDATE_DIR"
  chown "$SERVER_UID:$SERVER_UID" "$BACKUP_DIR" "$UPDATE_REQUESTS"
  chmod 700 "$BACKUP_DIR" "$UPDATE_REQUESTS" "$UPDATE_CLAIMED" "$UPDATE_DUMPS"
  chmod 755 "$UPDATE_STATUS_DIR"
}

mark_pending_restore() {
  [ -f "$RESTORE_MARKER" ] || return 0
  backup_id=$(env_value BACKUP_ID "$RESTORE_MARKER")
  created_at=$(env_value CREATED_AT "$RESTORE_MARKER")
  step "Pausing signing for the restore of $backup_id"
  admin_in_fresh_container backup mark-restored "$backup_id" "$created_at" >&2 ||
    fail "could not record the restore of $backup_id; the server stays stopped, run the command again"
  rm -f "$RESTORE_MARKER"
}

start_database() {
  if has_own_postgres; then
    compose up -d postgres >/dev/null || return 1
    wait_until postgres_answers || return 1
  fi
  mark_pending_restore
}

start_stack() {
  start_database || return 1
  compose up -d --remove-orphans "$@" >/dev/null || return 1
  wait_until server_answers
}

roll_back() {
  restore_previous_env
  [ -f "$COMPOSE_FILE.previous" ] || return 0
  say "The new version did not answer /readyz; going back to the previous compose file."
  mv -f "$COMPOSE_FILE.previous" "$COMPOSE_FILE"
  compose up -d --remove-orphans >/dev/null 2>&1 || true
}

remember_caddy_option() {
  if [ -f "$OPTIONS_FILE" ] && grep -q '^PROXY_HOPS_CADDY=' "$OPTIONS_FILE"; then
    PREVIOUS_CADDY=$(env_value PROXY_HOPS_CADDY "$OPTIONS_FILE")
  else
    PREVIOUS_CADDY=$(env_value CADDY "$OPTIONS_FILE")
  fi
}

proxy_hops_setting() {
  [ "$PREVIOUS_CADDY" != "$WITH_CADDY" ] || return 0
  [ -n "$PREVIOUS_CADDY" ] || [ "$1" = install ] || return 0
  if [ "$WITH_CADDY" = yes ]; then hops=1; else hops=0; fi
  printf ',{"name":"security.trustedProxyHops","value":%s}' "$hops"
}

admin_keeping_errors() {
  if admin_in_fresh_container "$@" 2>"$ADMIN_ERRORS"; then kept=0; else kept=1; fi
  cat "$ADMIN_ERRORS" >&2
  return "$kept"
}

apply_instance_settings() {
  env_value MARQUEKEY_TLS_ASK_SECRET "$ENV_FILE" | admin_keeping_errors tls-ask-secret set >/dev/null || return 1
  hosts_json=""
  for host in $HOSTS; do
    hosts_json="${hosts_json:+$hosts_json,}\"$host\""
  done
  printf '[{"name":"installer.hosts","value":[%s]}%s]\n' "$hosts_json" "$(proxy_hops_setting "$1")" |
    admin_keeping_errors settings apply-installer >/dev/null || return 1
  PREVIOUS_CADDY=$WITH_CADDY
  write_options
}

install_wrapper() {
  if [ "$0" != "$SELF" ]; then
    cp "$0" "$SELF.tmp"
    chmod 700 "$SELF.tmp"
    mv -f "$SELF.tmp" "$SELF"
  fi
  mkdir -p "$(dirname "$WRAPPER")"
  printf '#!/bin/sh\nexec sh %s admin "$@"\n' "$SELF" >"$WRAPPER.tmp"
  chmod 755 "$WRAPPER.tmp"
  mv -f "$WRAPPER.tmp" "$WRAPPER"
}

print_setup_link() {
  if link=$(admin_in_container setup-link 2>/dev/null); then
    printf '\nOpen this link to create the owner of the instance (it works once):\n%s\n' "$link"
  fi
}

print_summary() {
  printf '\nMarquekey %s answers at %s\n' "$VERSION" "$PUBLIC_URL"
  printf 'Only %s and the recovery key you save in the setup can recover the roots of this instance: keep both outside this server.\n' "$ENV_FILE"
}

parse_flags() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --yes | -y) ASSUME_YES=1 ;;
      --domain) DOMAIN=${2:-}; shift ;;
      --host)
        is_host "${2:-}" || fail "--host ${2:-} is not a host name"
        HOSTS="${HOSTS:+$HOSTS }$2"
        shift ;;
      --public-url) PUBLIC_URL=${2:-}; shift ;;
      --no-caddy) WITH_CADDY=no ;;
      --no-public-port) PUBLIC_PORT=no ;;
      --public-port) PUBLIC_PORT=yes ;;
      --registry-token)
        REGISTRY_TOKEN=${2:-}
        say "warning: a token on the command line shows in the process list; prefer --registry-token-file <path>"
        shift ;;
      --registry-token-file) REGISTRY_TOKEN_FILE=${2:-}; shift ;;
      --registry-user) REGISTRY_USER=${2:-}; shift ;;
      --recovery-key) RECOVERY_KEY=${2:-}; shift ;;
      --replace) REPLACE=1 ;;
      --database-url)
        is_database_url "${2:-}" || fail "--database-url must be a postgres:// URL"
        DATABASE_URL_OPTION=$2
        shift ;;
      *) fail "unknown option $1" ;;
    esac
    shift
  done
  [ -z "$DOMAIN" ] || is_host "$DOMAIN" || fail "--domain $DOMAIN is not a host name"
}

run_install() {
  if [ -n "${MARQUEKEY_UPDATE_MODE:-}" ]; then
    run_update_mode "$@"
  fi
  parse_flags "$@"
  no_database_url
  if [ -f "$ENV_FILE" ]; then
    installed=$(installed_version)
    if [ "$(version_number "$VERSION")" -gt "$(version_number "$installed")" ]; then
      if [ "$(version_number "$installed")" -lt "$(version_number "$MINIMUM_VERSION")" ]; then
        fail "$VERSION updates from $MINIMUM_VERSION or later; run the installer of $MINIMUM_VERSION first"
      fi
      run_update_from_installer "$@"
      return 0
    fi
    if [ "$(version_number "$VERSION")" -lt "$(version_number "$installed")" ]; then
      fail "this installer is $VERSION, older than the installed $installed; nothing changed. To go back, run: sudo marquekey-admin update rollback"
    fi
  fi
  check_requirements
  take_lock
  load_options
  remember_caddy_option
  if [ -f "$ENV_FILE" ]; then
    confirm "Update the Marquekey instance in $ROOT to $VERSION?"
  else
    confirm "Install Marquekey $VERSION in $ROOT?"
  fi
  mkdir -p "$ROOT"
  registry_login
  verify_image
  step "Writing $ROOT"
  prepare_directories
  if [ -f "$ENV_FILE" ]; then
    cp "$ENV_FILE" "$ENV_FILE.previous"
    ENV_SAVED=1
  fi
  write_env
  write_configuration
  step "Starting Marquekey $VERSION"
  if ! start_database || ! apply_instance_settings install; then
    roll_back
    fail "the settings of the installer were not applied and the server did not start; see: docker compose -p marquekey logs postgres"
  fi
  if ! start_stack; then
    roll_back
    fail "Marquekey did not become ready; see: docker compose -p marquekey logs server"
  fi
  rm -f "$COMPOSE_FILE.previous" "$ENV_FILE.previous"
  ENV_SAVED=0
  install_wrapper
  install_units || say "warning: the update units of systemd were not installed; update from the console"
  write_host_json
  print_summary
  print_setup_link
}

is_update_id() {
  case "$1" in
    iupd_*) ;;
    *) return 1 ;;
  esac
  body=${1#iupd_}
  case "$body" in *[!0-9A-HJKMNP-TV-Z]*) return 1 ;; esac
  [ "${#body}" -eq 26 ]
}

is_version() {
  printf '%s' "$1" | grep -Eq '^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$'
}

installed_version() {
  installed=$(sed -n "s/^VERSION='\([0-9.]*\)'$/\1/p" "$SELF" 2>/dev/null | head -n 1)
  is_version "$installed" || installed=0.0.0
  printf '%s' "$installed"
}

release_value() {
  sed -n "s/^$1='\([^']*\)'$/\1/p" "$2" | head -n 1
}

now_iso() {
  stamp=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)
  case "$stamp" in
    *N*) date -u +%Y-%m-%dT%H:%M:%SZ ;;
    *) printf '%s' "$stamp" ;;
  esac
}

random_update_id() {
  printf 'iupd_%s' "$(head -c 2048 /dev/urandom | tr -dc '0-9A-HJKMNP-TV-Z' | head -c 26)"
}

has_systemd() {
  [ -d "$SYSTEMD_RUN" ] && command -v systemctl >/dev/null 2>&1
}

redact() {
  awk -v envfile="$ENV_FILE" '
    BEGIN {
      while ((getline line < envfile) > 0) {
        value = substr(line, index(line, "=") + 1)
        if (length(value) >= 8) secrets[value] = 1
      }
    }
    {
      for (secret in secrets) {
        while ((at = index($0, secret)) > 0) $0 = substr($0, 1, at - 1) "[redacted]" substr($0, at + length(secret))
      }
      gsub(/:\/\/[^:\/@ ]+:[^@ ]+@/, "://[redacted]@")
      print
    }'
}

clean_message() {
  printf '%s' "$1" | redact | tr '\n\t' '  ' | tr -cd 'A-Za-z0-9 ._:,;/()=+@[]-' | cut -c "1-$MESSAGE_MAX_LENGTH" | sed 's/ *$//'
}

json_text() {
  if [ -z "$1" ]; then printf 'null'; else printf '"%s"' "$1"; fi
}

warnings_json() {
  list=""
  for warning in $U_WARNINGS; do
    list="${list:+$list,}\"$warning\""
  done
  printf '[%s]' "$list"
}

status_json() {
  message=$(clean_message "${10:-}")
  printf '{"schema":1,"updateId":%s,"consoleKey":%s,"source":"%s",' "$(json_text "$1")" "$(json_text "$2")" "$3"
  printf '"fromVersion":"%s","toVersion":"%s","status":"%s","step":%s,' "$4" "$5" "$7" "$(json_text "$8")"
  printf '"failureCode":%s,"failureMessage":%s,"warnings":%s,' "$(json_text "${9:-}")" "$(json_text "$message")" "$(warnings_json)"
  printf '"startedAt":"%s","updatedAt":"%s"}\n' "$6" "$(now_iso)"
}

write_json() {
  cat >"$1.tmp.$$"
  chmod 644 "$1.tmp.$$"
  mv -f "$1.tmp.$$" "$1"
}

write_status() {
  U_STEP=$2
  mkdir -p "$UPDATE_STATUS_DIR"
  status_json "$U_ID" "$U_KEY" "$U_SOURCE" "$U_FROM" "$U_TO" "$U_STARTED" "$1" "$2" "${3:-}" "${4:-}" |
    write_json "$STATUS_TARGET"
}

status_field() {
  sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$2" 2>/dev/null | head -n 1
}

finish_row() {
  if admin_in_fresh_container instance-update finish <"$1" >/dev/null 2>&1; then
    return 0
  fi
  say "The dashboard shows the result when the server starts."
}

write_host_json() {
  has_systemd || return 0
  [ -f "$ENV_FILE" ] || return 0
  mkdir -p "$UPDATE_STATUS_DIR"
  if has_own_postgres; then database=own; else database=external; fi
  if [ "$(env_value HA "$OPTIONS_FILE")" = yes ]; then ha=true; else ha=false; fi
  printf '{"schema":1,"unit":"marquekey-update","version":"%s","database":"%s","ha":%s,"seenAt":"%s"}\n' \
    "$(installed_version)" "$database" "$ha" "$(now_iso)" >"$HOST_FILE.tmp.$$"
  chmod 644 "$HOST_FILE.tmp.$$"
  mv -f "$HOST_FILE.tmp.$$" "$HOST_FILE"
}

write_unit() {
  cat >"$UNIT_DIR/$1.tmp"
  chmod 644 "$UNIT_DIR/$1.tmp"
  mv -f "$UNIT_DIR/$1.tmp" "$UNIT_DIR/$1"
}

install_units() {
  has_systemd || return 0
  mkdir -p "$UNIT_DIR"
  # @units
  systemctl daemon-reload &&
    systemctl enable marquekey-update-resume.service >/dev/null 2>&1 &&
    systemctl enable --now marquekey-update.path marquekey-update-heartbeat.timer >/dev/null 2>&1
}

unit_is_active() {
  has_systemd && systemctl is-active --quiet "$UPDATE_UNIT"
}

lock_is_free() {
  holder=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  [ -z "$holder" ] || [ "$holder" = "${MARQUEKEY_LOCK_OWNER:-}" ] || ! kill -0 "$holder" 2>/dev/null
}

wait_for_lock() {
  attempt=0
  attempts=$(($(host_value UPDATE_LOCK_WAIT_SECONDS) / WAIT_SECONDS))
  while [ -d "$LOCK_DIR" ] && ! lock_is_free; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt "$attempts" ] || return 1
    sleep "$WAIT_SECONDS"
  done
  take_lock
}

update_fail() {
  write_status failed "$U_STEP" "$1" "$2"
  finish_row "$STATUS_TARGET"
  write_host_json
  printf 'error: %s\n' "$(clean_message "$2")" >&2
  exit 1
}

dump_base() {
  printf '%s/%s' "$UPDATE_DUMPS" "$U_DUMP"
}

server_image_of() {
  awk '/^  server:$/ { inside = 1; next } /^  [a-z]/ { inside = 0 } inside && /^    image: / { print $2; exit }' "$1"
}

database_bytes() {
  compose exec -T postgres psql -At -U marquekey -d marquekey -c "select pg_database_size('marquekey')"
}

has_space_for_dump() {
  has_own_postgres || return 0
  bytes=$(database_bytes 2>/dev/null) || return 1
  case "$bytes" in '' | *[!0-9]*) return 1 ;; esac
  free=$(df -Pk "$UPDATE_DUMPS" | awk 'NR == 2 { print $4 }')
  [ "$((free * 1024))" -ge "$((bytes * $(host_value UPDATE_SPACE_FACTOR)))" ]
}

fetch_installer() {
  ensure_temp_dir
  FETCHED="$TEMP_DIR/install.sh"
  [ -n "$UPDATES_URL" ] || update_fail "${FETCH_FAILURE:-version_unavailable}" "This installation has no UPDATES_URL; run the installer of the version, as in curl -fsSL $INSTALLER_URL"
  curl -fsSL "$UPDATES_URL/$1/install.sh" -o "$TEMP_DIR/install.sh" 2>/dev/null ||
    update_fail "${FETCH_FAILURE:-version_unavailable}" "The origin of the updates does not publish the installer of $1"
  curl -fsSL "$UPDATES_URL/$1/install.sh.sigstore.json" -o "$TEMP_DIR/install.sh.sigstore.json" 2>/dev/null ||
    update_fail "${FETCH_FAILURE:-installer_unsigned}" "The installer of $1 has no signature"
  verify_installer "$TEMP_DIR" "$1" ||
    update_fail "${FETCH_FAILURE:-installer_unsigned}" "The installer of $1 is not signed by the release workflow of $RELEASE_REPOSITORY on the tag v$1"
}

check_installer() {
  next=$(release_value VERSION "$1")
  minimum=$(release_value MINIMUM_VERSION "$1")
  major=$(release_value POSTGRES_MAJOR "$1")
  [ "$next" = "$U_TO" ] || update_fail request_invalid "The installer names the version $next, not $U_TO"
  if [ "$(version_number "$next")" -le "$(version_number "$U_FROM")" ]; then
    update_fail version_not_newer "$next is not newer than the installed $U_FROM"
  fi
  if [ "$(version_number "$U_FROM")" -lt "$(version_number "${minimum:-0.0.0}")" ]; then
    update_fail below_minimum_version "Update to $minimum first: sudo marquekey-admin update --version $minimum"
  fi
  if [ "$major" != "$POSTGRES_MAJOR" ]; then
    update_fail postgres_major_changed "$next needs Postgres $major and this instance runs Postgres $POSTGRES_MAJOR"
  fi
  has_space_for_dump || update_fail not_enough_space "There is not enough free space in $UPDATE_DUMPS for the dump"
}

pull_images() {
  write_status running pulling
  for name in SERVER_IMAGE POSTGRES_IMAGE CADDY_IMAGE; do
    image=$(release_value "$name" "$1")
    docker_cmd pull --quiet "$image" >/dev/null 2>&1 || update_fail pull_failed "Could not download $image"
  done
  image=$(release_value SERVER_IMAGE "$1")
  if ! verify_image_signature "$image"; then
    update_fail image_unsigned "The image $image is not signed by the release workflow of Marquekey"
  fi
}

remove_dump() {
  rm -rf "$1.dump" "$1.files" "$1.meta" "$1.installer.sh"
}

dumps_by_age() {
  find "$UPDATE_DUMPS" -maxdepth 1 -name '*.meta' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-
}

apply_retention() {
  keep=$(host_value UPDATE_KEEP_DUMPS)
  days=$(host_value UPDATE_DUMP_MAX_DAYS)
  dumps_by_age | tail -n "+$((keep + 1))" | while IFS= read -r meta; do
    remove_dump "${meta%.meta}"
  done
  find "$UPDATE_DUMPS" -maxdepth 1 -name '*.meta' -mtime "+$days" | while IFS= read -r meta; do
    remove_dump "${meta%.meta}"
  done
}

save_files() {
  mkdir -p "$1.files"
  chmod 700 "$1.files"
  for file in "$COMPOSE_FILE" "$ENV_FILE" "$OPTIONS_FILE" "$CADDY_FILE"; do
    [ ! -f "$file" ] || cp -p "$file" "$1.files/"
  done
}

back_up_for_update() {
  write_status running backing_up
  if ! admin_in_container backup now >/dev/null 2>&1; then
    U_WARNINGS="$U_WARNINGS offsite_backup_failed"
    write_status running backing_up
  fi
  base=$(dump_base)
  {
    printf 'FROM=%s\nTO=%s\nUPDATE_ID=%s\nCONSOLE_KEY=%s\nDUMP_ID=%s\nCREATED_AT=%s\n' \
      "$U_FROM" "$U_TO" "$U_ID" "$U_KEY" "${U_DUMP#*-}" "$(now_iso)"
  } | write_private "$base.meta"
  save_files "$base"
  [ ! -f "$SELF" ] || cp -p "$SELF" "$base.installer.sh"
  compose stop server >/dev/null 2>&1 || true
  if ! has_own_postgres; then
    apply_retention
    return 0
  fi
  if ! compose exec -T postgres pg_dump -Fc -U marquekey marquekey >"$base.dump.partial" 2>/dev/null; then
    rm -f "$base.dump.partial"
    remove_dump "$base"
    start_stack >/dev/null 2>&1 || true
    update_fail backup_failed "The dump of the database failed. Nothing changed"
  fi
  chmod 600 "$base.dump.partial"
  mv -f "$base.dump.partial" "$base.dump"
  apply_retention
}

restore_dump() {
  compose up -d postgres >/dev/null 2>&1 || return 1
  wait_until postgres_answers || return 1
  compose exec -T postgres dropdb --force --if-exists -U marquekey marquekey >/dev/null 2>&1 &&
    compose exec -T postgres createdb -U marquekey marquekey >/dev/null 2>&1 &&
    compose exec -T postgres pg_restore --no-owner -U marquekey -d marquekey <"$1" >/dev/null 2>&1
}

put_back_files() {
  for file in "$COMPOSE_FILE" "$ENV_FILE" "$OPTIONS_FILE" "$CADDY_FILE"; do
    saved="$1.files/$(basename "$file")"
    if [ -f "$saved" ]; then
      cp -p "$saved" "$file" || return 1
    else
      rm -f "$file"
    fi
  done
}

last_server_error() {
  detail=$({ cat "$ADMIN_ERRORS" 2>/dev/null; compose logs --no-color --tail 200 server 2>/dev/null; } |
    sed -n "s/.*error: $MIGRATION_FAILURE_PREFIX//p" | tail -n 1)
  rm -f "$ADMIN_ERRORS"
  if [ -n "$detail" ]; then
    printf 'A migration of the database failed: %s' "$detail"
  else
    printf 'The new version did not start'
  fi
}

roll_back_update() {
  write_status running rolling_back
  base=$(dump_base)
  compose stop server >/dev/null 2>&1 || true
  if [ ! -f "$base.dump" ]; then
    update_fail migration_failed "The new version did not start; the server stays stopped. Restore the backup of your database and run: sudo marquekey-admin update rollback --files"
  fi
  reason=$(last_server_error)
  if ! restore_dump "$base.dump" || ! put_back_files "$base" || ! start_stack; then
    update_fail rollback_failed "The update failed and the previous version could not start. Run: sudo marquekey-admin update --resume"
  fi
  write_status rolled_back rolling_back migration_failed "$reason"
  finish_row "$STATUS_TARGET"
  write_host_json
  printf 'error: the update to %s failed and the instance went back to %s with its data\n' "$U_TO" "$U_FROM" >&2
  exit 1
}

start_timeout() {
  seconds=$(host_value UPDATE_START_TIMEOUT_SECONDS)
  if [ -n "${1:-}" ] && [ "$1" -lt "$seconds" ]; then seconds=$1; fi
  printf '%s' "$seconds"
}

run_new_installer() {
  write_status running migrating
  rm -f "$ADMIN_ERRORS"
  if MARQUEKEY_UPDATE_MODE=$2 MARQUEKEY_LOCK_OWNER=$(cat "$LOCK_DIR/pid") MARQUEKEY_UPDATE_ID=$U_ID MARQUEKEY_UPDATE_KEY=$U_KEY \
    MARQUEKEY_UPDATE_SOURCE=$U_SOURCE MARQUEKEY_UPDATE_FROM=$U_FROM MARQUEKEY_UPDATE_STARTED=$U_STARTED \
    MARQUEKEY_UPDATE_WARNINGS=$U_WARNINGS MARQUEKEY_UPDATE_TIMEOUT=$3 sh "$1" --yes >&2; then
    return 0
  else
    code=$?
  fi
  if [ "$code" = "$POST_STEPS_FAILED" ]; then
    U_WARNINGS="$U_WARNINGS post_steps_failed"
    return 0
  fi
  return 1
}

finish_succeeded() {
  write_status succeeded started
  if [ "$U_SOURCE" != rollback ] && [ -f "$(dump_base).meta" ]; then
    printf 'WARNINGS=%s\n' "$U_WARNINGS" >>"$(dump_base).meta"
  fi
  finish_row "$STATUS_TARGET"
  write_host_json
  rm -rf "$TEMP_DIR"
  printf 'Marquekey %s is running.\n' "$U_TO"
}

begin_update() {
  U_TO=$1
  U_FROM=$(installed_version)
  U_STARTED=$(now_iso)
  [ -n "$U_ID" ] || U_KEY=$U_STARTED
  U_DUMP="$U_FROM-${U_ID:-$(random_update_id)}"
}

run_update_flow() {
  installer=$1
  prepare_directories
  write_status running ""
  if [ "$(version_number "$U_TO")" -le "$(version_number "$U_FROM")" ]; then
    update_fail version_not_newer "$U_TO is not newer than the installed $U_FROM; nothing changed"
  fi
  if [ -z "$installer" ]; then
    fetch_installer "$U_TO"
    installer=$FETCHED
  fi
  check_installer "$installer"
  pull_images "$installer"
  back_up_for_update
  if run_new_installer "$installer" update "$(start_timeout "${2:-}")"; then
    finish_succeeded
    return 0
  fi
  if [ "$U_STEP" = started ] || [ "$(status_field step "$STATUS_FILE")" = started ]; then
    finish_succeeded
    return 0
  fi
  roll_back_update
}

supersede_requests() {
  for request in "$UPDATE_REQUESTS"/*.req; do
    [ -e "$request" ] || continue
    id=$(basename "$request" .req)
    rm -f "$request"
    is_update_id "$id" || continue
    closing="$UPDATE_DIR/superseded.json"
    current=$(installed_version)
    status_json "$id" "" panel "$current" "$current" "$(now_iso)" failed "" superseded \
      "An update from the server's console took the place of this one" | write_json "$closing"
    admin_in_fresh_container instance-update finish <"$closing" >/dev/null 2>&1 ||
      fail "could not close the update $id the dashboard asked for; nothing changed, run this again"
    rm -f "$closing"
  done
}

run_console_update() {
  version=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --version) version=${2:-}; shift ;;
      --yes | -y) ASSUME_YES=1 ;;
      *) fail "unknown option $1" ;;
    esac
    shift
  done
  [ -n "$version" ] || fail "Pass --version X.Y.Z; the dashboard shows the available version"
  is_version "$version" || fail "--version must be X.Y.Z"
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT; install it first"
  check_requirements
  has_own_postgres || confirm "Backup and rollback of the database are yours. Continue?"
  wait_for_lock || fail "another marquekey-admin command is changing this instance; wait for it to finish and run this again"
  if [ "${MARQUEKEY_UPDATE_UNIT:-}" != 1 ] && unit_is_active; then
    fail "an update the dashboard asked for is running; wait for it to finish"
  fi
  supersede_requests
  U_SOURCE=console
  STATUS_TARGET=$STATUS_FILE
  begin_update "$version"
  run_update_flow ""
}

read_request() {
  schema=""
  REQUEST_ID=""
  REQUEST_VERSION=""
  REQUEST_TIMEOUT=""
  invalid=0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      schema=1) [ -z "$schema" ] || invalid=1; schema=1 ;;
      update_id=iupd_*)
        value=${line#update_id=iupd_}
        case "$value" in *[!0-9A-HJKMNP-TV-Z]*) invalid=1 ;; esac
        [ "${#value}" -eq 26 ] && [ -z "$REQUEST_ID" ] || invalid=1
        REQUEST_ID=iupd_$value ;;
      version=*)
        value=${line#version=}
        is_version "$value" && [ -z "$REQUEST_VERSION" ] || invalid=1
        REQUEST_VERSION=$value ;;
      start_timeout_seconds=*)
        value=${line#start_timeout_seconds=}
        case "$value" in '' | *[!0-9]* | 0*) invalid=1 ;; esac
        [ "${#value}" -le 6 ] && [ -z "$REQUEST_TIMEOUT" ] || invalid=1
        REQUEST_TIMEOUT=$value ;;
      *) invalid=1 ;;
    esac
  done <<REQUEST
$(head -c "$REQUEST_MAX_BYTES" "$1")
REQUEST
  [ "$invalid" = 0 ] && [ "$schema" = 1 ] && [ -n "$REQUEST_ID" ] && [ -n "$REQUEST_VERSION" ] && [ -n "$REQUEST_TIMEOUT" ]
}

is_safe_request() {
  [ -f "$1" ] && [ ! -L "$1" ] &&
    [ "$(stat -c '%u' "$1")" = "$SERVER_UID" ] &&
    [ "$(stat -c '%h' "$1")" = 1 ] &&
    [ "$(stat -c '%s' "$1")" -le "$REQUEST_MAX_BYTES" ]
}

claim_request() {
  mkdir -p "$UPDATE_CLAIMED"
  chmod 700 "$UPDATE_CLAIMED"
  for request in "$UPDATE_REQUESTS"/*.req; do
    [ -e "$request" ] || [ -L "$request" ] || continue
    name=$(basename "$request")
    claimed="$UPDATE_CLAIMED/$name"
    mv -f "$request" "$claimed" 2>/dev/null || continue
    for other in "$UPDATE_REQUESTS"/*.req; do
      [ ! -e "$other" ] && [ ! -L "$other" ] || rm -f "$other"
    done
    CLAIMED_FILE=$claimed
    return 0
  done
  return 1
}

run_claim() {
  [ -f "$ENV_FILE" ] || exit 0
  claim_request || exit 0
  name=$(basename "$CLAIMED_FILE" .req)
  valid=0
  if is_safe_request "$CLAIMED_FILE" && read_request "$CLAIMED_FILE" && [ "$REQUEST_ID" = "$name" ]; then
    valid=1
  fi
  rm -f "$CLAIMED_FILE"
  is_update_id "$name" || exit 0
  U_SOURCE=panel
  U_ID=$name
  STATUS_TARGET="$UPDATE_STATUS_DIR/$name.json"
  if [ "$valid" = 1 ]; then begin_update "$REQUEST_VERSION"; else begin_update "$(installed_version)"; fi
  write_status running ""
  [ "$valid" = 1 ] || update_fail request_invalid "The request of the dashboard is not valid"
  if ! has_own_postgres || [ "$(env_value HA "$OPTIONS_FILE")" = yes ]; then
    update_fail panel_not_allowed "This server updates from its console: sudo marquekey-admin update --version $U_TO"
  fi
  if ! wait_for_lock; then
    write_status failed "" interrupted "Another command held the lock of the instance for too long"
    finish_row "$STATUS_TARGET"
    exit 1
  fi
  rm -f "$STATUS_TARGET"
  STATUS_TARGET=$STATUS_FILE
  begin_update "$REQUEST_VERSION"
  run_update_flow "" "$REQUEST_TIMEOUT"
}

load_status() {
  U_ID=$(status_field updateId "$STATUS_FILE")
  U_KEY=$(status_field consoleKey "$STATUS_FILE")
  U_SOURCE=$(status_field source "$STATUS_FILE")
  U_FROM=$(status_field fromVersion "$STATUS_FILE")
  U_TO=$(status_field toVersion "$STATUS_FILE")
  U_STARTED=$(status_field startedAt "$STATUS_FILE")
  U_STEP=$(status_field step "$STATUS_FILE")
  U_WARNINGS=$(sed -n 's/.*"warnings":\[\([^]]*\)\].*/\1/p' "$STATUS_FILE" | tr -d '"' | tr ',' ' ')
  meta=$(grep -l -x -e "UPDATE_ID=$U_ID" "$UPDATE_DUMPS"/*.meta 2>/dev/null | head -n 1)
  if [ -z "$U_ID" ]; then
    meta=$(grep -l -x -e "CONSOLE_KEY=$U_KEY" -e "ROLLBACK_KEY=$U_KEY" "$UPDATE_DUMPS"/*.meta 2>/dev/null | head -n 1)
  fi
  U_DUMP=$(basename "${meta:-$UPDATE_DUMPS/$U_FROM-none.meta}" .meta)
  STATUS_TARGET=$STATUS_FILE
}

runs_new_server() {
  saved="$(dump_base).files/compose.yml"
  [ -f "$saved" ] || return 1
  [ "$(server_image_of "$COMPOSE_FILE")" != "$(server_image_of "$saved")" ] || return 1
  container=$(compose ps -q server 2>/dev/null) || return 1
  [ -n "$container" ] || return 1
  [ "$(docker_cmd inspect --format '{{.Config.Image}}' "$container" 2>/dev/null)" = "$(server_image_of "$COMPOSE_FILE")" ] &&
    server_answers >/dev/null 2>&1
}

runs_old_server() {
  cmp -s "$COMPOSE_FILE" "$1.files/compose.yml" || return 1
  container=$(compose ps -q server 2>/dev/null) || return 1
  [ -n "$container" ] || return 1
  [ "$(docker_cmd inspect --format '{{.Config.Image}}' "$container" 2>/dev/null)" = "$(server_image_of "$COMPOSE_FILE")" ] &&
    server_answers >/dev/null 2>&1
}

settle_downgrade() {
  if [ "$(installed_version)" != "$U_TO" ] && [ -f "$1.installer.sh" ] &&
    [ "$(release_value VERSION "$1.installer.sh")" = "$U_TO" ]; then
    cp "$1.installer.sh" "$SELF.tmp"
    chmod 700 "$SELF.tmp"
    mv -f "$SELF.tmp" "$SELF"
  fi
  install_units || U_WARNINGS="$U_WARNINGS post_steps_failed"
  finish_succeeded
}

run_resume() {
  if_needed=0
  [ "${1:-}" != --if-needed ] || if_needed=1
  [ -f "$ENV_FILE" ] || exit 0
  if [ -d "$LOCK_DIR" ] && ! lock_is_free; then
    say "Another marquekey-admin command holds the lock; nothing to resume."
    exit 0
  fi
  if [ "$if_needed" = 1 ] && unit_is_active; then
    exit 0
  fi
  take_lock
  state=$(status_field status "$STATUS_FILE")
  code=$(status_field failureCode "$STATUS_FILE")
  step=$(status_field step "$STATUS_FILE")
  resumable=0
  [ "$state" != running ] || resumable=1
  if [ "$if_needed" = 0 ] && [ "$state" = failed ] && [ "$code" = rollback_failed ]; then
    case "$step" in rolling_back | migrating) resumable=1 ;; esac
  fi
  if [ "$resumable" = 0 ]; then
    write_host_json
    [ "$if_needed" = 1 ] || say "There is no update to resume."
    exit 0
  fi
  load_status
  if [ "$U_SOURCE" = rollback ]; then
    base=$(dump_base)
    [ -f "$base.meta" ] || update_fail rollback_failed "The dump of this rollback is gone from $UPDATE_DUMPS; restore a backup instead"
    if [ "$state" = running ] && { [ "$U_STEP" = started ] || { [ "$U_STEP" = migrating ] && runs_old_server "$base"; }; }; then
      settle_downgrade "$base"
      return 0
    fi
    perform_downgrade "$base" "$(env_value ROLLBACK_FILES "$base.meta")" resume
    return 0
  fi
  [ "$state" = running ] || U_STEP=rolling_back
  case "$U_STEP" in
    started) finish_succeeded ;;
    migrating)
      if runs_new_server; then
        finish_succeeded
      else
        roll_back_update
      fi ;;
    rolling_back) roll_back_update ;;
    *)
      start_stack >/dev/null 2>&1 || true
      update_fail interrupted "The update stopped before it changed anything; the instance runs $U_FROM" ;;
  esac
}

dump_versions() {
  dumps_by_age | while IFS= read -r meta; do env_value FROM "$meta"; done | sort -u | tr '\n' ' '
}

pick_dump() {
  found=$(dumps_by_age | while IFS= read -r meta; do
    [ -z "$1" ] || [ "$(env_value FROM "$meta")" = "$1" ] || continue
    printf '%s' "${meta%.meta}"
    break
  done)
  [ -n "$found" ] || return 1
  printf '%s' "$found"
}

close_undone_update() {
  closing="$UPDATE_DIR/undone.json"
  id=$(env_value UPDATE_ID "$1.meta")
  if [ -n "$id" ]; then source=panel; else source=console; fi
  saved=$U_WARNINGS
  U_WARNINGS=$(env_value WARNINGS "$1.meta")
  status_json "$id" "$(env_value CONSOLE_KEY "$1.meta")" "$source" "$(env_value FROM "$1.meta")" \
    "$(env_value TO "$1.meta")" "$(env_value CREATED_AT "$1.meta")" succeeded started | write_json "$closing"
  U_WARNINGS=$saved
  admin_in_fresh_container instance-update finish <"$closing" >/dev/null 2>&1 || true
  rm -f "$closing"
}

perform_downgrade() {
  base=$1
  files_only=$2
  created=$(env_value CREATED_AT "$base.meta")
  if [ -f "$base.installer.sh" ] && [ "$(release_value VERSION "$base.installer.sh")" = "$U_TO" ]; then
    installer="$base.installer.sh"
  else
    [ "${3:-}" != resume ] || FETCH_FAILURE=rollback_failed
    fetch_installer "$U_TO"
    installer=$FETCHED
  fi
  write_status running rolling_back
  compose stop server >/dev/null 2>&1 || true
  if [ "$files_only" = 0 ]; then
    restore_dump "$base.dump" || update_fail rollback_failed "The dump of $created could not be restored; the server stays stopped. Run: sudo marquekey-admin update --resume"
  fi
  put_back_files "$base" || update_fail rollback_failed "The files of $created could not be put back. Run: sudo marquekey-admin update --resume"
  if [ "$files_only" = 0 ]; then
    printf 'BACKUP_ID=%s\nCREATED_AT=%s\n' "$(env_value DUMP_ID "$base.meta")" "$created" | write_private "$RESTORE_MARKER"
    compose up -d postgres >/dev/null 2>&1 && wait_until postgres_answers && close_undone_update "$base"
  fi
  if ! run_new_installer "$installer" rollback "$(host_value UPDATE_START_TIMEOUT_SECONDS)"; then
    update_fail rollback_failed "$U_TO did not start; the server stays stopped. Run: sudo marquekey-admin update --resume"
  fi
  finish_succeeded
}

run_update_rollback() {
  target=""
  files_only=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --to) target=${2:-}; shift ;;
      --files) files_only=1 ;;
      --yes | -y) ASSUME_YES=1 ;;
      *) fail "unknown option $1" ;;
    esac
    shift
  done
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT"
  base=$(pick_dump "$target") || fail "there is no update to undo${target:+ to $target} in $UPDATE_DUMPS"
  [ -d "$base.files" ] || fail "the files of the instance before the update are gone from $UPDATE_DUMPS"
  [ "$files_only" = 1 ] || [ -f "$base.dump" ] || fail "the dump of the update is gone; restore a backup instead"
  destination=$(env_value FROM "$base.meta")
  created=$(env_value CREATED_AT "$base.meta")
  if [ "$destination" = "$(installed_version)" ] && cmp -s "$COMPOSE_FILE" "$base.files/compose.yml"; then
    fail "the instance already runs $destination; there is no update to undo. To go back further, run update rollback --to X.Y.Z with one of: $(dump_versions)"
  fi
  if [ "$(version_number "$destination")" -lt "$(version_number "$ROLLBACK_MIN_VERSION")" ]; then
    fail "$destination has no rollback mode; restore a backup of that time instead"
  fi
  say "This goes back to $destination with the database of $created: everything written since then is lost."
  say "Signing stays paused until an operator repeats the revocations and rotations made since $created in Review the chain of trust."
  if [ "$ASSUME_YES" != 1 ]; then
    (: </dev/tty) 2>/dev/null || fail "there is no terminal to confirm; run again with --yes"
    printf 'Type %s to continue: ' "$destination" >/dev/tty
    read -r answer </dev/tty || answer=""
    [ "$answer" = "$destination" ] || fail "nothing changed"
  fi
  wait_for_lock || fail "another marquekey-admin command is changing this instance; wait for it to finish and run this again"
  if [ "${MARQUEKEY_UPDATE_UNIT:-}" != 1 ] && unit_is_active; then
    fail "an update the dashboard asked for is running; wait for it to finish"
  fi
  supersede_requests
  U_SOURCE=rollback
  U_TO=$destination
  U_FROM=$(installed_version)
  U_STARTED=$(now_iso)
  U_KEY=$U_STARTED
  U_DUMP=$(basename "$base")
  STATUS_TARGET=$STATUS_FILE
  printf 'ROLLBACK_KEY=%s\nROLLBACK_FILES=%s\n' "$U_KEY" "$files_only" >>"$base.meta"
  perform_downgrade "$base" "$files_only"
}

run_update_config() {
  [ "$#" -gt 0 ] || {
    for key in $HOST_KEYS; do printf '%s=%s\n' "$key" "$(host_value "$key")"; done
    return 0
  }
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT"
  take_lock
  for pair in "$@"; do
    key=${pair%%=*}
    value=${pair#*=}
    host_range "$key" >/dev/null || fail "unknown setting $key; use one of: $HOST_KEYS"
    read -r _ low high <<RANGE
$(host_range "$key")
RANGE
    case "$value" in '' | *[!0-9]*) fail "$key must be a whole number" ;; esac
    if [ "${#value}" -gt 6 ] || [ "$value" -lt "$low" ] || [ "$value" -gt "$high" ]; then
      fail "$key goes from $low to $high"
    fi
    HOST_OVERRIDES="$HOST_OVERRIDES
$key=$value"
  done
  load_options
  remember_caddy_option
  write_options
  for key in $HOST_KEYS; do printf '%s=%s\n' "$key" "$(host_value "$key")"; done
}

run_update_mode() {
  parse_flags "$@"
  check_requirements
  take_lock
  load_options
  remember_caddy_option
  U_ID=${MARQUEKEY_UPDATE_ID:-}
  U_KEY=${MARQUEKEY_UPDATE_KEY:-}
  U_SOURCE=${MARQUEKEY_UPDATE_SOURCE:-console}
  U_FROM=${MARQUEKEY_UPDATE_FROM:-}
  U_TO=$VERSION
  U_STARTED=${MARQUEKEY_UPDATE_STARTED:-$(now_iso)}
  U_WARNINGS=${MARQUEKEY_UPDATE_WARNINGS:-}
  STATUS_TARGET=$STATUS_FILE
  WAIT_ATTEMPTS=$(($(clamp "${MARQUEKEY_UPDATE_TIMEOUT:-}" "$START_TIMEOUT_DEFAULT" "$START_TIMEOUT_MIN" "$START_TIMEOUT_MAX") / WAIT_SECONDS))
  prepare_directories
  write_env
  write_configuration
  start_database || exit 1
  if ! apply_instance_settings update || ! start_stack; then
    compose stop server >/dev/null 2>&1 || true
    exit 1
  fi
  write_status running started
  if ! install_wrapper || ! install_units; then
    exit "$POST_STEPS_FAILED"
  fi
  exit 0
}

run_update() {
  case "${1:-}" in
    --claim) run_claim ;;
    --resume) shift; run_resume "$@" ;;
    --heartbeat) write_host_json ;;
    rollback) shift; run_update_rollback "$@" ;;
    config) shift; run_update_config "$@" ;;
    *) run_console_update "$@" ;;
  esac
}

run_update_from_installer() {
  for argument in "$@"; do
    case "$argument" in
      --yes | -y) ASSUME_YES=1 ;;
    esac
  done
  check_requirements
  has_own_postgres || confirm "Backup and rollback of the database are yours. Continue?"
  wait_for_lock || fail "another marquekey-admin command is changing this instance; wait for it to finish and run this again"
  if [ "${MARQUEKEY_UPDATE_UNIT:-}" != 1 ] && unit_is_active; then
    fail "an update the dashboard asked for is running; wait for it to finish"
  fi
  supersede_requests
  U_SOURCE=console
  STATUS_TARGET=$STATUS_FILE
  begin_update "$VERSION"
  AWAITING_CONFIRMATION=1
  write_status running ""
  if ! (confirm "Update the Marquekey instance in $ROOT from $U_FROM to $VERSION?"); then
    AWAITING_CONFIRMATION=0
    update_fail interrupted "The update was not confirmed; nothing changed"
  fi
  AWAITING_CONFIRMATION=0
  run_update_flow "$0"
}

restore_check() {
  file=$1
  [ -n "$file" ] && [ -f "$file" ] || fail "usage: marquekey-admin restore <backup file> --recovery-key <key file> [--replace] [--database-url <url>]"
  [ -n "$RECOVERY_KEY" ] && [ -f "$RECOVERY_KEY" ] || fail "the recovery key file is missing: --recovery-key <key file>"
  tr -d '\r' <"$RECOVERY_KEY" | grep -qiE '^[[:space:]]*AGE-SECRET-KEY-PQ-1[0-9A-Z]+[[:space:]]*$' ||
    fail "that is not a recovery key; the key is the line that starts with AGE-SECRET-KEY-PQ-1"
  check_requirements
  if [ -f "$ENV_FILE" ] && [ "$REPLACE" != 1 ] && [ ! -f "$RESTORE_MARKER" ]; then
    fail "$ROOT already holds an instance; restore runs on a clean host, or pass --replace to overwrite it"
  fi
  confirm "Restore the backup $(basename "$file") into $ROOT?"
}

restore_stage() {
  mkdir -p "$ROOT"
  registry_login
  verify_image
  prepare_directories
  if [ -f "$ENV_FILE" ] && [ ! -f "$ENV_FILE.before-restore" ]; then
    if [ -f "$COMPOSE_FILE" ]; then
      compose down >/dev/null || fail "could not stop the running instance; nothing was restored"
    fi
    cp "$ENV_FILE" "$ENV_FILE.before-restore"
  fi
  remember_caddy_option
  rm -rf "$RESTORE_DIR"
  mkdir -p "$RESTORE_DIR"
  cp "$1" "$RESTORE_DIR/backup.tar"
  chown -R "$SERVER_UID:$SERVER_UID" "$RESTORE_DIR"
  chmod 700 "$RESTORE_DIR"
}

open_backup() {
  docker_cmd run --rm -i --network none -v "$RESTORE_DIR:/restore:ro" "$SERVER_IMAGE" \
    marquekey-admin backup "$1" /restore/backup.tar <"$RECOVERY_KEY"
}

restore_secrets() {
  step "Opening the backup with the recovery key"
  if ! open_backup open-secrets >"$ENV_FILE.restored" || ! grep -q '^MARQUEKEY_KEK=' "$ENV_FILE.restored"; then
    rm -rf "$RESTORE_DIR" "$ENV_FILE.restored"
    fail "the backup did not open with this recovery key"
  fi
  open_backup manifest | write_private "$RESTORE_MARKER.next" || fail "the backup has no readable manifest"
  chmod 600 "$ENV_FILE.restored"
  mv -f "$ENV_FILE.restored" "$ENV_FILE"
  if [ -n "$DATABASE_URL_OPTION" ]; then
    unset_env_line DATABASE_MIGRATION_URL
    set_env_line DATABASE_URL "$DATABASE_URL_OPTION"
  fi
  separate_runtime_login
  if [ -z "$DOMAIN" ] && [ ! -f "$OPTIONS_FILE" ]; then
    restored_url=$(env_value MARQUEKEY_PUBLIC_URL "$ENV_FILE")
    case "$restored_url" in
      https://*) DOMAIN=${restored_url#https://}; DOMAIN=${DOMAIN%%:*} ;;
    esac
  fi
  load_options
  [ "$(env_value MARQUEKEY_PUBLIC_URL "$ENV_FILE")" = "$PUBLIC_URL" ] || set_env_line MARQUEKEY_PUBLIC_URL "$PUBLIC_URL"
  write_configuration
}

restore_database() {
  step "Restoring the database"
  compose stop server >/dev/null || fail "could not stop the server before restoring the database"
  if has_own_postgres; then
    compose up -d postgres >/dev/null
    wait_until postgres_answers || fail "Postgres did not start"
    align_owner_password || fail "could not give the owner of the database the password of the restored .env"
  fi
  mv -f "$RESTORE_MARKER.next" "$RESTORE_MARKER"
  compose run --rm -T -v "$RESTORE_DIR:/restore:ro" server marquekey-admin backup restore-database /restore/backup.tar \
    <"$RECOVERY_KEY" >&2 ||
    fail "the database was not restored; the server stays stopped and $ROOT/.env holds the restored secrets, run the command again"
  rm -f "$RESTORE_MARKER"
  rm -rf "$RESTORE_DIR"
}

align_owner_password() {
  password=$(env_value POSTGRES_PASSWORD "$ENV_FILE" | sed "s/'/''/g")
  printf "set log_min_error_statement = panic;\nset log_statement = none;\nalter role %s password '%s';\n" "$OWNER_LOGIN" "$password" |
    compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U "$OWNER_LOGIN" -d marquekey >/dev/null
}

run_restore() {
  file=${1:-}
  [ "$#" -eq 0 ] || shift
  parse_flags "$@"
  restore_check "$file"
  take_lock
  restore_stage "$file"
  restore_secrets
  restore_database
  step "Starting Marquekey $VERSION"
  start_database || fail "Postgres did not start"
  apply_instance_settings restore || fail "the settings of the installer were not applied and the server stays stopped; run the restore again with --replace"
  start_stack || fail "Marquekey did not become ready; see: docker compose -p marquekey logs server"
  install_wrapper
  rm -f "$ENV_FILE.before-restore"
  print_summary
  printf 'Signing is paused until an operator confirms the review of the chain of trust in the dashboard.\n'
}

restart_server() {
  start_stack --force-recreate server ||
    fail "the server did not become ready with the keys in $ENV_FILE; run the command again"
}

run_kek_rotate() {
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT"
  take_lock
  previous=$(env_value MARQUEKEY_KEK_PREVIOUS "$ENV_FILE")
  current=$(env_value MARQUEKEY_KEK "$ENV_FILE")
  if [ -z "$previous" ] || [ "$previous" = "$current" ]; then
    step "Writing a new MARQUEKEY_KEK and keeping the current one as MARQUEKEY_KEK_PREVIOUS"
    [ -n "$previous" ] || previous=$current
    printf 'STEP=started\n' | write_private "$ROTATION_FILE"
    set_keks "$(random_base64)" "$previous"
  else
    step "Resuming the rotation: $ENV_FILE already keeps the previous key"
  fi
  step "Restarting the server with both keys"
  restart_server
  step "Wrapping the data keys with the new MARQUEKEY_KEK"
  admin_in_container kek rotate >&2 || fail "the data keys were not wrapped; both keys stay in $ENV_FILE, run the command again"
  printf 'STEP=rewrapped\n' | write_private "$ROTATION_FILE"
  step "Backing up the instance with the new keys"
  admin_in_container backup now >&2 ||
    fail "the backup failed; both keys stay in $ENV_FILE. Save a recovery key in the dashboard, then run marquekey-admin kek rotate again"
  printf 'STEP=backed-up\n' | write_private "$ROTATION_FILE"
  printf 'The data keys use the new MARQUEKEY_KEK. Copy %s outside this server, then run: marquekey-admin kek rotate --finish\n' "$ENV_FILE"
}

run_kek_finish() {
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT"
  take_lock
  [ -n "$(env_value MARQUEKEY_KEK_PREVIOUS "$ENV_FILE")" ] || fail "no rotation is in progress"
  [ "$(env_value STEP "$ROTATION_FILE")" = backed-up ] ||
    fail "the rotation has no backup after the new keys; run marquekey-admin kek rotate first"
  step "Checking that every data key opens with the new MARQUEKEY_KEK alone"
  admin_in_fresh_container kek rotate --finish >&2 ||
    fail "some data keys still need the previous key; run marquekey-admin kek rotate"
  set_keks "$(env_value MARQUEKEY_KEK "$ENV_FILE")" ""
  step "Restarting the server with the new key alone"
  restart_server
  rm -f "$ROTATION_FILE"
  printf 'MARQUEKEY_KEK_PREVIOUS is gone from %s\n' "$ENV_FILE"
}

copy_join_env() {
  source_env=$1
  [ -f "$source_env" ] || fail "--env-file needs the .env of a running node, copied by you to this server"
  for name in DATABASE_URL MARQUEKEY_KEK MARQUEKEY_SESSION_SECRET MARQUEKEY_STORE_SECRET MARQUEKEY_PUBLIC_URL MARQUEKEY_TLS_ASK_SECRET; do
    [ -n "$(env_value "$name" "$source_env")" ] || fail "$source_env has no $name"
  done
  case "$(env_value DATABASE_URL "$source_env")" in
    *@postgres:5432/*) fail "the first node uses the Postgres of its own server; a node joins a database every node can reach" ;;
  esac
  write_private "$ENV_FILE" <"$source_env"
}

undo_join() {
  JOINING=0
  if [ "$ROOT_IS_NEW" = 1 ]; then
    rm -rf "$ROOT"
    return 0
  fi
  rm -rf "$ENV_FILE" "$COMPOSE_FILE" "$COMPOSE_FILE.previous" "$CADDY_FILE" "$OPTIONS_FILE" "$DOCKER_DIR"
  rmdir "$BACKUP_DIR" 2>/dev/null || true
}

no_database_url() {
  [ -z "$DATABASE_URL_OPTION" ] || fail "--database-url only applies to restore"
}

run_ha_join() {
  if [ "${1:-}" != --env-file ] || [ -z "${2:-}" ]; then
    fail "usage: marquekey-admin ha join --env-file <.env of a running node> [install options]"
  fi
  env_file=$2
  shift 2
  [ ! -f "$ENV_FILE" ] || fail "this server already runs a Marquekey node in $ROOT"
  parse_flags "$@"
  no_database_url
  check_requirements
  [ -d "$ROOT" ] || ROOT_IS_NEW=1
  take_lock
  confirm "Join this server to the Marquekey instance of $env_file?"
  HA_NODE=yes
  mkdir -p "$ROOT"
  JOINING=1
  copy_join_env "$env_file"
  load_options
  PREVIOUS_CADDY=$WITH_CADDY
  registry_login
  verify_image
  step "Writing $ROOT"
  prepare_directories
  write_configuration
  step "Checking the license, the database and the keys of the instance"
  if ! admin_in_fresh_container ha join >&2; then
    fail "this server cannot join the instance; nothing was started"
  fi
  JOINING=0
  step "Starting Marquekey $VERSION"
  if ! start_stack; then
    fail "Marquekey did not become ready; see: docker compose -p marquekey logs server"
  fi
  rm -f "$COMPOSE_FILE.previous"
  install_wrapper
  print_summary
  printf 'Add this server to the entry point with a health check on /readyz.\n'
}

run_admin() {
  case "${1:-}" in
    update) shift; run_update "$@" ;;
    restore) shift; run_restore "$@" ;;
    kek)
      case "${2:-} ${3:-}" in
        "rotate ") run_kek_rotate ;;
        "rotate --finish") run_kek_finish ;;
        *) admin_in_container "$@" ;;
      esac ;;
    ha)
      case "${2:-}" in
        join) shift 2; run_ha_join "$@" ;;
        *) admin_in_container "$@" ;;
      esac ;;
    "") fail "usage: marquekey-admin <update --version X.Y.Z | update --resume | update rollback [--to X.Y.Z] [--files] | update config [KEY=VALUE] | restore <file> --recovery-key <file> | kek rotate [--finish] | ha join --env-file <file> | command of the server>" ;;
    *) admin_in_container "$@" ;;
  esac
}

main() {
  case "${1:-}" in
    admin) shift; run_admin "$@" ;;
    restore) shift; run_restore "$@" ;;
    *) run_install "$@" ;;
  esac
}

main "$@"
