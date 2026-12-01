import type { ApiClient } from './api-client';
import type { Result, AppError } from '../types/api';
import type { ScreenTextView } from '../types/screen-text';

/**
 * ScreenTextApi - 画面内テキスト（スライド OCR）関連 API クライアント
 *
 * - GET  /sessions/{sessionId}/screen-text: セッションの動画の画面内テキストを取得
 * - POST /media-files/{mediaFileId}/screen-text/extract: 抽出の開始・再実行
 */

export interface ScreenTextResponse {
  data: ScreenTextView;
}

export interface StartExtractionResponse {
  data: { jobId: string };
}

export class ScreenTextApi {
  private client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  /** セッションの画面内テキストと抽出状態を取得する（セッションにアクセスできるユーザー） */
  async getSessionScreenText(sessionId: string): Promise<Result<ScreenTextResponse, AppError>> {
    return this.client.get<ScreenTextResponse>(`/sessions/${encodeURIComponent(sessionId)}/screen-text`);
  }

  /**
   * 画面内テキストの抽出を開始する（オフで取り込んだメディアの後からの実行、再実行）。
   * メディアにアクセスできるユーザー（アップロード者、チームのTeamLeader、Admin）が実行できる。
   */
  async startExtraction(mediaFileId: string): Promise<Result<StartExtractionResponse, AppError>> {
    return this.client.post<StartExtractionResponse>(
      `/media-files/${encodeURIComponent(mediaFileId)}/screen-text/extract`,
      {}
    );
  }
}
