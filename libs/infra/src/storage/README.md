# storage

The object storage adapters: S3 (SDK v3 with presigned URLs, served by Garage in
dev) and the local disk. `STORAGE_DRIVER` selects the adapter.

**Tag**: `scope:infra`.

## Public API

| Import                                                       | Purpose                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `StorageModule` from `@nestjs-fastify-nx/infra/storage`      | Registers the adapter of the driver. Not `@Global`: import it where you need it |
| `STORAGE_PORT`, `StoragePort` from `@nestjs-fastify-nx/core` | The port. Inject it with `@Inject(STORAGE_PORT) private readonly storage`       |
| `OBJECT_EXPIRY_PORT` from `@nestjs-fastify-nx/core`          | Deletes expired staging objects. S3 does it with a lifecycle rule of the bucket |

The types of the port are in `libs/core/src/lib/storage/storage.port.ts`.

## Why a port?

Application code does not know the S3 SDK. It depends on `StoragePort`, so a new
provider is a new adapter in this folder.

The operations of the `upload` context inject the port. The API, the worker and
the scheduler dispatch commands of that context. `LocalStorageController` also
injects the port, because it serves the HTTP routes of the local driver. A context that attaches a file
to an entity stores the id of the file.

## Configuration

All settings come from environment variables:

| Variable             | Default                 | Notes                                      |
| -------------------- | ----------------------- | ------------------------------------------ |
| `STORAGE_ENDPOINT`   | `http://localhost:9000` | S3-compatible endpoint                     |
| `STORAGE_ACCESS_KEY` | `minioadmin`            | Set explicitly; Garage needs `GK` + 24 hex |
| `STORAGE_SECRET_KEY` | `minioadmin`            | Set explicitly; Garage needs 64 hex        |
| `STORAGE_BUCKET`     | `uploads`               | Default bucket name                        |
| `STORAGE_REGION`     | `us-east-1`             | S3 region                                  |

In dev, Garage runs as a Docker service exposing the S3 API at
[http://localhost:9000](http://localhost:9000); `garage-init` provisions the bucket and key.
