# DougBot's WhatsApp gateway: one static Go binary over whatsmeow, with its session store in SQLite under /app/data.
# Build from the repository root: docker build -f gateway/whatsmeow/Dockerfile .
FROM golang:1.26.10-alpine AS build
WORKDIR /src
COPY gateway/whatsmeow/go.mod gateway/whatsmeow/go.sum ./
RUN go mod download
COPY gateway/whatsmeow/*.go ./
RUN go test ./...
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/whatsmeow-gateway .

FROM alpine:3.19
RUN apk add --no-cache ca-certificates tzdata \
  && adduser -D -u 1000 whatsapp \
  && install -d -o whatsapp -g whatsapp /app/data
COPY --from=build /out/whatsmeow-gateway /usr/local/bin/whatsmeow-gateway
ENV DATA_DIR=/app/data \
    WHATSAPP_DB=/app/data/whatsapp.db \
    LISTEN_ADDR=:8080 \
    GOGC=20 \
    GOMEMLIMIT=180MiB
USER whatsapp
EXPOSE 8080
VOLUME ["/app/data"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/health"]
ENTRYPOINT ["/usr/local/bin/whatsmeow-gateway"]
