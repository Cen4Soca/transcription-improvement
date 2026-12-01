/**
 * Read a value from a plain object used as a dictionary, looking at OWN properties only.
 *
 * `record[key]` also finds inherited members, so a key such as "valueOf" or "constructor"
 * returns a function from `Object.prototype` instead of "no entry". Keys here are IDs that
 * come from the server, but code that indexes a dictionary with a string should not depend on
 * that.
 */
export function getOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
