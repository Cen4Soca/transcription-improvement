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
