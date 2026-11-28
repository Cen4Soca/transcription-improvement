# Requirements Document

## Introduction

監査ログ一覧（`AuditLogViewer`）の「リソースID」列は、現在 `log.resourceId` を等幅フォントで表示するだけであり、管理者は UUID や `teamId:sessionId` といった内部値から対象リソースを判別できない。`resourceType` と `metadata` はフロントエンドに届いているが表示に使われていない。

本機能は、リソース列を「種別 + 名前」を主表示、ID を補助表示（小さく併記）に改善する。名前は記録時にバックエンドが `metadata.resourceName` として保存し、フロントエンドでの名前解決（追加 API 呼び出し）は行わない。過去ログは名前を持たないため「種別 + ID」にフォールバックする。

### 現状調査の結果（backend 実コード確認済み）

- `backend/src/utils/metadata-sanitizer.ts` の許可キーは `resourceName` / `previousValue` / `newValue` / `count` / `reason` / `sessionInvalidated` のみである。`filename`、`sessionName`、`name`、`displayName` は保存前に除去されるため、`MEDIA_DELETED`、`TRANSCRIPTION_DELETED`、`SESSION_NAME_CHANGED`、`LANGUAGE_MODEL_NAME_CHANGED` では名前が実際には保存されていない。
- `resourceName` を設定済みの記録箇所: `deletion-service.ts`（`PARTIAL_DELETION_FAILURE` の MediaFile / ReviewSession）、`user-service.ts`（JIT 作成）、`admin-sync-user.ts`、`admin-users.ts`（作成）、`admin-teams.ts`（Team 作成・更新、TeamMembership 追加・削除）。
- `TeamMembership` の `resourceName` にはユーザー名ではなく `userId` が入っている。
- 複合 `resourceId`: `TeamAssignment`（`teamId:sessionId`）、`ReviewAssignment`（`userId:sessionId`）。固定値: `AuditLog`（`audit-logs`）。
- 確認した `resourceType` 値: `MediaFile`, `ReviewSession`, `IPAllowlistEntry`, `LanguageModel`, `User`, `Team`, `TeamMembership`, `TeamAssignment`, `ReviewAssignment`, `Correction`, `TranscriptionJob`, `AuditLog`。

## Glossary

- **Audit_Log_Viewer**: 管理画面で監査ログ一覧を表示するフロントエンドコンポーネント（`frontend/src/components/AuditLogViewer.tsx`）
- **Resource_Cell**: Audit_Log_Viewer の一覧テーブルにおいて、対象リソースを表示する列のセル
- **Resource_Display_Formatter**: `resourceType`、`resourceId`、`metadata` から Resource_Cell の表示内容を決定する純粋関数（`frontend/src/utils/` に配置）
- **Audit_Service**: 監査ログを記録するバックエンドのサービス（`backend/src/services/audit-service.ts`）
- **Metadata_Sanitizer**: 監査ログの `metadata` を許可キーのみに絞り込むバックエンドユーティリティ（`backend/src/utils/metadata-sanitizer.ts`）
- **Audit_Recorder**: Audit_Service を呼び出して監査ログを記録するバックエンドのハンドラおよびサービスの総称
- **Resource_Name**: 対象リソースを人が識別できる名称。`metadata.resourceName` に保存される文字列
- **Resource_Type_Label**: `resourceType` に対応する、翻訳キー経由で表示される種別ラベル
- **Composite_Resource_Id**: コロン区切りで複数の ID を連結した `resourceId`（`teamId:sessionId`、`userId:sessionId`）
- **Fixed_Resource_Id**: 特定のリソースを指さない固定文字列の `resourceId`（`audit-logs`）
- **Legacy_Log**: 本機能の導入前に記録され、`metadata.resourceName` を持たない監査ログ
- **Admin_Namespace**: react-i18next の `admin` namespace。監査ログ関連キーは `auditLog.*` 配下に置く

## Requirements

### Requirement 1: 種別と名前を主表示にするリソース列

**User Story:** As an Admin, I want 監査ログの対象リソースを種別と名前で確認したい, so that 内部 ID を知らなくても何に対する操作かを判別できる

#### Acceptance Criteria

