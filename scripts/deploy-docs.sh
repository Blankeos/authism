#!/usr/bin/env bash
# Puts the docs on Cloudflare Pages, at https://authism.pages.dev, always with the "personal" wrangler profile.
#   scripts/deploy-docs.sh        builds and shows the account, uploads nothing
#   scripts/deploy-docs.sh --yes  builds and deploys
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  "" | --yes) ;;
  *) echo "Usage: scripts/deploy-docs.sh [--yes]" >&2; exit 2 ;;
esac

# Any of these in the shell would win over the profile and deploy to another account.
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_API_KEY CLOUDFLARE_EMAIL CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_API_KEY CF_EMAIL CF_ACCOUNT_ID
export CLOUDFLARE_AUTH_PROFILE=personal WRANGLER_HIDE_BANNER=true
wrangler() { bunx wrangler@4.177.0 "$@"; }

who=$(wrangler whoami 2>&1) || true
if ! grep -q "config/personal\.toml" <<<"$who"; then
  echo "Not signed in to the \"personal\" wrangler profile." >&2
  exit 1
fi

if [ "${1:-}" = --yes ] && [ -n "$(git status --porcelain)" ]; then
  echo "Commit your changes first, so the site matches a commit." >&2
  exit 1
fi

out=$(mktemp -d)
npx -y gittydocs@0.0.9 build docs --out "$out"
rm -rf "$out/.vite"
# The build writes the folder it ran in into the scripts. Nobody needs that.
for here in "$(pwd -P)" "$PWD" "$HOME"; do
  { grep -rlF "$here" "$out" || true; } | while read -r file; do HERE=$here perl -pi -e 's/\Q$ENV{HERE}\E\/?//g' "$file"; done
done
# Without this file, Pages answers every wrong address with the home page.
cat > "$out/404.html" <<'HTML'
<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">
<title>Not found · Authism</title><style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center}</style>
<h1>No slice here</h1><p><a href="/">Back to the docs</a></p></html>
HTML

if [ "${1:-}" = --yes ]; then
  wrangler pages deploy "$out" --project-name authism --branch main --commit-hash "$(git rev-parse HEAD)" --commit-message "$(git log -1 --format=%s)"
else
  echo "Built in $out. Nothing uploaded. Add --yes to deploy."
fi
