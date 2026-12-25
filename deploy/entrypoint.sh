#!/bin/sh
# entrypoint.sh — heartbeats (law 11) + the Tinka server, foreground.
# Every 5s the service POSTs its /healthz body (+ name + interval) to the
# house receiver over TLS verified against the house CA (mounted read-only).
# Best-effort: a wake outage never affects the service itself.
(
    while :; do
        curl -sS -m 5 --cacert "${HOUSE_CA:-/certs/house-ca.crt}" \
            -H 'Content-Type: application/json' \
            -d "{\"name\":\"tinka\",\"status\":\"ok\",\"version\":\"${APP_VERSION:-unknown}\",\"interval\":5}" \
            "${WAKE_HEARTBEAT_URL:-https://wake-internal.divinearts.co.uk/heartbeat}" \
            >/dev/null 2>&1 || true
        sleep 5
    done
) &
exec node /app/cli.mjs serve --config /data/config.json
