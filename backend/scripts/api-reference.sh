#!/usr/bin/env bash
# Writes docs/API-REFERENCE.md from the reviewed route inventory (the snapshot
# route-policies.spec.ts keeps current). Run after `npx jest route-policies -u`.
# With --check it writes nothing and fails when the file is not what it would write.
#
# The file holds one line a route and nothing counted over all of them: a total
# at its foot was rewritten by every change of a route, so any two such changes
# conflicted on that one line, and the conflicts resolved by hand left it wrong.
# A conflict in this file is never merged by hand: take either side and run this.
set -euo pipefail
export LC_ALL=C   # one sort order on every machine
root="$(cd "$(dirname "$0")/../.." && pwd)"
snap="$root/backend/src/test/common/authz/__snapshots__/route-policies.spec.ts.snap"
doc="$root/docs/API-REFERENCE.md"
out="$doc"
if [ "${1:-}" = "--check" ]; then
  out="$(mktemp)"
  trap 'rm -f "$out"' EXIT
fi
{
cat <<'HEAD'
# eMithran API reference

Every route of the public API, grouped by resource. Generated from the reviewed route inventory by `backend/scripts/api-reference.sh`; do not edit by hand. Rules and conventions (envelope, errors, paging, caching, versioning): [API.md](API.md). A live, browsable version with request and response schemas is served by the backend at `/docs` where enabled.

**Base path:** `/api/v1`. **Auth:** `Authorization: Bearer <token>` on everything except `public`. **Errors:** RFC 9457 `application/problem+json`. **Success:** `{ "success": true, "data": …, "metadata": { "timestamp", "requestId" } }`.

**Access levels**

| Level | Who may call |
|---|---|
| `public` | Anyone, no sign-in |
| `authenticated` | Any signed-in user, no organization needed |
| `viewer` | Organization member with at least read access |
| `member` | Organization member who may edit project data |
| `admin` | Organization admin: org settings, rates and master data, forced or bulk deletes |
| `platform-admin` | eMithran staff only |

HEAD
grep -E '^"?(org:|public|authenticated|platform)' "$snap" | sed 's/^"//' | awk '
{
  lvl=$1; sub(/^org:/,"",lvl)
  m=$2; p=$3; h=$4
  sub(/"$/,"",h)   # the closing quote of the snapshot, on its last route
  sub(/_/,"-",lvl)
  if (p ~ /^\/api\/v1\//) { sub(/^\/api\/v1\//,"",p); full="/api/v1/" p; res=p; sub(/\/.*/,"",res) }
  else { full=p; res="(unversioned: liveness and health)" }
  printf "%s\t%s\t%s\t%s\t%s\n", res, full, m, lvl, h
}' | sort -t$'\t' -k1,1 -k2,2 -k3,3 | awk -F'\t' '
{ if($1!=cur){ if(cur!="") print ""; cur=$1; printf "## %s\n\n| Method | Path | Access | Handler |\n|---|---|---|---|\n", $1 }
  printf "| %s | `%s` | %s | %s |\n", $3, $2, $4, $5 }'
} > "$out"
if [ "$out" = "$doc" ]; then
  echo "wrote $doc"
elif cmp -s "$out" "$doc"; then
  echo "docs/API-REFERENCE.md is up to date"
else
  echo "docs/API-REFERENCE.md is not what the route inventory gives. Run: npm run api-reference (in backend/)" >&2
  diff "$doc" "$out" | head -20 >&2 || true
  exit 1
fi
