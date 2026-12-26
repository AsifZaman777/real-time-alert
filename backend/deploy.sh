#!/usr/bin/env bash
set -euo pipefail

# Usage: AZURE_TARGET=user@host AZURE_KEY=~/Downloads/key.pem ./deploy.sh
AZURE_TARGET="${AZURE_TARGET:-${1:-}}"
AZURE_KEY="${AZURE_KEY:-${2:-$HOME/Downloads/bigwarn-vm_key.pem}}"

if [[ -z "$AZURE_TARGET" ]]; then
  echo "Usage: $0 <user@azure-ip> [path/to/key.pem]"
  exit 1
fi

BACKEND_DIR="$(cd "$(dirname "$0")" && pwd)"

# This script replaces production, so it must not send assignment code there.
if [[ "$(git -C "$BACKEND_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null)" == assignment/* ]]; then
  echo "STOPPED: you are on the assignment branch. Use deploy_assignment.sh, or run: git checkout main" >&2
  exit 1
fi

rsync -avz --delete \
  --exclude='.DS_Store' \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='data/logs/*' \
  --exclude='data/crowd/*' \
  --exclude='data/seen_urls.json' \
  --exclude='data/dynamic_locations_cache.json' \
  --exclude='lakehouse/storage/*' \
  -e "ssh -i $AZURE_KEY" \
  "$BACKEND_DIR" "${AZURE_TARGET}:~/real-time-alert/"

ssh -i "$AZURE_KEY" "$AZURE_TARGET" "sudo systemctl restart bigwarn-scraper bigwarn-api 2>/dev/null || true"
echo "Cleanly deployed backend/ (without .DS_Store or __pycache__)."
