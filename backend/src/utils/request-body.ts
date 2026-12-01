import { validationError } from './error-handler.js';
import { ERROR_CODES } from './error-codes.js';

/**
 * Parse a JSON request body that must be an object.
 * Throws a 400 `REQUEST_BODY_INVALID` for a missing, malformed or non-object body.
 * (A base64-encoded body is decoded first.)
 */
export function parseJsonObjectBody(event: {
  body?: string;
  isBase64Encoded?: boolean;
}): Record<string, unknown> {
  const raw = event.body
    ? event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body
    : '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw validationError('The request body must be valid JSON.', undefined, ERROR_CODES.REQUEST_BODY_INVALID);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw validationError('The request body must be a JSON object.', undefined, ERROR_CODES.REQUEST_BODY_INVALID);
  }
  return parsed as Record<string, unknown>;
}

/** Read an optional string property; any other type is a 400. */
export function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw validationError(`The ${key} field must be a string.`, undefined, ERROR_CODES.REQUEST_BODY_INVALID);
  }
  return value;
}
