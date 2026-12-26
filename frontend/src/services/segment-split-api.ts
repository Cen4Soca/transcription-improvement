import type { ApiClient } from './api-client';
import type { Result, AppError } from '../types/api';
import type { Segment } from '../types/segment';

/**
 * SegmentSplitApi - セグメント分割 API クライアント
 *
 * - POST /sessions/{sessionId}/segments/{segmentId}/split
 */
export interface SplitSegmentRequest {
  /** 後半が始まる文字位置（本文の先頭からの文字数） */
  splitIndex: number;
  /** 分割する再生位置（秒）。範囲外・未指定ならサーバーが文字位置から推定する */
  splitTime?: number;
  /** 後半の話者ラベル */
  secondSpeakerLabel: string;
}

export interface SplitSegmentResponse {
  data: {
    sessionId: string;
    originalSegmentId: string;
    /** 分割後の 2 セグメント（前半, 後半） */
    segments: Array<
      Pick<Segment, 'segmentId' | 'startTime' | 'endTime' | 'originalText' | 'speakerLabel'>
    >;
  };
}

export interface UnsplitSegmentResponse {
  data: {
    sessionId: string;
    /** 取り除かれた前半・後半の segmentId */
    removedSegmentIds: [string, string];
    /** 元に戻ったセグメント */
    segment: Pick<Segment, 'segmentId' | 'startTime' | 'endTime' | 'originalText' | 'speakerLabel'>;
  };
}

export class SegmentSplitApi {
  private client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  /**
   * セグメントを 2 つに分割する。修正済み・確定済み・削除済みのセグメントや
   * 完了済みセッションは拒否される。
   */
  async splitSegment(
    sessionId: string,
    segmentId: string,
    request: SplitSegmentRequest
  ): Promise<Result<SplitSegmentResponse, AppError>> {
    return this.client.post<SplitSegmentResponse>(
      `/sessions/${sessionId}/segments/${segmentId}/split`,
      request
    );
  }

  /**
   * 分割を取り消して元のセグメントに戻す。segmentId は分割後のどちらか一方。
   * どちらかに修正・確定・削除・再分割があると拒否される。
   */
  async unsplitSegment(
    sessionId: string,
    segmentId: string
  ): Promise<Result<UnsplitSegmentResponse, AppError>> {
    return this.client.post<UnsplitSegmentResponse>(
      `/sessions/${sessionId}/segments/${segmentId}/unsplit`,
      {}
    );
  }
}
