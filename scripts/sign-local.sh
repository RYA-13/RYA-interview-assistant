#!/bin/zsh
# Re-signs the built .app with a stable identity (an ad-hoc signature changes on every build).
#
# Best: an "Apple Development" certificate (free Apple ID: Xcode > Settings > Accounts >
# Manage Certificates > + Apple Development). It carries a Team ID, so macOS remembers both the
# permissions (Screen Recording, Microphone) and Keychain "Always Allow" across rebuilds.
#
# Fallback: the self-signed "RYA Local Code Signing" certificate in
# ~/Library/Keychains/rya-signing.keychain-db. It keeps the permissions, but Keychain ties an app
# without a Team ID to the exact build hash, so it asks again after every rebuild.
#
# Usage: scripts/sign-local.sh [path/to/App.app]     (works from any directory)
#   RYA_HARDENED_RUNTIME=1  also enable the hardened runtime with src-tauri/Entitlements.plist
#                           (only needed to test what a notarized build would do).
set -euo pipefail
ROOT="${0:A:h:h}"
APP="${1:-$ROOT/src-tauri/target/release/bundle/macos/RYA Interview Assistant.app}"
KC="$HOME/Library/Keychains/rya-signing.keychain-db"
LOCAL_IDENTITY="RYA Local Code Signing"

[[ -d "$APP" ]] || { echo "App not found: $APP" >&2; echo "Build it first with: pnpm tauri build" >&2; exit 1; }

typeset -a FLAGS=(--force --deep)
IDENTITY=$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')
if [[ -n "$IDENTITY" ]]; then
  FLAGS+=(--sign "$IDENTITY")
else
  [[ -f "$KC" ]] || { echo "No Apple Development certificate and no signing keychain at $KC." >&2; echo "Add an Apple Development certificate in Xcode > Settings > Accounts." >&2; exit 1; }
  security unlock-keychain -p "" "$KC"
  security find-certificate -c "$LOCAL_IDENTITY" "$KC" >/dev/null 2>&1 || { echo "Certificate '$LOCAL_IDENTITY' is missing from $KC" >&2; exit 1; }
  FLAGS+=(--sign "$LOCAL_IDENTITY" --keychain "$KC")
  echo "Using the self-signed certificate: Keychain will ask again after each rebuild." >&2
fi
if [[ "${RYA_HARDENED_RUNTIME:-0}" == "1" ]]; then
  FLAGS+=(--options runtime --entitlements "$ROOT/src-tauri/Entitlements.plist")
fi
codesign "${FLAGS[@]}" "$APP"
codesign --verify --deep --strict "$APP"
codesign -dvv "$APP" 2>&1 | grep -E '^(Authority|TeamIdentifier)=' | head -2
