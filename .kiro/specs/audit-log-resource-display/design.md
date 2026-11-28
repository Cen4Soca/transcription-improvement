# Design Document

## Overview

監査ログ一覧のリソース列を「種別 + 名前」主表示・ID 補助表示に改善する。名前は記録時にバックエンドが `metadata.resourceName` として保存し、フロントエンドは追加 API 呼び出しなしで `AuditLog` が持つ `resourceType` / `resourceId` / `metadata` だけから表示を決定する。

変更は 2 系統に分かれる。

1. **フロントエンド**: 表示決定を純粋関数 `formatResourceDisplay` に切り出し、`AuditLogViewer` はその結果を描画するだけにする。プロパティテストの主対象。
2. **バックエンド**: 名前を持つ操作の `recordAuditLog` 呼び出しに `resourceName` を渡す。現状 `filename` / `sessionName` / `name` / `displayName` で渡している箇所は `Metadata_Sanitizer` の許可キー外のため保存前に消えており、これを `resourceName` に統一することが修正の中心。追加の DynamoDB 読み取りが必要な箇所のみ、Service 経由・失敗時は名前を省略して操作継続する。

`Metadata_Sanitizer`（許可キー集合）、`AuditLog` のレスポンス形状、DynamoDB スキーマ、API は変更しない。

### 設計判断の要約（論点への回答）

| 論点 | 決定 | 理由 |
|------|------|------|
| 追加読み取りの経路 | 新規 `audit-resource-name-service.ts`（Service 層）に集約。Handler は Repository を呼ばない | Handler → Service → Repository の厳守（Req 5.10） |
| 名前取得失敗時 | `resolveResourceName` が全例外を捕捉し `undefined` を返す。`resourceName` を省略して記録・操作継続。英語でエラーログ | 監査の付加情報が本来の操作を失敗させない（Req 5.11, 5.12） |
| 読み取りの最小化 | 既に取得済みの値（更新結果、削除対象レコード、リクエストボディ）を最優先で使用。足りない場合のみ追加読み取り | コストとレイテンシの抑制（Req 5.8） |
| 読み取りのタイミング | 削除系は**削除前**に名前を解決し、記録は操作成功後 | 削除後は名前を取得できない |
| 対象 operationType | Req 5 の列挙分のみ（下表）。範囲外は「対象外」として明記 | スコープ固定 |
| ユーザー名の個人情報 | 新規追加分は `displayName` を優先、無ければ `email`。既存の `email` 記録箇所は変更しない。ログ（CloudWatch）には名前を出力しない | 下記「個人情報の扱い」 |
| フロント表示ロジック | `frontend/src/utils/audit-resource-display.ts` の純粋関数。翻訳は関数注入 | プロパティテスト対象にするため i18n と React から独立させる |

## Architecture

```mermaid
flowchart LR
  subgraph Backend
    H[Handler] -->|名前が必要| RN[audit-resource-name-service]
    H --> S[Domain Service]
    RN --> R[Repository]
    S --> R
    H -->|resourceName 付き| A[audit-service.recordAuditLog]
    S -->|resourceName 付き| A
    A --> SAN[metadata-sanitizer]
    SAN --> AR[audit-repository]
  end
  subgraph Frontend
    API[GET /admin/audit-logs] --> V[AuditLogViewer]
    V --> F[formatResourceDisplay 純粋関数]
    V --> T[useTranslation admin]
  end
  AR -.保存済み metadata.resourceName.-> API
```

- データフロー: 記録時にバックエンドが名前を確定して保存 → 一覧 API は既存どおり `metadata` を返す → フロントは `formatResourceDisplay` で表示モデルを作る。フロントから名前解決の API は呼ばない（Req 4.4）。
- 既存の層構造・CDK・IAM は変更なし（読み取りは既存 Lambda の DynamoDB 読み取り権限の範囲内。実装時に各 Lambda が対象テーブルへの `GetItem` 権限を持つことを確認する）。

## Components and Interfaces

### Frontend

#### `frontend/src/utils/audit-resource-display.ts`（新規・純粋関数）

React / i18next に依存しない。翻訳は `translate` 関数として注入する。

