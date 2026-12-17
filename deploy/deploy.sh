#!/bin/sh
# Build on the Mac, ship to the VPS, install production deps there and restart xorv-api.
# usage: deploy/deploy.sh            (from the repo root)
set -eu
HOST=root@201.18.198.162
KEY=~/.ssh/hackathon_vps
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT/packages/api" && node build.mjs >/dev/null
COMMIT=$(git -C "$ROOT" rev-parse --short HEAD)
rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude .git --exclude data --exclude runs --exclude '*.log' \
  "$ROOT/" "$HOST:/opt/hk/xorv-fiber/app/"
ssh -i "$KEY" "$HOST" "set -e; cd /opt/hk/xorv-fiber/app && echo $COMMIT > DEPLOYED_COMMIT && \
  PATH=/opt/hk/xorv-fiber/runtime/node/bin:\$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install --prod --frozen-lockfile --filter xorv-api >/dev/null && \
  sed -i 's/^XORV_COMMIT=.*/XORV_COMMIT=$COMMIT/' /opt/hk/xorv-fiber/.env && \
  install -m 644 deploy/xorv-api.service /etc/systemd/system/xorv-api.service && systemctl daemon-reload && \
  systemctl restart xorv-api && sleep 4 && systemctl is-active xorv-api"
