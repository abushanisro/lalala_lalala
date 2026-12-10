#!/usr/bin/env bash
# Tells us that a customer's server is well. Nobody can look at this server from outside their network, so it reports outward
# itself: every five minutes (a systemd timer, infra/onprem/install-health-timer.sh) it checks what fails quietly and calls an
# address we watch.
#
#   all well        GET  <HEALTH_HEARTBEAT_URL>
#   something not   POST <HEALTH_HEARTBEAT_URL>/fail, with one line per failed check (a name and numbers, never a setting's value)
#   server off, cut from the internet, or this timer dead: nothing arrives, and the silence is the alert.
#
#   infra/onprem/health-signal.sh            from the app folder; prints every check; exit code 0 only when all are well
#   HEALTH_CHECKS="app disk" ...             some checks only (default: all five)
#   HEALTH_SILENT=1 ...                      check and print, call nobody (a release asks this way whether the server is well)
#   [ENV_FILE=env/onprem.env] [COMPOSE_PROJECT=emithran-onprem]
#
# The checks, and the settings they read from the env file (as text; the file is never executed):
#   app          /api/health/ready answers 200 inside the backend container: the database, the file store and the CAD engine answer
#   site         https://<SITE_ADDRESS>/api/health/ready answers 200 through the proxy, its certificate verified against
#                <TLS_CERT_DIR>/ca.pem: what a person at their desk gets (HEALTH_SITE_PORT if the proxy is not on 443)
#   certificate  <TLS_CERT_DIR>/fullchain.pem is valid for at least HEALTH_CERT_MIN_DAYS more days (default 21)
#   disk         the disk this app is on and the backup disk (BACKUP_DIR) each have HEALTH_DISK_MIN_FREE_GB free (default 5)
#   backup       the newest database archive and the newest files archive in BACKUP_DIR are younger than
#                HEALTH_BACKUP_MAX_AGE_HOURS (default 36): last night's backup happened
set -uo pipefail
cd "$(dirname "$0")/../.."

env_file="${ENV_FILE:-env/onprem.env}"
[ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 2; }
setting() { sed -n "s/^$1=//p" "$env_file" | tail -1; }
number() { local value; value="$(setting "$1")"; printf '%s' "${value:-$2}" | grep -Eq '^[0-9]{1,6}$' || { echo "$1 must be a whole number" >&2; exit 2; }; printf '%s' "${value:-$2}"; }
project="${COMPOSE_PROJECT:-emithran-onprem}"
checks="${HEALTH_CHECKS:-app site certificate disk backup}"
url="$(setting HEALTH_HEARTBEAT_URL)"
[ "${HEALTH_SILENT:-}" != 1 ] || url=""
site="$(setting SITE_ADDRESS)"
cert_dir="$(setting TLS_CERT_DIR)"
backup_dir="$(setting BACKUP_DIR)"
cert_days="$(number HEALTH_CERT_MIN_DAYS 21)" || exit 2
disk_gb="$(number HEALTH_DISK_MIN_FREE_GB 5)" || exit 2
backup_hours="$(number HEALTH_BACKUP_MAX_AGE_HOURS 36)" || exit 2
site_port="$(number HEALTH_SITE_PORT 443)" || exit 2

failed=""
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; failed="${failed}$1"$'\n'; }
free_gb() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { printf "%d", $4 / 1048576 }'; }

for check in $checks; do
  case "$check" in
    app)
      backend="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=backend" | head -1)"
      if [ -z "$backend" ]; then bad "app: the backend container is not running"; continue; fi
      code="$(docker exec "$backend" node -e "fetch('http://127.0.0.1:4000/api/health/ready').then((r) => console.log(r.status), () => console.log(0))" 2>/dev/null || echo 0)"
      if [ "$code" = 200 ]; then ok "app: ready (database, file store and CAD engine answer)"; else bad "app: readiness answered $code, not 200"; fi
      ;;
    site)
      if [ -z "$site" ] || [ ! -f "$cert_dir/ca.pem" ]; then bad "site: SITE_ADDRESS or <TLS_CERT_DIR>/ca.pem is missing"; continue; fi
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --cacert "$cert_dir/ca.pem" --resolve "$site:$site_port:127.0.0.1" "https://$site:$site_port/api/health/ready" 2>/dev/null || true)"
      if [ "$code" = 200 ]; then ok "site: answers over HTTPS with a certificate their workstations trust"; else bad "site: https://<SITE_ADDRESS>/api/health/ready answered ${code:-nothing}, not 200"; fi
      ;;
    certificate)
      if [ ! -f "$cert_dir/fullchain.pem" ]; then bad "certificate: <TLS_CERT_DIR>/fullchain.pem is missing"; continue; fi
      left="$(python3 - "$(openssl x509 -in "$cert_dir/fullchain.pem" -noout -enddate 2>/dev/null | sed 's/^notAfter=//')" <<'PY' 2>/dev/null
