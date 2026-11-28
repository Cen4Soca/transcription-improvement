import { describe, it, expect } from 'vitest';
import jaAdmin from './locales/ja/admin.json';
import enAdmin from './locales/en/admin.json';

/**
 * Feature: audit-log-resource-display
 * Verifies that the auditLog.* translation keys are consistent between ja and en,
 * and that every confirmed resourceType has a label in both languages.
 *
 * Validates: Requirements 2.1, 2.2, 8.2, 10.6
 */

const CONFIRMED_RESOURCE_TYPES = [
  'MediaFile',
  'ReviewSession',
  'IPAllowlistEntry',
  'LanguageModel',
  'User',
  'Team',
  'TeamMembership',
  'TeamAssignment',
  'ReviewAssignment',
  'Correction',
  'TranscriptionJob',
  'AuditLog',
] as const;

type Json = { [key: string]: Json | string };

function flatten(obj: Json, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null
      ? flatten(value as Json, path)
      : [path];
  });
}

// auditLog.column.resourceId is being removed concurrently; do not assert on it.
const IGNORED_KEYS = new Set(['column.resourceId']);

function auditLogKeys(admin: unknown): string[] {
  const section = (admin as { auditLog: Json }).auditLog;
  return flatten(section)
    .filter((k) => !IGNORED_KEYS.has(k))
    .sort();
}

describe('admin namespace: auditLog.* i18n key consistency', () => {
  it('auditLog key sets match between ja and en', () => {
    expect(auditLogKeys(jaAdmin)).toEqual(auditLogKeys(enAdmin));
  });

  it.each(CONFIRMED_RESOURCE_TYPES)(
    'auditLog.resourceType.%s exists as a non-empty string in both ja and en',
    (type) => {
      const ja = (jaAdmin as { auditLog: { resourceType: Record<string, unknown> } })
        .auditLog.resourceType[type];
      const en = (enAdmin as { auditLog: { resourceType: Record<string, unknown> } })
        .auditLog.resourceType[type];
      expect(typeof ja).toBe('string');
      expect((ja as string).length).toBeGreaterThan(0);
      expect(typeof en).toBe('string');
      expect((en as string).length).toBeGreaterThan(0);
    }
  );

  it('MediaFile is labeled "メディアファイル" in ja', () => {
    expect(
      (jaAdmin as { auditLog: { resourceType: Record<string, string> } }).auditLog
        .resourceType.MediaFile
    ).toBe('メディアファイル');
  });
});
