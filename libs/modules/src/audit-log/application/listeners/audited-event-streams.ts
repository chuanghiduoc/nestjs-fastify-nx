// EventEmitter2 wildcard for subscribers that consume a whole context's stream.
export const AUDITED_EVENT_STREAMS = {
  USERS: 'users.*',
  ORGANIZATIONS: 'organizations.*',
  FEATURE_FLAGS: 'feature_flags.*',
  API_KEYS: 'api_keys.*',
  TERMS: 'terms.*',
  FILES: 'files.*',
} as const;
