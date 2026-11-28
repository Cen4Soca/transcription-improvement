# Implementation Plan: audit-log-resource-display

## Overview

監査ログ一覧のリソース列を「種別 + 名前」主表示・ID 補助表示に改善する。実装言語は TypeScript（backend: Lambda ESM、frontend: React 19）。

進め方は、まずバックエンドで名前（`metadata.resourceName`）を確実に保存できる土台と記録箇所を整え、次にフロントエンドで純粋関数 `formatResourceDisplay` と `AuditLogViewer` の表示を実装する。`Metadata_Sanitizer`、DynamoDB スキーマ、API レスポンス形状は変更しない。新規 `AppError` は追加しないため `ERROR_CODES` の追加は不要。

## Tasks

- [x] 1. バックエンド: 名前記録の土台を作る
  - [x] 1.1 `withResourceName` ヘルパーを追加する
    - `backend/src/utils/audit-metadata.ts` を新規作成し、`withResourceName(metadata, name)` を実装する
    - 非空白文字を含む文字列のみ `trim()` して `resourceName` に設定し、それ以外は省略する。他のキーは保持し、入力オブジェクトは変更しない。例外を投げない
    - 名前を `metadata` に載せる唯一の入口とする。ESM のため相対 import は `.js` 拡張子を使う
    - _Requirements: 6.2, 5.11_

  - [x] 1.2 `withResourceName` のプロパティテストを書く
    - `backend/src/utils/audit-metadata.property.test.ts` を新規作成する（`numRuns: 100`）
    - **Property 10: `withResourceName` は名前を保持し他のキーを壊さない**
    - **Validates: Requirements 6.2, 5.11**

  - [x] 1.3 名前取得用の Service を追加する
    - `backend/src/services/audit-resource-name-service.ts` を新規作成する
    - `resolveResourceName(context, lookup)` を実装する。全例外を捕捉して `undefined` を返し、英語でエラーログを出力する（`operationType` / `resourceType` / `resourceId` / エラーメッセージのみ。名前・メールは出力しない）
    - `getSessionNameForAudit` / `getTeamNameForAudit` / `getUserLabelForAudit`（`displayName ?? email`）/ `getLanguageModelNameForAudit`（`displayName ?? modelName`）を実装する。各関数は既存 Repository を呼び、未存在時は `undefined` を返す
    - Handler → Service → Repository の層構造を維持する。新規 `AppError` は throw しない
    - _Requirements: 5.10, 5.11, 5.12_

  - [x] 1.4 `resolveResourceName` のプロパティテストを書く
    - `backend/src/services/audit-resource-name-service.property.test.ts` を新規作成する（`numRuns: 100`）
    - **Property 9: 名前取得の失敗は名前の省略に変換される**
    - **Validates: Requirements 5.11, 5.12**

  - [x] 1.5 サニタイザーのプロパティテストを追記する
    - 既存の `backend/src/utils/metadata-sanitizer.property.test.ts` に追記する（`numRuns: 100`）。`metadata-sanitizer.ts` 本体は変更しない
    - **Property 11: サニタイザーは resourceName を保持し 1000 文字で切り詰める**
    - **Validates: Requirements 5.13, 6.1**