```typescript
import type { AuditLog } from '../types/audit';

/** Translation lookup injected by the caller. Returns `fallback` when the key is missing. */
export type TranslateFn = (key: string, fallback: string) => string;

export interface ResourceIdPart {
  /** Translated label such as "Team" / "Session". null for a bare ID. */
  label: string | null;
  value: string;
}

export interface ResourceDisplay {
  /**
   * Main line. "{typeLabel}: {name}", "{typeLabel}", or a fixed-resource description.
   * null only when resourceType is empty (ID-only display).
   */
  primary: string | null;
  /** Secondary IDs rendered small. Empty for fixed resources. */
  ids: ResourceIdPart[];
}

export const FIXED_AUDIT_LOG_RESOURCE_ID = 'audit-logs';

export function formatResourceDisplay(
  log: Pick<AuditLog, 'resourceType' | 'resourceId' | 'metadata'>,
  translate: TranslateFn
): ResourceDisplay;
```

決定ルール（上から順に評価）:

1. `resourceType` が空文字列・未定義 → `{ primary: null, ids: [{ label: null, value: resourceId }] }`（Req 4.3）
2. `resourceType === 'AuditLog'` かつ `resourceId === 'audit-logs'` → `{ primary: translate('auditLog.resource.auditLogBulk', ...), ids: [] }`。生の `audit-logs` は出さない（Req 3.4, 3.5）
3. `typeLabel = translate('auditLog.resourceType.' + resourceType, resourceType)`（Req 2.3）
4. `name = normalizeName(metadata?.resourceName)`。文字列かつ `trim()` 後が空でなければ trim 済み文字列、それ以外は `undefined`（Req 1.4, 7.2, 7.3）
5. `primary = name ? `${typeLabel}: ${name}` : typeLabel`
6. `ids`:
   - `resourceType` が `TeamAssignment` / `ReviewAssignment` で、`resourceId.split(':')` が空でない 2 要素 → `[{label: 先頭ラベル, value}, {label: 'auditLog.resource.session' 由来, value}]`。先頭ラベルは `TeamAssignment` が `auditLog.resource.team`、`ReviewAssignment` が `auditLog.resource.user`（Req 3.1, 3.2, 3.6）
   - 上記で分解できない → `[{label: null, value: resourceId}]`（Req 3.3）
   - それ以外 → `[{label: null, value: resourceId}]`

`metadata` が `undefined`・`null`・非オブジェクトでも例外を投げない（Req 4.1, 10.1）。

#### `frontend/src/components/AuditLogViewer.tsx`（変更）

- 列見出しを `t('auditLog.column.resource')` に変更。`auditLog.column.resourceId` は他で未使用であることを確認のうえ削除する。
- 新規サブコンポーネント `AuditLogResourceCell`（同ファイル内、非 export。`components/` はフラット維持）が `formatResourceDisplay(log, (k, d) => t(k, { defaultValue: d }))` を呼んで描画する。
- 描画仕様:
  - `primary` は `<div className="text-sm text-gray-900 break-words">` のテキストノード（`dangerouslySetInnerHTML` は使わない。Req 7.1）。セルに `max-w-xs min-w-0` を付け、長い名前は折り返す（Req 1.6）。
  - `ids` は `<div className="mt-0.5 text-xs font-mono text-gray-600 break-all">`。`text-xs`（12px）、`text-gray-600`（白背景で 4.5:1 以上）を使う（Req 9.3, 9.4）。
  - 各 ID の前に `<span className="sr-only">{t('auditLog.resource.idSrLabel')}</span>` を置き、ID 要素に `title={t('auditLog.resource.idTitle')}` を付ける（Req 7.4）。
  - 分解表示は `[label] value` を矢印で連結する。矢印は `<span aria-hidden="true">→</span>` とし、支援技術にはラベルを読ませる（Req 9.2）。矢印は記号でありユーザー向け文言ではないため翻訳対象外。
  - `primary` が `null` の場合は ID のみを描画。
- 追加の API 呼び出し・`useEffect` は入れない（Req 4.2, 4.4）。

#### `frontend/src/types/audit.ts`（変更）

`AuditOperationType` に `SESSION_NAME_CHANGED` 等のバックエンド実在値が欠けているが、表示は `auditLog.operationType.*` の `defaultValue` フォールバックで動作しており本機能の範囲外。型は変更しない。

#### i18n キー（`admin` namespace、ja / en 同一キー集合）

