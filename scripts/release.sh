#!/bin/bash
set -euo pipefail

VERSION="${1:-}"
if ! echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Usage: bash scripts/release.sh <X.Y.Z>  (e.g. 1.0.1)" >&2
  exit 2
fi

TAG="v${VERSION}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "main" ]; then
  echo "Error: current branch is '$BRANCH'; switch to 'main' before releasing." >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Error: working tree is not clean. Commit or stash changes first." >&2
  exit 1
fi

if git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null; then
  echo "Error: tag '${TAG}' already exists locally." >&2
  exit 1
fi

node -e '
const fs = require("fs");
const p = "package.json";
const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
pkg.version = process.argv[1];
fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n", "utf8");
' "$VERSION"

CLEF_UPDATER_DISABLED=1 node tests/v3-selftest.mjs
CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-selftest.mjs

git add package.json
git commit -m "release: ${TAG}"
git tag -a "$TAG" -m "Clef ${TAG}"
git push --atomic origin main "$TAG"

echo "Released ${TAG}. GitHub Actions will build and publish Clef-${TAG}-macos-arm64.zip."
