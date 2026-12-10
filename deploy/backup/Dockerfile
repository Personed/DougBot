# The `backup` service of docker-compose.yml: sqlite3 (for SQLite's consistent online backup), rclone
# and age (for the optional encryption), nothing else.
FROM alpine:3.19
RUN apk add --no-cache sqlite rclone age \
 && adduser -D -u 1000 bun
COPY --chmod=755 backup.sh /usr/local/bin/backup.sh
USER bun
ENTRYPOINT ["/usr/local/bin/backup.sh"]
