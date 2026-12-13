#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/security/_lib.sh"

usage() {
  cat <<'USAGE'
Usage:
  ./scripts/build-prod.sh [--context NAME]
  ./scripts/build-prod.sh --boot --context LOCAL_NAME --project nestjs-fastify-nx-smoke-NAME

Default: build and tag images only. No stack is started, stopped or removed.
--boot starts a fresh Compose smoke project on a local socket with local fixtures.
It refuses any already-used project name. See docs/deployment.md for real deploys.
IMAGE_REGISTRY, IMAGE_NAMESPACE and IMAGE_TAG configure image tags.
NO_UP=1 is still supported and conflicts with --boot.
USAGE
}

boot=0
context=''
project=''
while (($#)); do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --boot) boot=1; shift ;;
    --context|--project)
      [[ -n "${2:-}" && "$2" != -* ]] || { sec::err "$1 requires a name"; exit 2; }
      if [[ "$1" == --context ]]; then context="$2"; else project="$2"; fi
      shift 2 ;;
    *) sec::err "Unknown option: $1"; usage >&2; exit 2 ;;
  esac
done

docker_cmd=(docker)
if [[ -n "$context" ]]; then docker_cmd+=(--context "$context"); fi

cd "$(sec::repo_root)"
sec::source_env IMAGE_REGISTRY IMAGE_NAMESPACE IMAGE_TAG
if ((boot)); then
  [[ "${NO_UP:-0}" != 1 ]] || { sec::err "--boot conflicts with NO_UP=1"; exit 2; }
  if [[ -z "$context" || ! "$project" =~ ^nestjs-fastify-nx-smoke-[a-z0-9][a-z0-9-]*$ ]]; then
    sec::err "--boot requires --context and --project nestjs-fastify-nx-smoke-NAME"
    exit 2
  fi
  [[ -z "${DOCKER_HOST:-}" ]] || { sec::err "Unset DOCKER_HOST before using --boot"; exit 2; }
  endpoint=$("${docker_cmd[@]}" context inspect "$context" --format '{{ (index .Endpoints "docker").Host }}')
  case "$endpoint" in
    unix:///*|npipe:////./pipe/*) ;;
    *) sec::err "Refusing to boot: Docker context does not use a local socket."; exit 2 ;;
  esac
  sec::source_env STORAGE_ENDPOINT MAIL_HOST API_PORT GARAGE_PORT MAILPIT_HTTP_PORT PROD_STARTUP_TIMEOUT_SECONDS
  case "${STORAGE_ENDPOINT:-}" in
    ''|http://localhost|http://localhost:*|http://127.0.0.1|http://127.0.0.1:*|http://garage:3900) ;;
    *) sec::err "--boot is local-only; external S3 settings will not be overridden."; exit 2 ;;
  esac
  case "${MAIL_HOST:-}" in
    ''|localhost|127.0.0.1|mailpit) ;;
    *) sec::err "--boot is local-only; external SMTP settings will not be overridden."; exit 2 ;;
  esac
elif [[ -n "$project" ]]; then
  sec::err "--project requires --boot"
  exit 2
fi

ensure_unused_project() {
  local resource existing name names format
  local -a list_args
  for resource in container network volume; do
    list_args=(ls)
    format='{{.Name}}'
    if [[ "$resource" == container ]]; then
      list_args+=(--all)
      format='{{.Names}}'
    fi
    existing=$("${docker_cmd[@]}" "$resource" "${list_args[@]}" --quiet \
      --filter "label=com.docker.compose.project=${project}") || return 1
    if [[ -n "$existing" ]]; then
      sec::err "Docker project ${project} already has a ${resource}; choose a new project."
      return 2
    fi
    names=$("${docker_cmd[@]}" "$resource" "${list_args[@]}" --format "$format") || return 1
    while IFS= read -r name; do
      if [[ "$name" == "$project" || "$name" == "${project}_"* || "$name" == "${project}-"* ]]; then
        sec::err "Docker project ${project} overlaps an existing ${resource}; choose another."
        return 2
      fi
    done <<< "$names"
  done
}