- [x] 2. バックエンド: 各操作の監査ログ記録に `resourceName` を渡す
  - [x] 2.1 削除系（`MEDIA_DELETED` / `TRANSCRIPTION_DELETED`）に名前を追加する
    - `backend/src/services/deletion-service.ts` で、既に取得済みの `mediaFile.filename` / `session.name` を `withResourceName` 経由で `resourceName` として渡す（既存の `filename` 等のキーは残してよい）
    - 追加の DynamoDB 読み取りは行わない
    - _Requirements: 5.1, 5.2, 6.2_

  - [x] 2.2 `SESSION_NAME_CHANGED` に変更後のセッション名を追加する
    - `patch-session-name` ハンドラ（`backend/src/handlers/`）で、更新結果の `name`（変更後）を `resourceName` として渡す
    - _Requirements: 5.3, 6.2_

  - [x] 2.3 言語モデル系 operationType に名前を追加する
    - `LANGUAGE_MODEL_CREATED` / `LANGUAGE_MODEL_DELETED` / `LANGUAGE_MODEL_NAME_CHANGED` / `LANGUAGE_MODEL_TEAM_CHANGED` の記録箇所を特定し、`displayName ?? modelName` を `resourceName` として渡す
    - `LANGUAGE_MODEL_TEAM_CHANGED` で更新結果に表示名が無い場合のみ `getLanguageModelNameForAudit` を `resolveResourceName` 経由で呼ぶ
    - _Requirements: 5.4, 5.10, 5.11, 6.2_

  - [x] 2.4 `IP_ALLOWLIST_CHANGE` に CIDR を追加する
    - IP 許可リストの追加・削除ハンドラで、追加時 `entry.cidr`、削除時 `targetEntry.cidr` を `resourceName` として渡す（`cidr` キーは許可外のため）
    - _Requirements: 5.5, 6.2_

  - [x] 2.5 `TEAM_MANAGEMENT` の削除と `TeamMembership` に名前を追加する
    - `backend/src/handlers/admin-teams.ts` 周辺で、チーム削除は削除**前**に `getTeamNameForAudit` を `resolveResourceName` 経由で解決して `resourceName` に設定する
    - `TeamMembership` の追加・削除は `getUserLabelForAudit(userId)` を使い、取得できなければ `userId` にフォールバックする
    - 失敗時は `resourceName` を省略して操作を継続する
    - _Requirements: 5.6, 5.9, 5.10, 5.11, 5.12_

  - [x] 2.6 `USER_MANAGEMENT`（更新）に名前を追加する
    - `admin-users` ハンドラと `user-service.updateUserProfile` で、取得済みユーザーがあればその `displayName ?? email` を、無ければ `getUserLabelForAudit` を `resolveResourceName` 経由で使う
    - 既存の `email` 記録箇所（作成・JIT・sync）は変更しない
    - _Requirements: 5.7, 5.10, 5.11_

  - [x] 2.7 セッション対象の操作に名前を追加する
    - `SESSION_COMPLETED` / `SPEAKER_LABEL_CHANGED` / `REVIEW_ASSIGNMENT_CHANGE` / `SESSION_MANUAL_AGGREGATED` の記録箇所を特定する
    - 各 Service の戻り値型を確認し、取得済みセッションの `name` を `withResourceName` 経由で渡す。`name` が含まれない場合のみ `getSessionNameForAudit` を `resolveResourceName` 経由で呼ぶ
    - _Requirements: 5.8, 5.10, 5.11, 6.2_

  - [x] 2.8 記録箇所の単体テストを書く
    - Req 5 で挙げた各 `operationType` について、`recordAuditLog` が `metadata.resourceName` 付きで呼ばれることを既存の各 Service / Handler の `.test.ts` に追記して検証する
    - 名前取得を失敗させても操作が成功し、`resourceName` が省略されることを検証する
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.11, 5.12, 10.7_

  - [x] 2.9 `audit-service` の保存整合性テストを書く
    - `backend/src/services/audit-service.test.ts` に追記する。対象 `operationType` の記録時に `sanitizeMetadata` 後も `resourceName` が残ること、許可キー集合が不変であること、`AuditLog` のレスポンス形状が不変であることを検証する
    - _Requirements: 6.1, 6.3, 6.4, 6.5_

- [x] 3. Checkpoint - バックエンドの検証
  - `cd backend && npx vitest --run` を実行し、すべてのテストが通ることを確認する。問題があればユーザーに確認する。

- [x] 4. フロントエンド: i18n キーを追加する
  - [x] 4.1 `auditLog.*` の翻訳キーを ja / en に追加する
    - `frontend/src/i18n/locales/ja/admin.json` と `frontend/src/i18n/locales/en/admin.json` に、設計書の表のキーを同一キー集合で追加する（`auditLog.column.resource`、`auditLog.resourceType.*` の 12 種、`auditLog.resource.auditLogBulk` / `team` / `session` / `user` / `idSrLabel` / `idTitle`）
    - `MediaFile` の ja ラベルは「メディアファイル」
    - `auditLog.column.resourceId` が他で未使用であることを確認し、未使用なら削除する（`frontend/src/i18n/errorCodes.test.ts` 等の参照を確認する）
    - _Requirements: 1.5, 2.1, 2.2, 2.5, 3.4, 8.1, 8.2_

  - [x] 4.2 i18n キー整合性のテストを書く
    - `frontend/src/i18n/` 配下に `admin-audit-keys.test.ts` を新規作成する。`auditLog.*` のキー集合が ja / en で一致すること、確認済み全 `resourceType` に `auditLog.resourceType.*` が存在することを検証する
    - _Requirements: 2.1, 2.2, 8.2, 10.6_

- [x] 5. フロントエンド: 表示決定の純粋関数を実装する
  - [x] 5.1 `formatResourceDisplay` を実装する
    - `frontend/src/utils/audit-resource-display.ts` を新規作成する。`TranslateFn` / `ResourceIdPart` / `ResourceDisplay` / `FIXED_AUDIT_LOG_RESOURCE_ID` を export する
    - 設計書の決定ルール（種別なし → 固定リソース説明 → 種別ラベル → 名前正規化 → 主表示 → 複合 ID 分解）を上から順に実装する
    - `metadata` が `undefined` / `null` / 非オブジェクトでも例外を投げない。React / i18next に依存しない
    - _Requirements: 1.1, 1.3, 1.4, 2.3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 4.3, 7.2, 7.3, 10.1_

  - [x] 5.2 Property 1 のプロパティテストを書く
    - `frontend/src/utils/audit-resource-display.property.test.ts` を新規作成する。`translate` には辞書にあれば訳、無ければ fallback を返すスタブを使う（`numRuns: 100`）
    - **Property 1: 表示決定は全入力で全域関数**
    - **Validates: Requirements 4.1, 10.1**

  - [x] 5.3 Property 2 のプロパティテストを書く
    - **Property 2: 名前ありの主表示**
    - **Validates: Requirements 1.1, 3.6, 7.3, 10.3**

  - [x] 5.4 Property 3 のプロパティテストを書く
    - **Property 3: 無効な名前は未設定と同一**
    - **Validates: Requirements 1.4, 7.2**

  - [x] 5.5 Property 4 のプロパティテストを書く
    - **Property 4: 名前なしは種別 + ID にフォールバックする**
    - **Validates: Requirements 1.3, 2.3, 10.4**

  - [x] 5.6 Property 5 のプロパティテストを書く
    - **Property 5: 種別が空なら ID のみ**
    - **Validates: Requirements 4.3**

  - [x] 5.7 Property 6 のプロパティテストを書く
    - **Property 6: 複合 ID は 2 要素に分解される**
    - **Validates: Requirements 3.1, 3.2**

  - [x] 5.8 Property 7 のプロパティテストを書く
    - **Property 7: 分解できない複合 ID はフォールバックする**
    - **Validates: Requirements 3.3**

  - [x] 5.9 Property 8 のプロパティテストを書く
    - **Property 8: 固定リソースを除き ID 値から元の resourceId を復元できる**
    - **Validates: Requirements 10.2**

