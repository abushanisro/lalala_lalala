#!/usr/bin/env bash
# Sets the health signal of a customer's server (infra/onprem/health-signal.sh) to run every five minutes, as the user who runs
# this, from this copy of the app. Run once on their server, after HEALTH_HEARTBEAT_URL is in env/onprem.env. Safe to run again.
#
#   infra/onprem/install-health-timer.sh
#
# What each run found is in the journal:   journalctl -u emithran-health.service -n 30
set -euo pipefail
app="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$app/env/onprem.env" ] || { echo "missing $app/env/onprem.env" >&2; exit 2; }
grep -Eq '^HEALTH_HEARTBEAT_URL=https://.+' "$app/env/onprem.env" || { echo "set HEALTH_HEARTBEAT_URL (an https address we watch) in $app/env/onprem.env first: without it nobody hears this server" >&2; exit 2; }
command -v systemctl >/dev/null || { echo "this server has no systemd: run infra/onprem/health-signal.sh from its own scheduler, every five minutes" >&2; exit 2; }

sudo tee /etc/systemd/system/emithran-health.service >/dev/null <<UNIT
[Unit]
Description=Health signal: checks the app, the site, the certificate, the disks and the backup, and reports outward
After=docker.service

[Service]
Type=oneshot
User=$(id -un)
WorkingDirectory=$app
ExecStart=/bin/bash $app/infra/onprem/health-signal.sh
UNIT
sudo tee /etc/systemd/system/emithran-health.timer >/dev/null <<UNIT
[Unit]
Description=Health signal every five minutes

[Timer]
OnBootSec=2min
OnCalendar=*:0/5
AccuracySec=30s

[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now emithran-health.timer >/dev/null
echo "the health signal runs every five minutes as $(id -un)."
echo "run it now and read what it found: infra/onprem/health-signal.sh"
