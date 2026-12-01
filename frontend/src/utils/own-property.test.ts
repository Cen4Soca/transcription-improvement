import { describe, expect, it } from 'vitest';
import { getOwn } from './own-property';

describe('getOwn', () => {
  it('returns the value of an own property', () => {
    expect(getOwn({ a: [1] }, 'a')).toEqual([1]);
  });

  it('returns undefined for a missing key', () => {
    expect(getOwn<string[]>({}, 'a')).toBeUndefined();
  });

  it.each(['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__'])(
    'does not return an inherited member for the key "%s"',
    (key) => {
      expect(getOwn<string[]>({}, key)).toBeUndefined();
    }
  );

  it('still returns an own property that shadows an inherited name', () => {
    const record = JSON.parse('{"valueOf":["u1"]}') as Record<string, string[]>;
    expect(getOwn(record, 'valueOf')).toEqual(['u1']);
  });
});
