const DEFAULT_UPLOAD_REQUEST_TIMEOUT_MS = 900_000;
const REQUEST_RECEIVE_MARGIN_MS = 30_000;

function uploadRequestTimeoutMs(): number {
  const raw = process.env['UPLOAD_REQUEST_TIMEOUT_MS']?.trim();
  if (!raw) return DEFAULT_UPLOAD_REQUEST_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_UPLOAD_REQUEST_TIMEOUT_MS;
}

export function requestReceiveTimeoutMs(): number {
  return uploadRequestTimeoutMs() + REQUEST_RECEIVE_MARGIN_MS;
}
