#!/usr/bin/env bash
# Install the applet into the current user's Cinnamon applets directory.
#
#   ./install.sh            install / update
#   ./install.sh --enable   install, then add it to the bottom panel
#
# Nothing outside ~/.local/share/cinnamon/applets is touched.
set -euo pipefail

UUID="win11-monitor@mikl"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/cinnamon/applets/$UUID"

if ! command -v cinnamon >/dev/null 2>&1; then
    echo "Cinnamon does not appear to be installed." >&2
    exit 1
fi

echo "Installing $UUID -> $DEST"
mkdir -p "$DEST/lib"
for f in applet.js metadata.json settings-schema.json stylesheet.css icon.png README.md; do
    cp -f "$SRC/$f" "$DEST/$f"
done
cp -f "$SRC"/lib/*.js "$DEST/lib/"

echo "Done."

if [[ "${1:-}" == "--enable" ]]; then
    python3 - "$UUID" <<'PY'
import subprocess, sys, ast
uuid = sys.argv[1]
cur = subprocess.run(["gsettings", "get", "org.cinnamon", "enabled-applets"],
                     capture_output=True, text=True, check=True).stdout.strip()
items = ast.literal_eval(cur)  # GVariant array of strings
if any(uuid in it for it in items):
    print("Already in the panel.")
    sys.exit(0)
backup = "/tmp/enabled-applets.bak"
open(backup, "w").write(cur + "\n")
new = items + ["panel1:right:0:%s:1" % uuid]
subprocess.run(["gsettings", "set", "org.cinnamon", "enabled-applets",
                "[" + ",".join("'%s'" % i for i in new) + "]"], check=True)
print("Added to the panel. Previous value backed up to", backup)
print("If the panel does not refresh, press Ctrl+Alt+Esc or restart Cinnamon.")
PY
else
    cat <<'MSG'

Next step: right-click the panel -> Applets -> "System Monitor (Windows 11 style)"
-> Add to panel. Or re-run with --enable.

Restart Cinnamon only if the applet does not appear: Ctrl+Alt+Esc.
MSG
fi
