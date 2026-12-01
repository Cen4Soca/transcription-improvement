/**
 * 画面内テキスト（動画のスライドなどに表示された文字）の型。
 * バックエンド（backend/src/types/screen-text.ts）と同じ形を、フロント側で別に定義する
 * （共有パッケージは持たない構成のため）。
 */

/** 抽出の状態。未処理のメディアは状態を持たない（undefined）。 */
export type ScreenTextStatus = 'DISABLED' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

/** 画面に表示された1行と、その表示区間（秒）。 */
export interface ScreenTextLine {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
}

/** GET /sessions/{sessionId}/screen-text の応答。 */
export interface ScreenTextView {
  /** 一度も処理していないメディアでは undefined。 */
  status?: ScreenTextStatus;
  /** 失敗時の詳細エラーコード（errors namespace のキー）。 */
  errorCode?: string;
  /** 抽出がオンか（未設定はオン扱い）。 */
  ocrEnabled: boolean;
  lines: ScreenTextLine[];
}
