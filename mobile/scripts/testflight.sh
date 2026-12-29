#!/bin/bash
# Builds the iPhone app for the App Store and uploads it to App Store Connect (TestFlight).
#
#   APPLE_TEAM_ID=XXXXXXXXXX ./scripts/testflight.sh            build and upload
#   APPLE_TEAM_ID=XXXXXXXXXX ./scripts/testflight.sh --no-upload  build and sign only (.ipa in dist/testflight)
#
# Sign-in at Apple: the account signed in in Xcode, or an App Store Connect API key via
# ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID to the team of the paid Apple Developer Program}"
DEST=upload
[[ "${1:-}" == "--no-upload" ]] && DEST=export

# Own Macs from .env.local must never end up in a build for other people
export EXPO_NO_DOTENV=1
unset EXPO_PUBLIC_DEFAULT_MACS

VERSION=$(node -p "require('./app.json').expo.version")
# Every upload needs a higher build number
BUILD=${BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}
OUT=dist/testflight
ARCHIVE=$OUT/Alraune.xcarchive
rm -rf "$OUT"
mkdir -p "$OUT"

AUTH=()
if [[ -n "${ASC_KEY_PATH:-}" ]]; then
  AUTH=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi

echo "Alraune $VERSION ($BUILD), team $APPLE_TEAM_ID"
# Prebuild rewrites the scripts in package.json; keep ours
cp package.json "$OUT/package.json"
CI=1 npx expo prebuild --platform ios --clean
cp "$OUT/package.json" package.json
# Prebuild writes fixed numbers into Info.plist; replace them before building
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD" ios/*/Info.plist
# expo-notifications adds the push entitlement, but the app only uses local notifications.
# Left in, automatic signing would switch on push for the App ID at Apple
for ENTITLEMENTS in ios/*/*.entitlements; do
  /usr/libexec/PlistBuddy -c "Delete :aps-environment" "$ENTITLEMENTS" 2>/dev/null || true
done
WORKSPACE=$(ls -d ios/*.xcworkspace | head -1)
SCHEME=$(basename "$WORKSPACE" .xcworkspace)

xcodebuild archive -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"} \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
  MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" >"$OUT/archive.log" 2>&1 \
  || { grep -E 'error:|\*\* ' "$OUT/archive.log" | tail -30; echo "Full log: mobile/$OUT/archive.log"; exit 1; }

# The number really has to be in the finished app
PLIST=$(ls -d "$ARCHIVE"/Products/Applications/*.app)/Info.plist
IN_APP=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$PLIST")
if [[ "$IN_APP" != "$BUILD" ]]; then
  echo "The app has build number $IN_APP instead of $BUILD"
  exit 1
fi

cat >"$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DEST</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
</dict></plist>
PLIST

xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$OUT" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}
echo "Done: Alraune $VERSION ($BUILD), $DEST"
