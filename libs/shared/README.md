# shared

Pure functions, constants and types for every layer, scripts included. No NestJS and no Prisma.

**Tag**: `scope:shared`. It depends on nothing internal.

| Export                                                     | Purpose                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------- |
| `generateId()`                                             | UUIDv7. Use it for each id                                          |
| `generateCorrelationId()`                                  | Correlation id of a request chain                                   |
| `encodeCursor`, `decodeCursor`, `takePage`, `lastCursorOf` | Cursor pagination                                                   |
| `DecodedCursor`                                            | A valid cursor. Repository ports accept this type, not a raw string |
| `PERMISSIONS`, `RESOURCE_TYPES`, `SYSTEM_ROLES`            | The permission catalog                                              |
| `DOMAIN_EVENTS`                                            | Names of the domain events                                          |
| `QUEUE_NAMES`, `BULL_JOB_NAMES`, `RETRIED_JOB_OPTIONS`     | Queue names, job names and retry options                            |
| `SENSITIVE_REDACT_PATHS`, `SENSITIVE_REDACT_CENSOR`        | Log redaction for pino                                              |
| `intEnv`, `positiveIntEnv`, `boolEnv`, `stringEnv`         | Read `process.env` outside the config validation of Nest            |
| `injectDatabasePassword(url, file)`                        | Adds the password of a secret file to a database URL                |

`src/index.ts` is the full list.