1. WHEN 監査ログに空でない `metadata.resourceName` が存在する, THE Audit_Log_Viewer SHALL Resource_Cell の主表示に「Resource_Type_Label: Resource_Name」の形式で表示する
2. WHEN 監査ログに空でない `metadata.resourceName` が存在する, THE Audit_Log_Viewer SHALL Resource_Cell の補助表示に `resourceId` を主表示より小さい文字サイズの等幅フォントで併記する
3. WHEN 監査ログに空でない `metadata.resourceName` が存在しない, THE Audit_Log_Viewer SHALL Resource_Cell の主表示に Resource_Type_Label を表示し、補助表示に `resourceId` を併記する
4. IF `metadata.resourceName` が文字列以外の値である, THEN THE Resource_Display_Formatter SHALL その値を未設定として扱い、種別と ID の表示にフォールバックする
5. THE Audit_Log_Viewer SHALL Resource_Cell の列見出しを、種別・名前・ID を含む列であることが分かる翻訳キー `auditLog.column.resource` で表示する
6. WHEN Resource_Name が列幅を超える長さである, THE Audit_Log_Viewer SHALL 主表示を折り返して表示し、テーブルの横幅を拡張しない

### Requirement 2: 種別ラベルの多言語化

**User Story:** As an Admin, I want リソース種別が自分の表示言語で表示されてほしい, so that 英語の内部名を理解せずに監査ログを読める

#### Acceptance Criteria

1. THE Audit_Log_Viewer SHALL 確認済みの全 `resourceType` 値（`MediaFile`, `ReviewSession`, `IPAllowlistEntry`, `LanguageModel`, `User`, `Team`, `TeamMembership`, `TeamAssignment`, `ReviewAssignment`, `Correction`, `TranscriptionJob`, `AuditLog`）に対応する Resource_Type_Label を Admin_Namespace の `auditLog.resourceType.*` キーから取得して表示する
2. THE Audit_Log_Viewer SHALL `auditLog.resourceType.*` の全キーを `frontend/src/i18n/locales/ja/admin.json` と `frontend/src/i18n/locales/en/admin.json` の両方に同一のキー集合で定義する
3. IF `resourceType` に対応する翻訳キーが存在しない, THEN THE Audit_Log_Viewer SHALL `resourceType` の値をそのまま Resource_Type_Label として表示する
4. WHEN 表示言語を切り替える, THE Audit_Log_Viewer SHALL Resource_Type_Label を切り替え後の言語で表示する
5. THE Audit_Log_Viewer SHALL `MediaFile` の日本語ラベルを「メディアファイル」として表示する

### Requirement 3: 複合値と固定値の分解・説明表示

**User Story:** As an Admin, I want `teamId:sessionId` のような複合値や固定値が読める形で表示されてほしい, so that どのチームのどのセッションに対する操作かを理解できる

#### Acceptance Criteria

1. WHEN `resourceType` が `TeamAssignment` で `resourceId` が Composite_Resource_Id である, THE Resource_Display_Formatter SHALL `resourceId` をコロンで 2 要素に分割し、「チーム → セッション」の順でラベルと ID を対にして表示内容に含める
2. WHEN `resourceType` が `ReviewAssignment` で `resourceId` が Composite_Resource_Id である, THE Resource_Display_Formatter SHALL `resourceId` をコロンで 2 要素に分割し、「ユーザー → セッション」の順でラベルと ID を対にして表示内容に含める
3. IF `TeamAssignment` または `ReviewAssignment` の `resourceId` がコロンで 2 要素に分割できない, THEN THE Resource_Display_Formatter SHALL 分解せず、Resource_Type_Label と `resourceId` の表示にフォールバックする
4. WHEN `resourceType` が `AuditLog` で `resourceId` が Fixed_Resource_Id（`audit-logs`）である, THE Audit_Log_Viewer SHALL Resource_Cell に `auditLog.resource.auditLogBulk` の翻訳文（日本語「監査ログ（一括）」）を表示する
5. WHEN Fixed_Resource_Id の説明文を表示する, THE Audit_Log_Viewer SHALL 生の `audit-logs` 文字列を Resource_Cell の可視テキストに含めない
6. WHERE Composite_Resource_Id に対応する Resource_Name が `metadata.resourceName` に存在する, THE Audit_Log_Viewer SHALL 分解表示より前に Resource_Name を主表示に含める

### Requirement 4: 後方互換性（過去ログのフォールバック）

**User Story:** As an Admin, I want 本機能の導入前に記録されたログも壊れずに表示されてほしい, so that 過去の監査記録を引き続き確認できる

#### Acceptance Criteria

