#!/bin/sh
# Builds the Kairo that people download. Usage: scripts/release.sh 1.4.0 [--publish]
# Starts from an installed Kairo.app (KAIRO_BASE), puts this repo's build into it and zips it.
# --publish creates the GitHub release that installed copies are told about.
set -eu
V="${1:?give a version, like 1.4.0}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE="${KAIRO_BASE:-$HOME/Downloads/Kairo.app}"
OUT=$(mktemp -d)
APP="$OUT/Kairo.app"
R="$APP/Contents/Resources/app"
ZIP="$OUT/Kairo-$V-mac.zip"
cd "$ROOT"
npm run build:core >/dev/null
npm run build:ui >/dev/null
ditto "$BASE" "$APP"
for pair in "packages/core/dist:node_modules/@kairo/core/dist" "packages/core/dist:packages/core/dist" "packages/ui/dist:packages/ui/dist"; do
  mv "$R/${pair#*:}" "$OUT/old-$(echo "${pair#*:}" | tr '/@' '__')"
  ditto "${pair%%:*}" "$R/${pair#*:}"
done
cp apps/desktop/main.mjs apps/desktop/preload.cjs "$R/apps/desktop/"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $V" -c "Set :CFBundleVersion $V" "$APP/Contents/Info.plist"
node -e 'const fs=require("fs"),f=process.argv[1],p=JSON.parse(fs.readFileSync(f));p.version=process.argv[2];fs.writeFileSync(f,JSON.stringify(p,null,2))' "$R/package.json" "$V"
# Nothing private may leave this computer.
if [ -n "$(find "$APP" -name '.env' -o -name '.env.local' -o -name '*.enc')" ]; then echo "private files inside the app; stopping"; exit 1; fi
if grep -rqE 'gsk_[A-Za-z0-9]{40}|AIza[0-9A-Za-z_-]{35}|sk-or-v1-[a-f0-9]{40}|nvapi-[A-Za-z0-9_-]{40}' "$R/apps" "$R/packages" "$R/node_modules/@kairo"; then echo "a key is inside the app; stopping"; exit 1; fi
codesign --force --deep --sign - "$APP" 2>/dev/null
codesign --verify --deep --strict "$APP"
ditto -c -k --keepParent "$APP" "$ZIP"
echo "built $ZIP"
if [ "${2:-}" = "--publish" ]; then
  gh release create "v$V" "$ZIP" --repo premanthmuramreddy1-cell/kairo --target "$(git rev-parse HEAD)" --title "Kairo $V" \
    --notes "Download the zip, open it and drag Kairo to Applications. The first time, macOS may block it: open System Settings, Privacy & Security, and choose Open Anyway."
else
  echo "not published; add --publish when ready"
fi
