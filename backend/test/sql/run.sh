#!/usr/bin/env bash
# Runs every test/sql/*.test.sql against a throwaway Postgres in Docker: a fresh database per test, minimal stand-ins for the
# Supabase pieces (test/sql/00_stubs.sql), then the migrations under test, then the test's own ASSERTs. No port is published
# and nothing outside the container is touched.
#   npm run test:sql              all tests
#   npm run test:sql -- retention one test
set -euo pipefail
cd "$(dirname "$0")"

IMAGE="${POSTGRES_IMAGE:-postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73}"
MIGRATIONS=(917_cad_uploads 918_free_tier_housekeeping 919_audit_events 920_job_queue 921_security_hardening 922_revoke_anon_table_access 923_cad_upload_analysed 930_postgres_compat 931_identity_functions 933_kpi_views 935_api_keys_auth 936_quality_control_tenancy 937_update_cost_competency_atomic 940_organization_exchange_rates 941_should_cost_calibration_consumption 942_security_definer_review 943_platform_admins 944_organization_admin_settings 945_delete_bom_item_cascade 949_ai_usage_daily 950_copilot_memory_proposals 951_cad_runner_role 952_should_cost_tracking_lineage 953_mhr_calibration_baseline 954_drop_api_keys 955_casting_analyses 957_casting_draw_direction 960_casting_override_binding 961_sand_variable_overrides 962_sand_cost_snapshots 965_delete_bom_item_cascade_relies_on_fk_cascade 968_plastic_pull_directions 969_begin_scenario_application 971_mhr_operators_fractional 973_reference_data_snapshots 974_reference_data_snapshots_no_truncate 1002_machining_allowance 1004_location_electricity_prices 1015_tooling_cost_process_and_catalog_source 1066_bom_item_source_component 1068_bom_item_two_model_comparison 1069_drop_two_model_source_link 1121_consumable_prices_read_policy 1122_tables_closed_to_everyone 1135_drop_electronics_module 1166_ai_usage_by_feature 1167_cost_studio_checkpoints 1168_cost_studio_checkpoints_write_policies 1169_bom_item_look_models 1170_cad_upload_held_for_review 1173_drop_bom_item_look_models 1175_ai_usage_calls 1176_cad_upload_drawings 1180_cad_upload_drawing_readings 1192_factory_quote_rates)
NAME="sqltest-$$"
trap 'docker rm -f "$NAME" "$NAME-compat" >/dev/null 2>&1 || true' EXIT

start() { # a throwaway Postgres; roles are shared by every database in one, so the tests that need roles of their own get their own
  docker run -d --rm --name "$1" -e POSTGRES_PASSWORD=test --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" -v "$PWD/../../migrations":/migrations:ro "$IMAGE" >/dev/null
  for _ in $(seq 1 60); do docker exec "$1" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
}
start "$NAME"
CT="$NAME"
psql() { docker exec -i "$CT" psql -U postgres -v ON_ERROR_STOP=1 -q "$@"; }

failed=0
for test in ${1:+$1.test.sql} ${1:-*.test.sql}; do
  [ -f "$test" ] || continue
  db="t_${test%.test.sql}"
  # compat_* tests run on a bare database: no Supabase stand-ins, only migration 930, because they prove 930 provides everything
  # (roles, auth schema, uid/role/jwt) by itself. Every other test starts from the stubs and applies all migrations.
  if [[ "$test" == compat_* ]]; then
    CT="$NAME-compat"; docker rm -f "$CT" >/dev/null 2>&1 || true; start "$CT"
    psql -d postgres -c "CREATE DATABASE $db" >/dev/null
    migrations=(930_postgres_compat 931_identity_functions 932_user_directory)
  else
    psql -d postgres -c "CREATE DATABASE $db" >/dev/null
    psql -d "$db" < 00_stubs.sql >/dev/null
    migrations=("${MIGRATIONS[@]}")
  fi
  # A migration that does not apply is a failure of its own, never skipped: only a file that does not exist yet is passed over.
  for m in "${migrations[@]}"; do
    [ -f "../../migrations/$m.sql" ] || continue
    psql -d "$db" < "../../migrations/$m.sql" >/dev/null
  done
  # A test of a migration that needs tables no other test has brings them itself: <name>.setup.sql is loaded after the common
  # migrations, then the migrations the test names on a line "-- migrations: <file> [<file> ...]" are applied.
  setup="${test%.test.sql}.setup.sql"
  if [ -f "$setup" ]; then psql -d "$db" < "$setup" >/dev/null; fi
  for m in $(sed -n 's/^-- migrations: //p' "$test"); do psql -d "$db" < "../../migrations/$m.sql" >/dev/null; done
  if psql -d "$db" < "$test" 2>/tmp/sqltest-$$.err; then echo "  ok   $test"; else echo "  FAIL $test"; sed 's/^/       /' /tmp/sqltest-$$.err; failed=1; fi
  if [[ "$test" == compat_* ]]; then docker rm -f "$CT" >/dev/null 2>&1 || true; CT="$NAME"; fi
done
exit $failed
