FROM docker.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e AS build
COPY --from=docker.io/library/golang:1.27.3@sha256:2920bb124f1a2e12a1d39f0cab756ae0068441ee1da7655dec7f5e374944095b /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH GOTOOLCHAIN=local
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile \
  && bun run --filter @marquekey/i18n compile \
  && bun run --filter @marquekey/web --filter @marquekey/store --filter @marquekey/portal --filter @marquekey/docs build \
  && for app in web store portal docs; do test -f "apps/$app/dist/index.html"; done

FROM build AS production
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules tools/node_modules tests/*/node_modules \
  && bun install --frozen-lockfile --production --filter @marquekey/api \
  && rm -rf node_modules/.bun/drizzle-kit@* node_modules/.bun/esbuild@* node_modules/.bun/@esbuild* node_modules/.bun/tsx@* \
  && mkdir /out /out/apps /out/packages \
  && cp -r node_modules package.json bun.lock /out/ \
  && for package in brand contracts db format i18n platform root-signing sdk-ts templates; do cp -r "packages/$package" "/out/packages/$package"; done \
  && rm -rf /out/packages/*/src/testing /out/packages/format/conformance /out/packages/format/tools /out/packages/format/vectors/brand \
  && mkdir /out/apps/api && cp -r apps/api/src apps/api/package.json apps/api/tsconfig.json /out/apps/api/ \
  && if [ -d apps/api/node_modules ]; then cp -r apps/api/node_modules /out/apps/api/node_modules; fi \
  && for app in web store portal docs; do mkdir -p "/out/apps/$app" && cp -r "apps/$app/dist" "/out/apps/$app/dist"; done \
  && find /out -name '*.test.ts' -delete \
  && find /out -xtype l -delete

FROM docker.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e
ARG VERSION=0.0.0-dev
ARG UPDATES_URL=""
ARG RELEASE_REPOSITORY=""
ARG PGDG_FINGERPRINT=B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8
RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  && install -d /usr/share/postgresql-common/pgdg \
  && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  && gpg --show-keys --with-colons /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc >/tmp/pgdg.keys \
  && test "$(awk -F: '$1 == "pub" { count++ } END { print count }' /tmp/pgdg.keys)" = 1 \
  && test "$(awk -F: '$1 == "fpr" { print $10; exit }' /tmp/pgdg.keys)" = "${PGDG_FINGERPRINT}" \
  && rm /tmp/pgdg.keys \
  && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" >/etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && apt-get purge -y curl gnupg \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 10001 marquekey \
  && useradd --system --uid 10001 --gid 10001 --home-dir /var/lib/marquekey --shell /usr/sbin/nologin marquekey \
  && install -d -o 10001 -g 10001 -m 0700 /var/lib/marquekey /var/lib/marquekey/backups /var/lib/marquekey/artifacts \
  && printf '#!/bin/sh\nexec bun /app/apps/api/src/index.ts "$@"\n' >/usr/local/bin/marquekey-server \
  && printf '#!/bin/sh\nexec bun /app/apps/api/src/infra/runtime/admin.ts "$@"\n' >/usr/local/bin/marquekey-admin \
  && chmod 0755 /usr/local/bin/marquekey-server /usr/local/bin/marquekey-admin
WORKDIR /app
COPY --from=production /out /app
RUN printf '{"updatesUrl":"%s","releaseRepository":"%s"}\n' "$UPDATES_URL" "$RELEASE_REPOSITORY" >/app/apps/api/release-origin.json
ENV MARQUEKEY_VERSION=${VERSION} NODE_ENV=production
USER 10001:10001
EXPOSE 4100
CMD ["marquekey-server", "all"]
