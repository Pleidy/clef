#!/bin/bash
set -euo pipefail
DESKTOP_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$DESKTOP_DIR/.." && pwd)"
BUILD_DIR="$DESKTOP_DIR/build"
APP_BUNDLE="$BUILD_DIR/Clef.app"
INSTALL_APP="/Applications/Clef.app"
INSTALL=false
STANDALONE=false
UPDATE_FAVICON=false

for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=true ;;
    --standalone) STANDALONE=true ;;
    --update-favicon) UPDATE_FAVICON=true ;;
    *)
      echo "Usage: bash desktop/build.sh [--install] [--standalone] [--update-favicon]" >&2
      exit 2
      ;;
  esac
done

APP_VERSION="$(node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(p.version||"1.1.1").trim());' "$PROJECT_ROOT/package.json")"
BUNDLE_BUILD_NUM="$(echo "$APP_VERSION" | awk -F. '{ printf "%d%02d%02d", $1+0, $2+0, $3+0 }')"

/bin/rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources" "$BUILD_DIR/AppIcon.iconset" "$BUILD_DIR/ModuleCache"
SDK_PATH="$(xcrun --sdk macosx --show-sdk-path)"
TARGET_ARCH="$(uname -m)"

xcrun swiftc -swift-version 5 -warnings-as-errors -O -sdk "$SDK_PATH" -target "$TARGET_ARCH-apple-macosx13.0" -module-cache-path "$BUILD_DIR/ModuleCache" \
  "$DESKTOP_DIR/Sources/main.swift" -o "$APP_BUNDLE/Contents/MacOS/Clef" \
  -framework AppKit -framework WebKit -framework UserNotifications -framework ServiceManagement -framework Carbon

xcrun swiftc -swift-version 5 -warnings-as-errors -O -sdk "$SDK_PATH" -target "$TARGET_ARCH-apple-macosx13.0" -module-cache-path "$BUILD_DIR/ModuleCache" \
  "$DESKTOP_DIR/Sources/icon.swift" -o "$BUILD_DIR/draw-icon" -framework AppKit
if [ "$UPDATE_FAVICON" = true ] || [ ! -f "$PROJECT_ROOT/monitor/favicon.png" ]; then
  "$BUILD_DIR/draw-icon" "$BUILD_DIR/AppIcon.png" "$PROJECT_ROOT/monitor/favicon.png"
else
  "$BUILD_DIR/draw-icon" "$BUILD_DIR/AppIcon.png"
fi

for SIZE in 16 32 128 256 512; do
  sips -z "$SIZE" "$SIZE" "$BUILD_DIR/AppIcon.png" --out "$BUILD_DIR/AppIcon.iconset/icon_${SIZE}x${SIZE}.png" >/dev/null
  DOUBLE_SIZE=$((SIZE * 2))
  sips -z "$DOUBLE_SIZE" "$DOUBLE_SIZE" "$BUILD_DIR/AppIcon.png" --out "$BUILD_DIR/AppIcon.iconset/icon_${SIZE}x${SIZE}@2x.png" >/dev/null
done

if ! iconutil -c icns "$BUILD_DIR/AppIcon.iconset" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns" 2>"$BUILD_DIR/iconutil.log"; then
  xcrun swiftc -swift-version 5 -warnings-as-errors -O -sdk "$SDK_PATH" -target "$TARGET_ARCH-apple-macosx13.0" -module-cache-path "$BUILD_DIR/ModuleCache" \
    "$DESKTOP_DIR/Sources/pack-icon.swift" -o "$BUILD_DIR/pack-icon"
  "$BUILD_DIR/pack-icon" "$BUILD_DIR/AppIcon.iconset" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
  echo "iconutil encoder unavailable; packed native PNG icon chunks."
fi

cp "$DESKTOP_DIR/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$APP_VERSION" "$APP_BUNDLE/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$BUNDLE_BUILD_NUM" "$APP_BUNDLE/Contents/Info.plist"

if [ "$STANDALONE" = true ]; then
  BUNDLE_RUNTIME="$APP_BUNDLE/Contents/Resources/clef"
  mkdir -p "$BUNDLE_RUNTIME"
  for ITEM in adapters core mcp monitor mods cli.mjs package.json; do
    if [ -e "$PROJECT_ROOT/$ITEM" ]; then
      ditto "$PROJECT_ROOT/$ITEM" "$BUNDLE_RUNTIME/$ITEM"
    fi
  done
  plutil -remove ClefProjectRoot "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null || true
else
  plutil -replace ClefProjectRoot -string "$PROJECT_ROOT" "$APP_BUNDLE/Contents/Info.plist"
fi

plutil -lint "$APP_BUNDLE/Contents/Info.plist"
codesign --force --deep --sign - "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"
echo "Built and verified ($APP_VERSION, arch=$TARGET_ARCH, standalone=$STANDALONE): $APP_BUNDLE"

if [ "$INSTALL" = true ]; then
  # Stop running Clef.app cleanly before atomic swap so macOS never kills a mutated binary
  RUNNING_PIDS="$(pgrep -f '/Applications/Clef.app/Contents/MacOS/Clef' || true)"
  if [ -n "$RUNNING_PIDS" ]; then
    for PID in $RUNNING_PIDS; do
      kill -TERM "$PID" 2>/dev/null || true
    done
    for _ in $(seq 1 30); do
      [ -z "$(pgrep -f '/Applications/Clef.app/Contents/MacOS/Clef' || true)" ] && break
      sleep 0.2
    done
  fi

  STAGED_APP="/Applications/.Clef.app.new.$$"
  BAK_APP="/Applications/.Clef.app.bak"
  /bin/rm -rf "$STAGED_APP"
  ditto "$APP_BUNDLE" "$STAGED_APP"
  codesign --verify --deep --strict "$STAGED_APP"

  /bin/rm -rf "$BAK_APP"
  MOVED_OLD=false
  if [ -d "$INSTALL_APP" ]; then
    mv "$INSTALL_APP" "$BAK_APP"
    MOVED_OLD=true
  fi
  if ! mv "$STAGED_APP" "$INSTALL_APP"; then
    if [ "$MOVED_OLD" = true ] && [ -d "$BAK_APP" ] && [ ! -d "$INSTALL_APP" ]; then
      mv "$BAK_APP" "$INSTALL_APP" || true
    fi
    /bin/rm -rf "$STAGED_APP"
    exit 1
  fi
  codesign --verify --deep --strict "$INSTALL_APP"
  /bin/rm -r "$APP_BUNDLE"
  echo "Installed and verified: $INSTALL_APP"
fi