| キー | ja | en |
|------|----|----|
| `auditLog.column.resource` | 対象リソース | Resource |
| `auditLog.resourceType.MediaFile` | メディアファイル | Media file |
| `auditLog.resourceType.ReviewSession` | セッション | Session |
| `auditLog.resourceType.IPAllowlistEntry` | 許可IPアドレス | Allowed IP address |
| `auditLog.resourceType.LanguageModel` | 言語モデル | Language model |
| `auditLog.resourceType.User` | ユーザー | User |
| `auditLog.resourceType.Team` | チーム | Team |
| `auditLog.resourceType.TeamMembership` | チームメンバー | Team member |
| `auditLog.resourceType.TeamAssignment` | チーム割り当て | Team assignment |
| `auditLog.resourceType.ReviewAssignment` | 校閲割り当て | Review assignment |
| `auditLog.resourceType.Correction` | 修正 | Correction |
| `auditLog.resourceType.TranscriptionJob` | 文字起こしジョブ | Transcription job |
| `auditLog.resourceType.AuditLog` | 監査ログ | Audit log |
| `auditLog.resource.auditLogBulk` | 監査ログ（一括） | Audit logs (bulk) |
| `auditLog.resource.team` | チーム | Team |
| `auditLog.resource.session` | セッション | Session |
| `auditLog.resource.user` | ユーザー | User |
| `auditLog.resource.idSrLabel` | ID: | ID: |
| `auditLog.resource.idTitle` | ID | ID |

`auditLog.resource.team/session/user` は分解表示のラベル用で、`auditLog.resourceType.*` とは意味が異なる（種別名と、複合 ID 内の要素名）ため別キーにする。

### Backend

#### `backend/src/utils/audit-metadata.ts`（新規・純粋関数）

```typescript
/**
 * Return a copy of `metadata` with `resourceName` set to the trimmed name.
 * When `name` is not a non-blank string, `resourceName` is omitted.
 * Other keys are preserved. Never throws.
 */
export function withResourceName(
  metadata: Record<string, unknown> | undefined,
  name: unknown
): Record<string, unknown>;
```

名前を `metadata` に載せる唯一の入口にする。空・空白のみ・非文字列は省略し、フロントの「空は未設定」と一致させる。

#### `backend/src/services/audit-resource-name-service.ts`（新規・Service 層）

```typescript
/**
 * Run a best-effort name lookup. Any thrown error is logged (English, no name
 * or PII in the message) and converted to undefined so the caller omits
 * resourceName and continues the original operation.
 */
export async function resolveResourceName(
  context: { operationType: string; resourceType: string; resourceId: string },
  lookup: () => Promise<string | undefined>
): Promise<string | undefined>;

// Domain lookups (each calls a Repository; each returns undefined when not found)
export function getSessionNameForAudit(sessionId: string): Promise<string | undefined>;
export function getTeamNameForAudit(teamId: string): Promise<string | undefined>;
export function getUserLabelForAudit(userId: string): Promise<string | undefined>; // displayName ?? email
export function getLanguageModelNameForAudit(modelName: string): Promise<string | undefined>; // displayName ?? modelName
```

- Handler / 他 Service は `resolveResourceName(ctx, () => getXxxForAudit(id))` の形で呼ぶ。Handler から Repository を直接呼ばない。
- 既存のレコード取得結果に名前が含まれる場合は、このサービスを使わず `withResourceName(metadata, record.name)` で直接渡す（読み取りを増やさない）。
- ログは `console.error` の既存規約に合わせ、`operationType` / `resourceType` / `resourceId` / エラーメッセージのみを出力する。名前・メールは出力しない。
- 新規の `AppError` は throw しない（失敗は握りつぶして継続する設計のため）。したがって Req 8.4 / 8.5 の新規 `ERROR_CODES` 追加は不要。

#### 対象 operationType と名前の取得元

