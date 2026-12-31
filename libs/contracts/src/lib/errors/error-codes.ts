// DO NOT rename — frontend uses these as stable i18n keys.
export const ERROR_CODES = {
  BAD_REQUEST: 'bad_request',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  CONFLICT: 'conflict',
  UNPROCESSABLE_ENTITY: 'unprocessable_entity',
  RATE_LIMITED: 'rate_limited',
  INTERNAL_SERVER_ERROR: 'internal_server_error',
  SERVICE_UNAVAILABLE: 'service_unavailable',
  REQUEST_TIMEOUT: 'request_timeout',
  NOT_IMPLEMENTED: 'not_implemented',

  VALIDATION_FAILED: 'validation_failed',
  PAYLOAD_TOO_LARGE: 'payload_too_large',
  UNSUPPORTED_MEDIA_TYPE: 'unsupported_media_type',
  BUSINESS_RULE_VIOLATION: 'business_rule_violation',

  IDEMPOTENCY_KEY_INVALID: 'idempotency_key_invalid',
  IDEMPOTENCY_KEY_CONFLICT: 'idempotency_key_conflict',
  IDEMPOTENCY_KEY_MISMATCH: 'idempotency_key_mismatch',
  IDEMPOTENCY_KEY_CONSUMED: 'idempotency_key_consumed',

  // Domain rule violations. A DomainException must carry one of these, never an ad-hoc string —
  // the client keys its i18n off this value.
  USER_NOT_FOUND: 'user_not_found',
  USER_SELF_BAN: 'user_self_ban',
  ORGANIZATION_CONTEXT_REQUIRED: 'organization_context_required',
  EMAIL_NOT_VERIFIED: 'email_not_verified',
  INVALID_AUDIT_LOG_ID: 'invalid_audit_log_id',
  INVALID_CURSOR: 'invalid_cursor',
  UPLOAD_MIME_NOT_ALLOWED: 'upload_mime_not_allowed',
  UPLOAD_SIZE_OUT_OF_RANGE: 'upload_size_out_of_range',
  UPLOAD_MAGIC_BYTES_UNKNOWN: 'upload_magic_bytes_unknown',
  UPLOAD_MAGIC_BYTES_MISMATCH: 'upload_magic_bytes_mismatch',
  UPLOAD_IN_PROGRESS: 'upload_in_progress',
  UPLOAD_SOURCE_CHANGED: 'upload_source_changed',
  ORGANIZATION_STORAGE_FULL: 'organization_storage_full',

  ORGANIZATION_NOT_FOUND: 'organization_not_found',
  ORGANIZATION_ROLE_NOT_FOUND: 'organization_role_not_found',
  ORGANIZATION_ROLE_ALREADY_EXISTS: 'organization_role_already_exists',
  ORGANIZATION_ROLE_LIMIT_REACHED: 'organization_role_limit_reached',
  ORGANIZATION_ROLE_IN_USE: 'organization_role_in_use',
  ORGANIZATION_ROLE_EXCEEDS_GRANT: 'organization_role_exceeds_grant',
  ORGANIZATION_OWNER_REQUIRED: 'organization_owner_required',
  ORGANIZATION_DELETION_SCHEDULED: 'organization_deletion_scheduled',
  ORGANIZATION_DELETION_TOKEN_INVALID: 'organization_deletion_token_invalid',
  TEAM_NOT_FOUND: 'team_not_found',
  TEAM_NAME_TAKEN: 'team_name_taken',
  INVITATION_NOT_FOUND: 'invitation_not_found',
  INVITATION_NOT_PENDING: 'invitation_not_pending',
  INVITATION_SINGLE_TEAM_ONLY: 'invitation_single_team_only',
  INVITATION_NOT_GRANTABLE: 'invitation_not_grantable',

  API_KEY_NOT_FOUND: 'api_key_not_found',
  API_KEY_INVALID_CREDENTIAL: 'api_key_invalid_credential',
  API_KEY_SCOPE_EXCEEDS_GRANT: 'api_key_scope_exceeds_grant',
  API_KEY_SCOPE_NOT_AVAILABLE: 'api_key_scope_not_available',

  NOTIFICATION_NOT_FOUND: 'notification_not_found',

  FEATURE_FLAG_NOT_FOUND: 'feature_flag_not_found',
  FEATURE_FLAG_KEY_TAKEN: 'feature_flag_key_taken',
  FEATURE_FLAG_LIMIT_REACHED: 'feature_flag_limit_reached',

  TERM_NOT_FOUND: 'term_not_found',
  TERM_NOT_PUBLISHED: 'term_not_published',
  TERM_VERSION_TAKEN: 'term_version_taken',

  SESSION_NOT_FOUND: 'session_not_found',

  // Storage adapter failures — raised by S3StorageAdapter, caught by handlers/processors.
  STORAGE_UPLOAD_FAILED: 'storage_upload_failed',
  STORAGE_PRESIGN_FAILED: 'storage_presign_failed',
  STORAGE_HEAD_FAILED: 'storage_head_failed',
  STORAGE_SIGNED_URL_FAILED: 'storage_signed_url_failed',
  STORAGE_DELETE_FAILED: 'storage_delete_failed',
  STORAGE_FINALIZE_FAILED: 'storage_finalize_failed',
  STORAGE_READ_FAILED: 'storage_read_failed',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

// The path segment a `type` URI ends with, and the key the api serves its documentation under.
export function errorTypeSlug(code: string): string {
  return code.replace(/_/g, '-');
}

// RFC 9457 §3.1 type URI. Set ERROR_DOCS_BASE_URL for absolute URIs.
export function errorTypeUrl(code: string): string {
  const base = process.env['ERROR_DOCS_BASE_URL']?.trim() || '/errors';
  return `${base.replace(/\/+$/, '')}/${errorTypeSlug(code)}`;
}
