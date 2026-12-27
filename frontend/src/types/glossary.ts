/**
 * 用語集（チーム別）と、動画の画面内テキストから抽出した用語候補の型。
 * バックエンド（backend/src/services/glossary-service.ts、screen-term-service.ts）と
 * 同じ形を、フロント側で別に定義する（共有パッケージは持たない構成のため）。
 */

type GlossarySource = 'SCREEN' | 'CSV' | 'MANUAL';

interface GlossaryTeam {
  teamId: string;
  name: string;
}

export interface GlossaryTerm {
  teamId: string;
  termKey: string;
  term: string;
  reading?: string;
  category?: string;
  note?: string;
  source: GlossarySource;
  approvedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 用語の入力（追加・編集）。 */
export interface GlossaryTermInput {
  term: string;
  reading?: string;
  category?: string;
  note?: string;
}

export interface GlossaryListData {
  teams: GlossaryTeam[];
  terms: GlossaryTerm[];
}

/** 登録、更新（読み・カテゴリ・メモが変わった）、変更なし、ファイル内の重複（最初の行のみ有効）、失敗。 */
type CsvRowStatus = 'CREATED' | 'UPDATED' | 'UNCHANGED' | 'DUPLICATE' | 'FAILED';

interface CsvRowResult {
  /** ファイル内の行番号（ヘッダーが1行目）。 */
  rowNumber: number;
  /** 行の用語（長い場合は100文字で切り詰め済み。空の行は空文字）。 */
  term: string;
  status: CsvRowStatus;
  /** 登録されなかった理由（バックエンドの理由コード）。 */
  reason?: string;
}

export interface GlossaryImportResult {
  created: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  failed: number;
  rows: CsvRowResult[];
}

export interface GlossaryExportResult {
  filename: string;
  /** UTF-8、BOM 付き、CRLF の CSV。 */
  csv: string;
}

// --- 用語候補 ---

type ScreenTermStatus = 'CANDIDATE' | 'APPROVED' | 'REJECTED';
type ScreenTermPriority = 'HIGH' | 'MEDIUM' | 'LOW';

interface ScreenTermInterval {
  startSec: number;
  endSec: number;
}

export interface ScreenTerm {
  termKey: string;
  term: string;
  editedTerm?: string;
  reading?: string;
  category?: string;
  status: ScreenTermStatus;
  priority: ScreenTermPriority;
  /** AI がその用語をどのくらい知っているか（1〜5）。評価がなければ無い。 */
  familiarity?: number;
  /** AI がすでによく知っている用語（一覧では折りたたむ）。 */
  isGeneral: boolean;
  lineCount: number;
  intervals: ScreenTermInterval[];
  /** 承認できるチームのうち、すでに承認したチーム。 */
  approvedTeamIds: string[];
}

export interface ScreenTermListData {
  /** 承認先にできるチーム。 */
  eligibleTeams: GlossaryTeam[];
  terms: ScreenTerm[];
}

type ScreenTermAction = 'approve' | 'reject' | 'edit';

export interface ScreenTermActionInput {
  action: ScreenTermAction;
  teamId?: string;
  term?: string;
  reading?: string;
  category?: string;
}

export interface ScreenTermActionData {
  term: ScreenTerm;
  /** 承認のとき、用語集に新しく作成されたか（すでにあれば false）。 */
  glossaryTermCreated?: boolean;
}