| operationType | resourceType | 名前の取得元 | 追加読み取り |
|---------------|--------------|--------------|--------------|
| `MEDIA_DELETED` | MediaFile | `deletion-service` の `mediaFile.filename`（既存の `filename` キーに加え `resourceName` を渡す） | なし |
| `TRANSCRIPTION_DELETED` | ReviewSession | `deletion-service` の `session.name` | なし |
| `SESSION_NAME_CHANGED` | ReviewSession | `patch-session-name` の `updatedSession.name`（変更後） | なし |
| `LANGUAGE_MODEL_CREATED` | LanguageModel | 作成時の表示名があればそれ、無ければ `modelName` | なし |
| `LANGUAGE_MODEL_DELETED` | LanguageModel | 削除対象 `model.displayName ?? modelName` | なし（既存の取得結果） |
| `LANGUAGE_MODEL_NAME_CHANGED` | LanguageModel | `updated.displayName` | なし |
| `LANGUAGE_MODEL_TEAM_CHANGED` | LanguageModel | 更新結果に表示名があればそれ、無ければ `getLanguageModelNameForAudit` | 条件付き 1 回 |
| `IP_ALLOWLIST_CHANGE` | IPAllowlistEntry | 追加時 `entry.cidr`、削除時 `targetEntry.cidr`（`cidr` キーは許可外のため `resourceName` で渡す） | なし |
| `TEAM_MANAGEMENT`（削除） | Team | 削除**前**に `getTeamNameForAudit(teamId)` | 1 回 |
| `TEAM_MANAGEMENT`（メンバー追加・削除） | TeamMembership | `getUserLabelForAudit(userId)`。取得できなければ `userId` | 1 回 |
| `USER_MANAGEMENT`（更新） | User | `admin-users` 更新時は取得済みのユーザーがあればそれ、無ければ `getUserLabelForAudit`。`user-service.updateUserProfile` も同様 | 条件付き 1 回 |
| `SESSION_COMPLETED` | ReviewSession | 取得済みセッション（`changeSessionStatus` の結果）の `name` | なし |
| `SPEAKER_LABEL_CHANGED` | ReviewSession | `addSpeakerLabel` / `deleteSpeakerLabel` の更新後セッションの `name` | なし |
| `REVIEW_ASSIGNMENT_CHANGE` | ReviewSession | `joinSession` / `selfAssignSession` / `assignSession` の結果の `name`。含まれない場合のみ `getSessionNameForAudit` | 条件付き 1 回 |
| `SESSION_MANUAL_AGGREGATED` | ReviewSession | 取得済みセッションの `name`（`updateSessionStatus` の結果、または集約処理で読込済みのもの） | なし |

実装時に「結果に `name` が含まれるか」は各 Service の戻り値型を読んで確定する。含まれない場合のみ条件付きの追加読み取りに倒す。

**対象外（本機能では名前を付けない）**:

- `TEAM_ASSIGNMENT_CHANGE` / `REVIEW_ASSIGNMENT_CHANGE`（ReviewAssignment）: 複合 `resourceId` をフロントで分解表示する。名前取得には 2 リソース分の読み取りが必要で、費用対効果が低い。
- `CORRECTION_CONFIRMED` / `CONSENSUS_MANUAL_CONFIRM`: 修正対象に人が識別できる名称がない。
- `AUDIT_LOG_DELETED`: 固定値をフロントが説明文に置換する。
- `TRANSCRIPTION_JOB_STARTED`、`SESSION_REOPENED`、`USER_AUTO_PROVISIONED`、`LOGIN_FAILURE`: Req 5 の列挙外。`SESSION_REOPENED` は同じヘルパーで容易に追加できるためフォローアップ候補とする。既存の `resourceName`（`USER_AUTO_PROVISIONED` の email 等）は変更しない。

#### メタデータ保存の整合性

- `Metadata_Sanitizer` は変更しない（許可キーに `resourceName` を維持、他の名前系キーは追加しない。Req 6.1, 6.5）。1000 文字切り詰めも既存のまま（Req 5.13）。
- 既存の `filename` / `sessionName` / `name` / `displayName` は残してよいが保存されない。`resourceName` を同時に渡す（Req 6.2）。
- `AuditLog` のレスポンス形状は変更しない（Req 6.4）。

### 個人情報の扱い

