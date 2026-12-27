# contracts

Shared types and DTOs that cross bounded-context boundaries: pagination envelopes, error
problems and public response shapes. The payload schema of an event does not go here. It goes in the
`contract/` folder of the context that publishes it.

**Tag**: `scope:contracts` — may only depend on `scope:shared`.

## Public API

```ts
import {
  ListResponseDto,
  CursorPaginationDto,
  toCursorListResponse,
  toUnpaginatedListResponse,
  invalidCursorProblem,
  fieldProblem,
  ProblemDetailsDto,
  ValidationProblemDetailsDto,
  ValidationErrorItemDto,
  ERROR_CODES,
  ERROR_CATALOG_ENTRIES,
  errorTypeUrl,
  type ErrorCode,
  I18N_KEYS,
  VALIDATOR_CODES,
  ApiCommonErrors,
  type CommonErrorsOptions,
  ApiPaginatedResponse,
  ApiUnpaginatedListResponse,
} from '@nestjs-fastify-nx/contracts';
```

Cursor pagination is the default for resource lists. No endpoint uses offset pagination, so this
lib has no offset request DTO.

| Export                                                | Purpose                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `CursorPaginationDto`                                 | Cursor request DTO (`limit`, `startingAfter`) — the default for lists                     |
| `ListResponseDto<T>`                                  | Stripe-style flat envelope (`object: 'list'`, `url`, `data`, `hasMore`, `lastCursor?`, …) |
| `toCursorListResponse`                                | Build that envelope from a cursor page                                                    |
| `toUnpaginatedListResponse`                           | Flat envelope for bounded, non-paginated lists (`hasMore: false`, no offset members)      |
| `IsStorableTime`                                      | Accepts a request time only in the years 0001 to 9999, which PostgreSQL can store         |
| `ProblemDetailsDto` / `ValidationProblemDetailsDto`   | RFC 9457 error bodies — the shape the global filter emits                                 |
| `ValidationErrorItemDto`                              | One entry of the flat `errors[]` array                                                    |
| `invalidCursorProblem` / `fieldProblem`               | Builders for `malformed` cursors and field-level domain violations                        |
| `ERROR_CODES` / `ErrorCode` / `ERROR_CATALOG_ENTRIES` | Stable snake_case `code` values + the served documentation catalog                        |
| `errorTypeUrl(code)`                                  | RFC 9457 `type` URI for a code (`/errors/<kebab-code>`)                                   |
| `I18N_KEYS` / `VALIDATOR_CODES`                       | Translation keys and class-validator code mapping                                         |
| `ApiCommonErrors` / `CommonErrorsOptions`             | Documents the error responses a route can emit                                            |
| `ApiPaginatedResponse` / `ApiUnpaginatedListResponse` | Documents a typed 200 for cursor or bounded lists                                         |

Use this lib when you need a serializable contract. Use
[`@nestjs-fastify-nx/shared`](../shared/README.md) when you need a pure function.
