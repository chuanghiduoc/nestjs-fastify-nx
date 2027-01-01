import { ERROR_CODES, errorTypeSlug, type ErrorCode } from './error-codes';

// RFC 9457 §3.1.1: a problem type URI SHOULD resolve to human-readable documentation. This catalog
// is that documentation — the api serves it at the same `/errors/<slug>` the `type` member points
// at, so a client hitting an unfamiliar error can follow the URI instead of guessing.
export interface ErrorTypeDoc {
  readonly code: ErrorCode;
  // The status this code is emitted with. A few codes are reachable from more than one status;
  // `status` records the canonical one and `meaning` calls out the exception.
  readonly status: number;
  readonly title: string;
  readonly meaning: string;
  readonly resolution: string;
}

const DOCS: readonly ErrorTypeDoc[] = [
  {
    code: ERROR_CODES.BAD_REQUEST,
    status: 400,
    title: 'Bad request',
    meaning:
      'The request could not be understood — a header, query string or body failed to parse.',
    resolution: 'Fix the request syntax. Retrying the same bytes will fail identically.',
  },
  {
    code: ERROR_CODES.UNAUTHORIZED,
    status: 401,
    title: 'Unauthorized',
    meaning:
      'No valid session. The `better-auth.session_token` cookie is absent, expired or was revoked.',
    resolution: 'Sign in again via POST /api/auth/sign-in/email, then replay the request.',
  },
  {
    code: ERROR_CODES.FORBIDDEN,
    status: 403,
    title: 'Forbidden',
    meaning: 'The session is valid but lacks the role or ownership the route requires.',
    resolution: 'Do not retry with the same account. Request access, or act as the owning user.',
  },
  {
    code: ERROR_CODES.NOT_FOUND,
    status: 404,
    title: 'Not found',
    meaning:
      'The resource does not exist, or the caller is not allowed to learn that it does. Both cases answer identically on purpose — a distinguishable 403 would leak existence.',
    resolution: 'Check the identifier. Do not infer from a 404 that the resource never existed.',
  },
  {
    code: ERROR_CODES.METHOD_NOT_ALLOWED,
    status: 405,
    title: 'Method not allowed',
    meaning: 'The path exists but not for this HTTP method.',
    resolution: 'Use a method listed for the route in the OpenAPI spec.',
  },
  {
    code: ERROR_CODES.CONFLICT,
    status: 409,
    title: 'Conflict',
    meaning:
      'The request collided with current state — a duplicate unique value, a stale version, or work already in flight.',
    resolution: 'Re-read the resource and decide from its current state before retrying.',
  },
  {
    code: ERROR_CODES.UNPROCESSABLE_ENTITY,
    status: 422,
    title: 'Unprocessable entity',
    meaning: 'The request parsed correctly but broke a rule the server enforces.',
    resolution: 'Correct the offending field. The same payload will keep failing.',
  },
  {
    code: ERROR_CODES.RATE_LIMITED,
    status: 429,
    title: 'Too many requests',
    meaning: 'A rate-limit bucket for this caller is exhausted.',
    resolution: 'Wait the number of seconds in the `Retry-After` response header, then retry.',
  },
  {
    code: ERROR_CODES.INTERNAL_SERVER_ERROR,
    status: 500,
    title: 'Internal server error',
    meaning:
      'An unhandled failure. The response body is deliberately generic in every environment; the cause is recorded server-side against `requestId`.',
    resolution: 'Retry once. If it persists, report the `requestId` from the response body.',
  },
  {
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    status: 503,
    title: 'Service unavailable',
    meaning: 'A dependency the request needs (database, cache, queue) is not currently reachable.',
    resolution: 'Retry with backoff. This condition is expected to be transient.',
  },
  {
    code: ERROR_CODES.REQUEST_TIMEOUT,
    status: 504,
    title: 'Request timeout',
    meaning:
      'The handler exceeded HTTP_REQUEST_TIMEOUT_MS. Only the client wait was aborted — server-side work may still complete.',
    resolution:
      'Retry idempotent requests freely. For mutations, send an `Idempotency-Key` so a retry cannot duplicate the effect.',
  },
  {
    code: ERROR_CODES.NOT_IMPLEMENTED,
    status: 501,
    title: 'Not implemented',
    meaning: 'The route exists but its handler is a scaffold that was never filled in.',
    resolution: 'Not a client error — the endpoint is unfinished. Do not retry.',
  },
  {
    code: ERROR_CODES.VALIDATION_FAILED,
    status: 422,
    title: 'Validation failed',
    meaning:
      'One or more fields failed validation. The `errors[]` extension lists each one with a `path` and a stable `code`; rejected values are never echoed back.',
    resolution:
      'Fix every entry in `errors[]`. Key client-side messages off `code`, not `message`.',
  },
  {
    code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    status: 413,
    title: 'Payload too large',
    meaning:
      'The body exceeded HTTP_BODY_LIMIT_BYTES, or an upload exceeded UPLOAD_MAX_FILE_BYTES.',
    resolution: 'Send a smaller body. Large files go through the presign flow, not a direct POST.',
  },
  {
    code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    status: 415,
    title: 'Unsupported media type',
    meaning: 'The `Content-Type` is not one this route accepts.',
    resolution: 'Send `application/json` unless the route documents otherwise.',
  },
  {
    code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
    status: 422,
    title: 'Business rule violation',
    meaning: 'A domain rule rejected the request. `errors[]` names the rule that fired.',
    resolution: 'Change the request so it satisfies the rule. Retrying unchanged cannot succeed.',
  },
  {
    code: ERROR_CODES.IDEMPOTENCY_KEY_INVALID,
    status: 400,
    title: 'Invalid idempotency key',
    meaning: 'The `Idempotency-Key` header is empty, too long, or contains disallowed characters.',
    resolution: 'Send an opaque key such as a UUID.',
  },
  {
    code: ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT,
    status: 409,
    title: 'Idempotency key in flight',
    meaning: 'A request with this key is still being processed.',
    resolution: 'Wait and retry with the same key — the stored response is replayed once it lands.',
  },
  {
    code: ERROR_CODES.IDEMPOTENCY_KEY_MISMATCH,
    status: 422,
    title: 'Idempotency key reused with a different body',
    meaning: 'This key was already used for a different payload. Replaying it would be ambiguous.',
    resolution: 'Use a fresh key for a different request body.',
  },
  {
    code: ERROR_CODES.IDEMPOTENCY_KEY_CONSUMED,
    status: 409,
    title: 'Idempotency key already consumed',
    meaning:
      'The request with this key succeeded, but its response holds a secret that the API does not store.',
    resolution:
      'Read the existing resource. If the secret is lost, revoke the resource and create a new one with a fresh key.',
  },
  {
    code: ERROR_CODES.USER_NOT_FOUND,
    status: 404,
    title: 'User not found',
    meaning: 'No user matches the supplied identifier.',
    resolution: 'Verify the id. Ids in this API are UUID v7.',
  },
  {
    code: ERROR_CODES.USER_SELF_BAN,
    status: 403,
    title: 'You cannot ban yourself',
    meaning: 'The id in the request is the id of the caller. This keeps one active admin.',
    resolution: 'Ask another platform admin to ban the account.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_CONTEXT_REQUIRED,
    status: 403,
    title: 'Organization context required',
    meaning: 'The session has no active organization, so the request cannot be scoped to a tenant.',
    resolution:
      'Select an organization for the session (POST /api/auth/organization/set-active) and retry.',
  },
  {
    code: ERROR_CODES.EMAIL_NOT_VERIFIED,
    status: 403,
    title: 'Email address not verified',
    meaning:
      'The email address of the account is not verified. Such an account cannot send an invitation, issue an API key or change its address.',
    resolution:
      'Open the link in the verification email. To get a new email, use POST /api/auth/send-verification-email.',
  },
  {
    code: ERROR_CODES.INVALID_AUDIT_LOG_ID,
    status: 400,
    title: 'Invalid audit log id',
    meaning: 'The audit log id is not a value the database can accept as a UUID.',
    resolution: 'Pass an id taken verbatim from a previous list response.',
  },
  {
    code: ERROR_CODES.INVALID_CURSOR,
    status: 400,
    title: 'Invalid cursor',
    meaning:
      'The `startingAfter` cursor did not decode. Cursors are opaque `base64url(timestamp:id)` values and are not constructible by hand.',
    resolution: 'Restart pagination without a cursor, then follow the value the API returns.',
  },
  {
    code: ERROR_CODES.UPLOAD_MIME_NOT_ALLOWED,
    status: 422,
    title: 'Upload media type not allowed',
    meaning: 'The declared content type is outside the upload allow-list.',
    resolution: 'Upload a permitted type. The allow-list is enforced by magic bytes, not by name.',
  },
  {
    code: ERROR_CODES.UPLOAD_SIZE_OUT_OF_RANGE,
    status: 422,
    title: 'Upload size out of range',
    meaning: 'The declared or actual object size is zero, or above UPLOAD_MAX_FILE_BYTES.',
    resolution: 'Send a non-empty object within the documented limit.',
  },
  {
    code: ERROR_CODES.UPLOAD_MAGIC_BYTES_UNKNOWN,
    status: 422,
    title: 'Upload file signature unrecognised',
    meaning: 'The leading bytes match no known signature, so the real type cannot be established.',
    resolution: 'Upload an intact file of a supported type.',
  },
  {
    code: ERROR_CODES.UPLOAD_MAGIC_BYTES_MISMATCH,
    status: 422,
    title: 'Upload file signature mismatch',
    meaning: 'The bytes belong to a different type than the one declared at presign time.',
    resolution: 'Declare the true content type, or upload the file the declaration described.',
  },
  {
    code: ERROR_CODES.UPLOAD_IN_PROGRESS,
    status: 409,
    title: 'Upload already in progress',
    meaning: 'This object is already being verified by the worker.',
    resolution: 'Wait for verification to settle before confirming again.',
  },
  {
    code: ERROR_CODES.UPLOAD_SOURCE_CHANGED,
    status: 409,
    title: 'Uploaded object changed during confirmation',
    meaning:
      'The staged object was replaced after its confirmation began, so it no longer matches the reserved version.',
    resolution: 'Do not retry this key. Request a new presigned upload and send the file again.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_STORAGE_FULL,
    status: 409,
    title: 'Organization storage full',
    meaning:
      'The files of the organization would exceed UPLOAD_MAX_ORGANIZATION_BYTES. A deleted file counts until the scheduled purge removes its object.',
    resolution:
      'Delete files that you no longer use and wait for the purge, or ask for more storage.',
  },
  {
    code: ERROR_CODES.STORAGE_UPLOAD_FAILED,
    status: 503,
    title: 'Storage upload failed',
    meaning: 'The object store rejected the upload. This is a transient infrastructure error.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_PRESIGN_FAILED,
    status: 503,
    title: 'Storage presign failed',
    meaning: 'The object store could not generate a presigned upload policy.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_HEAD_FAILED,
    status: 503,
    title: 'Storage head failed',
    meaning: 'The object store could not return object metadata.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_SIGNED_URL_FAILED,
    status: 503,
    title: 'Storage signed URL failed',
    meaning: 'The object store could not generate a signed download URL.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_DELETE_FAILED,
    status: 503,
    title: 'Storage delete failed',
    meaning: 'The object store could not delete the object.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_FINALIZE_FAILED,
    status: 503,
    title: 'Storage finalize failed',
    meaning: 'The object store could not move the object from staging to its final location.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.STORAGE_READ_FAILED,
    status: 503,
    title: 'Storage read failed',
    meaning: 'The object store could not read the requested byte range.',
    resolution: 'Retry with backoff. The condition is expected to be temporary.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_NOT_FOUND,
    status: 404,
    title: 'Organization not found',
    meaning: 'The active organization on the session no longer exists.',
    resolution: 'Switch to another organization, then replay the request.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_ROLE_NOT_FOUND,
    status: 404,
    title: 'Role not found',
    meaning: 'No tenant-defined role with that name exists in the active organization.',
    resolution: 'List roles first; system roles are not editable through this endpoint.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_ROLE_ALREADY_EXISTS,
    status: 409,
    title: 'Role already exists',
    meaning: 'A role with this name is already defined in the organization.',
    resolution: 'Pick a different name, or update the existing role instead.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_ROLE_LIMIT_REACHED,
    status: 409,
    title: 'Role limit reached',
    meaning: 'The organization already has the maximum number of custom roles.',
    resolution: 'Delete a custom role that no member holds. Then send the request again.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE,
    status: 409,
    title: 'Role still in use',
    meaning:
      'At least one member holds the role, or a pending invitation names it. A change would remove permissions without a warning.',
    resolution:
      'Give another role to each member that holds the role. Cancel each pending invitation that names it. Then send the request again.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
    status: 403,
    title: 'Role exceeds grant',
    meaning:
      'A role includes a permission that the caller does not hold. The caller cannot create, change, delete or give such a role, and cannot remove another member who has it or change the role of that member.',
    resolution: 'Use only permissions that you hold, or ask an owner to make the change.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
    status: 409,
    title: 'Organization needs an owner',
    meaning:
      'The account is the only owner of an organization that still has other members, so deleting it would leave them with nobody able to administer the organization.',
    resolution:
      'Give another member the owner role, or remove the other members, then delete the account.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_DELETION_SCHEDULED,
    status: 409,
    title: 'Organization deletion already scheduled',
    meaning: 'A member already confirmed the deletion of the organization, and it has a date.',
    resolution:
      'Read the date with `GET /api/v1/organizations/current/deletion`. To change it, cancel the deletion and ask again.',
  },
  {
    code: ERROR_CODES.ORGANIZATION_DELETION_TOKEN_INVALID,
    status: 422,
    title: 'Organization deletion link not valid',
    meaning:
      'The token is wrong, expired, already used or replaced by a later one, or it belongs to another member or organization. The answer does not say which.',
    resolution:
      'Use the link of the last email with the account and the active organization that asked for it, or ask again.',
  },
  {
    code: ERROR_CODES.TEAM_NOT_FOUND,
    status: 404,
    title: 'Team not found',
    meaning: 'No team with that id exists in the active organization.',
    resolution: 'Check the identifier against the team list.',
  },
  {
    code: ERROR_CODES.TEAM_NAME_TAKEN,
    status: 409,
    title: 'Team name taken',
    meaning: 'A team with this name already exists in the organization.',
    resolution: 'Pick a different name.',
  },
  {
    code: ERROR_CODES.INVITATION_NOT_FOUND,
    status: 404,
    title: 'Invitation not found',
    meaning: 'No invitation with that id exists in the active organization.',
    resolution: 'Check the identifier against the invitation list.',
  },
  {
    code: ERROR_CODES.INVITATION_NOT_PENDING,
    status: 409,
    title: 'Invitation not pending',
    meaning:
      'The invitation was already accepted, rejected or canceled, so it cannot be canceled again.',
    resolution: 'Send a new invitation instead of canceling a settled one.',
  },
  {
    code: ERROR_CODES.INVITATION_SINGLE_TEAM_ONLY,
    status: 422,
    title: 'Invitation accepts one team',
    meaning: 'An invitation can add the new member to one team only.',
    resolution:
      'Send one team. Add the member to the other teams after the invitation is accepted.',
  },
  {
    code: ERROR_CODES.INVITATION_NOT_GRANTABLE,
    status: 403,
    title: 'Invitation no longer valid',
    meaning:
      'The person who sent the invitation left the organization, is not active, or no longer holds the permissions of the role in the invitation.',
    resolution: 'Ask a member who can give the role to send a new invitation.',
  },
  {
    code: ERROR_CODES.API_KEY_NOT_FOUND,
    status: 404,
    title: 'API key not found',
    meaning: 'No API key with that id exists in the active organization.',
    resolution: 'Check the identifier against the API key list.',
  },
  {
    code: ERROR_CODES.API_KEY_INVALID_CREDENTIAL,
    status: 401,
    title: 'Invalid API key',
    meaning:
      'The presented API key does not match a live key — it is unknown, revoked, or expired.',
    resolution: 'Issue a new key. The raw value is only shown once, at creation.',
  },
  {
    code: ERROR_CODES.API_KEY_SCOPE_EXCEEDS_GRANT,
    status: 422,
    title: 'API key scope exceeds grant',
    meaning:
      'The requested scopes include a permission the caller does not hold, which would let a key escalate its creator.',
    resolution: 'Request only scopes within your own permissions.',
  },
  {
    code: ERROR_CODES.API_KEY_SCOPE_NOT_AVAILABLE,
    status: 422,
    title: 'API key scope not available',
    meaning: 'The requested scopes include a permission that no API key route uses.',
    resolution: 'Request only the scopes that the API document lists for a new key.',
  },
  {
    code: ERROR_CODES.NOTIFICATION_NOT_FOUND,
    status: 404,
    title: 'Notification not found',
    meaning: 'No notification with that id is addressed to the caller.',
    resolution: 'Check the identifier against the notification list.',
  },
  {
    code: ERROR_CODES.FEATURE_FLAG_NOT_FOUND,
    status: 404,
    title: 'Feature flag not found',
    meaning: 'No feature flag with that id exists in the active organization.',
    resolution: 'Check the identifier against the feature flag list.',
  },
  {
    code: ERROR_CODES.FEATURE_FLAG_LIMIT_REACHED,
    status: 409,
    title: 'Feature flag limit reached',
    meaning: 'The organization already has the maximum number of feature flags.',
    resolution: 'Delete a feature flag that you no longer use. Then send the request again.',
  },
  {
    code: ERROR_CODES.FEATURE_FLAG_KEY_TAKEN,
    status: 409,
    title: 'Feature flag key taken',
    meaning: 'A feature flag with this key already exists in the organization.',
    resolution: 'Pick a different key, or update the existing flag.',
  },
  {
    code: ERROR_CODES.TERM_NOT_FOUND,
    status: 404,
    title: 'Term not found',
    meaning: 'No term document with that id or type exists.',
    resolution: 'Check the identifier, or list the published terms first.',
  },
  {
    code: ERROR_CODES.TERM_NOT_PUBLISHED,
    status: 409,
    title: 'Term not published',
    meaning: 'The term version exists but has no publication date, so it cannot be accepted yet.',
    resolution: 'Accept the currently published version instead.',
  },
  {
    code: ERROR_CODES.TERM_VERSION_TAKEN,
    status: 409,
    title: 'Term version taken',
    meaning: 'This version string already exists for this term type.',
    resolution: 'Publish a new version string.',
  },
  {
    code: ERROR_CODES.SESSION_NOT_FOUND,
    status: 404,
    title: 'Session not found',
    meaning: 'No session with that id belongs to the caller.',
    resolution: 'Refresh the session list; it may already have been revoked or expired.',
  },
];

// A Map, not a plain object: the slug comes straight off the URL, and an object lookup would answer
// `__proto__`/`constructor` with something truthy from the prototype chain and render a junk page.
export const ERROR_CATALOG: ReadonlyMap<string, ErrorTypeDoc> = new Map(
  DOCS.map((doc) => [errorTypeSlug(doc.code), doc]),
);

export const ERROR_CATALOG_ENTRIES: readonly ErrorTypeDoc[] = DOCS;

export function findErrorTypeDoc(slug: string): ErrorTypeDoc | undefined {
  return ERROR_CATALOG.get(slug);
}