- [x] 6. フロントエンド: `AuditLogViewer` のリソース列を更新する
  - [x] 6.1 リソース列を `formatResourceDisplay` の結果で描画する
    - `frontend/src/components/AuditLogViewer.tsx` の列見出しを `t('auditLog.column.resource')` に変更する
    - 同ファイル内に非 export のサブコンポーネント `AuditLogResourceCell` を追加し、`formatResourceDisplay(log, (k, d) => t(k, { defaultValue: d }))` の結果を描画する（`components/` はフラット維持）
    - 主表示は `text-sm text-gray-900 break-words` のテキストノード（`dangerouslySetInnerHTML` 不使用）、セルに `max-w-xs min-w-0`。補助表示 ID は `text-xs font-mono text-gray-600 break-all`
    - 各 ID の前に `sr-only` ラベル（`auditLog.resource.idSrLabel`）、ID 要素に `title`（`auditLog.resource.idTitle`）を付与する
    - 分解表示の矢印は `<span aria-hidden="true">→</span>` とし、支援技術にはラベルを読ませる
    - 追加の API 呼び出しや `useEffect` は入れない。日本語リテラルは記述しない
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 3.1, 3.2, 3.4, 4.2, 4.4, 7.1, 7.4, 8.1, 8.3, 9.2, 9.3, 9.4_

  - [x] 6.2 `AuditLogViewer` のコンポーネントテストを追記する
    - 既存の `frontend/src/components/AuditLogViewer.test.tsx` に追記する（`MemoryRouter`、デフォルト ja、`vitest-axe` の `toHaveNoViolations`）
    - 名前あり、名前なし、複合値、固定値（生の `audit-logs` が出ない）、未知種別、`metadata` 未定義、`<script>` を含む名前がテキスト表示されること、矢印の `aria-hidden`、ID の `sr-only` ラベルと `title`、追加の `fetch` が呼ばれないこと、`MediaFile` の「メディアファイル」表示を検証する
    - _Requirements: 1.1, 1.2, 1.3, 2.4, 2.5, 3.4, 3.5, 4.1, 4.2, 4.4, 7.1, 7.4, 9.1, 9.2, 10.5_

- [x] 7. Final checkpoint - Ensure all tests pass
  - `cd backend && npx vitest --run` と `cd frontend && npx vitest --run` を実行し、すべてのテストが通ることを確認する。問題があればユーザーに確認する。

## Notes

- `*` 付きのタスクはオプションで、MVP を優先する場合はスキップできる
- 各タスクは要件の粒度で参照を持ち、トレーサビリティを確保する
- チェックポイントで段階的に検証する
- プロパティテストは普遍的な正しさ、単体テストは具体例とエッジケースを検証する
- 対象外: ReviewAssignment / TeamAssignment の名前保存、`CORRECTION_CONFIRMED`、`CONSENSUS_MANUAL_CONFIRM`、`AUDIT_LOG_DELETED`、`SESSION_REOPENED` 等（設計書の「対象外」を参照）

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3"] },
    { "id": 1, "tasks": ["1.2", "1.4", "1.5", "2.1", "2.3", "2.4"] },
    { "id": 2, "tasks": ["2.2", "2.5", "2.6"] },
    { "id": 3, "tasks": ["2.7"] },
    { "id": 4, "tasks": ["2.8", "2.9"] },
    { "id": 5, "tasks": ["3"] },
    { "id": 6, "tasks": ["4.1", "5.1"] },
    { "id": 7, "tasks": ["4.2", "5.2", "6.1"] },
    { "id": 8, "tasks": ["5.3", "6.2"] },
    { "id": 9, "tasks": ["5.4"] },
    { "id": 10, "tasks": ["5.5"] },
    { "id": 11, "tasks": ["5.6"] },
    { "id": 12, "tasks": ["5.7"] },
    { "id": 13, "tasks": ["5.8"] },
    { "id": 14, "tasks": ["5.9"] },
    { "id": 15, "tasks": ["7"] }
  ]
}
```
