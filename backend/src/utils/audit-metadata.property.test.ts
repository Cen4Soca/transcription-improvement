import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { withResourceName } from './audit-metadata.js';

// Metadata keys other than resourceName (may be overwritten/removed by the helper).
const otherKeyArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter((k) => k !== 'resourceName' && k !== '__proto__');

const metadataArb = fc.option(
  fc.dictionary(otherKeyArb, fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null))),
  { nil: undefined }
);

// Metadata that may also carry a pre-existing resourceName.
const metadataWithExistingNameArb = fc.tuple(metadataArb, fc.string()).map(([m, n]) =>
  m === undefined ? undefined : { ...m, resourceName: n }
);

const validNameArb = fc
  .tuple(fc.string(), fc.string({ minLength: 1 }).filter((s) => s.trim().length > 0), fc.string())
  .map(([pre, core, post]) => `${' \t\n'.slice(0, pre.length % 4)}${core}${post.trim() === '' ? post : ' '}`);

const invalidNameArb = fc.oneof(
  fc.constantFrom('', ' ', '\t', '\n', '  \u3000 '),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.array(fc.string()),
  fc.dictionary(fc.string(), fc.string())
);

describe('Feature: audit-log-resource-display, Property 10: withResourceName keeps the name and does not break other keys', () => {
  /**
   * **Validates: Requirements 6.2, 5.11**
   * A string containing a non-whitespace character is stored trimmed.
   */
  it('sets resourceName to name.trim() for non-blank strings', () => {
    fc.assert(
      fc.property(metadataWithExistingNameArb, validNameArb, (metadata, name) => {
        fc.pre(name.trim().length > 0);
        const result = withResourceName(metadata, name);
        expect(result.resourceName).toBe(name.trim());
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 6.2, 5.11**
   * Blank or non-string names omit the resourceName key.
   */
  it('omits resourceName for blank or non-string names', () => {
    fc.assert(
      fc.property(metadataWithExistingNameArb, invalidNameArb, (metadata, name) => {
        const result = withResourceName(metadata, name);
        expect(Object.prototype.hasOwnProperty.call(result, 'resourceName')).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements 6.2, 5.11**
   * All other keys are preserved and the input object is not mutated.
   */
  it('preserves other keys and never mutates the input', () => {
    fc.assert(
      fc.property(
        metadataArb,
        fc.oneof(validNameArb, invalidNameArb),
        (metadata, name) => {
          const snapshot = metadata === undefined ? undefined : structuredClone(metadata);
          const result = withResourceName(metadata, name);

          expect(metadata).toEqual(snapshot);
          for (const [key, value] of Object.entries(metadata ?? {})) {
            expect(result[key]).toEqual(value);
          }
          const expectedKeys = Object.keys(metadata ?? {}).filter((k) => k !== 'resourceName');
          const resultKeys = Object.keys(result).filter((k) => k !== 'resourceName');
          expect(resultKeys.sort()).toEqual(expectedKeys.sort());
          expect(result).not.toBe(metadata);
        }
      ),
      { numRuns: 100 }
    );
  });
});
