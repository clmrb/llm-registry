#!/bin/sh
# Adds the section for the next version to docs/changelog.md, from the
# Conventional Commits since the last tag (git-cliff, cliff.toml).
#   scripts/changelog.sh 0.2.0
# The section goes under the header note, above the newest entry. Run it
# from the repository root, then read the section and complete it by hand
# (see "Releasing" in CONVENTIONS.md).
set -eu
version="${1:?version, e.g. 0.2.0}"
file="docs/changelog.md"
command -v git-cliff >/dev/null 2>&1 || {
  echo "git-cliff not found (e.g. nix run nixpkgs#git-cliff, or cargo install git-cliff)" >&2
  exit 1
}
section="$(git cliff --unreleased --tag "v$version" --strip all)"
[ -n "$section" ] || { echo "no conventional commit since the last tag" >&2; exit 1; }
tmp="$(mktemp)"
section="$section" awk '
  !done && /^(## |- )/ { print ENVIRON["section"]; print ""; done = 1 }
  { print }
  END { if (!done) { print ""; print ENVIRON["section"] } }
' "$file" > "$tmp"
mv "$tmp" "$file"
