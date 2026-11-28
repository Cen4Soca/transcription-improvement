import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatResourceDisplay, type TranslateFn } from './audit-resource-display';
import type { AuditLog } from '../types/audit';

/** Translate stub: returns the dictionary value if the key is present, otherwise the fallback. */
function createTranslate(dictionary: Record<string, string> = {}): TranslateFn {
  return (key, fallback) => (Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : fallback);
}

const NUM_RUNS = 100;

type LogInput = Pick<AuditLog, 'resourceType' | 'resourceId' | 'metadata'>;

// --- Shared arbitraries (reused by later property blocks) ---

/** Any resourceType: empty, known, unknown, arbitrary strings. */
const resourceTypeArb = fc.oneof(
  fc.constant(''),
  fc.constantFrom('Session', 'Team', 'TeamAssignment', 'ReviewAssignment', 'AuditLog', 'MediaFile', 'Unknown'),
  fc.string()
);

/** Any resourceId, including composite-looking IDs and the fixed audit-log ID. */
const resourceIdArb = fc.oneof(
  fc.constant(''),
  fc.constant('audit-logs'),
  fc.string(),
  fc.tuple(fc.string(), fc.string()).map(([a, b]) => `${a}:${b}`)
);

/** metadata: undefined, null, or an object with arbitrary values (including non-string resourceName). */
const metadataArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.dictionary(fc.string(), fc.anything()),
  fc.record({ resourceName: fc.anything() }),
  fc.record({ resourceName: fc.string() })
);

