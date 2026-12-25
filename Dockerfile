# tinka Dockerfile — divinearts hosting fork.
# The app is plain Node 22+ ESM with zero npm dependencies (upstream
# package.json), so the image is the source + the runtime config, nothing
# else. No HEALTHCHECK: the estate runs push-based heartbeats (ARCHITECTURE.md
# law 11) via entrypoint.sh, and Docker exec-probes were removed estate-wide
# 2026-11-25.
FROM node:22-slim

# <branch>-<sha8>, passed by the Woodpecker pipeline; /healthz + heartbeats
# carry it (template/healthz.md contract).
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app/

# The instance config: fixed in-container port 8080 (the published host port
# comes from deploy/ports.env via the deployer), boards on the mounted volume.
RUN mkdir -p /data/boards \
    && printf '%s\n' '{"schemaVersion":1,"port":8080,"portMode":"fixed","projectLabel":"Orchestra","boardsRoot":"/data/boards","title":"Tinka"}' > /data/config.json

COPY deploy/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# Foreground server (cli.mjs serve); the heartbeat shim loops beside it.
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
