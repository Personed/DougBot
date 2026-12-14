# The `backup` service of docker-compose.yml: sqlite3 (for SQLite's consistent online backup), rclone
# and age (for the optional encryption), nothing else.
FROM alpine:3.19
RUN apk add --no-cache sqlite rclone age \
 && addgroup -g 1000 bun \
 && adduser -D -u 1000 -G bun bun \
 && mkdir /data \
 && chown bun:bun /data
COPY --chmod=755 backup.sh /usr/local/bin/backup.sh
USER bun
ENTRYPOINT ["/usr/local/bin/backup.sh"]
