FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends sqlite3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chown=node:node server.cjs watch-db.cjs ./
COPY --chown=node:node dist/ ./dist/

USER node
ENV PORT=10000 NEXT_CLIP_DB=/home/node/watch-history.sqlite
EXPOSE 10000
CMD ["node", "server.cjs"]
