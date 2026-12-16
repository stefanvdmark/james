#!/usr/bin/env bash
# james_bridge_pi — build and install for the user that runs OpenCPN (not root).
#
#   ./install.sh                build + install the plugin library
#   ./install.sh --enable       also enable it in opencpn.conf (only while OpenCPN is closed; backup kept)
#   ./install.sh --uninstall    remove the plugin library (token and settings are kept)
#   ./install.sh --uninstall --purge   also remove ~/.opencpn/plugins/james_bridge (token)
#
# Idempotent: running it again rebuilds and replaces the library. It never touches
# OpenCPN's other settings (touch mode, display, scaling, connections).
#
# Build dependencies (Debian / Raspberry Pi OS bookworm):
#   sudo apt install build-essential cmake libwxgtk3.2-dev
# Supported: OpenCPN from the Debian/Raspberry Pi OS or PPA package (plugin API 1.17+,
# OpenCPN 5.8 or newer). Not supported: the Flatpak build of OpenCPN.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_DIR="${HOME}/.local/lib/opencpn"
LIB="libjames_bridge_pi.so"
CONF="${HOME}/.opencpn/opencpn.conf"
DATA_DIR="${HOME}/.opencpn/plugins/james_bridge"

enable=0 uninstall=0 purge=0
for a in "$@"; do
  case "$a" in
    --enable) enable=1 ;;
    --uninstall) uninstall=1 ;;
    --purge) purge=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 64 ;;
  esac
done

if [ "$(id -u)" = "0" ]; then
  echo "Run this as the user that runs OpenCPN (e.g. pi), not as root." >&2
  exit 1
fi
opencpn_running() { pgrep -u "$(id -u)" -x opencpn >/dev/null 2>&1; }

if [ "$uninstall" = 1 ]; then
  rm -f "${PLUGIN_DIR}/${LIB}"
  echo "Removed ${PLUGIN_DIR}/${LIB}. Restart OpenCPN to unload it."
  if [ "$purge" = 1 ]; then rm -rf "$DATA_DIR"; echo "Removed ${DATA_DIR}."; fi
  exit 0
fi

if [ -d "${HOME}/.var/app/org.opencpn.OpenCPN" ] && ! command -v opencpn >/dev/null 2>&1; then
  echo "Only the Flatpak OpenCPN was found. james_bridge_pi supports the packaged (apt) OpenCPN only." >&2
  exit 1
fi
for tool in cmake g++ wx-config; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing $tool. Install: sudo apt install build-essential cmake libwxgtk3.2-dev" >&2; exit 1; }
done
if command -v opencpn >/dev/null 2>&1; then
  echo "OpenCPN: $(dpkg-query -W -f='${Version}' opencpn 2>/dev/null || echo 'version unknown')"
fi

BUILD="${HERE}/build"
cmake -S "$HERE" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$BUILD" -j"$(nproc)" >/dev/null 2>"${BUILD}/build.log" || { cat "${BUILD}/build.log" >&2; exit 1; }
install -d -m 755 "$PLUGIN_DIR"
install -m 644 "${BUILD}/${LIB}" "${PLUGIN_DIR}/${LIB}"
echo "Installed ${PLUGIN_DIR}/${LIB}"

if [ "$enable" = 1 ]; then
  if opencpn_running; then
    echo "OpenCPN is running: not editing opencpn.conf (OpenCPN rewrites it on exit)." >&2
    echo "Enable the plugin in OpenCPN: Options → Plugins → James Bridge → Enable, or close OpenCPN and run with --enable again." >&2
  elif [ -f "$CONF" ]; then
    if grep -q '^\[PlugIns/libjames_bridge_pi.so\]' "$CONF"; then
      echo "opencpn.conf already has a james_bridge_pi section; left unchanged."
    else
      cp -p "$CONF" "${CONF}.before-james-bridge"
      printf '\n[PlugIns/libjames_bridge_pi.so]\nbEnabled=1\n' >>"$CONF"
      echo "Enabled in ${CONF} (backup: ${CONF}.before-james-bridge)."
    fi
  else
    echo "No ${CONF} yet: start OpenCPN once, then enable the plugin under Options → Plugins."
  fi
else
  echo "Enable it in OpenCPN: Options → Plugins → James Bridge → Enable (or rerun with --enable while OpenCPN is closed)."
fi

cat <<EOF

After OpenCPN has loaded the plugin, it creates ${DATA_DIR}/token (mode 600).
Give that token to James (on the same machine), e.g.:
  sudo cat ${DATA_DIR}/token | sudo -u james-interface JAMES_CONFIG=/etc/james-interface/james.config.json JAMES_SECRETS=/etc/james-interface/secrets.json node /opt/james-interface/current/server.mjs set-opencpn-token
The bridge listens on 127.0.0.1:8091 only (change: echo 8092 > ${DATA_DIR}/port).
EOF
