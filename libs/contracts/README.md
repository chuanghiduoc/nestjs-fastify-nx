# contracts

DTOs, error contracts and Swagger decorators that all contexts share. An event payload schema does not go here:
it goes in the `contract/` folder of the context that publishes it.

**Tag**: `scope:contracts`. It can depend only on `scope:shared`.

| Export                                               | Purpose                                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| `CursorPaginationDto`                                | List request: `limit`, `startingAfter`                           |
| `ListResponseDto<T>`                                 | List response                                                    |
| `toCursorListResponse`, `toUnpaginatedListResponse`  | Build a list response from a cursor page, or from a bounded list |
| `ApiPaginatedResponse`, `ApiUnpaginatedListResponse` | Document these list responses                                    |
| `ApiCommonErrors`                                    | Documents the errors of a route                                  |
| `IsStorableTime`                                     | Accepts only the years 0001 to 9999, which PostgreSQL can store  |
| `IdempotentReplay`                                   | Sets the policy of a route for a repeated `Idempotency-Key`      |
| `ProblemDetailsDto`, `ValidationProblemDetailsDto`   | RFC 9457 error bodies                                            |
| `fieldProblem`, `invalidCursorProblem`               | Build the options of a `DomainException`                         |
| `ERROR_CODES`, `ERROR_CATALOG_ENTRIES`               | Stable `code` values and their documentation                     |
| `errorTypeUrl(code)`                                 | The `type` URI of a code                                         |
| `I18N_KEYS`, `VALIDATOR_CODES`                       | Translation keys, and the codes of `class-validator` rules       |

For pagination, read [Pagination Strategy](../../docs/architecture.md#pagination-strategy). For errors, read
[Error handling](../../docs/error-handling.md). For pure functions, use [shared](../shared/README.md).
