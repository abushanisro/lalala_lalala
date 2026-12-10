#!/usr/bin/env bash
# Proves the health signal of a customer's server (infra/onprem/health-signal.sh): what it checks, what it sends when all is well,
# and what it sends when something is not. A stand-in app answers the readiness address, the REAL proxy configuration
# (infra/onprem/Caddyfile) serves it over HTTPS with a certificate made for the test, and a listener on this machine plays the
# address we watch. Needs Docker, openssl, python3 and curl. Only loopback ports are used.
#   bash infra/onprem/health-signal.test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

NODE="$(sed -n 's/^FROM \(node:[^ ]*\) AS runtime$/\1/p' backend/Dockerfile | head -1)"
CADDY="$(sed -n '/^  proxy:/,/^  [a-z]/s/^ *image: *//p' docker-compose.onprem.yml | head -1)"
[ -n "$NODE" ] && [ -n "$CADDY" ] || { echo "cannot read the node or the proxy image from the repository"; exit 2; }
NAME="health-test-$$"
WORK="$(mktemp -d)"
listener=""
trap '[ -z "$listener" ] || { kill "$listener" 2>/dev/null; wait "$listener" 2>/dev/null; } || true; docker rm -f "$NAME-app" "$NAME-proxy" >/dev/null 2>&1 || true; docker network rm "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# A certificate for the app's name and the file store's name, from an authority made for the test. certificate <folder> <days>
certificate() {
  mkdir -p "$1"
  ( cd "$1"
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=health test authority" -keyout ca.key -out ca.pem 2>/dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=app.health.test" -keyout privkey.pem -out site.csr 2>/dev/null
    printf 'subjectAltName=DNS:app.health.test,DNS:files.health.test\n' > san.cnf
    openssl x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days "$2" -extfile san.cnf -out site.pem 2>/dev/null
    cat site.pem ca.pem > fullchain.pem; chmod 644 ./*.pem )
}
certificate "$WORK/certs" 90
certificate "$WORK/certs-ending" 5

# The app: answers /api/health/ready on the backend's port and on the frontend's, with the status the test puts in /tmp/status.
docker network create "$NAME" >/dev/null
docker run -d --rm --name "$NAME-app" --network "$NAME" --network-alias frontend \
  --label "com.docker.compose.project=$NAME" --label com.docker.compose.service=backend "$NODE" sh -c '
  echo 200 > /tmp/status
  node -e "const fs = require(\"fs\"); const app = (q, s) => { const c = Number(fs.readFileSync(\"/tmp/status\", \"utf8\")); s.writeHead(q.url === \"/api/health/ready\" ? c : 404); s.end(\"{}\"); }; require(\"http\").createServer(app).listen(4000); require(\"http\").createServer(app).listen(3000);"' >/dev/null
docker run -d --rm --name "$NAME-proxy" --network "$NAME" -p 127.0.0.1::443 -e SITE_ADDRESS=app.health.test -e FILES_ADDRESS=files.health.test \
  -v "$PWD/infra/onprem/Caddyfile":/etc/caddy/Caddyfile:ro -v "$WORK/certs":/certs:ro "$CADDY" >/dev/null
SITE_PORT=""
for _ in $(seq 1 40); do
  SITE_PORT="$(docker port "$NAME-proxy" 443/tcp 2>/dev/null | head -1 | sed 's/.*://')"
  [ -n "$SITE_PORT" ] && [ "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$WORK/certs/ca.pem" --resolve "app.health.test:$SITE_PORT:127.0.0.1" "https://app.health.test:$SITE_PORT/api/health/ready" 2>/dev/null || true)" = 200 ] && break
  sleep 1
done

# The address we watch: records every call as "<method> <path> | <body on one line>".
cat > "$WORK/listener.py" <<'PY'
import http.server, sys
log = sys.argv[1]
class Handler(http.server.BaseHTTPRequestHandler):
    def record(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode()
        with open(log, 'a') as f: f.write(f"{self.command} {self.path} | {body.strip().replace(chr(10), ' ; ')}\n")
        self.send_response(503 if self.path.startswith('/down') else 200); self.end_headers()
    do_GET = do_POST = record
    def log_message(self, *args): pass
server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
print(server.server_address[1], flush=True)
server.serve_forever()
PY
python3 "$WORK/listener.py" "$WORK/calls.txt" > "$WORK/listener.port" &
listener=$!
for _ in $(seq 1 40); do [ -s "$WORK/listener.port" ] && break; sleep 0.25; done
BEAT="http://127.0.0.1:$(cat "$WORK/listener.port")"

mkdir "$WORK/disk"
stamp() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=float(sys.argv[1]))).strftime("%Y%m%dT%H%M%SZ"))' "$1"; }
archives() { rm -f "$WORK/disk"/*; echo x > "$WORK/disk/db-$(stamp "$1").tar.age"; echo x > "$WORK/disk/files-$(stamp "$2").tar.age"; }
archives 3 3
# The env file of the server, with values that must never travel with a signal.
env_file() { printf 'POSTGRES_PASSWORD=never-send-this-password\nS3_SECRET_ACCESS_KEY=never-send-this-key\nSITE_ADDRESS=app.health.test\nTLS_CERT_DIR=%s\nBACKUP_DIR=%s\nHEALTH_SITE_PORT=%s\nHEALTH_HEARTBEAT_URL=%s\n%s\n' "${CERTS:-$WORK/certs}" "${DISK:-$WORK/disk}" "$SITE_PORT" "${URL-$BEAT/beat}" "${1:-}" > "$WORK/server.env"; }
signal() { : > "$WORK/calls.txt"; COMPOSE_PROJECT="$NAME" ENV_FILE="$WORK/server.env" bash infra/onprem/health-signal.sh 2>&1; }
calls() { tr '\n' '~' < "$WORK/calls.txt"; }

failed=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       expected: $3"; echo "       got:      $2"; failed=1; fi; }

echo "all is well"
env_file
out="$(signal)" && code=0 || code=$?
check "every check passes, the run ends well, and one plain call says so" "$code | $(printf '%s\n' "$out" | grep -c '^ok ') ok, $(printf '%s\n' "$out" | grep -c '^FAIL') failed | $(calls)" "0 | 7 ok, 0 failed | GET /beat | ~"
check "it names what it checked" "$(printf '%s\n' "$out" | sed -n 's/^ok   \([a-z]*\):.*/\1/p' | tr '\n' ' ')" "app site certificate disk disk backup backup "

echo "something is not well: the signal says what, and the run fails"
docker exec "$NAME-app" sh -c 'echo 503 > /tmp/status'
out="$(signal)" && code=0 || code=$?
check "the app is not ready: reported by name, with what a person at their desk gets too" "$code | $(calls)" \
  "1 | POST /beat/fail | app: readiness answered 503, not 200 ; site: https://<SITE_ADDRESS>/api/health/ready answered 503, not 200~"
docker exec "$NAME-app" sh -c 'echo 200 > /tmp/status'
CERTS="$WORK/certs-ending" env_file
out="$(HEALTH_CHECKS=certificate signal)" && code=0 || code=$?
check "the certificate ends soon" "$code | $(calls | sed -E 's/: [0-9]+ days/: N days/')" "1 | POST /beat/fail | certificate: N days left (fewer than 21)~"
out="$(HEALTH_CHECKS=site signal)" && code=0 || code=$?
check "the site's certificate is from an authority their workstations do not trust: the site fails though the app answers" "$code | $(calls)" \
  "1 | POST /beat/fail | site: https://<SITE_ADDRESS>/api/health/ready answered 000, not 200~"
env_file
archives 3 60
out="$(signal)" && code=0 || code=$?
check "last night's backup of the files did not happen" "$code | $(calls)" "1 | POST /beat/fail | backup: the newest files archive is 60 hours old (more than 36)~"
rm -f "$WORK/disk"/db-*
out="$(HEALTH_CHECKS=backup signal)" && code=0 || code=$?
check "there is no database archive at all" "$(calls | grep -c 'backup: no db archive at all')" "1"
archives 3 3
DISK="$WORK/not-mounted" env_file
out="$(signal)" && code=0 || code=$?
check "the backup disk is not there: both the disk and the backup say so" "$code | $(calls | grep -o 'the backup disk (BACKUP_DIR) is not there' | wc -l | tr -d ' ')" "1 | 2"
env_file "HEALTH_DISK_MIN_FREE_GB=900000"
out="$(HEALTH_CHECKS=disk signal)" && code=0 || code=$?
check "a disk is nearly full" "$code | $(calls | grep -c "GB free on the server's disk (fewer than 900000)")" "1 | 1"
docker stop "$NAME-proxy" >/dev/null
env_file
out="$(signal)" && code=0 || code=$?
check "the proxy is down while the app is well: only the site is reported" "$code | $(calls)" "1 | POST /beat/fail | site: https://<SITE_ADDRESS>/api/health/ready answered 000, not 200~"
docker stop "$NAME-app" >/dev/null
out="$(HEALTH_CHECKS=app signal)" && code=0 || code=$?
check "the backend container is gone" "$code | $(calls)" "1 | POST /beat/fail | app: the backend container is not running~"

echo "what a signal never carries, and what happens when it cannot be sent"
env_file
out="$(signal || true)"
check "no value of the env file travels: not a password, not a key, not the host name" "$(grep -c -e 'never-send' -e 'app.health.test' "$WORK/calls.txt" || true) $(printf '%s\n' "$out" | grep -c 'never-send' || true)" "0 0"
URL="" env_file
out="$(HEALTH_CHECKS="certificate disk backup" signal)" && code=0 || code=$?
check "without an address it still checks and says the result, and calls nobody" "$code | $(printf '%s\n' "$out" | tail -1) | $(calls)" "0 | health ok | "
URL="$BEAT/down" env_file
out="$(HEALTH_CHECKS="certificate disk backup" signal)" && code=0 || code=$?
check "all well but the address does not take the signal: the run fails, so the journal shows it" "$code | $(printf '%s\n' "$out" | grep -c 'the signal could not be sent')" "1 | 1"
env_file
out="$(HEALTH_CHECKS="certificate everything" signal)" && code=0 || code=$?
check "a check that does not exist is refused" "$code | $(printf '%s\n' "$out" | grep -c 'the checks are app, site, certificate, disk and backup')" "2 | 1"

exit $failed