1. WHEN 監査ログの `metadata` が未定義である, THE Audit_Log_Viewer SHALL エラーを発生させず、Resource_Type_Label と `resourceId` を表示する
2. WHEN 監査ログが Legacy_Log である, THE Audit_Log_Viewer SHALL 追加の API 呼び出しを行わず、Resource_Type_Label と `resourceId` を表示する
3. IF `resourceType` が空文字列または未定義である, THEN THE Audit_Log_Viewer SHALL `resourceId` のみを表示する
4. THE Audit_Log_Viewer SHALL Resource_Name を取得するための追加 API 呼び出しを一切行わない

### Requirement 5: バックエンドによる resourceName の記録

**User Story:** As an Admin, I want 名前を持つリソースへの操作で名前が監査ログに残ってほしい, so that リソース削除後も何に対する操作だったかを追跡できる

#### Acceptance Criteria

1. WHEN Audit_Recorder が `MEDIA_DELETED` の監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` にメディアファイル名を設定する
2. WHEN Audit_Recorder が `TRANSCRIPTION_DELETED` の監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` にセッション名を設定する
3. WHEN Audit_Recorder が `SESSION_NAME_CHANGED` の監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` に変更後のセッション名を設定する
4. WHEN Audit_Recorder が `LANGUAGE_MODEL_CREATED`、`LANGUAGE_MODEL_DELETED`、`LANGUAGE_MODEL_NAME_CHANGED`、`LANGUAGE_MODEL_TEAM_CHANGED` のいずれかの監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` に言語モデルの表示名を設定する。表示名が存在しない場合は `modelName` を設定する
5. WHEN Audit_Recorder が `IP_ALLOWLIST_CHANGE` の監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` に対象の CIDR を設定する
6. WHEN Audit_Recorder が `TEAM_MANAGEMENT` でチームを削除する監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` に削除対象のチーム名を設定する
7. WHEN Audit_Recorder が `USER_MANAGEMENT` の監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` に対象ユーザーのメールアドレスまたは表示名を設定する
8. WHEN Audit_Recorder がセッションを対象とする監査ログ（`SESSION_COMPLETED`、`SPEAKER_LABEL_CHANGED`、`REVIEW_ASSIGNMENT_CHANGE`、`SESSION_MANUAL_AGGREGATED`）を記録する, THE Audit_Recorder SHALL 当該リクエストで既に取得済みのセッション情報から `metadata.resourceName` にセッション名を設定する
9. WHEN Audit_Recorder が `TeamMembership` を対象とする監査ログを記録する, THE Audit_Recorder SHALL `metadata.resourceName` にチーム名ではなく追加または削除されたユーザーを識別する値を設定する
10. WHERE 対象リソースの名前を取得するための追加の DynamoDB 読み取りが必要になる, THE Audit_Recorder SHALL Handler → Service → Repository の層構造を維持し、Handler から Repository を直接呼び出さずに Service 経由で名前を取得する
11. IF Resource_Name の取得に失敗する, THEN THE Audit_Recorder SHALL `metadata.resourceName` を省略して監査ログの記録と元の操作を継続する
12. IF 名前の取得失敗を処理する, THEN THE Audit_Recorder SHALL 失敗をエラーログに英語メッセージで出力し、操作の呼び出し元にはエラーを返さない
13. WHEN Resource_Name が 1000 文字を超える, THE Metadata_Sanitizer SHALL 既存の仕様どおり 1000 文字に切り詰めて保存する

### Requirement 6: メタデータ保存の整合性

**User Story:** As a developer, I want 名前の保存経路がサニタイザーと矛盾しないようにしたい, so that 記録したつもりの名前が保存時に消えない

#### Acceptance Criteria

1. THE Metadata_Sanitizer SHALL `resourceName` を許可キーとして維持する
2. WHEN Audit_Recorder が `filename`、`sessionName`、`name`、`displayName` のいずれかのキーで名前を `metadata` に渡している, THE Audit_Recorder SHALL 同じ値を `resourceName` キーでも渡す
3. THE Audit_Service SHALL 名前の記録対象となる全ての `operationType` について、`resourceName` が保存後の `metadata` に含まれることを単体テストで検証する
4. THE Audit_Service SHALL 本機能の導入前後で `AuditLog` のレスポンス形状（`logId`, `createdAt`, `actorUserId`, `actorRole`, `operationType`, `resourceId`, `resourceType`, `metadata`）を変更しない
5. THE Metadata_Sanitizer SHALL 許可キー集合に `resourceName` 以外の名前系キーを追加しない

### Requirement 7: プライバシーと安全な表示

**User Story:** As an Admin, I want 表示される名前が安全に扱われてほしい, so that ユーザー入力に由来する名前で画面が崩れたり脆弱性になったりしない

#### Acceptance Criteria

1. THE Audit_Log_Viewer SHALL Resource_Name を React のテキストノードとして描画し、HTML として解釈しない
2. WHEN `metadata.resourceName` が空文字列または空白のみである, THE Resource_Display_Formatter SHALL その値を未設定として扱う
3. THE Resource_Display_Formatter SHALL Resource_Name の前後の空白を除去して表示する
4. THE Audit_Log_Viewer SHALL 補助表示の ID にスクリーンリーダー向けの意味づけ（`title` 属性または視覚的に隠したラベル）を付与し、ID であることを支援技術に伝える

### Requirement 8: 多言語化とエラーコード規約への準拠

**User Story:** As a developer, I want 新規テキストとエラーが既存の i18n 規約に従ってほしい, so that 日英切替とエラー翻訳が一貫して動作する

#### Acceptance Criteria

1. THE Audit_Log_Viewer SHALL 本機能で追加する全ての可視テキストおよび `aria-label` を `useTranslation('admin')` の `auditLog.*` キー経由で表示する
2. THE Audit_Log_Viewer SHALL 本機能で追加する全キーを `frontend/src/i18n/locales/ja/admin.json` と `frontend/src/i18n/locales/en/admin.json` の両方に追加し、キー集合を一致させる
3. THE Audit_Log_Viewer SHALL 日本語リテラルを TSX および TS のコードに記述しない
4. IF 本機能のバックエンド変更で新規エラーを throw する, THEN THE Audit_Recorder SHALL 英語メッセージと `ERROR_CODES` に追加した詳細エラーコードで `AppError` ファクトリから throw する
5. WHEN 本機能で追加したエラーコードがフロントエンドに返却される, THE Audit_Log_Viewer SHALL `errors` namespace の翻訳キーで表示する。キーが存在しない場合は返却された `message` にフォールバックする

### Requirement 9: アクセシビリティ

**User Story:** As an Admin using assistive technology, I want リソース列がスクリーンリーダーで正しく読み上げられてほしい, so that 視覚に依存せず監査ログを確認できる

#### Acceptance Criteria

1. THE Audit_Log_Viewer SHALL 本機能の変更後も `vitest-axe` の `toHaveNoViolations` を通過する
2. THE Audit_Log_Viewer SHALL Resource_Cell 内の「チーム → セッション」の矢印記号を装飾として扱い、支援技術には矢印の代わりに対応するラベルを読み上げさせる
3. THE Audit_Log_Viewer SHALL Resource_Cell の主表示と補助表示の文字色を WCAG 2.1 AA のコントラスト比 4.5:1 以上で表示する
4. THE Audit_Log_Viewer SHALL 補助表示を小さく表示する場合も、文字サイズを 12px 未満にしない

### Requirement 10: テスト

**User Story:** As a developer, I want 表示ロジックとバックエンド記録が自動テストで保護されてほしい, so that 将来の変更で表示や記録が壊れない

#### Acceptance Criteria

1. THE Resource_Display_Formatter SHALL `resourceType`、`resourceId`、`metadata` の任意の組み合わせに対して例外を投げず、常に表示内容を返す
2. THE Resource_Display_Formatter SHALL 任意の入力に対して、返却した表示内容が `resourceId` の元の値を復元できる情報を含む（Fixed_Resource_Id の説明置換を除く）ことを fast-check のプロパティテスト（`numRuns: 100`）で検証する
3. THE Resource_Display_Formatter SHALL 空でない `metadata.resourceName` を持つ任意の入力に対して、主表示に Resource_Name が含まれることをプロパティテストで検証する
4. THE Resource_Display_Formatter SHALL `metadata.resourceName` を持たない任意の入力に対して、Resource_Type_Label を含む種別+ID 表示にフォールバックすることをプロパティテストで検証する
5. THE Audit_Log_Viewer SHALL Resource_Cell の表示（名前あり、名前なし、複合値、固定値、未知種別、`metadata` 未定義）について、`MemoryRouter` で包んだコンポーネントテストを日本語（デフォルト言語）の翻訳結果基準で持つ
6. THE Audit_Log_Viewer SHALL `ja` と `en` の `admin.json` の `auditLog.*` キー集合が一致することをテストで検証する
7. THE Audit_Recorder SHALL 要件 5 で挙げた各 `operationType` について、記録時に `resourceName` が Audit_Service へ渡されることを単体テストで検証する
