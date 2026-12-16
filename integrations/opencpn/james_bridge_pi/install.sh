#!/usr/bin/env bash
# james_bridge_pi — build and install for the user that runs OpenCPN (not root).
#
#   ./install.sh                build + install the plugin library (detects apt or Flatpak OpenCPN)
#   ./install.sh --flatpak      force the Flatpak OpenCPN (org.opencpn.OpenCPN)
#   ./install.sh --native       force the packaged (apt/PPA/source) OpenCPN
#   ./install.sh --enable       also enable it in opencpn.conf (only while OpenCPN is closed; backup kept)
#   ./install.sh --uninstall    remove the plugin library (token and settings are kept)
#   ./install.sh --uninstall --purge   also remove the plugin's data directory (token, opt-ins)
#
# Idempotent: running it again rebuilds and replaces the library. It never touches
# OpenCPN's other settings (touch mode, display, scaling, connections), never installs,
# upgrades or replaces OpenCPN, and never turns on navigation commands.
#
# Requires OpenCPN 5.14 or newer (plugin API 1.21).
# Native build dependencies (Debian / Raspberry Pi OS):
#   sudo apt install build-essential cmake libwxgtk3.2-dev
# Flatpak build: the plugin is compiled inside the OpenCPN Flatpak against its own
# wxWidgets, using the Freedesktop SDK that OpenCPN's runtime names, e.g.
#   flatpak install flathub org.freedesktop.Sdk//25.08
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LIB="libjames_bridge_pi.so"
FLATPAK_ID="org.opencpn.OpenCPN"

mode="" enable=0 uninstall=0 purge=0
for a in "$@"; do
  case "$a" in
    --flatpak) mode=flatpak ;;
    --native) mode=native ;;
    --enable) enable=1 ;;
    --uninstall) uninstall=1 ;;
    --purge) purge=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 64 ;;
  esac
done

if [ "$(id -u)" = "0" ]; then
  echo "Run this as the user that runs OpenCPN (e.g. pi), not as root." >&2
  exit 1
fi

have_flatpak_ocpn() { command -v flatpak >/dev/null 2>&1 && flatpak info "$FLATPAK_ID" >/dev/null 2>&1; }
have_native_ocpn() { command -v opencpn >/dev/null 2>&1; }

if [ -z "$mode" ]; then
  if have_flatpak_ocpn && have_native_ocpn; then
    echo "Both a Flatpak and a packaged OpenCPN are installed. Choose one: --flatpak or --native." >&2
    exit 64
  elif have_flatpak_ocpn; then mode=flatpak
  elif have_native_ocpn; then mode=native
  else
    echo "OpenCPN not found (neither 'opencpn' on PATH nor the Flatpak ${FLATPAK_ID})." >&2
    exit 1
  fi
fi

if [ "$mode" = flatpak ]; then
  APP_HOME="${HOME}/.var/app/${FLATPAK_ID}"
  PLUGIN_DIR="${APP_HOME}/lib/opencpn"          # scanned (recursively) by OpenCPN's Flatpak build
  PRIVATE_DIR="${APP_HOME}/config/opencpn"      # its private data dir ($XDG_CONFIG_HOME/opencpn)
else
  PLUGIN_DIR="${HOME}/.local/lib/opencpn"
  PRIVATE_DIR="${HOME}/.opencpn"
fi
CONF="${PRIVATE_DIR}/opencpn.conf"
DATA_DIR="${PRIVATE_DIR}/plugins/james_bridge"

opencpn_running() {
  pgrep -u "$(id -u)" -x opencpn >/dev/null 2>&1 && return 0
  [ "$mode" = flatpak ] && flatpak ps --columns=application 2>/dev/null | grep -qx "$FLATPAK_ID"
}

if [ "$uninstall" = 1 ]; then
  rm -f "${PLUGIN_DIR}/${LIB}"
  echo "Removed ${PLUGIN_DIR}/${LIB}. Restart OpenCPN to unload it."
  if [ "$purge" = 1 ]; then rm -rf "$DATA_DIR"; echo "Removed ${DATA_DIR}."; fi
  exit 0
fi

if [ "$mode" = flatpak ]; then
  have_flatpak_ocpn || { echo "The Flatpak ${FLATPAK_ID} is not installed." >&2; exit 1; }
  echo "OpenCPN (Flatpak): $(flatpak info "$FLATPAK_ID" | sed -n 's/^ *Version: *//p' | head -1)"
  # Build with the SDK that matches OpenCPN's runtime (e.g. org.freedesktop.Sdk/aarch64/25.08).
  SDK="$(flatpak info -m "$FLATPAK_ID" | sed -n 's/^sdk=//p' | head -1)"
  [ -n "$SDK" ] || { echo "Could not read the SDK of ${FLATPAK_ID} (flatpak info -m)." >&2; exit 1; }
  SDK_NAME="${SDK%%/*}" SDK_BRANCH="${SDK##*/}"
  if ! flatpak info "${SDK_NAME}//${SDK_BRANCH}" >/dev/null 2>&1; then
    echo "Building needs the Flatpak SDK ${SDK_NAME}//${SDK_BRANCH} (not installed; this script does not install it)." >&2
    echo "Install it, then run this again:  flatpak install flathub ${SDK_NAME}//${SDK_BRANCH}" >&2
    exit 1
  fi
  BUILD="${HOME}/.cache/james_bridge_pi/build-flatpak"
  mkdir -p "$BUILD"
  # --devel runs the app with its SDK; OpenCPN's /app keeps the wxWidgets headers and
  # wx-config for plugin builds. The sandbox already sees $HOME; expose the source
  # read-only in case it lives elsewhere (e.g. /opt/james-interface/...).
  flatpak run --devel --command=bash --filesystem="${HERE}:ro" "$FLATPAK_ID" -c '
    set -e
    cmake -S "$1" -B "$2" -DCMAKE_BUILD_TYPE=Release -DwxWidgets_CONFIG_EXECUTABLE=/app/bin/wx-config >/dev/null
    cmake --build "$2" -j"$(nproc)" >/dev/null' bash "$HERE" "$BUILD" \
    >"${BUILD}.log" 2>&1 || { cat "${BUILD}.log" >&2; exit 1; }
else
  for tool in cmake g++ wx-config; do
    command -v "$tool" >/dev/null 2>&1 || { echo "Missing $tool. Install: sudo apt install build-essential cmake libwxgtk3.2-dev" >&2; exit 1; }
  done
  echo "OpenCPN: $(dpkg-query -W -f='${Version}' opencpn 2>/dev/null || echo 'version unknown (not a Debian package)')"
  BUILD="${HERE}/build"
  cmake -S "$HERE" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release >/dev/null
  cmake --build "$BUILD" -j"$(nproc)" >/dev/null 2>"${BUILD}/build.log" || { cat "${BUILD}/build.log" >&2; exit 1; }
fi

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

Starting and stopping navigation from James stays OFF unless you opt in twice:
  echo enabled > ${DATA_DIR}/navigation-commands   (read on every request; no restart)
  and "opencpn": { "navigationCommands": "enabled" } in James's config.
Only do that where OpenCPN does not drive an autopilot, or after checking that an
active route cannot steer the boat. See docs/interface/NAVIGATION-EXPERIMENT.md.
EOF
