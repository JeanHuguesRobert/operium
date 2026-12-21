#!/usr/bin/env bash
# Refresh provider visibility evidence atomically, not the Corpus itself.
set -euo pipefail
umask 077
checkout="${CORPUS_CHECKOUT:-/srv/cogentia/repos/cogentia}"
node="${CORPUS_NODE_BIN:-/usr/local/bin/node}"
output="${CORPUS_PUBLIC_ORIGINS_FILE:-/var/lib/cogentia/state/public-corpus/origins.json}"
dir="$(dirname "$output")"
mkdir -p "$dir"
temp="$(mktemp "$dir/.origins.XXXXXX")"
trap 'rm -f "$temp"' EXIT
cd "$checkout"
"$node" scripts/corpus-file-browser.js --verify-origins > "$temp"
mv -f "$temp" "$output"
echo 'Public Corpus origin evidence refreshed'
