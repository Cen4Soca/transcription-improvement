import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSegmentSelection } from './useSegmentSelection';

describe('useSegmentSelection', () => {
  const ids = ['a', 'b', 'c', 'd'];

  it('toggles a single segment on and off', () => {
    const { result } = renderHook(() => useSegmentSelection(ids));

    act(() => result.current.toggle('b'));
    expect(result.current.selectedIds).toEqual(new Set(['b']));

    act(() => result.current.toggle('b'));
    expect(result.current.selectedIds.size).toBe(0);
  });

  it('extends the selection with a range from the last clicked row', () => {
    const { result } = renderHook(() => useSegmentSelection(ids));

    act(() => result.current.toggle('a'));
    act(() => result.current.toggle('c', true));

    expect(result.current.selectedIds).toEqual(new Set(['a', 'b', 'c']));
  });

  it('falls back to a plain toggle when there is no anchor', () => {
    const { result } = renderHook(() => useSegmentSelection(ids));

    act(() => result.current.toggle('c', true));

    expect(result.current.selectedIds).toEqual(new Set(['c']));
  });

  it('selects all and clears', () => {
    const { result } = renderHook(() => useSegmentSelection(ids));

    act(() => result.current.selectAll());
    expect(result.current.selectedIds).toEqual(new Set(ids));

    act(() => result.current.clear());
    expect(result.current.selectedIds.size).toBe(0);
  });

  it('replaces the selection (used to keep only failed segments)', () => {
    const { result } = renderHook(() => useSegmentSelection(ids));

    act(() => result.current.selectAll());
    act(() => result.current.setSelection(['b', 'd']));

    expect(result.current.selectedIds).toEqual(new Set(['b', 'd']));
  });

  it('drops ids that stop being selectable', () => {
    const { result, rerender } = renderHook(({ list }) => useSegmentSelection(list), {
      initialProps: { list: ids },
    });

    act(() => result.current.selectAll());
    rerender({ list: ['a', 'd'] });

    expect(result.current.selectedIds).toEqual(new Set(['a', 'd']));
  });
});
