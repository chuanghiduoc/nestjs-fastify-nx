# PgBouncer HA overlay (2× pgbouncer + HAProxy)

Two identical poolers behind HAProxy, for an uptime SLO of 99.9% or more. Below that, the
[single overlay](../pgbouncer/README.md) is sufficient. This overlay does not make PostgreSQL highly available.

```text
api, scheduler → haproxy:6432 (TCP, leastconn) → pgbouncer-1 / pgbouncer-2 → postgres
```

HAProxy checks each pooler every 2 s. It stops the traffic to a failed one in 4–6 s (`fall 3`) and uses it again
after 4 s of good checks (`rise 2`). The apps need no restart.

## Enable

Run the commands from the repository root: the overlay mounts `haproxy.cfg` through `${PWD}`. Keep the order of
the files. For production, use `docker/compose.prod.yml` in place of `docker/compose.dev.yml`.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.dev.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  -f examples/pgbouncer-ha/compose.pgbouncer-ha.yml \
  up -d
```

To validate the files first, replace `up -d` with `config --quiet`. It must exit 0.

Then `docker compose ps pgbouncer-1 pgbouncer-2 haproxy` must show three healthy services. The healthcheck of
HAProxy validates only its config, not the backends.

The first `pgbouncer` service has `deploy.replicas: 0`. If its container still starts, it receives no traffic.

## Verify failover

```bash
# 1. Stop one pooler. Open connections drop, and the apps connect again on the next query.
docker compose kill pgbouncer-1

# 2. Check that the connections come from pgbouncer-2 only (compare client_addr).
docker compose exec postgres psql -U postgres -c \
  "SELECT usename, client_addr, count(*) FROM pg_stat_activity GROUP BY 1, 2;"

# 3. Start it again. HAProxy uses it after about 4 s.
docker compose start pgbouncer-1
```

## Production hardening

- **Credentials:** the poolers hold only the api and scheduler roles. See
  [Database roles](../pgbouncer/README.md#database-roles).
- **HAProxy is now the single point of failure.** Run one HAProxy on each app node, put a cloud TCP load balancer
  in front of two of them, or float a virtual IP with Keepalived.
- **TLS:** the overlay does not encrypt the traffic. On an untrusted network, configure `client_tls_*` and
  `server_tls_*` in pgbouncer. HAProxy passes the bytes through.

For faults, see [Troubleshooting](../../docs/troubleshooting.md#ha-pgbouncer-2--haproxy).
