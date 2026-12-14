#!/bin/sh
# Builds the Kairo that people download: Apple Silicon Mac, Intel Mac and Windows.
# Usage: scripts/release.sh 1.5.0 [--draft | --publish]
# Apple Silicon starts from an installed Kairo.app (KAIRO_BASE). Intel and Windows start from the zips of an
# earlier release (KAIRO_BASE_TAG, or already downloaded into KAIRO_ZIPS), which carry their Electron runtime.
# --draft stages the GitHub release where only the owner sees it; --publish makes it the one installed copies
# are told about. Both need docs/releases/<version>.md for the notes.
set -eu
V="${1:?give a version, like 1.5.0}"
MODE="${2:-}"
case "$MODE" in '' | --draft | --publish) ;; *) echo "unknown option $MODE"; exit 1 ;; esac
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE="${KAIRO_BASE:-$HOME/Downloads/Kairo.app}"
TAG="${KAIRO_BASE_TAG:-v1.3.0}"
REPO=premanthmuramreddy1-cell/kairo
OUT=$(mktemp -d)
cd "$ROOT"
stop() { echo "$1; stopping"; exit 1; }

# The old builds' libraries are reused, so they must still match what the code asks for.
git diff --quiet "$TAG" -- package.json package-lock.json || stop "dependencies changed since $TAG, so its libraries are stale"
npm run build:ui >/dev/null # builds core too
ELECTRON=$(node -p 'require("./node_modules/electron/package.json").version')
ZIPS="${KAIRO_ZIPS:-$OUT/zips}"
[ -n "${KAIRO_ZIPS:-}" ] || gh release download "$TAG" --repo "$REPO" --dir "$ZIPS" --pattern '*-mac-intel.zip' --pattern '*-windows-x64.zip'

# Puts this repo's build into one app's code folder ($1); what it replaces is moved aside into $2.
fill() {
  for pair in "packages/core/dist:node_modules/@kairo/core/dist" "packages/core/dist:packages/core/dist" "packages/ui/dist:packages/ui/dist"; do
    mv "$1/${pair#*:}" "$2/old-$(echo "${pair#*:}" | tr '/@' '__')"
    cp -R "${pair%%:*}" "$1/${pair#*:}"
  done
  cp apps/desktop/main.mjs apps/desktop/preload.cjs "$1/apps/desktop/"
  node -e 'const fs=require("fs"),f=process.argv[1],p=JSON.parse(fs.readFileSync(f));p.version=process.argv[2];fs.writeFileSync(f,JSON.stringify(p,null,2))' "$1/package.json" "$V"
}
# Nothing private may leave this computer ($1), and the engine must load from inside the copy ($2).
check() {
  [ -z "$(find "$1" -name '.env' -o -name '.env.local' -o -name '*.enc')" ] || stop "private files inside $1"
  if grep -rqE 'gsk_[A-Za-z0-9]{40}|AIza[0-9A-Za-z_-]{35}|sk-or-v1-[a-f0-9]{40}|nvapi-[A-Za-z0-9_-]{40}' "$2/apps" "$2/packages" "$2/node_modules/@kairo"; then stop "a key is inside $1"; fi
  (cd "$2" && node --input-type=module -e 'const m = await import("@kairo/core"); if (!m.createKairo || !m.pickDownload) process.exit(1)') || stop "the engine does not load inside $1"
}
# A Mac download: $1 = the app to start from, $2 = the name of the build.
mac() {
  mkdir "$OUT/$2"
  app="$OUT/$2/Kairo.app"
  ditto "$1" "$app"
  framework="$app/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$framework")" = "$ELECTRON" ] || stop "$2 has a different Electron"
  fill "$app/Contents/Resources/app" "$OUT/$2"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $V" -c "Set :CFBundleVersion $V" "$app/Contents/Info.plist"
  check "$app" "$app/Contents/Resources/app"
  codesign --force --deep --sign - "$app" 2>/dev/null
  codesign --verify --deep --strict "$app"
  ditto -c -k --keepParent "$app" "$OUT/Kairo-$V-$2.zip"
}

[ "$(lipo -archs "$BASE/Contents/MacOS/Kairo")" = arm64 ] || stop "$BASE is not an Apple Silicon app"
mac "$BASE" mac-apple-silicon

mkdir "$OUT/intel-base"
ditto -x -k "$ZIPS"/Kairo-*-mac-intel.zip "$OUT/intel-base"
intel=$(find "$OUT/intel-base" -maxdepth 2 -type d -name 'Kairo.app' | head -1)
[ "$(lipo -archs "$intel/Contents/MacOS/Kairo")" = x86_64 ] || stop "the Intel zip is not an Intel app"
mac "$intel" mac-intel

mkdir "$OUT/windows-x64"
unzip -q "$ZIPS"/Kairo-*-windows-x64.zip -d "$OUT/windows-x64"
win="$OUT/windows-x64/Kairo-win32-x64"
[ "$(cat "$win/version")" = "$ELECTRON" ] || stop "the Windows zip has a different Electron"
fill "$win/resources/app" "$OUT/windows-x64"
check "$win" "$win/resources/app"
(cd "$OUT/windows-x64" && zip -qr "$OUT/Kairo-$V-windows-x64.zip" Kairo-win32-x64)

echo "built in $OUT:"
ls -l "$OUT"/Kairo-"$V"-*.zip
if [ -n "$MODE" ]; then
  # Apple Silicon goes up first: copies older than 1.5.0 download the first zip in the list.
  gh release create "v$V" "$OUT/Kairo-$V-mac-apple-silicon.zip" --repo "$REPO" --target "$(git rev-parse HEAD)" \
    --title "Kairo $V" --notes-file "docs/releases/$V.md" --draft
  gh release upload "v$V" "$OUT/Kairo-$V-mac-intel.zip" --repo "$REPO"
  gh release upload "v$V" "$OUT/Kairo-$V-windows-x64.zip" --repo "$REPO"
  if [ "$MODE" = --publish ]; then gh release edit "v$V" --repo "$REPO" --draft=false --latest; fi
else
  echo "not published; add --draft or --publish when ready"
fi