if ((boot)); then ensure_unused_project; fi
IMAGE_REGISTRY="${IMAGE_REGISTRY:-ghcr.io}"
IMAGE_NAMESPACE="${IMAGE_NAMESPACE:-local}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
if ((boot)); then IMAGE_TAG="$project"; fi
export IMAGE_REGISTRY IMAGE_NAMESPACE IMAGE_TAG
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
prefix="${IMAGE_REGISTRY}/${IMAGE_NAMESPACE}"

sec::log "Building production images under ${prefix}/*:${IMAGE_TAG}"
"${docker_cmd[@]}" buildx bake -f docker-bake.hcl production --load
printf '  %-14s %10s\n' service size
for svc in app migration; do
  bytes=$("${docker_cmd[@]}" image inspect "${prefix}/${svc}:${IMAGE_TAG}" --format '{{.Size}}')
  printf '  %-14s %7s MB\n' "$svc" "$(awk -v b="$bytes" 'BEGIN { printf "%.0f", b / 1024 / 1024 }')"
done

if ((!boot)); then
  sec::ok "Build complete. No stack started or stopped."
  exit 0
fi

ensure_unused_project
random_db_password() {
  local password
  password=$(od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]')
  if [[ ! "$password" =~ ^[0-9a-f]{48}$ ]]; then
    sec::err "Could not generate isolated PostgreSQL credentials."
    return 1
  fi
  printf '%s' "$password"
}

POSTGRES_ADMIN_PASSWORD=$(random_db_password)
API_DB_PASSWORD=$(random_db_password)
WORKER_DB_PASSWORD=$(random_db_password)
SCHEDULER_DB_PASSWORD=$(random_db_password)
export POSTGRES_ADMIN_PASSWORD API_DB_PASSWORD WORKER_DB_PASSWORD SCHEDULER_DB_PASSWORD
export POSTGRES_DB=nestjs_smoke POSTGRES_ADMIN_USER=smoke_admin
export API_DB_USER=smoke_api WORKER_DB_USER=smoke_worker SCHEDULER_DB_USER=smoke_scheduler
export APP_IMAGE="${prefix}/app:${IMAGE_TAG}" MIGRATION_IMAGE="${prefix}/migration:${IMAGE_TAG}"
export API_BIND_HOST=127.0.0.1
compose=("${docker_cmd[@]}" compose -p "$project" --env-file .env
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.swarm-local-test.yml
  -f docker/compose.prod-smoke-db.yml)

sec::log "Booting local smoke project ${project}"
if ! "${compose[@]}" up -d --no-recreate --wait --wait-timeout "${PROD_STARTUP_TIMEOUT_SECONDS:-120}"; then
  sec::err "Local smoke project did not become healthy."
  "${compose[@]}" ps -a || true
  "${compose[@]}" logs --tail=100 api worker scheduler migration garage-init || true
  exit 1
fi

api="http://127.0.0.1:${API_PORT:-3000}"
live=$(curl -sS -o /dev/null --max-time 10 -w '%{http_code}' "$api/api/v1/health/live" || true)
ready=$(curl -sS -o /dev/null --max-time 10 -w '%{http_code}' "$api/api/v1/health/ready" || true)
docs=$(curl -sS -o /dev/null --max-time 10 -w '%{http_code}' "$api/docs-json" || true)
if [[ "$live" != 200 || "$ready" != 200 || "$docs" != 404 ]]; then
  sec::err "Smoke failed (live=${live}, ready=${ready}, docs=${docs})."
  "${compose[@]}" logs --tail=100 api worker scheduler migration || true
  exit 1
fi

sec::ok "Local smoke passed: ${api}/api/v1/health."
sec::log "To stop only this smoke project later:"
printf '    APP_IMAGE=%q MIGRATION_IMAGE=%q ' "$APP_IMAGE" "$MIGRATION_IMAGE"
printf '%q ' "${compose[@]}"
printf 'down\n'
