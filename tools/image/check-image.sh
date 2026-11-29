#!/bin/sh
set -eu

IMAGE=${1:?usage: check-image.sh <image>}
MAX_BYTES=${MAX_IMAGE_BYTES:-600000000}
NAME="marquekey-image-check-$$"
NETWORK="$NAME"

cleanup() {
  docker rm -f "$NAME" "$NAME-pg" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
trap cleanup EXIT

size=$(docker image inspect "$IMAGE" --format '{{.Size}}')
[ "$size" -le "$MAX_BYTES" ] || { echo "the image weighs $size bytes, over $MAX_BYTES" >&2; exit 1; }

docker run --rm --entrypoint sh "$IMAGE" -c '
  for app in web store portal docs; do test -f "/app/apps/$app/dist/index.html" || { echo "missing $app" >&2; exit 1; }; done
  for path in /app/apps/cli /app/apps/website /app/apps/relay /app/tools /app/tests; do
    test ! -e "$path" || { echo "$path must not be in the image" >&2; exit 1; }
  done
  for tool in vite astro drizzle-kit tsc; do
    test ! -e "/app/node_modules/.bin/$tool" || { echo "devDependency $tool is in the image" >&2; exit 1; }
  done
  for path in /app/node_modules/.bun/drizzle-kit@* /app/node_modules/.bun/esbuild@* /app/node_modules/.bun/@esbuild* /app/node_modules/.bun/tsx@* \
    /app/packages/sdk-go /app/packages/sdk-py /app/packages/ui /app/packages/installer /app/packages/*/src/testing \
    /app/packages/format/conformance /app/packages/format/tools /app/packages/format/vectors/brand; do
    test ! -e "$path" || { echo "$path must not be in the image" >&2; exit 1; }
  done
  test -d /app/packages/format/vectors/v1 || { echo "the vectors of GET /v1/dev/vectors are missing" >&2; exit 1; }
  test -z "$(find /app -xtype l | head -1)" || { echo "a dangling link is in the image" >&2; exit 1; }
  test -z "$(find /app -name ".env*" | head -1)" || { echo "an env file is in the image" >&2; exit 1; }
'

docker network create "$NETWORK" >/dev/null
docker run -d --name "$NAME-pg" --network "$NETWORK" -e POSTGRES_USER=m -e POSTGRES_PASSWORD=m -e POSTGRES_DB=m postgres:18-alpine@sha256:10a5c69a83035ab5239f5620d708520e8b28f5aa1f2b20143e6024532edadfb5 >/dev/null
until docker exec "$NAME-pg" pg_isready -U m -d m >/dev/null 2>&1; do sleep 1; done

secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
docker run -d --name "$NAME" --network "$NETWORK" -p 127.0.0.1::4100 \
  -e DATABASE_URL=postgres://m:m@"$NAME-pg":5432/m \
  -e MARQUEKEY_PUBLIC_URL=http://localhost:4100 \
  -e MARQUEKEY_KEK="$(head -c 32 /dev/urandom | base64)" \
  -e MARQUEKEY_SESSION_SECRET="$(secret)" \
  -e MARQUEKEY_STORE_SECRET="$(secret)" \
  "$IMAGE" >/dev/null
port=$(docker port "$NAME" 4100/tcp | head -1 | sed 's/.*://')

attempt=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/readyz")" = 200 ]; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 60 ] || { docker logs "$NAME" >&2; echo "the server never became ready" >&2; exit 1; }
  sleep 1
done

code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/dashboard/")
[ "$code" = 200 ] || { echo "/dashboard/ answered $code" >&2; exit 1; }
for path in /docs/ /docs/quickstarts/overview /v1/openapi.json; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port$path")
  [ "$code" = 401 ] || { echo "$path answered $code instead of 401 without a session" >&2; exit 1; }
done
docker exec "$NAME" test -f /app/apps/docs/dist/index.html || { echo "the image has no docs build" >&2; exit 1; }
echo "image ok"
