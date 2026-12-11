#!/usr/bin/env bash
# Install (or upgrade) the James marine interface on the boat server.
# Additive and reversible: touches only /opt/james-interface, /etc/james-interface,
# /var/lib/james-interface, the "james" system user and james-interface.service.
# It never modifies Signal K, OpenCPN, VNC, noVNC, Tailscale, Home Assistant, Docker,
# boot or GPIO configuration, and never reboots.
#
# Usage (from the unpacked release directory):
#   sudo ./install.sh            install files, do not start the service
#   sudo ./install.sh --enable   also enable and start james-interface.service
set -euo pipefail

ENABLE=0
[[ "${1:-}" == "--enable" ]] && ENABLE=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(cat "$HERE/VERSION")"
PREFIX=/opt/james-interface
ETC=/etc/james-interface
DATA=/var/lib/james-interface
UNIT=/etc/systemd/system/james-interface.service

[[ $EUID -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }
command -v node >/dev/null || { echo "Node.js not found (Signal K's Node is fine; >= 18.17 required)." >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
(( NODE_MAJOR >= 18 )) || { echo "Node.js $(node -v) is too old; need >= 18.17." >&2; exit 1; }

PORT="$(sed -n 's/.*"port":[[:space:]]*\([0-9]\+\).*/\1/p' "${ETC}/james.config.json" 2>/dev/null | head -1)"
PORT="${PORT:-8090}"
if ! systemctl is-active --quiet james-interface 2>/dev/null && ss -ltn "sport = :${PORT}" | grep -q LISTEN; then
  echo "Port ${PORT} is already in use by another program. Choose another port in ${ETC}/james.config.json." >&2
  exit 1
fi

id james >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin james

install -d -m 0755 "$PREFIX/releases"
rm -rf "$PREFIX/releases/$VERSION"
cp -a "$HERE/app" "$PREFIX/releases/$VERSION"
chown -R root:root "$PREFIX/releases/$VERSION"
PREVIOUS="$(readlink -f "$PREFIX/current" 2>/dev/null || true)"
ln -sfn "$PREFIX/releases/$VERSION" "$PREFIX/current"
[[ -n "$PREVIOUS" && "$PREVIOUS" != "$PREFIX/releases/$VERSION" ]] && echo "$PREVIOUS" > "$PREFIX/previous"

install -d -m 0750 -o root -g james "$ETC"
[[ -f "$ETC/james.config.json" ]] || install -m 0640 -o root -g james "$HERE/config/james.config.example.json" "$ETC/james.config.json"
[[ -f "$ETC/james-interface.env" ]] || install -m 0640 -o root -g james "$HERE/config/james-interface.env.example" "$ETC/james-interface.env"
if [[ ! -f "$ETC/secrets.json" ]]; then
  echo '{}' > "$ETC/secrets.json"
fi
chown james:james "$ETC/secrets.json"
chmod 0600 "$ETC/secrets.json"
install -d -m 0750 -o james -g james "$DATA"

install -m 0644 "$HERE/config/james-interface.service" "$UNIT"
systemctl daemon-reload

echo "James marine interface $VERSION installed in $PREFIX/current"
echo
echo "Next steps:"
echo "  1. Edit $ETC/james.config.json (vessel name, mapping)."
echo "  2. sudo -u james JAMES_CONFIG=$ETC/james.config.json JAMES_SECRETS=$ETC/secrets.json node $PREFIX/current/server.mjs set-password"
echo "  3. Optional: ... set-ha-token, request-signalk-token, discover-ha, check-config (same prefix)"
echo "  4. Test in the foreground, then: sudo $HERE/install.sh --enable"
if (( ENABLE )); then
  systemctl enable --now james-interface.service
  sleep 2
  systemctl --no-pager --lines=5 status james-interface.service || true
fi
