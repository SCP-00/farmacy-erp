#!/usr/bin/env bash
# Construye `farmacy-erp/runtime/`: todo lo que el instalador de Farmacy lleva dentro
# (Node, backend compilado, PostgreSQL embebido, Redis embebido, lanzador y datos demo).
# Uso: bash desktop/portable/build-runtime.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
RUNTIME="$ROOT/runtime"
TMP="${TMPDIR:-/tmp}/farmacy-runtime-build"
mkdir -p "$TMP"
rm -rf "$RUNTIME"
mkdir -p "$RUNTIME/pg" "$RUNTIME/redis" "$RUNTIME/backend/migrations" "$RUNTIME/backend/node_modules/.prisma" "$RUNTIME/launcher-deps"

echo "1/7 Compilando backend..."
pnpm --filter farmacy-backend build

echo "2/7 Copiando backend y dependencias de producción (npm plano, sin enlaces)..."
cp -r backend/dist "$RUNTIME/backend/dist"
cp backend/package.json "$RUNTIME/backend/package.json"
(cd "$RUNTIME/backend" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --legacy-peer-deps)

# NSIS falla con rutas >260 caracteres: el node_modules debe ser plano (sin .pnpm).
pm_prisma_version=$(node -p "require('$RUNTIME/backend/node_modules/@prisma/client/package.json').version")
echo "3/7 Generando cliente Prisma $pm_prisma_version y copiando migraciones..."
mkdir -p "$RUNTIME/backend/prisma"
cp database/prisma/schema.prisma "$RUNTIME/backend/prisma/schema.prisma"
(cd "$RUNTIME/backend" && echo "legacy-peer-deps=true" > .npmrc \
  && npx --yes "prisma@$pm_prisma_version" generate --schema=prisma/schema.prisma \
  && rm -f .npmrc)
cp -r database/prisma/migrations/* "$RUNTIME/backend/migrations/"

echo "4/7 Generando seed ejecutable (esbuild)..."
npx --yes esbuild@0.24.0 database/seeds/seed.ts --bundle --platform=node --format=cjs \
  --external:@prisma/client --outfile="$RUNTIME/backend/seed.cjs"

echo "5/7 Descargando PostgreSQL embebido (17.x) y Redis (5.0.14.1, Windows)..."
if [ ! -f "$TMP/pg/package/native/bin/initdb.exe" ]; then
  mkdir -p "$TMP/pg"
  curl -sL -o "$TMP/pg.tgz" "https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.10.0-beta.17.tgz"
  tar -xzf "$TMP/pg.tgz" -C "$TMP/pg"
fi
cp -r "$TMP/pg/package/native/bin" "$TMP/pg/package/native/lib" "$TMP/pg/package/native/share" "$RUNTIME/pg/"

if [ ! -f "$TMP/redis/redis-server.exe" ]; then
  mkdir -p "$TMP/redis"
  curl -sL -o "$TMP/redis.zip" "https://github.com/tporadowski/redis/releases/download/v5.0.14.1/Redis-x64-5.0.14.1.zip"
  unzip -o -q "$TMP/redis.zip" -d "$TMP/redis"
fi
cp "$TMP/redis/redis-server.exe" "$TMP/redis/redis-cli.exe" "$RUNTIME/redis/"

echo "6/7 Copiando Node y dependencias del lanzador (pg)..."
cp "/c/Program Files/nodejs/node.exe" "$RUNTIME/node.exe"
printf '{"name":"farmacy-launcher-deps","private":true}\n' > "$RUNTIME/launcher-deps/package.json"
(cd "$RUNTIME/launcher-deps" && npm install --no-audit --no-fund pg@8.13.1)

echo "7/7 Copiando lanzador..."
cp desktop/portable/launcher.cjs "$RUNTIME/launcher.cjs"

echo "Runtime listo en $RUNTIME"
du -sh "$RUNTIME"
