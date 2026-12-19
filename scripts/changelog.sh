#!/bin/sh
# Adds the section for the next version to docs/changelog.md, from the
# Conventional Commits since the last tag (git-cliff, cliff.toml).
#   scripts/changelog.sh 0.2.0
set -eu
version="${1:?version, e.g. 0.2.0}"
file="docs/changelog.md"
section="$(git cliff --unreleased --tag "v$version" --strip all)"
[ -n "$section" ] || { echo "no conventional commit since the last tag" >&2; exit 1; }
tmp="$(mktemp)"
{ sed -n '1,2p' "$file"; printf '%s\n\n' "$section"; sed '1,2d' "$file"; } > "$tmp"
mv "$tmp" "$file"
