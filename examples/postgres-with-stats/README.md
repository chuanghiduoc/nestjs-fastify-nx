# pg_stat_statements + slow query log overlay

Finds the slow queries of a self-hosted PostgreSQL. A managed one (RDS, Cloud SQL, Supabase, Neon, AlloyDB)
usually has the extension: skip this overlay.

| Setting                                       | Effect                                                    |
| --------------------------------------------- | --------------------------------------------------------- |
| `shared_preload_libraries=pg_stat_statements` | Loads the library. It needs a restart of PostgreSQL       |
| `pg_stat_statements.max=10000`                | Keeps 10 000 query shapes. Lower it to save shared memory |
| `pg_stat_statements.track=all`                | Includes the statements inside functions                  |
| `track_io_timing=on`                          | Adds the read and write times                             |
| `log_min_duration_statement=500`              | Logs each query over 500 ms                               |
| `log_parameter_max_length=0`                  | Keeps the parameter values out of the log                 |

## Enable

For production, use `docker/compose.prod.yml` in place of `docker/compose.dev.yml`. One of them is necessary: the
base file alone is not a valid project. The command restarts only `postgres`.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.dev.yml \
  -f examples/postgres-with-stats/compose.postgres-stats.yml \
  up -d postgres
```

## Verify

```sql
SELECT * FROM pg_extension WHERE extname = 'pg_stat_statements';
SELECT count(*) FROM pg_stat_statements;  -- more than 0 after some traffic
```

The migration registers the extension. If its account cannot do that, the migration shows a notice and continues.
Then ask the administrator of the server to run `CREATE EXTENSION pg_stat_statements`.

For the queries, the slow query log and the reset after a deploy, see
[Inspecting slow queries](../../docs/troubleshooting.md#inspecting-slow-queries).