- 監査ログはもともと Admin のみ閲覧可能であり、`USER_AUTO_PROVISIONED` / `admin-users` / `admin-sync-user` は既に `email` を `resourceName` として保存している。本機能はこの方針を拡張するだけで、閲覧権限は広げない。
- 新規追加する `USER_MANAGEMENT` 更新と `TeamMembership` では `displayName` を優先し、無い場合に限り `email` を使う。メールアドレスの保存を最小限に抑えるため。`TeamMembership` は取得失敗時に非 PII の `userId` へフォールバックする。
- 監査ログは TTL なしで保持されるため、ユーザー削除後も名前が残る。これは「リソース削除後も何に対する操作か追跡する」という要件の目的と表裏であり、消去が必要な場合は既存の Admin 操作（条件指定の監査ログ削除）で対応する。この点を PR 説明に記載する。
- 名前・メールをバックエンドのログに出力しない。フロントでは React のテキストノードとして描画し、HTML として解釈しない（Req 7.1）。
- 保存済みの名前は記録時点のスナップショットであり、その後のリネームは反映されない。

## Data Models

DynamoDB スキーマ・API は変更しない。`AuditLog.metadata` の `resourceName`（文字列、最大 1000 文字）を、より多くの `operationType` で埋めるだけである。

```typescript
// Stored (unchanged shape)
interface AuditLogRecord {
  logId: string; createdAt: string; actorUserId: string;
  actorRole: 'REVIEWER' | 'TEAM_LEADER' | 'ADMIN';
  operationType: AuditOperationType; resourceId: string; resourceType: string;
  metadata?: Record<string, string>; // may now include resourceName
}
```

過去ログ（`resourceName` なし）は `formatResourceDisplay` の「名前なし」分岐で「種別 + ID」表示になる（Req 4.1）。マイグレーションは不要。

## Error Handling

| 事象 | 挙動 |
|------|------|
| 名前取得の DynamoDB エラー・未存在 | `resolveResourceName` が `undefined` を返し、`resourceName` を省略して記録。元の操作は成功のまま、呼び出し元にエラーを返さない。英語でエラーログ（Req 5.11, 5.12） |
| `recordAuditLog` 自体の失敗 | 既存の挙動を変更しない |
| 名前が空・空白・非文字列 | `withResourceName` が省略。フロントは未設定として扱う |
| 名前が 1000 文字超 | サニタイザーが切り詰め |
| `metadata` が未定義・想定外の型 | フロントは例外を出さず「名前なし」として処理 |
| 未知の `resourceType` | 種別ラベルは `resourceType` の文字列をそのまま表示 |
| 複合 ID が 2 要素に分割できない | 分解せず「種別 + ID」にフォールバック |

新規 `AppError` を throw する経路は追加しないため、`ERROR_CODES` の追加とフロントのエラー翻訳キーの追加は不要（Req 8.4, 8.5 は「新規エラーを throw する場合」の条件付き要件であり、該当なし）。

## Testing Strategy

### Property-Based Tests（fast-check, `numRuns: 100`）

- `frontend/src/utils/audit-resource-display.property.test.ts`: Property 1〜8
- `backend/src/utils/audit-metadata.property.test.ts`: Property 10
- `backend/src/services/audit-resource-name-service.property.test.ts`: Property 9
- `backend/src/utils/metadata-sanitizer.property.test.ts`（既存があれば追記）: Property 11

各テストは `Feature: audit-log-resource-display, Property N: ...` 形式の describe 名と `**Validates: Requirements X.Y**` コメントを付ける。フロントのテストでは `translate` に「キーが辞書にあれば訳、無ければ fallback」を返すスタブを使う。

### Unit / Component Tests（example）

- `AuditLogViewer.test.tsx`（`MemoryRouter`、ja デフォルト、`vitest-axe` で違反ゼロ）: 名前あり・名前なし・複合値・固定値・未知種別・`metadata` 未定義・`<script>` を含む名前がテキストとして表示されること・矢印の `aria-hidden`・ID の `sr-only` ラベルと `title`・追加 `fetch` が呼ばれないこと・`MediaFile` の日本語ラベル「メディアファイル」
- `admin-i18n-keys.test.ts`: `auditLog.*` のキー集合が ja / en で一致、確認済み全 `resourceType` に `auditLog.resourceType.*` が存在
- バックエンド各 Service / Handler の単体テスト: Req 5 の operationType ごとに `recordAuditLog` が `metadata.resourceName` 付きで呼ばれること、名前取得を失敗させても操作が成功し `resourceName` が省略されること
- `audit-service.test.ts`: 対象 operationType の記録時に `sanitizeMetadata` 後も `resourceName` が残ること、サニタイザーの許可キー集合が不変であること、レスポンス形状が不変であること
- IaC / スタイル（折り返し、コントラスト、12px 以上）はプロパティテスト対象外。クラス名の存在確認に留める

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: 表示決定は全入力で全域関数

