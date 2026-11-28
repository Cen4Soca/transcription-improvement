import type { AuditLog } from '../types/audit';

/** Translation lookup injected by the caller. Returns `fallback` when the key is missing. */
export type TranslateFn = (key: string, fallback: string) => string;

export interface ResourceIdPart {
  /** Translated label such as "Team" / "Session". null for a bare ID. */
  label: string | null;
  value: string;
}

export interface ResourceDisplay {
  /**
   * Main line. "{typeLabel}: {name}", "{typeLabel}", or a fixed-resource description.
   * null only when resourceType is empty (ID-only display).
   */
  primary: string | null;
  /** Secondary IDs rendered small. Empty for fixed resources. */
  ids: ResourceIdPart[];
}

export const FIXED_AUDIT_LOG_RESOURCE_ID = 'audit-logs';

/** Returns the trimmed name when it is a non-blank string, otherwise undefined. */
function normalizeName(metadata: unknown): string | undefined {
  if (metadata === null || typeof metadata !== 'object') return undefined;
  const raw = (metadata as Record<string, unknown>).resourceName;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Decide how a resource is displayed in the audit log list.
 * Pure and total: never throws, regardless of input shape.
 */
export function formatResourceDisplay(
  log: Pick<AuditLog, 'resourceType' | 'resourceId' | 'metadata'>,
  translate: TranslateFn
): ResourceDisplay {
  const resourceType = typeof log.resourceType === 'string' ? log.resourceType : '';
  const resourceId = typeof log.resourceId === 'string' ? log.resourceId : String(log.resourceId ?? '');
  const bareId: ResourceIdPart[] = [{ label: null, value: resourceId }];

  // 1. No resource type: ID only
  if (resourceType === '') {
    return { primary: null, ids: bareId };
  }

  // 2. Fixed resource: description only, never show the raw value
  if (resourceType === 'AuditLog' && resourceId === FIXED_AUDIT_LOG_RESOURCE_ID) {
    return {
      primary: translate('auditLog.resource.auditLogBulk', 'Audit logs (bulk)'),
      ids: [],
    };
  }

  // 3. Type label (falls back to the raw type string)
  const typeLabel = translate(`auditLog.resourceType.${resourceType}`, resourceType);

  // 4-5. Name normalization and primary line
  const name = normalizeName(log.metadata);
  const primary = name ? `${typeLabel}: ${name}` : typeLabel;

  // 6. Composite ID decomposition
  if (resourceType === 'TeamAssignment' || resourceType === 'ReviewAssignment') {
    const parts = resourceId.split(':');
    if (parts.length === 2 && parts[0] !== '' && parts[1] !== '') {
      const first =
        resourceType === 'TeamAssignment'
          ? translate('auditLog.resource.team', 'Team')
          : translate('auditLog.resource.user', 'User');
      const second = translate('auditLog.resource.session', 'Session');
      return {
        primary,
        ids: [
          { label: first, value: parts[0] },
          { label: second, value: parts[1] },
        ],
      };
    }
  }

  return { primary, ids: bareId };
}
