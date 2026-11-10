#!/bin/sh
set -eu
exec 9>/run/lock/relight-maintenance.lock
flock -n 9 || exit 0
backup="/var/backups/relight/$(date -u +%Y%m%dT%H%M%SZ)"
node=/opt/relight/runtime/node-v26.11.1-linux-x64/bin/node
cli=/opt/relight/current/server/maintenance-main.js
systemctl stop relight-api
restart_api() {
  systemctl start relight-api
  for attempt in 1 2 3 4 5; do
    if curl -fsS http://127.0.0.1:3000/health >/dev/null; then return 0; fi
    sleep 1
  done
  echo "API failed to become ready after maintenance" >&2
  return 1
}
trap restart_api EXIT
runuser -u relight -- "$node" "$cli" backup --data /var/lib/relight --destination "$backup" --offline
runuser -u relight -- "$node" "$cli" verify --snapshot "$backup"
