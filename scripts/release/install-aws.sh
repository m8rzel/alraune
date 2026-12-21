#!/bin/sh
# Installs AWS CLI v2 (for the S3-compatible Hetzner bucket) to ~/.local/aws-cli if aws is missing (build image on the Linux runner).
set -e
command -v aws >/dev/null 2>&1 && exit 0
[ -x "$HOME/.local/aws-cli/bin/aws" ] && exit 0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
case "$(uname -m)" in aarch64|arm64) arch=aarch64 ;; *) arch=x86_64 ;; esac
curl -fsSL -o "$tmp/awscli.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$arch.zip"
cd "$tmp" && (unzip -q awscli.zip || python3 -m zipfile -e awscli.zip .)
chmod +x "$tmp/aws/install" "$tmp/aws/dist/aws" 2>/dev/null || true
"$tmp/aws/install" -i "$HOME/.local/aws-cli/v2" -b "$HOME/.local/aws-cli/bin" >/dev/null
"$HOME/.local/aws-cli/bin/aws" --version
