#!/bin/sh
# Builds the dictation helper (Swift) into build/native/leitstand-dictation (arm64, macOS).
# electron-builder packages it as extraResources into Contents/Resources/bin/.
set -e
cd "$(dirname "$0")/.."
if [ "$(uname)" != "Darwin" ]; then
  echo "build:native: macOS only, skipped"
  exit 0
fi
mkdir -p build/native
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.0 \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/dictation/Info.plist \
  -o build/native/leitstand-dictation native/dictation/main.swift
echo "build:native: build/native/leitstand-dictation"
