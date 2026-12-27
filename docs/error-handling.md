# Error handling

Which error to throw, which status the client gets, and what the body contains.

## The one rule

**Throw `DomainException`. Never build an error body, and never select an HTTP status in a handler.**

```ts
throw new DomainException(
  fieldProblem({
    kind: 'not_found',
    code: ERROR_CODES.USER_NOT_FOUND,
    violationCode: 'not_found',
    messageKey: I18N_KEYS.errors.users.not_found,
    path: 'userId',
    message: 'User not found',
  }),
);
```

`DomainException` comes from `@nestjs-fastify-nx/core`, the rest from `@nestjs-fastify-nx/contracts`.
`fieldProblem()` sets the `title` of the `kind`. The exception has no HTTP status, because the same
handlers run under REST, GraphQL and the scheduler. Only the transport assigns one.

## Choosing `kind`

| `kind`        | Status | Use when                                                                        |
| ------------- | ------ | ------------------------------------------------------------------------------- |
| `malformed`   | `400`  | The input cannot be parsed, such as a cursor that does not decode               |
| `validation`  | `422`  | The input parsed, but broke a rule that the client can correct. The default     |
| `not_found`   | `404`  | The resource does not exist, or the caller must not learn that it exists        |
| `conflict`    | `409`  | Duplicate key, stale version, or work in progress                               |
| `forbidden`   | `403`  | Authenticated, but not permitted. Without authentication, the guard sends `401` |
| `unavailable` | `503`  | A database, storage or another dependency is unreachable                        |

Four choices that are often wrong:

- **401 or 403**: does a new sign-in help? It does not help a banned account, so that is `403`. With `401`,
  a client goes to the login page, gets a valid session and receives `401` again, without end.
- **400 or 422**: did the server understand the request? A valid key of an object that is too large is `422`.
- **413** describes the request body only. A small confirm request that names a large object is `422`.
- **403 or 404**: a `403` confirms that the id exists. For a notification, session or team of someone else,
  use `not_found`. Use `forbidden` when the caller can already know the resource, for example when a
  permission is missing in their own organization.

## `permanent` — the flag consumers outside HTTP rely on

`permanent` is `true` by default: a refused rule does not become valid later. The outbox relay then parks the
row, and does not use its 10 attempts in about 13 minutes. Set `permanent: false` only for a conflict that a
later attempt can win. `unavailable` always sets it to `false`.

## `code` must exist in `ERROR_CODES`

The client selects its translation and its retry logic by `code`. Add the constant to
`libs/contracts/src/lib/errors/error-codes.ts` and an entry to the error catalog in the same folder.
`error-catalog.spec.ts` fails if one of them is absent. `GET /errors` lists each type, and
`GET /errors/<slug>` explains one.

## What the client receives

`GlobalExceptionFilter` sends RFC 9457 `application/problem+json`:

```json
{
  "type": "/errors/invalid-cursor",
  "title": "The request is malformed or missing required data.",
  "status": 400,
  "detail": "startingAfter is not a valid cursor",
  "instance": "/api/v1/admin/users",
  "code": "invalid_cursor",
  "requestId": "f06e87102cb8fef9f4394375f29296fe",
  "timestamp": "2026-07-31T14:14:23.210Z",
  "errors": [
    {
      "path": "startingAfter",
      "code": "invalid_cursor",
      "message": "startingAfter is not a valid cursor",
      "messageKey": "errors.pagination.invalid_cursor"
    }
  ]
}
```

- `title` and `detail` are translated to the locale of the request when they are i18n keys.
- `errors[]` is a flat list, for validation and for `DomainException`.
- Each log line of the request contains the `requestId`.
- `ERROR_DOCS_BASE_URL` changes the base of `type`.

## Status codes the server actually emits

The last column is the option of `ApiCommonErrors` that documents the status.

