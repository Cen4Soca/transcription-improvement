import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { addRangeToSelection, pruneSelection } from './segment-selection';

describe('addRangeToSelection', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];

  it('selects the inclusive range from the anchor to the target', () => {
    expect(addRangeToSelection(ids, new Set(), 'b', 'd')).toEqual(new Set(['b', 'c', 'd']));
  });

  it('works when the target comes before the anchor', () => {
    expect(addRangeToSelection(ids, new Set(), 'd', 'b')).toEqual(new Set(['b', 'c', 'd']));
  });

  it('keeps the existing selection', () => {
    expect(addRangeToSelection(ids, new Set(['a']), 'c', 'd')).toEqual(new Set(['a', 'c', 'd']));
  });

  it('returns null when an id is not selectable so the caller can toggle instead', () => {
    expect(addRangeToSelection(ids, new Set(), 'x', 'b')).toBeNull();
    expect(addRangeToSelection(ids, new Set(), 'b', 'x')).toBeNull();
  });

  it('does not mutate the given selection', () => {
    const selected = new Set(['a']);
    addRangeToSelection(ids, selected, 'b', 'c');
    expect(selected).toEqual(new Set(['a']));
  });
});

describe('pruneSelection', () => {
  it('drops ids that are no longer selectable', () => {
    expect(pruneSelection(new Set(['a', 'b', 'c']), ['a', 'c', 'z'])).toEqual(new Set(['a', 'c']));
  });
});

describe('Feature: segment-deletion, Property 4: range selection', () => {
  const orderedArb = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 4 }), {
    minLength: 1,
    maxLength: 30,
  });

  /**
   * **Validates: Requirements (複数選択: Shift+クリックの範囲選択)**
   * The range contains exactly the ids between anchor and target (inclusive),
   * regardless of click direction, and is symmetric in its endpoints.
   */
  it('selects exactly the ids between the endpoints, in either direction', () => {
    fc.assert(
      fc.property(orderedArb, fc.nat(), fc.nat(), (ordered, i, j) => {
        const anchor = ordered[i % ordered.length] as string;
        const target = ordered[j % ordered.length] as string;
        const from = Math.min(ordered.indexOf(anchor), ordered.indexOf(target));
        const to = Math.max(ordered.indexOf(anchor), ordered.indexOf(target));

        const forward = addRangeToSelection(ordered, new Set(), anchor, target);
        const backward = addRangeToSelection(ordered, new Set(), target, anchor);

        expect(forward).toEqual(new Set(ordered.slice(from, to + 1)));
        expect(backward).toEqual(forward);
      }),
      { numRuns: 100 }
    );
  });

  /**
   * **Validates: Requirements (選択は表示中の削除可能な行に限る)**
   * Pruning never introduces ids and keeps every id that is still selectable.
   */
  it('prune keeps exactly the intersection', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 3 })),
        fc.array(fc.string({ maxLength: 3 })),
        (selected, selectable) => {
          const result = pruneSelection(new Set(selected), selectable);
          const expected = new Set(selected.filter((id) => selectable.includes(id)));
          expect(result).toEqual(expected);
        }
      ),
      { numRuns: 100 }
    );
  });
});
