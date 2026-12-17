#!/bin/sh
# Baut den Diktat-Helfer (Swift) nach build/native/leitstand-dictation (arm64, macOS).
# electron-builder packt ihn als extraResources nach Contents/Resources/bin/.
set -e
cd "$(dirname "$0")/.."
if [ "$(uname)" != "Darwin" ]; then
  echo "build:native: nur unter macOS, übersprungen"
  exit 0
fi
mkdir -p build/native
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos13.0 \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/dictation/Info.plist \
  -o build/native/leitstand-dictation native/dictation/main.swift
echo "build:native: build/native/leitstand-dictation"
