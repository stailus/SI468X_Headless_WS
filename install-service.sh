#!/usr/bin/env bash
# Generates and installs the systemd service for the SI468X Headless Webserver.
# Everything is detected automatically: app folder (where this script is), user, node path.
#
#   sudo ./install-service.sh              -> install/update "si468x-ws"
#   sudo ./install-service.sh name         -> custom service name (e.g. multiple instances)
#   sudo ./install-service.sh name remove  -> stop and remove the service
set -e

NAME="${1:-si468x-ws}"
UNIT="/etc/systemd/system/${NAME}.service"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo: sudo $0 $*"; exit 1
fi

if [ "$2" = "remove" ]; then
  systemctl disable --now "$NAME" 2>/dev/null || true
  rm -f "$UNIT"; systemctl daemon-reload
  echo "Service $NAME removed."; exit 0
fi

# App folder = script folder (server.js must be here)
APP_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
[ -f "$APP_DIR/server.js" ] || { echo "server.js not found in $APP_DIR"; exit 1; }

# User who ran sudo (not root), otherwise the folder owner
RUN_USER="${SUDO_USER:-$(stat -c %U "$APP_DIR")}"
[ "$RUN_USER" = "root" ] && RUN_USER="$(stat -c %U "$APP_DIR")"
RUN_GROUP="$(id -gn "$RUN_USER")"

# node: look in the user's PATH (works with nvm too), then common locations
NODE_BIN="$(sudo -u "$RUN_USER" -i bash -lc 'command -v node' 2>/dev/null || true)"
for c in "$NODE_BIN" /usr/bin/node /usr/local/bin/node; do
  [ -n "$c" ] && [ -x "$c" ] && { NODE_BIN="$c"; break; }
done
[ -x "$NODE_BIN" ] || { echo "Node.js not found for user $RUN_USER. Install it first (e.g. sudo apt install nodejs npm)"; exit 1; }

# Extra groups: dialout (serial), audio (sound card) - only if they exist
EXTRA_GROUPS=""
for g in dialout audio; do getent group "$g" >/dev/null && EXTRA_GROUPS="$EXTRA_GROUPS $g"; done

cat > "$UNIT" <<EOF
[Unit]
Description=SI468X Headless Webserver ($NAME)
After=network-online.target sound.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
Group=$RUN_GROUP
SupplementaryGroups=$EXTRA_GROUPS
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=$NODE_BIN $APP_DIR/server.js
Restart=always
RestartSec=3
KillSignal=SIGINT
TimeoutStopSec=10

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$NAME" >/dev/null
systemctl restart "$NAME"

echo "Installed: $UNIT"
echo "  user:   $RUN_USER ($RUN_GROUP +$EXTRA_GROUPS)"
echo "  folder: $APP_DIR"
echo "  node:   $NODE_BIN ($("$NODE_BIN" -v))"
echo
echo "Logs:    journalctl -u $NAME -f"
echo "Restart: sudo systemctl restart $NAME"
