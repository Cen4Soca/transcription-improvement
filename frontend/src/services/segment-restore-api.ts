import type { ApiClient } from './api-client';
import type { Result, AppError } from '../types/api';

/**
 * SegmentRestoreApi - 確定した削除の復元 API クライアント（TeamLeader 以上）
 *
 * - POST /sessions/{sessionId}/segments/{segmentId}/restore
 */

export interface RestoreSegmentResponse {
  data: {
    sessionId: string;
    segmentId: string;
    /** 復元後に確定している本文（元の文字起こしテキスト） */
    consensusText: string;
  };
}

export class SegmentRestoreApi {
  private client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  /**
   * Consensus で削除が確定したセグメントを元のテキストに復元する。
   * 削除されていないセグメント・完了済みセッションは拒否される。
   */
  async restoreSegment(
    sessionId: string,
    segmentId: string
  ): Promise<Result<RestoreSegmentResponse, AppError>> {
    return this.client.post<RestoreSegmentResponse>(
      `/sessions/${sessionId}/segments/${segmentId}/restore`,
      {}
    );
  }
}
