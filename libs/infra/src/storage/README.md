# storage

The adapters of `StoragePort`: S3 (Garage in development) and the local disk. `STORAGE_DRIVER` selects one:
`s3` (default) or `local`.

**Tag**: `scope:infra`.

| Import                                                  | Purpose                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------- |
| `StorageModule` from `@nestjs-fastify-nx/infra/storage` | Registers the adapter. It is not global: import it where you need it    |
| `STORAGE_PORT` from `@nestjs-fastify-nx/core`           | The port: `@Inject(STORAGE_PORT) private readonly storage: StoragePort` |
| `OBJECT_EXPIRY_PORT` from `@nestjs-fastify-nx/core`     | Deletes expired staging objects. S3 uses a lifecycle rule of the bucket |

Only the `upload` context and `LocalStorageController` inject the port. Another context that attaches a file
stores the id of the file.

For the variables, read [Storage](../../../../docs/environment.md#storage-s3-compatible). Garage refuses a key
that is not `GK` + 24 hex characters, and a secret that is not 64 hex characters. In development,
`garage-init` makes the bucket and the key, and the S3 API listens on `http://localhost:9000`.
