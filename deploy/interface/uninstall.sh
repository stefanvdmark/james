#!/usr/bin/env bash
# Roll back the James marine interface.
#   sudo ./uninstall.sh --previous   switch back to the previously installed release
#   sudo ./uninstall.sh              stop and remove the service and program files
#   sudo ./uninstall.sh --purge      also remove configuration, secrets, state and the james-interface user
# Never touches any other service. No reboot required.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }
PREFIX=/opt/james-interface

if [[ "${1:-}" == "--previous" ]]; then
  PREV="$(cat "$PREFIX/previous" 2>/dev/null || true)"
  [[ -n "$PREV" && -d "$PREV" ]] || { echo "No previous release recorded." >&2; exit 1; }
  ln -sfn "$PREV" "$PREFIX/current"
  systemctl try-restart james-interface.service || true
  echo "Switched back to $PREV"
  exit 0
fi

systemctl disable --now james-interface.service 2>/dev/null || true
rm -f /etc/systemd/system/james-interface.service
systemctl daemon-reload
rm -rf "$PREFIX"
echo "Removed the James service and program files."
if [[ "${1:-}" == "--purge" ]]; then
  rm -rf /etc/james-interface /var/lib/james-interface
  # Only ever remove the dedicated system account created by install.sh.
  if id james-interface >/dev/null 2>&1 && (( $(id -u james-interface) < 1000 )); then userdel james-interface; fi
  echo "Removed configuration, secrets, state and the james-interface user."
else
  echo "Kept /etc/james-interface and /var/lib/james-interface (use --purge to remove)."
fi
