#!/bin/sh
# Run a bundled script on the VPS with the API's env (secrets are loaded into the process, never printed).
# usage (on the VPS): /opt/hk/xorv-fiber/app/deploy/vps-run.sh e2e [--revoke] | ops <command> ...
set -eu
cd /opt/hk/xorv-fiber/app/packages/api
set -a
. /opt/hk/xorv-fiber/.env
. /opt/hk/xorv-fiber/secrets/anthropic.env
set +a
export XORV_RUNS_DIR=/opt/hk/xorv-fiber/app/runs
S="$1"; shift
exec /opt/hk/xorv-fiber/runtime/node/bin/node --experimental-wasm-modules --disable-warning=ExperimentalWarning "dist/$S.js" "$@"
