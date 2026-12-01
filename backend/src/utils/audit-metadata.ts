/**
 * Return a copy of `metadata` with `resourceName` set to the trimmed name.
 * When `name` is not a non-blank string, `resourceName` is omitted.
 * Other keys are preserved and the input object is never mutated. Never throws.
 *
 * This is the single entry point for putting a resource name into audit metadata.
 */
export function withResourceName(
  metadata: Record<string, unknown> | undefined,
  name: unknown
): Record<string, unknown> {
  const base: Record<string, unknown> =
    typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
      ? { ...metadata }
      : {};

  if (typeof name === 'string') {
    const trimmed = name.trim();
    if (trimmed.length > 0) {
      base.resourceName = trimmed;
      return base;
    }
  }

  delete base.resourceName;
  return base;
}

/** Value types {@link auditDetails} keeps. */
type AuditDetailValue = string | number | boolean | null | undefined;

/**
 * Pack operation details into a JSON string for the audit log's `newValue` key.
 *
 * The audit metadata sanitizer keeps only a fixed set of keys (resourceName, previousValue,
 * newValue, count, reason, sessionInvalidated — Requirement 14.22), so details such as a team ID
 * must travel inside one of them instead of as their own keys. JSON keeps them machine-readable.
 * Undefined / null values are omitted; an empty result returns undefined. The sanitizer still
 * truncates the string to 1000 characters. Never throws.
 */
export function auditDetails(fields: Record<string, AuditDetailValue>): string | undefined {
  const kept: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) kept[key] = value;
  }
  return Object.keys(kept).length > 0 ? JSON.stringify(kept) : undefined;
}