For any `resourceType`（空・未知を含む任意文字列）、any `resourceId`、and any `metadata`（`undefined`、`null`、任意の型の値を持つオブジェクトを含む）、`formatResourceDisplay` は例外を投げず、`ids` が配列である `ResourceDisplay` を返す。

**Validates: Requirements 4.1, 10.1**

### Property 2: 名前ありの主表示

For any 空でない `resourceType`（固定リソースを除く）and any 非空白文字を含む文字列 `resourceName`（前後に任意の空白を付与）、`primary` は `"{typeLabel}: {trim(resourceName)}"` に等しい。`TeamAssignment` / `ReviewAssignment` の複合 ID でも、名前は ID の分解表示より前（`primary`）に含まれる。

**Validates: Requirements 1.1, 3.6, 7.3, 10.3**

### Property 3: 無効な名前は未設定と同一

For any `resourceType` and `resourceId`、and any 無効な `resourceName`（空文字列、空白のみ、数値・真偽値・オブジェクト・配列などの非文字列）、その入力に対する `formatResourceDisplay` の結果は `resourceName` キーを持たない `metadata` の結果と等しい。

**Validates: Requirements 1.4, 7.2**

### Property 4: 名前なしは種別 + ID にフォールバックする

For any 空でない `resourceType`（固定リソースと複合 ID を除く）and any `resourceId`、`resourceName` が未設定のとき、`primary` は種別ラベルに等しく、`ids` は `[{ label: null, value: resourceId }]` に等しい。種別に翻訳キーが無い場合の種別ラベルは `resourceType` の文字列そのものである。

**Validates: Requirements 1.3, 2.3, 10.4**

### Property 5: 種別が空なら ID のみ

For any `resourceId` and any `metadata`、`resourceType` が空文字列または未定義のとき、`primary` は `null` で、`ids` は `[{ label: null, value: resourceId }]` に等しい。

**Validates: Requirements 4.3**

### Property 6: 複合 ID は 2 要素に分解される

For any コロンを含まない空でない文字列 `a` と `b`、`resourceType` が `TeamAssignment` のとき `ids` は `[{label: チームラベル, value: a}, {label: セッションラベル, value: b}]`、`ReviewAssignment` のとき先頭ラベルがユーザーラベルになる。

**Validates: Requirements 3.1, 3.2**

### Property 7: 分解できない複合 ID はフォールバックする

For any `resourceId` が「コロンで分割した結果が空でない 2 要素」でない文字列（コロン無し、3 要素以上、空要素を含む）、`TeamAssignment` / `ReviewAssignment` の `ids` は `[{ label: null, value: resourceId }]` に等しい。

**Validates: Requirements 3.3**

### Property 8: 固定リソースを除き ID 値から元の resourceId を復元できる

For any 入力（固定リソース `AuditLog` + `audit-logs` を除く）、`ids` の `value` を `:` で連結した文字列は元の `resourceId` に等しい。

**Validates: Requirements 10.2**

### Property 9: 名前取得の失敗は名前の省略に変換される

For any 取得関数（任意のエラーを throw する、`undefined` を返す、または任意の文字列を返す）、`resolveResourceName` は決して reject せず、throw した場合・`undefined` の場合は `undefined`、文字列を返した場合はその文字列を返す。

**Validates: Requirements 5.11, 5.12**

### Property 10: `withResourceName` は名前を保持し他のキーを壊さない

For any `metadata`（`undefined` を含む）and any 値 `name`、`name` が非空白文字を含む文字列なら結果の `resourceName` は `name.trim()` に等しく、そうでなければ `resourceName` キーを持たない。いずれの場合も元の `metadata` の他のキーはすべて保持され、入力オブジェクトは変更されない。

**Validates: Requirements 6.2, 5.11**

### Property 11: サニタイザーは resourceName を保持し 1000 文字で切り詰める

For any 非空の文字列 `name`、`sanitizeMetadata({ resourceName: name })` の `resourceName` は `name` の先頭 `min(1000, name.length)` 文字に等しい。

**Validates: Requirements 5.13, 6.1**
