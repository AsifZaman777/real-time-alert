#!/usr/bin/env bash
# Deploy the assignment branch BESIDE production, never over it.
# Own folder (~/real-time-alert-assignment), own port (8766), own services, own storage.
#
# Needs backend/.env.assignment, with one of:
#   BIGWARN_CLOUD_PROVIDER=local and no AWS keys  -> data stay on the server disk (nothing is pruned)
#   the R2 keys and a DIFFERENT S3_LAKEHOUSE_BUCKET
# Usage: ./deploy_assignment.sh user@host [path/to/key.pem]
#        ./deploy_assignment.sh --check      (checks only, deploys nothing)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$HERE/.env.assignment"
BRANCH="assignment/data-mining"
APP="real-time-alert-assignment"
PORT=8766

die() { echo "STOPPED: $1" >&2; exit 1; }
bucket() { sed -n 's/^S3_LAKEHOUSE_BUCKET=//p' "$1" | tail -n 1 | tr -d "\"' \r"; }

[[ "$(git -C "$HERE" rev-parse --abbrev-ref HEAD)" == "$BRANCH" ]] || die "switch to $BRANCH first."
[[ -f "$ENV_FILE" ]] || die "create backend/.env.assignment (see the top of this script)."
[[ -f "$HERE/.env" ]] || die "backend/.env is missing, so the production bucket cannot be compared."
NEW="$(bucket "$ENV_FILE")"; PROD="$(bucket "$HERE/.env")"
if grep -q '^BIGWARN_CLOUD_PROVIDER=local$' "$ENV_FILE"; then
  ! grep -qE '^(AWS_|S3_|AZURE_)' "$ENV_FILE" || die "local storage must not carry cloud keys."
  NEW="none (server disk)"
else
  [[ -n "$NEW" ]] || die "S3_LAKEHOUSE_BUCKET is empty in .env.assignment."
  [[ "$NEW" != "${PROD:-bigwarn}" && "$NEW" != "bigwarn" ]] || die "the assignment must not use the production bucket."
fi
if [[ "${1:-}" == "--check" ]]; then echo "Checks passed. Bucket: $NEW, port: $PORT, folder: ~/$APP"; exit 0; fi

TARGET="${1:-${AZURE_TARGET:-}}"; KEY="${2:-${AZURE_KEY:-$HOME/Downloads/bigwarn-vm_key.pem}}"
[[ -n "$TARGET" ]] || die "give the server: ./deploy_assignment.sh user@host [key.pem]"

ssh -i "$KEY" "$TARGET" "mkdir -p ~/$APP/backend"
rsync -az --delete \
  --exclude='.DS_Store' --exclude='__pycache__' --exclude='*.pyc' --exclude='.npm-cache' \
  --exclude='.env' --exclude='.env.*' --exclude='data/***' --exclude='lakehouse/storage/***' \
  -e "ssh -i $KEY" "$HERE/" "$TARGET:~/$APP/backend/"
scp -q -i "$KEY" "$ENV_FILE" "$TARGET:~/$APP/backend/.env"

ssh -i "$KEY" "$TARGET" "APP=$APP PORT=$PORT bash -s" <<'REMOTE'
set -euo pipefail
DIR="$HOME/$APP/backend"
chmod 600 "$DIR/.env"
mkdir -p "$DIR/data/logs" "$DIR/data/crowd"
unit() {
  sudo tee "/etc/systemd/system/bigwarn-assignment-$1.service" >/dev/null <<EOF
[Unit]
Description=BigWarn assignment $1
After=network-online.target

[Service]
User=$(whoami)
WorkingDirectory=$DIR
ExecStart=$2
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
}
unit scraper "/usr/bin/python3 $DIR/run_streamer.py"
unit api "/usr/bin/python3 $DIR/run_api.py --host 127.0.0.1 --port $PORT"
unit tunnel "$(command -v cloudflared) tunnel --url http://127.0.0.1:$PORT"
sudo systemctl daemon-reload
sudo systemctl enable bigwarn-assignment-scraper bigwarn-assignment-api bigwarn-assignment-tunnel
sudo systemctl restart bigwarn-assignment-scraper bigwarn-assignment-api
sudo systemctl start bigwarn-assignment-tunnel   # not restarted: a restart changes the address
sleep 8
curl -fsS "http://127.0.0.1:$PORT/api/v1/health" && echo
echo "Production services:"; systemctl is-active bigwarn-scraper bigwarn-api bigwarn-tunnel || true
echo "Assignment address (changes whenever its tunnel restarts):"
sudo journalctl -u bigwarn-assignment-tunnel -n 50 --no-pager | grep -oE "https://[a-zA-Z0-9.-]+\.trycloudflare\.com" | tail -n 1 || true
REMOTE
