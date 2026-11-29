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
WRAPPER=/usr/local/bin/marquekey-admin
SERVER_UID=10001
SERVER_PORT=4100
ASK_PORT=5555
WAIT_ATTEMPTS=90
WAIT_SECONDS=2
REGISTRY=docker.io
DOCKER_MIN_MAJOR=24
SECRET_MIN_LENGTH=40
OWNER_LOGIN=marquekey
RUNTIME_LOGIN=marquekey_app

ASSUME_YES=0
DOMAIN=""
HOSTS=""
PUBLIC_URL=""
WITH_CADDY=""
REGISTRY_TOKEN=""
REGISTRY_TOKEN_FILE=""
REGISTRY_USER="marquekey"
RECOVERY_KEY=""
REPLACE=0
DATABASE_URL_OPTION=""
HOLDS_LOCK=0
TEMP_DIR=""
JOINING=0
ROOT_IS_NEW=0
ENV_SAVED=0
PREVIOUS_CADDY=""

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
  restore_previous_env
  [ "$JOINING" != 1 ] || undo_join
  [ -z "$TEMP_DIR" ] || rm -rf "$TEMP_DIR"
  [ "$HOLDS_LOCK" != 1 ] || rm -rf "$LOCK_DIR"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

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

cosign() {
  docker_cmd run --rm -e DOCKER_CONFIG=/docker -v "$DOCKER_DIR:/docker:ro" "$@"
}

verify_image() {
  step "Verifying the signature of $SERVER_IMAGE"
  docker_cmd pull --quiet "$SERVER_IMAGE" >/dev/null || fail "could not download $SERVER_IMAGE"
  if ! cosign "$COSIGN_IMAGE" verify --certificate-identity-regexp "$SIGNER_IDENTITY" \
    --certificate-oidc-issuer "$SIGNER_ISSUER" "$SERVER_IMAGE" >/dev/null 2>&1; then
    fail "the image $SERVER_IMAGE is not signed by the release workflow of Marquekey; nothing was installed"
  fi
}

verify_installer() {
  directory=$1
  chmod 755 "$directory"
  chmod 644 "$directory"/*
  if ! cosign -v "$directory:/blob:ro" "$COSIGN_IMAGE" verify-blob --bundle /blob/install.sh.bundle \
    --certificate-identity-regexp "$SIGNER_IDENTITY" --certificate-oidc-issuer "$SIGNER_ISSUER" \
    /blob/install.sh >/dev/null 2>&1; then
    fail "the downloaded installer is not signed by the release workflow of Marquekey; nothing changed"
  fi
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

write_options() {
  {
    printf 'DOMAIN=%s\n' "$DOMAIN"
    printf 'HOSTS=%s\n' "$HOSTS"
    printf 'CADDY=%s\n' "$WITH_CADDY"
    printf 'PROXY_HOPS_CADDY=%s\n' "$PREVIOUS_CADDY"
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
  if [ "$WITH_CADDY" = yes ] || is_local_url "$PUBLIC_URL"; then bind="127.0.0.1:$SERVER_PORT:$SERVER_PORT"; else bind="$SERVER_PORT:$SERVER_PORT"; fi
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

http://127.0.0.1:$ASK_PORT {
	bind 127.0.0.1
	reverse_proxy server:$SERVER_PORT {
		header_up marquekey-internal "$ask"
	}
}

$sites {
	reverse_proxy server:$SERVER_PORT
}

https:// {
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
  mkdir -p "$ROOT" "$BACKUP_DIR"
  chmod 711 "$ROOT"
  chown "$SERVER_UID:$SERVER_UID" "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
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

apply_instance_settings() {
  env_value MARQUEKEY_TLS_ASK_SECRET "$ENV_FILE" | admin_in_fresh_container tls-ask-secret set >/dev/null || return 1
  hosts_json=""
  for host in $HOSTS; do
    hosts_json="${hosts_json:+$hosts_json,}\"$host\""
  done
  printf '[{"name":"installer.hosts","value":[%s]}%s]\n' "$hosts_json" "$(proxy_hops_setting "$1")" |
    admin_in_fresh_container settings apply-installer >/dev/null || return 1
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
  parse_flags "$@"
  no_database_url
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
  print_summary
  print_setup_link
}

run_update() {
  [ -f "$ENV_FILE" ] || fail "there is no instance in $ROOT; install it first"
  check_requirements
  take_lock
  TEMP_DIR=$(mktemp -d)
  curl -fsSL "$INSTALLER_URL" -o "$TEMP_DIR/install.sh" || fail "could not download $INSTALLER_URL"
  curl -fsSL "$INSTALLER_URL.bundle" -o "$TEMP_DIR/install.sh.bundle" || fail "could not download the signature of the installer"
  step "Verifying the signature of the new installer"
  verify_installer "$TEMP_DIR"
  next=$(sed -n "s/^VERSION='\([0-9.]*\)'$/\1/p" "$TEMP_DIR/install.sh" | head -n 1)
  [ -n "$next" ] || fail "the downloaded installer names no version; nothing changed"
  if [ "$(version_number "$next")" -lt "$(version_number "$VERSION")" ]; then
    fail "the downloaded installer is $next, older than the installed $VERSION; nothing changed"
  fi
  for argument in "$@"; do
    case "$argument" in
      --yes | -y) ASSUME_YES=1 ;;
    esac
  done
  step "Backing up the instance before the update"
  if ! admin_in_container backup now >&2; then
    confirm "The backup failed. Update anyway?"
    say "warning: updating without a backup taken before the update"
  fi
  MARQUEKEY_LOCK_OWNER=$$ sh "$TEMP_DIR/install.sh" --yes "$@"
}

restore_check() {
  file=$1
  [ -n "$file" ] && [ -f "$file" ] || fail "usage: marquekey-admin restore <backup file> --recovery-key <key file> [--replace] [--database-url <url>]"
  [ -n "$RECOVERY_KEY" ] && [ -f "$RECOVERY_KEY" ] || fail "the recovery key file is missing: --recovery-key <key file>"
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
    "") fail "usage: marquekey-admin <update | restore <file> --recovery-key <file> | kek rotate [--finish] | ha join --env-file <file> | command of the server>" ;;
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
