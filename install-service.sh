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

# node: the newest one this user has. Several can be installed (an old one from apt in /usr/bin,
# a newer one from nvm or nodejs.org that only the user's interactive shell finds): taking the
# first found gave the service Node 10 on Raspbian Buster, which cannot run the server.
NODE_MIN=18                       # express 5 needs Node 18
UHOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
CANDS="$(sudo -u "$RUN_USER" -i bash -lc 'command -v node' 2>/dev/null || true)
$(sudo -u "$RUN_USER" -i bash -ic 'command -v node' 2>/dev/null | tail -1 || true)
$(ls -d "$UHOME"/.nvm/versions/node/*/bin/node 2>/dev/null || true)
$(ls -d /usr/local/lib/nodejs/*/bin/node /opt/node*/bin/node 2>/dev/null || true)
/usr/local/bin/node
/usr/bin/node"
NODE_BIN=""; BEST=0
while IFS= read -r c; do
  [ -n "$c" ] && [ -x "$c" ] || continue
  v="$("$c" -v 2>/dev/null | sed 's/^v//')"; major="${v%%.*}"
  case "$major" in ''|*[!0-9]*) continue ;; esac
  if [ "$major" -gt "$BEST" ]; then BEST="$major"; NODE_BIN="$c"; fi
done <<< "$CANDS"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js not found for user $RUN_USER. Install Node $NODE_MIN or newer first (nodejs.org, NodeSource or nvm)."; exit 1
fi
if [ "$BEST" -lt "$NODE_MIN" ]; then
  echo "Node.js $("$NODE_BIN" -v) at $NODE_BIN is too old: the server needs Node $NODE_MIN or newer."
  echo "Install a newer one (nodejs.org, NodeSource or nvm) and run this again."; exit 1
fi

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
