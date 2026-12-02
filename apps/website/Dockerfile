FROM docker.io/oven/bun:1.4.4-debian@sha256:93d5032fe06d163427822dc1598f420363759bb18155c9cc90eb1be05a64a19e AS build
ARG PUBLIC_HUBSPOT_PORTAL_ID=""
ARG PUBLIC_HUBSPOT_FORM_ID=""
ARG PUBLIC_CLOUD_OPEN=""
ARG PUBLIC_LAUNCH_DATE=""
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile --filter @marquekey/website \
  && PUBLIC_HUBSPOT_PORTAL_ID=$PUBLIC_HUBSPOT_PORTAL_ID PUBLIC_HUBSPOT_FORM_ID=$PUBLIC_HUBSPOT_FORM_ID PUBLIC_CLOUD_OPEN=$PUBLIC_CLOUD_OPEN PUBLIC_LAUNCH_DATE=$PUBLIC_LAUNCH_DATE bun run --filter @marquekey/website build \
  && bun apps/website/tools/sws.ts apps/website/dist apps/website/dist-config/sws.toml

FROM ghcr.io/static-web-server/static-web-server:2.44.0@sha256:2c1a7c3e0feaea5859307403b74e1c575f3ec1499094fc077344173d11abaae2
ENV SERVER_CONFIG_FILE=/etc/sws.toml
COPY --from=build /src/apps/website/dist-config/sws.toml /etc/sws.toml
COPY --from=build /src/apps/website/dist/ /public/
USER 65532:65532
EXPOSE 8080
