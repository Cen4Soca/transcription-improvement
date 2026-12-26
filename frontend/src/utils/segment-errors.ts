import type { AppError } from '../types/api';

/**
 * 校閲画面のセグメント一覧が古いことを示すエラーコード。
 * 他の Reviewer がセグメントを分割した（または分割を取り消した）後に、
 * 古い画面から操作したときにサーバーが返す。
 */
const OUTDATED_SEGMENT_ERROR_CODES = new Set([
  'SEGMENT_ALREADY_SPLIT',
  'SEGMENT_NOT_FOUND',
  'SEGMENT_SPLIT_NOT_ALLOWED',
  'SEGMENT_NOT_SPLIT',
]);

/** セグメント一覧を再取得すべきエラーか */
export function isOutdatedSegmentError(error: Pick<AppError, 'errorCode'>): boolean {
  return error.errorCode !== undefined && OUTDATED_SEGMENT_ERROR_CODES.has(error.errorCode);
}