import datetime, email.utils, sys
end = email.utils.parsedate_to_datetime(sys.argv[1].replace(' GMT', ' +0000'))
print((end - datetime.datetime.now(datetime.timezone.utc)).days)
PY
)"
      if ! printf '%s' "$left" | grep -Eq '^-?[0-9]+$'; then bad "certificate: its end date cannot be read"
      elif [ "$left" -ge "$cert_days" ]; then ok "certificate: $left days left"
      else bad "certificate: $left days left (fewer than $cert_days)"; fi
      ;;
    disk)
      here="$(free_gb "$PWD")"
      if [ -n "$here" ] && [ "$here" -ge "$disk_gb" ]; then ok "disk: $here GB free on the server's disk"; else bad "disk: ${here:-?} GB free on the server's disk (fewer than $disk_gb)"; fi
      if [ -n "$backup_dir" ] && [ -d "$backup_dir" ]; then
        there="$(free_gb "$backup_dir")"
        if [ -n "$there" ] && [ "$there" -ge "$disk_gb" ]; then ok "disk: $there GB free on the backup disk"; else bad "disk: ${there:-?} GB free on the backup disk (fewer than $disk_gb)"; fi
      else bad "disk: the backup disk (BACKUP_DIR) is not there"; fi
      ;;
    backup)
      if [ -z "$backup_dir" ] || [ ! -d "$backup_dir" ]; then bad "backup: the backup disk (BACKUP_DIR) is not there"; continue; fi
      for kind in db files; do
        newest="$(ls -1 "$backup_dir" 2>/dev/null | grep -E "^$kind-[0-9]{8}T[0-9]{6}Z\\.tar\\.age$" | sort | tail -1 || true)"
        if [ -z "$newest" ]; then bad "backup: no $kind archive at all"; continue; fi
        age="$(python3 - "$newest" <<'PY'
import datetime, re, sys
stamp = re.search(r'-(\d{8}T\d{6})Z\.tar\.age$', sys.argv[1]).group(1)
made = datetime.datetime.strptime(stamp, '%Y%m%dT%H%M%S').replace(tzinfo=datetime.timezone.utc)
print(int((datetime.datetime.now(datetime.timezone.utc) - made).total_seconds() // 3600))
PY
)"
        if [ "$age" -le "$backup_hours" ]; then ok "backup: the newest $kind archive is $age hours old"; else bad "backup: the newest $kind archive is $age hours old (more than $backup_hours)"; fi
      done
      ;;
    *) echo "HEALTH_CHECKS names '$check': the checks are app, site, certificate, disk and backup" >&2; exit 2 ;;
  esac
done

if [ -z "$failed" ]; then
  [ -z "$url" ] || curl -fsS -m 15 -o /dev/null "$url" || { echo "the signal could not be sent (all checks were well)" >&2; exit 1; }
  echo "health ok${url:+ (signal sent)}"
  exit 0
fi
# What failed goes with the signal, so the alert says why. If even that cannot be sent, the missing signal alerts by itself.
sent=""
if [ -n "$url" ]; then
  if printf '%s' "$failed" | curl -fsS -m 15 -o /dev/null --data-binary @- "$url/fail"; then sent=" (reported)"; else echo "the failure could not be reported: the missing signal will alert" >&2; fi
fi
echo "health NOT ok: $(printf '%s' "$failed" | grep -c '') check(s) failed$sent"
exit 1