| Status | Source, in addition to `DomainException`                                              | Option                                |
| ------ | ------------------------------------------------------------------------------------- | ------------------------------------- |
| `400`  | Invalid JSON, bad headers                                                             | Always                                |
| `401`  | `BetterAuthGuard`; `ApiKeyGuard` for an unknown, revoked or expired key               | `auth` (default `true`)               |
| `403`  | `RolesGuard`, `PermissionGuard`, an account that is not active                        | `forbidden`, implied by `auth`        |
| `404`  | A route that does not exist                                                           | `notFound`                            |
| `409`  | Unique or foreign key violation, idempotent request in progress                       | `conflict`                            |
| `413`  | Multipart or body limit                                                               | `payloadTooLarge`                     |
| `415`  | Content type without a parser                                                         | `unsupportedMediaType`                |
| `422`  | `ProblemDetailsValidationPipe`, an `Idempotency-Key` used again with a different body | `validation` (default `true`)         |
| `429`  | `@fastify/rate-limit` on the auth routes, `ThrottlerGuard`                            | Always                                |
| `500`  | Each error that nothing handles                                                       | Always                                |
| `501`  | `NotImplementedException`                                                             | None                                  |
| `503`  | Load shedding, failed health probe                                                    | `serviceUnavailable` (default `true`) |
| `504`  | `TimeoutInterceptor` after `HTTP_REQUEST_TIMEOUT_MS`                                  | Always                                |

Health probes set `serviceUnavailable: false`, because they document their own `503` with `checks`. An
unknown method on an existing path answers `404`, not `405`: this is the default of Fastify.

## Domain codes by area

`GET /errors` is the full list. These codes carry a decision:

| Code                                                            | Status | Reason                                                                                                           |
| --------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------- |
| `api_key_scope_exceeds_grant`                                   | 422    | A key cannot hold a permission that its issuer does not hold                                                     |
| `api_key_scope_not_available`                                   | 422    | A key can hold only the scopes of `@AllowApiKey()` routes (`API_KEY_SCOPES`). The check of the issuer runs first |
| `organization_role_exceeds_grant`                               | 403    | A caller cannot create, change or give a role with a permission that they do not hold                            |
| `organization_role_limit_reached`, `feature_flag_limit_reached` | 409    | One request reads all of them. The limits are 100 roles and 500 flags for each organization                      |
| `organization_role_in_use`                                      | 409    | Deletion would remove the permissions of members without an audit record                                         |
| `organization_storage_full`                                     | 409    | The files of an organization reached `UPLOAD_MAX_ORGANIZATION_BYTES`                                             |

- The role limit also applies to the Better Auth route `create-role`. The constants are
  `MAX_ROLES_PER_ORGANIZATION` and `MAX_FLAGS_PER_ORGANIZATION` in the entity files.
- The storage total is checked under a lock. A deleted file counts until the purge removes its object, or a
  loop of uploads and deletes could fill the disk. A staged object that nobody confirmed does not count.

## Never leak internals

Each `5xx` is generic in every environment, for REST, Fastify, Better Auth, GraphQL, WebSocket handshakes and
Bull Board. The full cause goes to the log and to Sentry with the `requestId`.

- `errors[]` never contains the refused value.
- The response builders remove unknown fields such as `stack`, `cause`, `internal` and `received`.
- Known database errors are mapped by SQLSTATE. Each other database error is a generic `500`.

## Do not

- **Extend `HttpException`** in `libs/core`, an entity or a handler. That code also runs without HTTP.
- **Build a response body**, or set `X-Request-Id`.
- **Catch an error to throw a generic one.** The outbox, GraphQL and the client need the specific type.
- **Validate by hand in a handler.** Use `class-validator` on the presentation DTO, and
  `@Param('id', new ParseUUIDPipe({ version: '7' }))` for an id.
- **Check for a NUL character in a DTO.** PostgreSQL cannot store it, so the global pipe and the
  `/api/auth/*` route already refuse it with `422`.
- **Let a malformed id reach Better Auth.** It does not check the format, and the client gets `500`.
  `organization-request-ids.ts` declares the id fields of `/api/auth/organization/*` and answers `422`. If a
  new version adds an id field, `organization-id-validation.e2e-spec.ts` fails until you declare it.
  `member-list-query.ts` checks the filter, the sort and the page of `list-members`.

## Other transports

- **GraphQL**: `graphql-error-formatter.ts` masks internal failures and passes a `DomainException`. Match
  `extensions.code`, never a status.
- **Worker and scheduler**: the outbox relay or the BullMQ processor catches the exception, logs `code` and
  obeys `permanent`.
- **Fastify**: an `onSend` hook (`applyFastifyProblemDetailsHook`) gives the same body to an error before the
  Nest pipeline.
