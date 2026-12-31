#!/usr/bin/env bash
# Generates the environment files the stack needs, with real secrets.
#
# Dev needs one .env and the example's defaults are already usable. Production needs that same .env
# (compose reads the DB role names, Garage node secrets and image refs from it) PLUS one file per
# app, because each runtime connects as its own least-privilege Postgres role. Assembling those by
# hand means writing nine credentials and four DSNs consistently — and compose reports only the
# FIRST missing one per run, so getting it wrong costs a boot cycle per mistake.
#
# Usage:
#   ./scripts/gen-env.sh                 # dev: create .env from .env.example if absent
#   ./scripts/gen-env.sh --prod          # also write .env.{api,worker,scheduler,migration}
#   ./scripts/gen-env.sh --prod --force  # rebuild the per-app files from .env, keep your edits
#   ./scripts/gen-env.sh --check         # report what is missing, write nothing
#   ./scripts/gen-env.sh --prod --rotate-secrets [--yes]  # replace EVERY generated secret
#
# Re-running is safe: a placeholder that was already replaced with a real secret stays put. --force
# takes the credentials from .env, keeps the other values of each per-app file, and removes the
# credentials that the runtime must not hold. --rotate-secrets breaks a running deployment until the
# new Postgres admin password is set in the database. It asks for confirmation; --yes skips the
# question. Both options copy the files they change to <file>.bak-<timestamp> first.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/security/_lib.sh"
cd "$(sec::repo_root)"
umask 077

MODE="dev"
FORCE=0
ROTATE=0
ASSUME_YES=0
CHECK_ONLY=0
APP_ENV_FILES=(.env.api .env.worker .env.scheduler .env.migration)

for arg in "$@"; do
  case "$arg" in
    --help | -h)
      sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    --prod) MODE="prod" ;;
    --force) FORCE=1 ;;
    --rotate-secrets) ROTATE=1 ;;
    --yes) ASSUME_YES=1 ;;
    --check) CHECK_ONLY=1 ;;
    *)
      sec::err "Unknown argument: $arg  (try --help)"
      exit 1
      ;;
  esac
done

if [[ $CHECK_ONLY -eq 1 && $((FORCE + ROTATE)) -gt 0 ]]; then
  sec::err "--check writes nothing. Do not combine it with --force or --rotate-secrets."
  exit 1
fi
if [[ $FORCE -eq 1 && "$MODE" != "prod" ]]; then
  sec::err "--force rebuilds the per-app files, so it needs --prod. To replace the secrets, use --rotate-secrets."
  exit 1
fi
if [[ $ROTATE -eq 1 && "$MODE" != "prod" ]]; then
  for file in "${APP_ENV_FILES[@]}"; do
    if [[ -f "$file" ]]; then
      sec::err "$file holds a copy of the secrets. Use --prod --rotate-secrets to replace both."
      exit 1
    fi
  done
fi

random_secret() {
  if ! command -v node >/dev/null 2>&1; then
    openssl rand -base64 "${1:-24}" | tr '+/' '-_' | tr -d '=\r\n'
    return
  fi
  node -e "process.stdout.write(require('node:crypto').randomBytes(${1:-24}).toString('base64url'))"
}

random_hex() {
  if ! command -v node >/dev/null 2>&1; then
    openssl rand -hex "${1}" | tr -d '\r\n'
    return
  fi
  node -e "process.stdout.write(require('node:crypto').randomBytes(${1}).toString('hex'))"
}

GARAGE_KEY_ID_PATTERN='^GK[0-9a-f]{24}$'
GARAGE_SECRET_PATTERN='^[0-9a-f]{64}$'

is_garage_storage_key() {
  [[ "$(env_value STORAGE_ACCESS_KEY)" =~ $GARAGE_KEY_ID_PATTERN &&
    "$(env_value STORAGE_SECRET_KEY)" =~ $GARAGE_SECRET_PATTERN ]]
}

