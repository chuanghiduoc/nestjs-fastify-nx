export type { DomainEvent } from './lib/domain/domain-event.interface';
export { ValueObject } from './lib/domain/value-object';
export type { EventPublisherPort } from './lib/domain/event-publisher.port';
export { EVENT_PUBLISHER_PORT } from './lib/domain/event-publisher.port';
export { TRANSACTION_PORT, type TransactionPort } from './lib/domain/transaction.port';
export {
  DomainException,
  isDomainException,
  type DomainErrorKind,
  type DomainViolation,
  type DomainExceptionOptions,
} from './lib/errors/domain.exception';
export type { RequestContextStore } from './lib/context/request-context.store';
export { REQUEST_CONTEXT_KEYS } from './lib/context/request-context.store';
export type {
  CqrsMetricsRecorder,
  CqrsExecutionStatus,
} from './lib/cqrs/cqrs-metrics-recorder.port';
export { CQRS_METRICS_RECORDER } from './lib/cqrs/cqrs-metrics-recorder.port';
export { CqrsInstrumentationInitializer } from './lib/cqrs/cqrs-instrumentation.initializer';
export { AUTHORIZATION_PORT } from './lib/authorization/authorization.port';
export type {
  AccessDecision,
  AuthorizationPort,
  CheckRequest,
  Principal,
  ResourceRef,
} from './lib/authorization/authorization.port';
export { decodeStartingAfter } from './lib/pagination/decode-starting-after';
export { OBJECT_EXPIRY_PORT, STORAGE_PORT } from './lib/storage/storage.port';
export type {
  ObjectExpiryPort,
  ObjectMetadata,
  PresignedUpload,
  PresignUploadOptions,
  StoragePort,
  StorageReadStream,
  StoredObject,
  StreamUploadOptions,
  UploadOptions,
} from './lib/storage/storage.port';
