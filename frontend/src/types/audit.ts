import type { UserRole } from './user';

/**
 * AuditLog - 操作の監査記録
 */
export interface AuditLog {
  logId: string;
  createdAt: string;
  actorUserId: string;
  actorRole: UserRole;
  operationType: AuditOperationType;
  resourceId: string;
  resourceType: string;
  metadata?: Record<string, unknown>;
}

export type AuditOperationType =
  | 'IP_ALLOWLIST_CHANGE'
  | 'USER_MANAGEMENT'
  | 'TEAM_MANAGEMENT'
  | 'REVIEW_ASSIGNMENT_CHANGE'
  | 'TEAM_ASSIGNMENT_CHANGE'
  | 'SESSION_COMPLETED'
  | 'CONSENSUS_MANUAL_CONFIRM'
  | 'CORRECTION_CONFIRMED'
  | 'SPEAKER_LABEL_CHANGED'
  | 'SEGMENT_SPLIT'
  | 'LOGIN_FAILURE'
  | 'MEDIA_DELETED'
  | 'TRANSCRIPTION_DELETED'
  | 'PARTIAL_DELETION_FAILURE'
  | 'LANGUAGE_MODEL_CREATED'
  | 'SCREEN_TEXT_EXTRACTION_STARTED'
  | 'SCREEN_TERM_APPROVED'
  | 'SCREEN_TERM_REJECTED'
  | 'SCREEN_TERM_EDITED'
  | 'GLOSSARY_TERM_CREATED'
  | 'GLOSSARY_TERM_UPDATED'
  | 'GLOSSARY_TERM_DELETED'
  | 'GLOSSARY_CSV_IMPORTED'
  | 'GLOSSARY_CSV_EXPORTED'
  | 'FILLER_DETECTION_EXECUTED'
  | 'AUDIT_LOG_DELETED';

/**
 * IPAllowlistEntry - IPアドレス許可リストのエントリ
 */
export interface IPAllowlistEntry {
  entryId: string;
  cidr: string;
  description?: string;
  createdAt: string;
  createdBy: string;
}
