/**
 * Standardized error message extraction for both server and client code paths.
 * Ensures non-Error thrown values never leak raw object coercions or empty strings.
 */
export function getErrorMessage(err: unknown, fallback = 'Unexpected error occurred'): string {
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const maybeMessage = err.message;
    if (typeof maybeMessage === 'string' && maybeMessage.trim().length > 0) {
      return maybeMessage.trim();
    }
  }
  return fallback;
}
