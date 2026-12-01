import { describe, expect, it } from 'vitest';
import { auditDetails, withResourceName } from './audit-metadata.js';
import { sanitizeMetadata } from './metadata-sanitizer.js';

describe('auditDetails', () => {
  it('packs the given fields as JSON, omitting undefined and null', () => {
    expect(auditDetails({ teamId: 't1', count: 3, created: true, skip: undefined, none: null })).toBe(
      '{"teamId":"t1","count":3,"created":true}'
    );
  });

  it('returns undefined when nothing is left', () => {
    expect(auditDetails({})).toBeUndefined();
    expect(auditDetails({ a: undefined })).toBeUndefined();
  });

  it('survives the metadata sanitizer, unlike top-level detail keys', () => {
    const metadata = withResourceName({ teamId: 't1', newValue: auditDetails({ teamId: 't1' }) }, '売上予測');
    const stored = sanitizeMetadata(metadata)!;
    expect(stored).not.toHaveProperty('teamId'); // dropped: not an allowed key
    expect(JSON.parse(stored.newValue)).toEqual({ teamId: 't1' });
    expect(stored.resourceName).toBe('売上予測');
  });
});
