FROM docker.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile \
  && bun run --filter @marquekey/root build \
  && test -f apps/root/web/dist/index.html

FROM build AS production
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules tools/node_modules tests/*/node_modules \
  && bun install --frozen-lockfile --production --filter @marquekey/root \
  && rm -rf node_modules/.bun/drizzle-kit@* node_modules/.bun/esbuild@* node_modules/.bun/@esbuild* node_modules/.bun/tsx@* \
  && mkdir /out /out/apps /out/packages \
  && cp -r node_modules package.json bun.lock /out/ \
  && for package in brand contracts db format i18n platform root-signing; do cp -r "packages/$package" "/out/packages/$package"; done \
  && rm -rf /out/packages/*/src/testing /out/packages/format/conformance /out/packages/format/tools /out/packages/format/vectors \
  && mkdir -p /out/apps/root/web \
  && cp -r apps/root/src apps/root/package.json apps/root/tsconfig.json /out/apps/root/ \
  && cp -r apps/root/web/dist /out/apps/root/web/dist \
  && if [ -d apps/root/node_modules ]; then cp -r apps/root/node_modules /out/apps/root/node_modules; fi \
  && find /out -name '*.test.ts' -delete \
  && find /out -xtype l -delete

FROM docker.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e
ARG VERSION=0.0.0-dev
RUN apt-get update \
  && apt-get upgrade -y \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 10001 marquekey \
  && useradd --system --uid 10001 --gid 10001 --home-dir /var/lib/marquekey-root --shell /usr/sbin/nologin marquekey
WORKDIR /app
COPY --from=production /out /app
ENV MARQUEKEY_VERSION=${VERSION} NODE_ENV=production ROOT_WEB_DIST=/app/apps/root/web/dist
USER 10001:10001
CMD ["bun", "/app/apps/root/src/index.ts"]
