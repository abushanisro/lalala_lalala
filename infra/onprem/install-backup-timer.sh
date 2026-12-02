#!/usr/bin/env bash
# Sets the nightly backup of a customer's server (infra/onprem/backup.sh) to run by itself, as the user who runs this, from this copy
# of the app. Run once on their server, after BACKUP_DIR and BACKUP_AGE_RECIPIENT are in env/onprem.env. Safe to run again.
#
#   infra/onprem/install-backup-timer.sh [HH:MM]      the server's local time, default 02:30
#
# A night the server was off is made up at the next start (Persistent). The result of every run is in the journal:
#   journalctl -u emithran-backup.service -n 50        systemctl list-timers emithran-backup.timer
set -euo pipefail
at="${1:-02:30}"
printf '%s' "$at" | grep -Eq '^([01][0-9]|2[0-3]):[0-5][0-9]$' || { echo "usage: install-backup-timer.sh [HH:MM]" >&2; exit 2; }
app="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$app/env/onprem.env" ] || { echo "missing $app/env/onprem.env" >&2; exit 2; }
command -v systemctl >/dev/null || { echo "this server has no systemd: run infra/onprem/backup.sh from its own scheduler" >&2; exit 2; }
command -v age >/dev/null || { echo "age is not installed (sudo apt-get install age)" >&2; exit 2; }

sudo tee /etc/systemd/system/emithran-backup.service >/dev/null <<UNIT
[Unit]
Description=Backup of the database and the stored files (encrypted, to BACKUP_DIR)
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
User=$(id -un)
WorkingDirectory=$app
ExecStart=/bin/bash $app/infra/onprem/backup.sh
UNIT
sudo tee /etc/systemd/system/emithran-backup.timer >/dev/null <<UNIT
[Unit]
Description=Nightly backup of the database and the stored files

[Timer]
OnCalendar=*-*-* $at:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now emithran-backup.timer >/dev/null
echo "the backup runs every night at $at as $(id -un). Next: $(systemctl list-timers emithran-backup.timer --no-legend 2>/dev/null | awk '{print $1, $2, $3}')"
echo "run one now and read its result: sudo systemctl start emithran-backup.service; journalctl -u emithran-backup.service -n 30 --no-pager"
