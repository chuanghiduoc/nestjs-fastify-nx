# upload

Files of an organization: presign, upload to storage, confirm, verify, serve. The states are
`FINALIZING → VERIFYING → READY/REJECTED`, with compare-and-set transitions and a soft delete.

- The server makes each presigned key: `uploads/<userId>/<organizationId>/<uuid>.<ext>`.
- Confirm copies the object only if its ETag did not change (`CopySourceIfMatch`).
- `MALWARE_SCANNER_ENABLED=false` (default) checks the magic bytes in the request and returns `READY`. With
  `true`, the worker verifies the file.
- Reads and deletes check the organization and `file:read` or `file:delete`. For another tenant, they answer 404.
- Scheduled commands remove stale `FINALIZING` and `REJECTED` rows, `VERIFYING` rows without an object, the
  files of a deleted organization, and deleted files after their retention time.
- A file belongs to its organization and stays when the account of its uploader is deleted. `userId` then names no
  user. If the uploader was the only member, the purge of memberless organizations deletes the organization, and the
  orphan purge then removes its files.
