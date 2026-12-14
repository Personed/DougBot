FROM oven/bun:1-slim
WORKDIR /app
COPY proxy.ts server.ts ./
USER bun
EXPOSE 8090 8091
CMD ["bun", "server.ts"]
