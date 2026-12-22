#!/usr/bin/env bash
# Boot the prod stack in single-node Swarm for prod-parity testing.
# Validator placeholders live in docker/compose.swarm-local-test.yml — only
# variables consumed by ${} substitution in compose YAML are exported here.
#
# Usage:
#   ./scripts/swarm-local-test.sh           # default API_REPLICAS=2 WORKER_REPLICAS=2
#   ./scripts/swarm-local-test.sh up
#   ./scripts/swarm-local-test.sh down
#   API_REPLICAS=5 ./scripts/swarm-local-test.sh up
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/security/_lib.sh"
cd "$(sec::repo_root)"
sec::source_env SWARM_STACK_NAME IMAGE_REGISTRY IMAGE_NAMESPACE IMAGE_TAG \
  COMPOSE_PROJECT_NAME API_REPLICAS WORKER_REPLICAS

STACK="${SWARM_STACK_NAME:-app}-local-test"
ACTION="${1:-up}"

assert_local_single_node_swarm() {
  local endpoint nodes
  if [[ -n "${DOCKER_HOST:-}" ]]; then
    sec::err "Unset DOCKER_HOST before you run this script."
    exit 2
  fi
  endpoint=$(docker context inspect --format '{{ (index .Endpoints "docker").Host }}')
  case "$endpoint" in
    unix:///* | npipe:////./pipe/*) ;;
    *)
      sec::err "The current Docker context does not use a local socket. Select a local context."
      exit 2
      ;;
  esac
  if ! nodes=$(docker node ls --quiet); then
    sec::err "This Docker engine is not a swarm manager. Run: docker swarm init"
    exit 2
  fi
  if [[ $(wc -l <<<"$nodes") -ne 1 ]]; then
    sec::err "This swarm has more than one node. Use a single-node swarm for the local test."
    exit 2
  fi
}

assert_local_single_node_swarm

case "$ACTION" in
  down) docker stack rm "$STACK"; exit 0 ;;
  up) ;;
  *) echo "usage: $0 [up|down]" >&2; exit 1 ;;
esac

export IMAGE_REGISTRY="${IMAGE_REGISTRY:-ghcr.io}"
export IMAGE_NAMESPACE="${IMAGE_NAMESPACE:-local}"
export IMAGE_TAG="${IMAGE_TAG:-latest}"
export APP_IMAGE="${IMAGE_REGISTRY}/${IMAGE_NAMESPACE}/app:${IMAGE_TAG}"
export MIGRATION_IMAGE="${IMAGE_REGISTRY}/${IMAGE_NAMESPACE}/migration:${IMAGE_TAG}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-nestjs-fastify-nx}"
export API_REPLICAS="${API_REPLICAS:-2}"
export WORKER_REPLICAS="${WORKER_REPLICAS:-2}"

# Docker 29.x's stack deploy parser doesn't resolve the `!override`/`!reset` tags
# our compose.swarm.yml relies on — produces `depends_on must be a list` on worker/scheduler.
# Workaround: let `docker compose config` resolve the merge first, then pipe the
# canonical model into stack deploy. `--resolve-image=never` keeps the local image store.
# Compose → Swarm canonicalisation pipeline:
#   1. `docker compose config` resolves overlays + interpolation
#   2. swarmify-compose.mjs flattens depends_on map → list (Swarm only takes short-form;
#      compose drops the `!override` tag during merge so we re-canonicalise here)
#   3. docker stack deploy consumes the canonical model from stdin
docker compose \
  --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f docker/compose.swarm.yml \
  -f docker/compose.swarm-local-test.yml \
  -f docker/compose.swarm-local-test-overrides.yml \
  -f docker/compose.prod-smoke-db.yml \
  config --format json \
  | node "${SCRIPT_DIR}/security/swarmify-compose.mjs" \
  | docker stack deploy --resolve-image=never -c - "$STACK"
