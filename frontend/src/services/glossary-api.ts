import type { ApiClient } from './api-client';
import type { Result, AppError } from '../types/api';
import type { Team } from '../types/team';
import type {
  GlossaryExportResult,
  GlossaryImportResult,
  GlossaryListData,
  GlossaryTerm,
  GlossaryTermInput,
  ScreenTermActionData,
  ScreenTermActionInput,
  ScreenTermListData,
} from '../types/glossary';

/**
 * GlossaryApi - 用語集と用語候補の API クライアント
 *
 * - GET    /me/teams: 選べるチーム（ADMIN は全チーム、それ以外は所属チーム）
 * - GET    /glossary?teamId=: 用語集の一覧（全ロール。所属チームのみ）
 * - POST   /glossary、PUT /glossary/{termKey}、DELETE /glossary/{termKey}?teamId=: 用語の管理（TeamLeader 以上）
 * - POST   /glossary/import: CSV の取り込み、GET /glossary/export?teamId=: CSV の書き出し
 * - GET    /sessions/{sessionId}/screen-terms: 用語候補の一覧（TeamLeader 以上）
 * - PATCH  /sessions/{sessionId}/screen-terms/{termKey}: 承認・却下・編集
 */
export class GlossaryApi {
  private client: ApiClient;

  constructor(client: ApiClient) {
    this.client = client;
  }

  async getMyTeams(): Promise<Result<{ data: Team[] }, AppError>> {
    return this.client.get<{ data: Team[] }>('/me/teams');
  }

  async listGlossary(teamId?: string): Promise<Result<{ data: GlossaryListData }, AppError>> {
    const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : '';
    return this.client.get<{ data: GlossaryListData }>(`/glossary${query}`);
  }

  async createTerm(teamId: string, input: GlossaryTermInput): Promise<Result<{ data: GlossaryTerm }, AppError>> {
    return this.client.post<{ data: GlossaryTerm }>('/glossary', { teamId, ...input });
  }

  async updateTerm(
    teamId: string,
    termKey: string,
    input: GlossaryTermInput
  ): Promise<Result<{ data: GlossaryTerm }, AppError>> {
    return this.client.put<{ data: GlossaryTerm }>(`/glossary/${encodeURIComponent(termKey)}`, {
      teamId,
      ...input,
    });
  }

  async deleteTerm(teamId: string, termKey: string): Promise<Result<{ data: { deleted: boolean } }, AppError>> {
    return this.client.delete<{ data: { deleted: boolean } }>(
      `/glossary/${encodeURIComponent(termKey)}?teamId=${encodeURIComponent(teamId)}`
    );
  }

  async importCsv(teamId: string, csv: string): Promise<Result<{ data: GlossaryImportResult }, AppError>> {
    return this.client.post<{ data: GlossaryImportResult }>('/glossary/import', { teamId, csv });
  }

  async exportCsv(teamId: string): Promise<Result<{ data: GlossaryExportResult }, AppError>> {
    return this.client.get<{ data: GlossaryExportResult }>(`/glossary/export?teamId=${encodeURIComponent(teamId)}`);
  }

  async listScreenTerms(sessionId: string): Promise<Result<{ data: ScreenTermListData }, AppError>> {
    return this.client.get<{ data: ScreenTermListData }>(`/sessions/${encodeURIComponent(sessionId)}/screen-terms`);
  }

  async actOnScreenTerm(
    sessionId: string,
    termKey: string,
    input: ScreenTermActionInput
  ): Promise<Result<{ data: ScreenTermActionData }, AppError>> {
    return this.client.patch<{ data: ScreenTermActionData }>(
      `/sessions/${encodeURIComponent(sessionId)}/screen-terms/${encodeURIComponent(termKey)}`,
      input
    );
  }
}
