ARG NODE_IMAGE=node:24.16.0-bookworm-slim
FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git util-linux tini procps \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/coder
COPY payload/ ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && find runtime -type f \( -path '*/bin/*' -o -name codex -o -name rg \) -exec chmod 755 {} + \
    && mkdir -p /home/node/.coder /home/node/application /home/node/projects \
    && chown -R node:node /home/node \
    && chmod 755 /opt/coder/docker/coder \
    && ln -s /opt/coder/docker/coder /usr/local/bin/coder
ENV CODER_DOCKER=1 CODER_CONFIG_DIR=/home/node/.coder NODE_ENV=production
USER node
VOLUME ["/home/node/.coder", "/home/node/application", "/home/node/projects"]
EXPOSE 9006
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --retries=4 \
  CMD node -e "require('node:http').get('http://127.0.0.1:9006/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/coder/scripts/docker-runtime.mjs"]
