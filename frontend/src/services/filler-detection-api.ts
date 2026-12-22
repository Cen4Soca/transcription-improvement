import type { ApiClient } from './api-client';
import type { Result, AppError } from '../types/api';

/**
 * FillerDetectionApi - フィラー（えーと・あのー等）だけのセグメントの検出 API クライアント
 *
 * - POST /sessions/{sessionId}/filler-detection
 *
 * 結果はセッション単位でサーバーにキャッシュされ、全 Reviewer で共有される。
 * 時間内に終わらなかった場合は complete=false で途中結果を返す（もう一度呼ぶと続きから処理する）。
 */

export interface FillerDetectionData {
  /** 削除候補の segmentId（表示順） */
  candidates: string[];
  /** すべての区間の判定が済んだか。false のときは再度呼び出す */
  complete: boolean;
  totalChunks: number;
  resolvedChunks: number;
}

export interface FillerDetectionResponse {
  data: FillerDetectionData;
}

export class FillerDetectionApi {
  private client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  async detectFillers(sessionId: string): Promise<Result<FillerDetectionResponse, AppError>> {
    return this.client.post<FillerDetectionResponse>(
      `/sessions/${sessionId}/filler-detection`,
      {}
    );
  }
}
