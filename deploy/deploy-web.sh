#!/usr/bin/env bash
# Build the web app locally and ship it to Vercel as a prebuilt static deployment (Build Output API v3),
# with the demo film served from the site itself (too large for the git repo): /film/xorv-film.mp4
set -euo pipefail
cd "$(dirname "$0")/../packages/web"
export VITE_API_BASE=${VITE_API_BASE:-https://xorv-fiber.201-18-198-162.sslip.io}
pnpm exec tsc --noEmit
pnpm exec vite build
rm -rf .vercel/output && mkdir -p .vercel/output
cp -R dist .vercel/output/static
cat > .vercel/output/config.json <<'JSON'
{
  "version": 3,
  "routes": [
    { "src": "/assets/(.*)", "headers": { "cache-control": "public, max-age=31536000, immutable" }, "continue": true },
    { "handle": "filesystem" },
    { "src": "/(.*)", "dest": "/index.html" }
  ]
}
JSON
FILM=${XORV_FILM:-../../../../marketing/xorv-fiber-film/xorv-film-v1.mp4}
if [ -f "$FILM" ]; then mkdir -p .vercel/output/static/film && cp "$FILM" .vercel/output/static/film/xorv-film.mp4; else echo "note: no film at $FILM, /film/xorv-film.mp4 not deployed"; fi
vercel deploy --prebuilt --prod --yes 2>&1 | grep -E "Production|Aliased|rror" | tail -3
