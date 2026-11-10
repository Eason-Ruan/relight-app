#!/bin/sh
# Run from the uploaded build directory. Does not package or deploy the native algorithm.
set -eu
release=${1:?Pass a release directory under /opt/relight/releases}
case "$release" in /opt/relight/releases/*) ;; *) echo "Invalid release directory" >&2; exit 1;; esac
test -f "$release/server/main.js"
id relight >/dev/null 2>&1 || useradd --system --home /var/lib/relight --shell /usr/sbin/nologin relight
install -d -o relight -g relight -m 700 /var/lib/relight /var/backups/relight
install -d -m 750 /etc/relight
if ! test -f /etc/relight/api.env; then
  cat > /etc/relight/api.env <<'ENV'
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
RELIGHT_SERVER_DATA=/var/lib/relight
APPLE_LOGIN_ENABLED=false
TRUST_LOOPBACK_PROXY=true
APPLE_AUDIENCE=com.zhangyankai.lightstudio.rn
ENV
  chmod 640 /etc/relight/api.env
  chown root:relight /etc/relight/api.env
fi
previous=$(readlink -f /opt/relight/current || true)
if systemctl is-active --quiet relight-api; then
  /usr/local/sbin/relight-backup
  systemctl stop relight-api
fi
ln -sfn "$release" /opt/relight/current
install -m 644 "$release/deploy/relight-api.service" /etc/systemd/system/
install -m 644 "$release/deploy/relight-backup.service" "$release/deploy/relight-backup.timer" /etc/systemd/system/
install -m 755 "$release/deploy/relight-backup.sh" /usr/local/sbin/relight-backup
systemctl daemon-reload
systemctl enable --now relight-api relight-backup.timer
healthy=false
for attempt in 1 2 3 4 5; do
  if curl -fsS http://127.0.0.1:3000/health; then healthy=true; break; fi
  sleep 1
done
if test "$healthy" != true; then
  systemctl stop relight-api
  if test -n "$previous" && test -d "$previous"; then ln -sfn "$previous" /opt/relight/current; systemctl start relight-api; fi
  echo "Deployment failed health check; restored previous code when available." >&2
  exit 1
fi
