#!/bin/sh
# Installs llm-registry from the GitHub releases: one self-contained JavaScript
# file run by the Node.js already on the machine (22 or later).
#
#   curl -fsSL https://raw.githubusercontent.com/e8g-org/llm-registry/main/install.sh | sh
#
# Environment:
#   LLM_REGISTRY_VERSION      release tag to install (default: the latest release), e.g. vX.Y.Z
#   LLM_REGISTRY_INSTALL_DIR  destination directory (default: ~/.local/bin)
#
# The file is checked against the release SHA256SUMS before anything is installed.
set -eu

repo="e8g-org/llm-registry"
version="${LLM_REGISTRY_VERSION:-latest}"
install_dir="${LLM_REGISTRY_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "llm-registry install: $*" >&2
  exit 1
}

command -v node > /dev/null 2>&1 || fail "needs Node.js 22 or later (or use npx @e8g/llm-registry)"
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 22 ] || fail "needs Node.js 22 or later, found $(node --version)"
asset="llm-registry.mjs"

if [ "$version" = latest ]; then
  base="https://github.com/$repo/releases/latest/download"
else
  base="https://github.com/$repo/releases/download/$version"
fi

if command -v curl > /dev/null 2>&1; then
  fetch() { curl -fsSL -o "$2" "$1"; }
elif command -v wget > /dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  fail "needs curl or wget"
fi

if command -v sha256sum > /dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum > /dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "needs sha256sum or shasum to verify the download"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $asset ($version)"
fetch "$base/$asset" "$tmp/$asset" || fail "download failed: $base/$asset"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "download failed: $base/SHA256SUMS"

expected="$(grep " $asset\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)"
[ -n "$expected" ] || fail "$asset is not listed in SHA256SUMS"
[ "$(sha256 "$tmp/$asset")" = "$expected" ] || fail "checksum mismatch for $asset"

mkdir -p "$install_dir"
mv "$tmp/$asset" "$install_dir/llm-registry"
chmod 755 "$install_dir/llm-registry"
echo "Installed $install_dir/llm-registry"

case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) echo "Note: $install_dir is not in PATH; add it to run llm-registry directly." ;;
esac
