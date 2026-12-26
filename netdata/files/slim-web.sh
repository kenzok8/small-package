#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Prune Cloud/SaaS/NetFlow/RUM bloat from Netdata Web v3 UI, stub oversized
# lazy Webpack chunks, neutralize Workbox precache, and pre-compress assets
# to .gz for zero-CPU static serving via Netdata's built-in web server.

set -eu

WEB_DIR="${1:-}"
[ -n "$WEB_DIR" ] && [ -d "$WEB_DIR" ] || {
	echo "Usage: $0 <web-dir>" >&2
	exit 1
}

# 1. Remove legacy v0/v1/v2 dashboards and non-UI root files
rm -rf \
	"$WEB_DIR/v0" \
	"$WEB_DIR/v1" \
	"$WEB_DIR/v2" \
	"$WEB_DIR/old" \
	"$WEB_DIR/.well-known" \
	"$WEB_DIR"/demo*.html \
	"$WEB_DIR/infographic.html" \
	"$WEB_DIR"/registry-*.html \
	"$WEB_DIR"/netdata-swagger.* \
	"$WEB_DIR/robots.txt" \
	"$WEB_DIR/sitemap.xml"

# 2. Flatten v3 SPA assets into web root (matching upstream local dashboard layout)
if [ -d "$WEB_DIR/v3" ]; then
	rm -rf "$WEB_DIR/v3/.well-known"
	cp -af "$WEB_DIR/v3"/* "$WEB_DIR/"
	rm -rf "$WEB_DIR/v3"
fi

# 3. Drop Cloud-only manifests, duplicate HTML shells, RUM/MapLibre/Topology WebGL bundles
rm -rf \
	"$WEB_DIR/.well-known" \
	"$WEB_DIR/agent.html" \
	"$WEB_DIR/local-agent.html" \
	"$WEB_DIR"/registry-*.html \
	"$WEB_DIR/apple-app-site-association" \
	"$WEB_DIR"/allFiles.*.json \
	"$WEB_DIR"/bundlesManifest.*.json \
	"$WEB_DIR"/npm.maplibre.* \
	"$WEB_DIR"/maplibre-gl-worker.* \
	"$WEB_DIR"/rum-showcase-* \
	"$WEB_DIR"/topology-webgl-renderer.* \
	"$WEB_DIR/static/.well-known" \
	"$WEB_DIR/static/apple-app-site-association" \
	"$WEB_DIR/static/email" \
	"$WEB_DIR/static/img/logos/os" \
	"$WEB_DIR/static/img/logos/services" \
	"$WEB_DIR/static/img/onboarding" \
	"$WEB_DIR/static/img/referral" \
	"$WEB_DIR/static/site/pages"

# 4. Stub the >10 MiB offline Integrations Markdown catalog chunk (~21 MiB raw)
#    with a valid empty export so clicking the Integrations tab never triggers ChunkLoadError.
for f in $(find "$WEB_DIR" -maxdepth 1 -type f -name '*.chunk.js' -size +10240k); do
	ids=$({ head -c 1600 "$f"; echo ""; } | sed -En 's/.*webpackChunkcloud_frontend[|][|]=\[\]\)\.push\(\[\[([0-9]+)\],\{([0-9]+)\(.*/\1 \2/p')
	if [ -n "$ids" ]; then
		# shellcheck disable=SC2086
		set -- $ids
		printf '(globalThis.webpackChunkcloud_frontend||=[]).push([[%s],{%s(e,t,n){n.d(t,{integrations:()=>[]})}}]);\n' "$1" "$2" > "$f"
	fi
done

# 5. Stub NetFlow-only Three.js 3D Globe & GeoJSON CountryMap chunks (>500 KiB each)
for f in $(find "$WEB_DIR" -maxdepth 1 -type f -name '*.chunk.js' -size +500k); do
	if grep -q 'iridescenceThicknessMap' "$f" 2>/dev/null || grep -q '"Zimbabwe","Venezuela"' "$f" 2>/dev/null; then
		cid=$({ head -c 1600 "$f"; echo ""; } | sed -En 's/.*webpackChunkcloud_frontend[|][|]=\[\]\)\.push\(\[\[([0-9]+)\],.*/\1/p')
		if [ -n "$cid" ]; then
			printf '(globalThis.webpackChunkcloud_frontend||=[]).push([[%s],{}]);\n' "$cid" > "$f"
		fi
	fi
done

# 6. Replace Workbox service worker (whose precache manifest references pruned hashes)
#    with a minimal cache-evicting worker so browsers never fail precache installation.
if [ -f "$WEB_DIR/sw.js" ]; then
	printf "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.map(c=>caches.delete(c))))));\n" > "$WEB_DIR/sw.js"
fi

# 7. Strip sourcemaps, license texts, docs, legacy WOFF1 fonts (.woff2 kept), and unused WASM
find "$WEB_DIR" -type f \( \
	-name '*.map' -o \
	-name '*.txt' -o \
	-name '*LICENSES*' -o \
	-name '*.md' -o \
	-name '*.woff' -o \
	-name '*.wasm' \
\) -delete

if [ -d "$WEB_DIR/static" ]; then
	find "$WEB_DIR/static" -type f \( \
		-name '*.png' -o \
		-name '*.gif' -o \
		-name '*.jpg' -o \
		-name '*.jpeg' -o \
		-name '*.webp' \
	\) -delete
fi

# 8. Pre-compress compressible static assets with gzip -9 -n (served directly via Patch 009)
find "$WEB_DIR" -type f \( \
	-name '*.js' -o \
	-name '*.css' -o \
	-name '*.html' -o \
	-name '*.svg' -o \
	-name '*.json' -o \
	-name '*.ico' \
\) -exec gzip -9 -n -f {} +

ln -sf index.html.gz "$WEB_DIR/local-agent.html.gz"
ln -sf . "$WEB_DIR/v3"
