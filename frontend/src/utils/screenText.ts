import type { ScreenTextLine, ScreenTextStatus } from '../types/screen-text';

/** 動画として扱う拡張子（バックエンドの video/* に対応）。 */
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mkv', 'avi', 'mov'] as const;

/** ファイル名が動画の拡張子か。 */
export function isVideoFileName(filename: string): boolean {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  return (VIDEO_EXTENSIONS as readonly string[]).includes(extension);
}

/** Content-Type が動画か。 */
export function isVideoContentType(contentType: string | undefined): boolean {
  return (contentType ?? '').toLowerCase().startsWith('video/');
}

/**
 * 再生位置に表示されている行（開始 <= 位置 < 終了）を、表示開始の早い順に返す。
 * 同じ開始時刻の行は、テキスト順に並べて表示を安定させる。
 */
export function activeLinesAt(lines: readonly ScreenTextLine[], timeSec: number): ScreenTextLine[] {
  return lines
    .filter((line) => line.startSec <= timeSec && timeSec < line.endSec)
    .sort((a, b) => a.startSec - b.startSec || a.text.localeCompare(b.text));
}

/** 実行できる操作。null のときは操作できない（実行中）。 */
export type ExtractionAction = 'extract' | 'retry' | 'reextract';

/**
 * 状態から、提供する操作を決める。
 * - 未処理 / 無効: 抽出する
 * - 失敗: 再実行
 * - 完了: 再抽出
 * - 待機中 / 実行中: なし（二重実行は、サーバーも 409 で拒否する）
 */
export function extractionActionFor(status: ScreenTextStatus | undefined): ExtractionAction | null {
  switch (status) {
    case undefined:
    case 'DISABLED':
      return 'extract';
    case 'FAILED':
      return 'retry';
    case 'COMPLETED':
      return 'reextract';
    case 'PENDING':
    case 'IN_PROGRESS':
      return null;
  }
}

/** 抽出が進行中か（画面を自動更新する対象）。 */
export function isExtractionRunning(status: ScreenTextStatus | undefined): boolean {
  return status === 'PENDING' || status === 'IN_PROGRESS';
}
