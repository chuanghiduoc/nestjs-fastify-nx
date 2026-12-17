CREATE INDEX "outbox_events_pending_idx" ON "outbox_events"("createdAt", "id") WHERE ("processedAt" IS NULL);

CREATE INDEX "outbox_events_processed_idx" ON "outbox_events"("createdAt") WHERE ("processedAt" IS NOT NULL);

CREATE INDEX "stored_files_deleted_idx" ON "stored_files"("deletedAt", "id") WHERE ("deletedAt" IS NOT NULL);

DROP INDEX "outbox_events_processedAt_createdAt_idx";

DROP INDEX "outbox_events_processedAt_nextAttemptAt_createdAt_idx";

DROP INDEX "stored_files_deletedAt_idx";

DROP INDEX "stored_files_organizationId_status_idx";

DROP INDEX "stored_files_userId_status_idx";

DROP INDEX "users_createdAt_idx";

DROP INDEX "users_role_idx";

DROP INDEX "users_status_idx";
