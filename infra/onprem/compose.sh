#!/usr/bin/env bash
# The one docker compose command of a customer's server: the project, the compose files and the env file, so that no script and
# no person types them differently.
#
#   infra/onprem/compose.sh ps
#   infra/onprem/compose.sh logs -f backend
#   infra/onprem/compose.sh --data-tier up -d postgres storage     only the database and the file store (before the organization exists)
#   [ENV_FILE=env/onprem.env] [COMPOSE_PROJECT=emithran-onprem]
#
# env/onprem.compose.yml, if it is there, is added last: the place for what only this server needs (another port, another memory
# limit). It is not in git. --data-tier leaves it and the on-premises overlay out: the overlay requires the organization's id, which a
# new server does not have until its database is loaded.
set -euo pipefail
cd "$(dirname "$0")/../.."
env_file="${ENV_FILE:-env/onprem.env}"
[ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 2; }
files=(-f docker-compose.prod.yml -f docker-compose.data.yml)
if [ "${1:-}" = "--data-tier" ]; then
  shift
else
  files+=(-f docker-compose.onprem.yml)
  [ ! -f env/onprem.compose.yml ] || files+=(-f env/onprem.compose.yml)
fi
exec docker compose -p "${COMPOSE_PROJECT:-emithran-onprem}" "${files[@]}" --env-file "$env_file" "$@"
