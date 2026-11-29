FROM docker.io/library/golang:1.27.3@sha256:2920bb124f1a2e12a1d39f0cab756ae0068441ee1da7655dec7f5e374944095b AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOWORK=off
WORKDIR /src
COPY packages/sdk-go/format packages/sdk-go/format
COPY apps/relay apps/relay
WORKDIR /src/apps/relay
RUN go build -trimpath -ldflags="-s -w" -o /out/marquekey-relay . \
  && mkdir -p /out/state

FROM scratch
COPY --from=build /out/marquekey-relay /marquekey-relay
COPY --from=build --chown=65534:65534 /out/state /var/lib/marquekey-relay
USER 65534:65534
VOLUME /var/lib/marquekey-relay
EXPOSE 8443
ENTRYPOINT ["/marquekey-relay"]
CMD ["serve"]