# Reads a key from .env, returning empty when absent or commented out.
env_value() {
  [[ -f .env ]] || return 0
  sed -nE "s/^${1}=(.*)$/\1/p" .env | tail -1
}

# Sets a key in .env: replaces the line when present, appends when not. Values are written verbatim,
# so anything containing '&' or '\' would corrupt a sed replacement — assignment goes through awk.
set_env_value() {
  local key="$1" value="$2"
  if grep -qE "^${key}=" .env; then
    awk -v key="$key" -v value="$value" \
      'BEGIN { FS = "=" } $1 == key { print key "=" value; next } { print }' .env > .env.tmp
    mv .env.tmp .env
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

# Reads a key from .env.example, so a value the operator never changed can be told apart from one
# they deliberately set.
example_value() {
  [[ -f .env.example ]] || return 0
  sed -nE "s/^${1}=(.*)$/\1/p" .env.example | tail -1
}

# Fills a key only when it is missing or still holds the example's placeholder. The placeholder case
# matters most for BETTER_AUTH_SECRET: keeping it would give every clone of this repo the same
# session-signing key.
ensure_secret() {
  local key="$1" bytes="${2:-24}" current
  current="$(env_value "$key")"
  if [[ -n "$current" && "$current" != "$(example_value "$key")" && $ROTATE -eq 0 ]]; then
    return 0
  fi
  set_env_value "$key" "$(random_secret "$bytes")"
  GENERATED+=("$key")
}

ensure_value() {
  local key="$1" value="$2" current
  current="$(env_value "$key")"
  if [[ -n "$current" ]]; then
    return 0
  fi
  set_env_value "$key" "$value"
  GENERATED+=("$key")
}

# Like ensure_value, but also replaces a value still equal to the example's placeholder. Needed for
# keys the production validators reject by literal value: the dev flow writes .env from .env.example
# first, so ensure_value would find the forbidden default already present and leave it, and the prod
# stack would then fail its env validation on boot.
ensure_value_over_example() {
  local key="$1" value="$2" current
  current="$(env_value "$key")"
  if [[ -n "$current" && "$current" != "$(example_value "$key")" && $ROTATE -eq 0 ]]; then
    return 0
  fi
  set_env_value "$key" "$value"
  GENERATED+=("$key")
}

file_value() {
  sed -nE "s/^${2}=(.*)$/\1/p" "$1" | tail -1
}

contains() {
  local needle="$1" item
  shift
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

backup_file() {
  [[ -f "$1" ]] || return 0
  cp "$1" "$1.bak-${BACKUP_SUFFIX}"
  chmod 600 "$1.bak-${BACKUP_SUFFIX}" 2>/dev/null || true
  BACKUPS+=("$1.bak-${BACKUP_SUFFIX}")
}

merge_app_env() {
  local path="$1" template="$2" line key previous
  local -a template_keys=() extra_lines=() extra_keys=()
  while IFS= read -r line; do
    if [[ ! "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)= ]]; then
      printf '%s\n' "$line"
      continue
    fi
    key="${BASH_REMATCH[1]}"
    template_keys+=("$key")
    previous="$(file_value "$path" "$key")"
    if contains "$key" "${ENV_OWNED_KEYS[@]}"; then
      [[ $ROTATE -eq 1 || -z "$previous" || "$line" == "${key}=${previous}" ]] ||
        sec::warn "$path: ${key} did not match the credentials in .env, so it was updated"
    elif [[ -n "$previous" ]] && ! contains "$previous" "$PLACEHOLDER_SENDER" "$PLACEHOLDER_STORAGE_ENDPOINT"; then
      line="${key}=${previous}"
    fi
    printf '%s\n' "$line"
  done <<< "$template"

  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)= ]] || continue
    key="${BASH_REMATCH[1]}"
    if contains "$key" "${template_keys[@]}" "${RUNTIME_SECRET_KEYS[@]}"; then continue; fi
    extra_lines+=("$line")
    extra_keys+=("$key")
  done < "$path"
  if [[ ${#extra_lines[@]} -gt 0 ]]; then
    printf '%s\n' "${extra_lines[@]}"
    sec::warn "$path: kept your own keys, make sure that they are still correct: ${extra_keys[*]}"
  fi
}

write_file() {
  local path="$1" content="$2"
  if [[ -f "$path" && $((FORCE + ROTATE)) -eq 0 ]]; then
    sec::warn "$path exists — left untouched (use --force to rebuild it from .env)"
    return 0
  fi
  if [[ -f "$path" ]]; then
    content="$(merge_app_env "$path" "$content")"
    contains "$path.bak-${BACKUP_SUFFIX}" "${BACKUPS[@]+"${BACKUPS[@]}"}" || backup_file "$path"
  fi
  printf '%s\n' "$content" > "$path"
  chmod 600 "$path" 2>/dev/null || true
  WROTE+=("$path")
}

confirm_rotation() {
  local answer
  sec::warn "This replaces every generated secret in .env and in the per-app files."
  sec::warn "An existing Postgres volume keeps the old admin password, every session cookie becomes"
  sec::warn "invalid, stored OAuth tokens can no longer be decrypted, and STORAGE_ACCESS_KEY /"
  sec::warn "STORAGE_SECRET_KEY become new Garage keys."
  [[ $ASSUME_YES -eq 0 ]] || return 0
  if [[ ! -t 0 ]]; then
    sec::err "No terminal to confirm on. Add --yes to rotate without a question."
    exit 1
  fi
  read -r -p "Type 'rotate' to continue: " answer
  if [[ "$answer" != "rotate" ]]; then
    sec::err "Nothing was changed."
    exit 1
  fi
}

report_changes() {
  if [[ ${#GENERATED[@]} -gt 0 ]]; then sec::log "Generated in .env: ${GENERATED[*]}"; fi
  if [[ ${#WROTE[@]} -gt 0 ]]; then sec::log "Wrote: ${WROTE[*]}"; fi
  if [[ ${#BACKUPS[@]} -gt 0 ]]; then
    sec::warn "Backups with the previous credentials: ${BACKUPS[*]}. Delete them when you no longer need them."
  fi
  if [[ $ROTATE -eq 1 ]]; then
    sec::warn "Read \"Rotate the generated secrets\" in docs/deployment.md before you restart the stack."
  fi
}

GENERATED=()
WROTE=()
BACKUPS=()
BACKUP_SUFFIX="$(date +%Y%m%d%H%M%S)"
PLACEHOLDER_SENDER="noreply@example.com"
PLACEHOLDER_STORAGE_ENDPOINT="http://localhost:9000"
RUNTIME_SECRET_KEYS=(BETTER_AUTH_SECRET REDIS_CACHE_PASSWORD REDIS_QUEUE_PASSWORD
  STORAGE_ACCESS_KEY STORAGE_SECRET_KEY STORAGE_LOCAL_SIGNING_SECRET BULL_BOARD_PASSWORD)
ENV_OWNED_KEYS=("${RUNTIME_SECRET_KEYS[@]}" DATABASE_URL DATABASE_DIRECT_URL STORAGE_BUCKET
  BULL_BOARD_USER)

# ---------------------------------------------------------------------------
# .env — used by every mode. Compose interpolates from it; the dev stack reads it directly.
# ---------------------------------------------------------------------------
if [[ ! -f .env ]]; then
  if [[ $CHECK_ONLY -eq 1 ]]; then
    sec::err ".env is missing — run ./scripts/gen-env.sh to create it"
    exit 1
  fi
  cp .env.example .env
  sec::ok "Created .env from .env.example"
fi

# .env ends up holding the same real credentials as the per-app files, so it gets the same mode.
# Skipped under --check, which must not touch anything.
[[ $CHECK_ONLY -eq 1 ]] || chmod 600 .env 2>/dev/null || true

if [[ $CHECK_ONLY -eq 1 ]]; then
  MISSING=()
  for key in BETTER_AUTH_SECRET POSTGRES_ADMIN_USER POSTGRES_ADMIN_PASSWORD \
    API_DB_USER API_DB_PASSWORD WORKER_DB_USER WORKER_DB_PASSWORD \
    SCHEDULER_DB_USER SCHEDULER_DB_PASSWORD GARAGE_RPC_SECRET GARAGE_ADMIN_TOKEN \
    STORAGE_ACCESS_KEY STORAGE_SECRET_KEY REDIS_CACHE_PASSWORD REDIS_QUEUE_PASSWORD; do
    [[ -n "$(env_value "$key")" ]] || MISSING+=("$key")
  done
  if [[ ${#MISSING[@]} -eq 0 ]]; then
    sec::ok "All production-required keys are present in .env"
  else
    sec::warn "Missing from .env: ${MISSING[*]}"
    sec::log "Run ./scripts/gen-env.sh --prod to fill them in."
  fi

  MISSING_FILES=()
  STALE_FILES=()
  check_app_env() {
    local file="$1" key
    shift
    if [[ ! -f "$file" ]]; then
      sec::warn "$file missing (needed by compose.prod.yml)"
      MISSING_FILES+=("$file")
      return
    fi
    local absent=()
    for key in "$@"; do
      grep -qE "^${key}=.+" "$file" || absent+=("$key")
    done
    if [[ ${#absent[@]} -eq 0 ]]; then
      sec::ok "$file present"
    else
      sec::warn "$file is stale — missing: ${absent[*]}"
      STALE_FILES+=("$file")
    fi
  }

  # write_file leaves an existing file untouched, so a file generated before a credential was
  # narrowed still carries it. Missing keys alone would not catch that.
  OVERBROAD_FILES=()
  reject_app_env_keys() {
    local file="$1" key
    shift
    [[ -f "$file" ]] || return 0
    local present=()
    for key in "$@"; do
      if grep -qE "^${key}=" "$file"; then present+=("$key"); fi
    done
    if [[ ${#present[@]} -gt 0 ]]; then
      sec::err "$file carries credentials this runtime must not hold: ${present[*]}"
      OVERBROAD_FILES+=("$file")
    fi
  }

  check_app_env .env.api DATABASE_URL BETTER_AUTH_SECRET REDIS_CACHE_PASSWORD REDIS_QUEUE_PASSWORD \
    STORAGE_ACCESS_KEY STORAGE_SECRET_KEY TRUST_PROXY_CIDRS
  check_app_env .env.worker DATABASE_URL REDIS_QUEUE_PASSWORD STORAGE_ACCESS_KEY STORAGE_SECRET_KEY
  check_app_env .env.scheduler DATABASE_URL REDIS_QUEUE_PASSWORD STORAGE_ACCESS_KEY STORAGE_SECRET_KEY
  check_app_env .env.migration DATABASE_URL

  UNPINNED_IMAGES=()
  for key in APP_IMAGE MIGRATION_IMAGE; do
    [[ "$(env_value "$key")" =~ @sha256:[0-9a-f]{64}$ ]] || UNPINNED_IMAGES+=("$key")
  done
  if [[ ${#UNPINNED_IMAGES[@]} -gt 0 ]]; then
    sec::err "Not pinned to a digest (<image>@sha256:<64 hex>): ${UNPINNED_IMAGES[*]}"
  fi

  UNUSABLE_VALUES=()
  if grep -qxF "MAIL_DEFAULT_EMAIL=${PLACEHOLDER_SENDER}" .env.worker 2>/dev/null; then
    sec::err ".env.worker: MAIL_DEFAULT_EMAIL is still ${PLACEHOLDER_SENDER}. Set a real sender address."
    UNUSABLE_VALUES+=(.env.worker)
  fi
  if grep -qE '^STORAGE_ENDPOINT=http://[^.:/]+(:[0-9]+)?/?$' .env.api 2>/dev/null &&
    ! grep -qE '^STORAGE_PUBLIC_ENDPOINT=.+' .env.api; then
    sec::err ".env.api: STORAGE_ENDPOINT is an internal host. Set STORAGE_PUBLIC_ENDPOINT to the public storage origin."
    UNUSABLE_VALUES+=(.env.api)
  fi

  reject_app_env_keys .env.worker BETTER_AUTH_SECRET REDIS_CACHE_PASSWORD STORAGE_LOCAL_SIGNING_SECRET
  reject_app_env_keys .env.scheduler BETTER_AUTH_SECRET REDIS_CACHE_PASSWORD \
    STORAGE_LOCAL_SIGNING_SECRET
  reject_app_env_keys .env.migration BETTER_AUTH_SECRET REDIS_CACHE_PASSWORD REDIS_QUEUE_PASSWORD \
    STORAGE_ACCESS_KEY STORAGE_SECRET_KEY STORAGE_LOCAL_SIGNING_SECRET

  INVALID_STORAGE_KEY=0
  if ! is_garage_storage_key; then
    sec::err "STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY are not Garage-format keys ('GK' + 24 hex, 64 hex) — garage-init will refuse them."
    INVALID_STORAGE_KEY=1
  fi

  # A preflight that always exits 0 cannot gate anything — CI and build-prod.sh rely on the status.
  if [[ ${#MISSING[@]} -gt 0 || ${#MISSING_FILES[@]} -gt 0 || ${#STALE_FILES[@]} -gt 0 ||
    ${#OVERBROAD_FILES[@]} -gt 0 || ${#UNPINNED_IMAGES[@]} -gt 0 || ${#UNUSABLE_VALUES[@]} -gt 0 || $INVALID_STORAGE_KEY -eq 1 ]]; then
    sec::err "Environment is incomplete for a production boot."
    [[ ${#STALE_FILES[@]} -gt 0 ]] && sec::log "Run ./scripts/gen-env.sh --prod --force to add the missing keys: ${STALE_FILES[*]}"
    [[ ${#OVERBROAD_FILES[@]} -gt 0 ]] && sec::log "Run ./scripts/gen-env.sh --prod --force to remove these credentials: ${OVERBROAD_FILES[*]}"
    exit 1
  fi
  exit 0
fi

if [[ $ROTATE -eq 1 ]]; then
  confirm_rotation
  for file in .env "${APP_ENV_FILES[@]}"; do backup_file "$file"; done
fi

# A dev secret still has to be a real secret: BETTER_AUTH_SECRET signs session cookies, and the
# example ships a placeholder that would otherwise be shared by every clone of this repo.
ensure_secret BETTER_AUTH_SECRET 32

ensure_storage_key() {
  if [[ $ROTATE -eq 0 ]] && is_garage_storage_key &&
    [[ "$(env_value STORAGE_ACCESS_KEY)" != "$(example_value STORAGE_ACCESS_KEY)" ]]; then
    return 0
  fi
  set_env_value STORAGE_ACCESS_KEY "GK$(random_hex 12)"
  set_env_value STORAGE_SECRET_KEY "$(random_hex 32)"
  GENERATED+=(STORAGE_ACCESS_KEY STORAGE_SECRET_KEY)
}

ensure_runtime_credentials() {
  ensure_value API_DB_USER api_user
  ensure_secret API_DB_PASSWORD 24
  ensure_value WORKER_DB_USER worker_user
  ensure_secret WORKER_DB_PASSWORD 24
  ensure_value SCHEDULER_DB_USER scheduler_user
  ensure_secret SCHEDULER_DB_PASSWORD 24
  ensure_storage_key
  ensure_secret REDIS_CACHE_PASSWORD 24
  ensure_secret REDIS_QUEUE_PASSWORD 24
  ensure_value_over_example GARAGE_RPC_SECRET "$(random_hex 32)"
  ensure_secret GARAGE_ADMIN_TOKEN 32
}

if [[ "$MODE" == "dev" ]]; then
  ensure_runtime_credentials

  sec::ok "Dev environment ready."
  report_changes
  sec::log "Next: ./scripts/doctor.sh && ./scripts/build-dev.sh"
  exit 0
fi

# ---------------------------------------------------------------------------
# Production: role credentials in .env, then one env file per runtime.
# ---------------------------------------------------------------------------
POSTGRES_DB_VALUE="$(env_value POSTGRES_DB)"
POSTGRES_DB_VALUE="${POSTGRES_DB_VALUE:-nestjs_db}"
ensure_value POSTGRES_DB "$POSTGRES_DB_VALUE"

# db-grants provisions these three roles; each app then connects as exactly one of them.
ensure_value POSTGRES_ADMIN_USER postgres
ensure_secret POSTGRES_ADMIN_PASSWORD 24
ensure_runtime_credentials

ensure_secret STORAGE_LOCAL_SIGNING_SECRET 32
ensure_value STORAGE_BUCKET uploads
ensure_secret BULL_BOARD_PASSWORD 18
ensure_value BULL_BOARD_USER admin

ADMIN_USER="$(env_value POSTGRES_ADMIN_USER)"
ADMIN_PASSWORD="$(env_value POSTGRES_ADMIN_PASSWORD)"
DB_NAME="$(env_value POSTGRES_DB)"
AUTH_SECRET="$(env_value BETTER_AUTH_SECRET)"
STORAGE_KEY="$(env_value STORAGE_ACCESS_KEY)"
STORAGE_SECRET="$(env_value STORAGE_SECRET_KEY)"
BUCKET="$(env_value STORAGE_BUCKET)"
LOCAL_SIGNING_SECRET="$(env_value STORAGE_LOCAL_SIGNING_SECRET)"
REDIS_CACHE_PW="$(env_value REDIS_CACHE_PASSWORD)"
REDIS_QUEUE_PW="$(env_value REDIS_QUEUE_PASSWORD)"
BOARD_USER="$(env_value BULL_BOARD_USER)"
BOARD_PASSWORD="$(env_value BULL_BOARD_PASSWORD)"

# Generated passwords are base64url and need no escaping, but ensure_secret preserves an
# operator-supplied one, which may carry a character that would reshape the URL.
dsn_for() {
  local file="$1" key="$2" user="$3" password="$4" address="postgres:5432/${DB_NAME}" previous=''
  if [[ -f "$file" ]]; then previous="$(file_value "$file" "$key")"; fi
  if [[ "$previous" == postgres*://*@* ]]; then address="${previous#*@}"; fi
  printf 'postgresql://%s:%s@%s' \
    "$(sec::urlencode "$user")" "$(sec::urlencode "$password")" "$address"
}

API_DSN="$(dsn_for .env.api DATABASE_URL "$(env_value API_DB_USER)" "$(env_value API_DB_PASSWORD)")"
WORKER_DSN="$(dsn_for .env.worker DATABASE_URL "$(env_value WORKER_DB_USER)" "$(env_value WORKER_DB_PASSWORD)")"
SCHEDULER_DSN="$(dsn_for .env.scheduler DATABASE_URL "$(env_value SCHEDULER_DB_USER)" "$(env_value SCHEDULER_DB_PASSWORD)")"
ADMIN_DSN="$(dsn_for .env.migration DATABASE_URL "$ADMIN_USER" "$ADMIN_PASSWORD")"
ADMIN_DIRECT_DSN="$(dsn_for .env.migration DATABASE_DIRECT_URL "$ADMIN_USER" "$ADMIN_PASSWORD")"

SHARED_STORAGE="STORAGE_ENDPOINT=http://garage:3900
STORAGE_ACCESS_KEY=${STORAGE_KEY}
STORAGE_SECRET_KEY=${STORAGE_SECRET}
STORAGE_BUCKET=${BUCKET}
STORAGE_REGION=us-east-1"

SENDER="$(env_value MAIL_DEFAULT_EMAIL)"
PUBLIC_STORAGE_ENDPOINT="$(env_value STORAGE_PUBLIC_ENDPOINT)"
PUBLIC_STORAGE_ENDPOINT="${PUBLIC_STORAGE_ENDPOINT:-$PLACEHOLDER_STORAGE_ENDPOINT}"

write_file .env.api "# Generated by scripts/gen-env.sh — the api connects as its own least-privilege role.
NODE_ENV=production
PORT=3000
DATABASE_URL=${API_DSN}
BETTER_AUTH_SECRET=${AUTH_SECRET}
# Both must point at real hosts before this is exposed: BETTER_AUTH_URL is the api origin and
# FRONTEND_BASE_URL is the SPA that renders the reset/verify/delete pages linked from emails.
BETTER_AUTH_URL=http://localhost:3000
FRONTEND_BASE_URL=http://localhost:4200
CORS_ORIGINS=http://localhost:4200
# 'none' means that clients connect directly. Behind a proxy, list the addresses it connects from,
# for example TRUST_PROXY_CIDRS=10.0.1.5, or all clients share the rate limits of one address.
TRUST_PROXY_CIDRS=none
REDIS_CACHE_PASSWORD=${REDIS_CACHE_PW}
REDIS_QUEUE_PASSWORD=${REDIS_QUEUE_PW}
${SHARED_STORAGE}
# The browser uploads to and downloads from this origin. Replace it with the public storage origin.
STORAGE_PUBLIC_ENDPOINT=${PUBLIC_STORAGE_ENDPOINT}
STORAGE_LOCAL_SIGNING_SECRET=${LOCAL_SIGNING_SECRET}
BULL_BOARD_USER=${BOARD_USER}
BULL_BOARD_PASSWORD=${BOARD_PASSWORD}
# Empty fails closed (no metrics). Widen to your pod CIDR when scraping from outside the host.
METRICS_ALLOW_CIDRS=127.0.0.1/32"

write_file .env.worker "# Generated by scripts/gen-env.sh — the worker connects as its own least-privilege role.
NODE_ENV=production
DATABASE_URL=${WORKER_DSN}
FRONTEND_BASE_URL=http://localhost:4200
REDIS_QUEUE_PASSWORD=${REDIS_QUEUE_PW}
${SHARED_STORAGE}
MAIL_HOST=mailpit
MAIL_PORT=1025
MAIL_DEFAULT_EMAIL=${SENDER:-$PLACEHOLDER_SENDER}"

write_file .env.scheduler "# Generated by scripts/gen-env.sh — the scheduler connects as its own least-privilege role.
NODE_ENV=production
DATABASE_URL=${SCHEDULER_DSN}
REDIS_QUEUE_PASSWORD=${REDIS_QUEUE_PW}
${SHARED_STORAGE}"

write_file .env.migration "# Generated by scripts/gen-env.sh — migrations run as the admin role that owns the schema.
NODE_ENV=production
DATABASE_URL=${ADMIN_DSN}
# DDL is session-scoped, so it must bypass a transaction-mode pooler when one is deployed.
DATABASE_DIRECT_URL=${ADMIN_DIRECT_DSN}
RUN_SEED=false"

echo ""
sec::ok "Production environment ready."
report_changes
sec::warn "These files contain real credentials and are gitignored — never commit them."
if grep -qxF "MAIL_DEFAULT_EMAIL=${PLACEHOLDER_SENDER}" .env.worker; then
  sec::warn "MAIL_DEFAULT_EMAIL is still the placeholder ${PLACEHOLDER_SENDER}. The worker REJECTS"
  sec::warn "that literal value in production, so it will crash-loop on boot until you set a real"
  sec::warn "sender address in .env.worker — no address can be generated for you."
fi
sec::log "Before exposing this stack, also replace BETTER_AUTH_URL / FRONTEND_BASE_URL /"
sec::log "CORS_ORIGINS / STORAGE_PUBLIC_ENDPOINT in .env.api and MAIL_HOST in .env.worker with your"
sec::log "real hosts. Behind a proxy, also set TRUST_PROXY_CIDRS in .env.api."
sec::log "Next: ./scripts/build-prod.sh"
