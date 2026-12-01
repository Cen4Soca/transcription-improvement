/**
 * MediaFile entity type definitions and DynamoDB key design constants.
 */
import type { ScreenTextStatus, ScreenTextStats } from './screen-text.js';

// --- Status type ---

export type MediaFileStatus = 'UPLOADING' | 'UPLOADED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type ScanStatus = 'PENDING' | 'CLEAN' | 'INFECTED';

// --- Entity interface ---

export interface MediaFile {
  mediaFileId: string;          // UUID
  filename: string;             // 元のファイル名
  s3Key: string;                // S3 オブジェクトキー (media/{mediaFileId}/{filename})
  contentType: string;          // MIME type
  fileSize: number;             // バイト数
  uploadedBy: string;           // userId
  teamId?: string;              // アップロードユーザーのチームID
  status: MediaFileStatus;
  scanStatus?: ScanStatus;      // マルウェアスキャン結果
  sessionId?: string;           // 紐づく ReviewSession ID（Transcription完了後に設定）
  /** 画面内テキスト（OCR）を自動抽出するか。動画のみ。未設定は有効扱い（既定）。 */
  ocrEnabled?: boolean;
  /** 画面内テキスト抽出の状態。未設定は一度も処理していない。 */
  screenTextStatus?: ScreenTextStatus;
  /** 最新の抽出ジョブ（世代）ID。 */
  screenTextJobId?: string;
  /** 公開中（読み取り対象）の世代の ID。 */
  screenTextActiveJobId?: string;
  /** 実行中の Step Functions 実行の ARN。 */
  screenTextExecutionArn?: string;
  /** 失敗時の詳細エラーコード。 */
  screenTextErrorCode?: string;
  screenTextUpdatedAt?: string;
  screenTextStats?: ScreenTextStats;
  createdAt: string;            // ISO 8601 UTC
  updatedAt: string;
}

// --- DynamoDB key design constants ---

export const MEDIA_FILE_KEYS = {
  /** PK: MEDIA#{mediaFileId} */
  pk: (mediaFileId: string) => `MEDIA#${mediaFileId}`,
  /** SK: METADATA */
  sk: 'METADATA' as const,
  /** GSI1PK: TEAM#{teamId} */
  gsi1pk: (teamId: string) => `TEAM#${teamId}`,
  /** GSI1SK: MEDIA#{createdAt}#{mediaFileId} */
  gsi1sk: (createdAt: string, mediaFileId: string) => `MEDIA#${createdAt}#${mediaFileId}`,
  /** GSI2PK: USER#{uploadedBy} */
  gsi2pk: (uploadedBy: string) => `USER#${uploadedBy}`,
  /** GSI2SK: MEDIA#{createdAt}#{mediaFileId} */
  gsi2sk: (createdAt: string, mediaFileId: string) => `MEDIA#${createdAt}#${mediaFileId}`,
} as const;

export const MEDIA_FILE_ENTITY_TYPE = 'MediaFile' as const;