describe('Feature: audit-log-resource-display, Property 1: 表示決定は全入力で全域関数', () => {
  /**
   * **Validates: Requirements 4.1, 10.1**
   * formatResourceDisplay never throws and always returns an object whose `ids` is an array.
   */
  it('never throws and returns an object with an ids array for any input', () => {
    fc.assert(
      fc.property(
        resourceTypeArb,
        resourceIdArb,
        metadataArb,
        fc.dictionary(fc.string(), fc.string()),
        (resourceType, resourceId, metadata, dictionary) => {
          const log = { resourceType, resourceId, metadata } as unknown as LogInput;
          const result = formatResourceDisplay(log, createTranslate(dictionary));
          expect(result).toBeTypeOf('object');
          expect(result).not.toBeNull();
          expect(Array.isArray(result.ids)).toBe(true);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  it('is total even when resourceType / resourceId are undefined or null', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(undefined), fc.constant(null), resourceTypeArb),
        fc.oneof(fc.constant(undefined), fc.constant(null), resourceIdArb),
        metadataArb,
        (resourceType, resourceId, metadata) => {
          const log = { resourceType, resourceId, metadata } as unknown as LogInput;
          const result = formatResourceDisplay(log, createTranslate());
          expect(Array.isArray(result.ids)).toBe(true);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});


/** Arbitrary whitespace padding (spaces, tabs, newlines, NBSP). */
const paddingArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r', '\u00a0'), { maxLength: 5 })
  .map((chars) => chars.join(''));
/** Name containing at least one non-whitespace char, padded on both sides. */
const paddedNameArb = fc
  .tuple(
    paddingArb,
    fc.string({ minLength: 1 }).filter((s) => s.trim().length > 0),
    paddingArb
  )
  .map(([pre, core, post]) => `${pre}${core}${post}`);
/** Non-empty resourceType plus an id, excluding the fixed AuditLog + audit-logs case. */
const typeAndIdArb = fc
  .tuple(resourceTypeArb.filter((t) => t !== ''), resourceIdArb)
  .filter(([t, id]) => !(t === 'AuditLog' && id === 'audit-logs'));
const compositeArb = fc
  .tuple(
    fc.constantFrom('TeamAssignment', 'ReviewAssignment'),
    fc.string({ minLength: 1 }).filter((s) => !s.includes(':')),
    fc.string({ minLength: 1 }).filter((s) => !s.includes(':'))
  )
  .map(([type, a, b]) => ({ type, id: `${a}:${b}` }));

describe('Feature: audit-log-resource-display, Property 2: 名前ありの主表示', () => {
  /**
   * **Validates: Requirements 1.1, 3.6, 7.3, 10.3**
   * primary equals "{typeLabel}: {trim(resourceName)}" for any non-fixed resource.
   */
  it('primary is `${typeLabel}: ${trim(name)}` for any resourceType and padded name', () => {
    fc.assert(
      fc.property(typeAndIdArb, paddedNameArb, fc.option(fc.string(), { nil: undefined }), ([type, id], name, label) => {
        const dictionary = label === undefined ? {} : { [`auditLog.resourceType.${type}`]: label };
        const typeLabel = label ?? type;
        const result = formatResourceDisplay(
          { resourceType: type, resourceId: id, metadata: { resourceName: name } },
          createTranslate(dictionary)
        );
        expect(result.primary).toBe(`${typeLabel}: ${name.trim()}`);
      }),
      { numRuns: NUM_RUNS }
    );
  });

  it('holds for TeamAssignment / ReviewAssignment composite IDs', () => {
    fc.assert(
      fc.property(compositeArb, paddedNameArb, ({ type, id }, name) => {
        const result = formatResourceDisplay(
          { resourceType: type, resourceId: id, metadata: { resourceName: name } },
          createTranslate()
        );
        expect(result.primary).toBe(`${type}: ${name.trim()}`);
        expect(result.ids).toHaveLength(2);
      }),
      { numRuns: NUM_RUNS }
    );
  });
});

/** Whitespace-only string (including empty). */
const whitespaceOnlyArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r', '\u00a0'), { maxLength: 8 })
  .map((chars) => chars.join(''));
/** Invalid resourceName: empty / whitespace-only string, or any non-string value. */
const invalidNameArb: fc.Arbitrary<unknown> = fc.oneof(
  whitespaceOnlyArb,
  fc.double(),
  fc.integer(),
  fc.boolean(),
  fc.object(),
  fc.array(fc.anything()),
  fc.constant(null)
);

describe('Feature: audit-log-resource-display, Property 3: 無効な名前は未設定と同一', () => {
  /**
   * **Validates: Requirements 1.4, 7.2**
   * An invalid resourceName yields the same result as metadata without resourceName.
   */
  it('invalid resourceName gives the same result as metadata lacking resourceName', () => {
    fc.assert(
      fc.property(
        resourceTypeArb,
        resourceIdArb,
        invalidNameArb,
        fc.dictionary(fc.string(), fc.string()),
        (resourceType, resourceId, invalidName, dictionary) => {
          const translate = createTranslate(dictionary);
          const withInvalid = formatResourceDisplay(
            { resourceType, resourceId, metadata: { resourceName: invalidName } },
            translate
          );
          const withoutName = formatResourceDisplay({ resourceType, resourceId, metadata: {} }, translate);
          expect(withInvalid).toEqual(withoutName);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

/** True when the pair is decomposed into two IDs (TeamAssignment / ReviewAssignment composite). */
function isCompositePair(type: string, id: string): boolean {
  if (type !== 'TeamAssignment' && type !== 'ReviewAssignment') return false;
  const parts = id.split(':');
  return parts.length === 2 && parts[0] !== '' && parts[1] !== '';
}

describe('Feature: audit-log-resource-display, Property 4: 名前なしは種別 + ID にフォールバックする', () => {
  /**
   * **Validates: Requirements 1.3, 2.3, 10.4**
   * Without a resourceName, primary is the type label (raw resourceType when no translation key)
   * and ids is a single bare ID.
   */
  it('primary is the type label and ids is the bare resourceId when no resourceName is set', () => {
    fc.assert(
      fc.property(
        typeAndIdArb.filter(([t, id]) => !isCompositePair(t, id)),
        fc.option(fc.string(), { nil: undefined }),
        fc.oneof(fc.constant(undefined), fc.constant(null), fc.constant({}), invalidNameArb.map((v) => ({ resourceName: v }))),
        ([type, id], label, metadata) => {
          const dictionary = label === undefined ? {} : { [`auditLog.resourceType.${type}`]: label };
          const typeLabel = label ?? type;
          const result = formatResourceDisplay(
            { resourceType: type, resourceId: id, metadata } as unknown as LogInput,
            createTranslate(dictionary)
          );
          expect(result.primary).toBe(typeLabel);
          expect(result.ids).toEqual([{ label: null, value: id }]);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('Feature: audit-log-resource-display, Property 5: 種別が空なら ID のみ', () => {
  /**
   * **Validates: Requirements 4.3**
   * When resourceType is an empty string or undefined, primary is null and ids is a single bare resourceId.
   */
  it('primary is null and ids is [{label:null, value:resourceId}] when resourceType is empty or undefined', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<string | undefined>('', undefined),
        resourceIdArb,
        metadataArb,
        fc.dictionary(fc.string(), fc.string()),
        (resourceType, resourceId, metadata, dictionary) => {
          const result = formatResourceDisplay(
            { resourceType, resourceId, metadata } as unknown as LogInput,
            createTranslate(dictionary)
          );
          expect(result.primary).toBeNull();
          expect(result.ids).toEqual([{ label: null, value: resourceId }]);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

/** Non-empty string without a colon. */
const colonFreeArb = fc.string({ minLength: 1 }).filter((s) => !s.includes(':'));

describe('Feature: audit-log-resource-display, Property 6: 複合 ID の分解', () => {
  /**
   * **Validates: Requirements 3.1, 3.2**
   * TeamAssignment `${a}:${b}` decomposes into [team label: a, session label: b];
   * ReviewAssignment uses the user label as the first label.
   */
  it('decomposes composite IDs into labeled parts', () => {
    fc.assert(
      fc.property(
        colonFreeArb,
        colonFreeArb,
        fc.dictionary(fc.string(), fc.string()),
        (a, b, dictionary) => {
          const translate = createTranslate(dictionary);
          const teamLabel = translate('auditLog.resource.team', 'Team');
          const userLabel = translate('auditLog.resource.user', 'User');
          const sessionLabel = translate('auditLog.resource.session', 'Session');

          const team = formatResourceDisplay(
            { resourceType: 'TeamAssignment', resourceId: `${a}:${b}`, metadata: undefined },
            translate
          );
          expect(team.ids).toEqual([
            { label: teamLabel, value: a },
            { label: sessionLabel, value: b },
          ]);

          const review = formatResourceDisplay(
            { resourceType: 'ReviewAssignment', resourceId: `${a}:${b}`, metadata: undefined },
            translate
          );
          expect(review.ids[0]).toEqual({ label: userLabel, value: a });
          expect(review.ids[1]).toEqual({ label: sessionLabel, value: b });
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

/** resourceId that does NOT split on ':' into exactly two non-empty parts. */
const nonCompositeIdArb = fc
  .oneof(
    fc.string(),
    colonFreeArb,
    fc.tuple(fc.string(), fc.string(), fc.string()).map(([a, b, c]) => `${a}:${b}:${c}`),
    fc.string().map((s) => `:${s}`),
    fc.string().map((s) => `${s}:`),
    fc.constant(':')
  )
  .filter((id) => !isCompositePair('TeamAssignment', id));

describe('Feature: audit-log-resource-display, Property 7: 分解できない複合 ID はフォールバックする', () => {
  /**
   * **Validates: Requirements 3.3**
   * IDs that do not split on ':' into exactly two non-empty parts fall back to a single bare ID.
   */
  it('falls back to [{label:null, value:resourceId}] for non-decomposable composite IDs', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('TeamAssignment', 'ReviewAssignment'),
        nonCompositeIdArb,
        metadataArb,
        fc.dictionary(fc.string(), fc.string()),
        (resourceType, resourceId, metadata, dictionary) => {
          const result = formatResourceDisplay(
            { resourceType, resourceId, metadata } as unknown as LogInput,
            createTranslate(dictionary)
          );
          expect(result.ids).toEqual([{ label: null, value: resourceId }]);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

/** Any type (including empty / composite types) and any ID, excluding the fixed AuditLog + 'audit-logs' case. */
const roundTripInputArb = fc
  .tuple(
    fc.oneof(resourceTypeArb, fc.constantFrom('TeamAssignment', 'ReviewAssignment')),
    fc.oneof(resourceIdArb, fc.tuple(colonFreeArb, colonFreeArb).map(([a, b]) => `${a}:${b}`))
  )
  .filter(([t, id]) => !(t === 'AuditLog' && id === 'audit-logs'));

describe('Feature: audit-log-resource-display, Property 8: ID 値のラウンドトリップ', () => {
  /**
   * **Validates: Requirements 10.2**
   * Joining the displayed ID values with ':' reproduces the original resourceId.
   */
  it('ids.map(value).join(":") equals resourceId for any non-fixed input', () => {
    fc.assert(
      fc.property(
        roundTripInputArb,
        metadataArb,
        fc.dictionary(fc.string(), fc.string()),
        ([resourceType, resourceId], metadata, dictionary) => {
          const result = formatResourceDisplay(
            { resourceType, resourceId, metadata } as unknown as LogInput,
            createTranslate(dictionary)
          );
          expect(result.ids.map((i) => i.value).join(':')).toBe(resourceId);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});
