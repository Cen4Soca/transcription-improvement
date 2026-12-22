# Reopen Session Confirmed Segments Locked Fix Bugfix Design

## Overview

「進行中に戻す」（`reopenSession`）はセッションのステータスだけを `IN_PROGRESS` に更新し、確定結果（`ConsensusResult` と Segment の `consensusStatus = 'CONFIRMED'` / `consensusText`）を残す（ポリシー A）。校閲画面は `consensusStatus === 'CONFIRMED'` のセグメントを読み取り専用にするため（`TranscriptionEditor.tsx` の `isConfirmed`）、差し戻し後もそれらのセグメントは、テキスト編集も話者変更もできない。さらに Consensus 集約の `saveConsensusResult` は既存の `ConsensusResult` を上書きしない条件付き書き込みなので、確定結果が残ると再確定もできない。

修正方針は、バックエンドの `reopenSession` に確定解除を追加することである。ユーザー決定は「確定を解除して再校閲できるようにする」。権限・スコープ・`COMPLETED` の検証が通った後に、セッション内の `ConsensusResult` をすべて削除し、`CONFIRMED` のセグメントを `UNDECIDED` に戻して `consensusText` を除去し、最後にセッションを `IN_PROGRESS` にする。フロントエンドの編集ロック（`force-confirm-consensus-display-fix` の仕様）と Consensus 集約ハンドラは変更しない。

### 主な決定

| 項目 | 決定 | 理由 |
|------|------|------|
| 修正箇所 | バックエンドの `reopenSession` | 原因は「差し戻したのに確定が残る」データ状態にある。画面側のロックだけを外すと、保存した Correction が `ConsensusResult` に反映されない矛盾が残る |
| 解除の範囲 | セッション内の `CONFIRMED` セグメントすべて | ユーザー決定 |
| 解除の内容 | `CONSENSUS#{segmentId}` を削除、Segment を `UNDECIDED` に更新、`consensusText` を REMOVE | 未確定セグメントと同じ状態に戻す。`CONFLICT` は確定結果を持たないため対象外 |
| 実行順序 | (1) `ConsensusResult` 削除 → (2) Segment 更新 → (3) セッションを `IN_PROGRESS` に更新 | 途中で失敗してもセッションは `COMPLETED` のままで、再実行で完了できる（べき等） |
| フロントエンド | コードは変更しない（確認メッセージの文言のみ更新） | 解除後のセグメントは `UNDECIDED` なので、既存の判定で編集可能になる |

### 影響範囲外（既知の事項）

- ランキング（ContributorScore）は `ConsensusResultConfirmed` イベントと確定済み Consensus を基に算出される。確定解除後のランキングは、再確定時の再計算で更新される。解除時にランキングを即時再計算する処理は追加しない。
- 差し戻し後に再確定されるのは、Correction が新たに保存されて集約条件（最低 Reviewer 数と閾値）を満たしたセグメント、または再度の強制集約を実行したセグメントである。既存の Correction だけでは自動では再集約されない。
- すでに校閲画面を開いている他のユーザーには、再読み込みするまで古い `CONFIRMED` 状態が表示される。

## Glossary

- **Bug_Condition (C)**: バグが発現する条件。`COMPLETED` のセッションを差し戻した結果、`IN_PROGRESS` のセッションに `CONFIRMED` のセグメントが残ること。
- **Property (P)**: 差し戻しが成功した後、そのセッションに `CONFIRMED` のセグメントも `ConsensusResult` も残らず、すべてのセグメントが未確定セグメントと同じ手順で再校閲できること。
- **Preservation**: 差し戻しを経ていないセッション、検証に失敗した差し戻し、確定結果以外のデータで、既存の挙動を変えないこと。
- **`reopenSession`**: `backend/src/services/session-service.ts` の関数。ADMIN / TEAM_LEADER が `COMPLETED` のセッションを `IN_PROGRESS` に戻す。
- **`ConsensusResult`**: 確定した正答を保存する DynamoDB アイテム（`PK = SESSION#{sessionId}`, `SK = CONSENSUS#{segmentId}`）。
- **`consensusStatus`**: Segment の集約状態。`UNDECIDED` / `CONFIRMED` / `CONFLICT`。
- **確定解除**: セッション内の `ConsensusResult` を削除し、`CONFIRMED` のセグメントを `UNDECIDED` に戻して `consensusText` を除去すること。
- **`isConfirmed`**: `frontend/src/components/TranscriptionEditor.tsx` の判定。`segment.consensusStatus === 'CONFIRMED'` のとき、そのセグメントの編集・候補・話者変更・修正前に戻す・ホバー候補のハンドラを `undefined` にする。セッションのステータスは参照しない。

## Bug Details

### Bug Condition

バグは、`COMPLETED` のセッションに `CONFIRMED` のセグメントがある状態で差し戻したときに発現する。`reopenSession` は `updateSessionStatus(sessionId, 'IN_PROGRESS')` だけを実行するため、確定結果が残る。校閲画面の `isConfirmed` はセッションのステータスを見ないので、`IN_PROGRESS` になっても編集を抑止し続ける。

```pascal
FUNCTION isBugCondition(input)
  INPUT: input = 差し戻しが成功したセッションの状態（reopen 実行後）
  OUTPUT: boolean

  RETURN input.session.status = 'IN_PROGRESS'
     AND (EXISTS segment IN input.segments WHERE segment.consensusStatus = 'CONFIRMED'
          OR EXISTS consensusResult IN input.consensusResults)
END FUNCTION
```

### Examples

- **テキスト編集不可（1.1 / 2.2）**: セッション内の 3 名の Reviewer の修正でセグメント 2 が `CONFIRMED` になり、セッションが `COMPLETED` になった。TEAM_LEADER が差し戻す。期待: セグメント 2 を編集できる。現状: 編集を開始できない。
- **話者変更不可（1.2 / 2.3）**: 同じ状態で、セグメント 2 の話者ラベルを変更しようとする。期待: 変更できる。現状: 話者変更の操作が提供されない。
- **再確定不可（1.4 / 2.5）**: 差し戻し後に Reviewer が別の Correction を保存し、集約条件を満たす。期待: 新しい `ConsensusResult` が保存され、再確定される。現状: `CONSENSUS#` が残っているため条件付き書き込みが失敗する。
- **確定解除されない場合の保存すべき挙動（3.2）**: 差し戻しを経ていない `IN_PROGRESS` のセッションで、強制確定した `CONFIRMED` のセグメントは、確定テキストを読み取り専用で表示する。
- **`CONFLICT`（3.8）**: `CONFLICT` のセグメントは確定結果を持たない。差し戻しで状態を変えない。

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**

- `COMPLETED` のセッションは、校閲画面で読み取り専用のままである（3.1）。
- 差し戻しを経ていない `IN_PROGRESS` / `PENDING` のセッションの `CONFIRMED` のセグメントは、確定テキストを読み取り専用で表示する（3.2）。
- `COMPLETED` でないセッションの差し戻しは 400（`SESSION_NOT_COMPLETED`）で、データを変更しない（3.3）。
- REVIEWER、または他チームの TEAM_LEADER の差し戻しは 403 で、データを変更しない（3.4）。
- 存在しないセッションは 404（3.5）。
- 差し戻しの成功時に、監査ログ `SESSION_REOPENED` を 1 件記録する（3.6）。
- Correction、参加者、割り当てチーム、セッション名を保持する（3.7）。
- `CONFLICT` / `UNDECIDED` のセグメントを変更しない（3.8）。
- 差し戻しを経ていないセッションで、Consensus 集約は既存の `ConsensusResult` を上書きしない（3.9）。

**Note:** 差し戻し後に成り立つべき挙動は Correctness Properties に定義する。

## Hypothesized Root Cause

1. **差し戻しがセッションのステータスしか更新しない**: `reopenSession` はポリシー A に従い、`consensusStatus` と `ConsensusResult` を保持する。この前提は、確定済みセグメントを読み取り専用にする仕様（`force-confirm-consensus-display-fix`）と、再校閲という差し戻しの目的を両立しない。
2. **編集ロックがセグメント単位で、セッションのステータスを参照しない**: `TranscriptionEditor` の `isConfirmed` は `consensusStatus` だけで判定する。`IN_PROGRESS` になっても `CONFIRMED` が残る限り、編集を抑止する。ReviewPage の `handleShortcutConfirmEdit`（`segment.consensusStatus === 'CONFIRMED'` で return）も同様である。
3. **`saveConsensusResult` が既存の `ConsensusResult` を上書きしない**: 条件式 `attribute_not_exists(PK) AND attribute_not_exists(SK)` により、`CONSENSUS#` が残っていると再確定が失敗する。これは要件 10.5（自動確定結果は変更しない）に由来する意図的な挙動で、変更しない。
4. **バックエンドは確定済みセグメントへの Correction を拒否しない**: `post-corrections` / `createCorrection` に `CONFIRMED` の検査はない。拒否は画面側だけで起きている（調査済み）。

## Correctness Properties

### Property 1: Bug Condition - 差し戻しは確定だけを解除し、それ以外を保持する

*For any* セッションの状態（`CONFIRMED` / `CONFLICT` / `UNDECIDED` が混在するセグメントの集合、各 `CONFIRMED` セグメントの `ConsensusResult`、任意の Correction・参加者・割り当てチーム・セッション名）で、`COMPLETED` のセッションを権限のあるユーザーが差し戻した後、次がすべて成り立つ。

- セッションのステータスは `IN_PROGRESS` である
- どのセグメントも `consensusStatus = 'CONFIRMED'` ではなく、`consensusText` を持たない
- `CONSENSUS#` のアイテムが 1 件も残らない
- 差し戻し前に `CONFLICT` または `UNDECIDED` だったセグメントは、状態が変わらない
- Correction、参加者、割り当てチーム、セッション名は変わらない

**Validates: Requirements 2.1, 3.7, 3.8**

### Property 2: Bug Condition - 確定解除はべき等で、途中失敗しても再実行で完了する

*For any* セッションの状態と、確定解除の任意の書き込み位置（`ConsensusResult` の削除、Segment の更新、セッションステータスの更新）に挿入した失敗で、次が成り立つ。

- 失敗した呼び出しの後、セッションのステータスは `COMPLETED` のままである
- 続けて失敗なしで差し戻しを再実行すると、最終状態は失敗なしで 1 回実行した場合の最終状態と等しい
- 完了後にもう一度 `clearSessionConsensus` を実行しても、状態は変わらない

**Validates: Requirements 2.7**

### Property 3: Preservation - 検証に失敗した差し戻しはデータを変更しない

*For any* セッションの状態と、拒否される呼び出し（ステータスが `COMPLETED` 以外、REVIEWER、他チームの TEAM_LEADER のいずれか）で、`reopenSession` は対応するエラー（400 / 403）を返し、`ConsensusResult`、Segment、セッションのステータスを 1 件も書き換えない。

**Validates: Requirements 3.3, 3.4**

## Fix Implementation

### Changes Required

根本原因分析が正しいと仮定した変更:

**新規ファイル**: `backend/src/repositories/consensus-repository.ts`

Consensus に関する DynamoDB アクセスを集約する新しいリポジトリ（1 ドメイン 1 ファイル）。

```typescript
/**
 * Remove every confirmed consensus from a session so it can be re-reviewed.
 *
 * 1. Delete all ConsensusResult items (PK=SESSION#{sessionId}, SK begins_with CONSENSUS#).
 * 2. For each Segment with consensusStatus = 'CONFIRMED', SET consensusStatus = 'UNDECIDED',
 *    updatedAt = now and REMOVE consensusText.
 *
 * Idempotent: running it again on a partially cleared session finishes the remaining items.
 * CONFLICT / UNDECIDED segments and all Correction items are not touched.
 */
export async function clearSessionConsensus(
  sessionId: string
): Promise<{ deletedConsensusCount: number; resetSegmentCount: number }>;
```

- どちらの Query も `LastEvaluatedKey` でページングする。
- `ConsensusResult` の削除は `BatchWriteCommand`（25 件ずつ）。`UnprocessedItems` は残りがなくなるまで再試行する。
- Segment の取得は `PK = SESSION#{sessionId} AND begins_with(SK, 'SEGMENT#')` に `FilterExpression: consensusStatus = :confirmed` を付ける。
- Segment の更新は `UpdateCommand`。`SK` は `startTime` を含むため、Query で取得したアイテムの `PK` / `SK` をそのまま使う。条件式 `consensusStatus = :confirmed` を付ける。条件が満たされない場合（並行する別の更新で既に変わっている場合）は、失敗として扱わずスキップする。
- DynamoDB クライアントは `utils/dynamodb-client.js` の `docClient` と `TABLE_NAME` を使う。

**変更ファイル**: `backend/src/services/session-service.ts`（`reopenSession`）

```typescript
// 既存の権限・スコープ・COMPLETED 検証の後
await clearSessionConsensus(sessionId);               // 追加
return updateSessionStatus(sessionId, 'IN_PROGRESS'); // 既存（最後に実行）
```

JSDoc の「Policy A」の説明を、確定解除を行う内容に更新する。`VALID_STATUS_TRANSITIONS` と `changeSessionStatus` は変更しない。

**変更ファイル**: `frontend/src/i18n/locales/{ja,en}/review.json`（`reopen.confirmMessage`）

現在の文言は「確定済みの結果は保持されます」と説明していて、動作と食い違う。ja / en 両方を更新する（キー集合は一致させる）。

- ja: 「このセッションを進行中に戻します。確定済みの結果は解除され、再度校閲できるようになります。実行してよろしいですか。」
- en: "This will return the session to in progress. Confirmed results will be cleared so the segments can be reviewed again. Do you want to continue?"

**変更なし**:

| 対象 | 理由 |
|------|------|
| `backend/src/handlers/post-session-reopen.ts` | レスポンスと監査ログの契約は変わらない |
| `backend/src/handlers/consensus-aggregation.ts` | `ConsensusResult` が無ければ保存できる。要件 3.9 の挙動を維持する |
| `frontend/src/components/TranscriptionEditor.tsx`、`ReviewPage.tsx` | 確定済みの読み取り専用判定は維持する（要件 3.2）。解除後のセグメントは `UNDECIDED` なので編集できる |
| `frontend/src/components/SessionReopenControls.tsx` | 文言は i18n リソースで差し替える |

### 処理の流れ

```mermaid
sequenceDiagram
  participant UI as SessionReopenControls
  participant H as post-session-reopen handler
  participant S as session-service.reopenSession
  participant R as consensus-repository
  participant SR as session-repository
  participant DB as DynamoDB

  UI->>H: POST /sessions/{id}/reopen
  H->>S: reopenSession(user, sessionId)
  S->>SR: getSessionById
  S->>S: 権限・スコープ・COMPLETED 検証
  S->>R: clearSessionConsensus(sessionId)
  R->>DB: Query CONSENSUS# → BatchWrite Delete
  R->>DB: Query SEGMENT# (CONFIRMED) → Update UNDECIDED, REMOVE consensusText
  S->>SR: updateSessionStatus(IN_PROGRESS)
  H->>H: recordAuditLog(SESSION_REOPENED)
  H-->>UI: 200 { sessionId, status }
```

### Error Handling

| 状況 | 結果 |
|------|------|
| セッションが存在しない | 404 `SESSION_NOT_FOUND`。データ変更なし |
| REVIEWER、または他チームの TEAM_LEADER | 403。データ変更なし |
| セッションが `COMPLETED` でない | 400 `SESSION_NOT_COMPLETED`。データ変更なし |
| `clearSessionConsensus` が途中で失敗 | 例外を伝播し 500。セッションは `COMPLETED` のまま。再実行で残りを解除する |
| 確定解除の後で `updateSessionStatus` が失敗 | 500。確定は解除済みだがセッションは `COMPLETED` のまま。再実行は `clearSessionConsensus` が 0 件で終わり、ステータス更新だけが行われる |

新しいエラーコードは追加しない。確定解除の途中で失敗したセッションは `COMPLETED` のままなので、校閲画面では引き続き読み取り専用で表示される。

## Testing Strategy

### Validation Approach

二段階で行う。まず、未修正コード上でバグを再現する反例を顕在化させる。次に、修正後に確定が解除されること、保存すべき挙動が変わらないことを検証する。バックエンドは Vitest + fast-check、フロントエンドは Vitest + React Testing Library + vitest-axe。

### Exploratory Bug Condition Checking

**Goal**: 修正実装前に、バグを示す反例を顕在化させる。根本原因分析（差し戻しが確定結果を残す）を確認する。反証された場合は再仮説を立てる。

**Test Plan**: `reopenSession` を、DynamoDB を模したインメモリのフェイクに対して実行する。`CONFIRMED` のセグメントと `ConsensusResult` を持つ `COMPLETED` のセッションを用意し、差し戻し後の状態を確認する。

**Test Cases**:
1. **確定が残る**: 差し戻し後に `CONFIRMED` のセグメントと `CONSENSUS#` が残る（未修正コードで失敗する）。
2. **編集ロックが残る**: 差し戻し後のセグメント（`CONFIRMED`）を `TranscriptionEditor` に渡すと、編集・話者変更のハンドラが `undefined` になる（未修正データでの再現）。
3. **再確定できない**: `CONSENSUS#` が残った状態で `saveConsensusResult` を実行すると、条件付き書き込みが失敗する。

**Expected Counterexamples**: 差し戻し後も `consensusStatus = 'CONFIRMED'` と `consensusText` が残る。

### Fix Checking

**Goal**: Bug Condition が成立するすべての入力に対し、修正後の `reopenSession` が期待挙動を満たすことを検証する。

```pascal
FOR ALL input WHERE isBugCondition(reopen'(input)) DO
  result ← reopenSession'(input)
  ASSERT result.session.status = 'IN_PROGRESS'
  ASSERT NO segment IN result.segments WHERE segment.consensusStatus = 'CONFIRMED'
  ASSERT result.consensusResults IS EMPTY
END FOR
```

### Preservation Checking

**Goal**: Bug Condition が成立しない入力（検証に失敗した差し戻し、確定結果以外のデータ、差し戻しを経ていないセッション）で、挙動が修正前と同一であることを検証する。

```pascal
FOR ALL input WHERE NOT isBugCondition(input) DO
  ASSERT reopenSession(input) = reopenSession'(input)
END FOR
```

**Test Plan**: 未修正コードで拒否パターンとデータ保持の挙動を観察し、同じ結果になることをプロパティテストで確認する。

**Test Cases**:
1. **拒否パターンの保存（3.3、3.4、3.5）**: `COMPLETED` 以外、REVIEWER、他チームの TEAM_LEADER、存在しないセッションで、エラーが返りデータが変わらない。
2. **確定結果以外の保存（3.7、3.8）**: Correction、参加者、チーム、名前、`CONFLICT` / `UNDECIDED` のセグメントが変わらない。
3. **画面の読み取り専用の保存（3.1、3.2）**: `COMPLETED` のセッションは読み取り専用のまま。差し戻しを経ていない `CONFIRMED` のセグメントは読み取り専用のまま。
4. **集約の上書き禁止の保存（3.9）**: `ConsensusResult` が存在するとき、`saveConsensusResult` は上書きしない。

### Unit Tests

- `consensus-repository.test.ts`: ページング、`UnprocessedItems` の再試行、Segment 更新の条件式、`CONFLICT` / `UNDECIDED` を更新しないこと。
- `session-service.test.ts`: `reopenSession` が `clearSessionConsensus` を `updateSessionStatus` より前に呼ぶこと。検証失敗時に `clearSessionConsensus` を呼ばないこと。
- フロントエンド: 差し戻し後のセグメント（`UNDECIDED`）で、編集、話者変更、修正候補、修正前に戻す、ホバー候補が有効になること。`CONFIRMED` のセグメントでは無効のままであること。`COMPLETED` では読み取り専用であること。
- `SessionReopenControls` の確認メッセージが新しい文言を表示すること。全コンポーネントテストで `expect(container).toHaveNoViolations()`（vitest-axe）を含める。

### Property-Based Tests

fast-check、各 100 回以上。インメモリのフェイクで DynamoDB のリポジトリ層を置き換える。

- Property 1: セグメントの状態（`CONFIRMED` / `CONFLICT` / `UNDECIDED`）、`ConsensusResult`、Correction、参加者をランダム生成し、差し戻し後の不変条件を検証する。ファイル: `backend/src/services/session-service.reopen.property.test.ts`。
- Property 2: 書き込み位置ごとに失敗を注入し、再実行で最終状態が一致すること、`clearSessionConsensus` の 2 回目の実行で状態が変わらないことを検証する。ファイル: `backend/src/repositories/consensus-repository.property.test.ts`。
- Property 3: 拒否される呼び出しをランダム生成し、書き込みが 1 回も行われないことを検証する。ファイル: `backend/src/services/session-service.reopen.property.test.ts`。

describe 名は `Feature: reopen-session-confirmed-segments-locked-fix, Property N: ...` とし、docstring に `**Validates: Requirements X.Y**` を記載する。

### Integration Tests

LocalStack を使う `backend/src/__tests__/integration/reopen-session-reconfirm.integration.test.ts`:

- 確定済みのセッションを差し戻し → Correction を保存 → 集約を実行 → 新しい `ConsensusResult` が保存され、`CONFIRMED` と新しい `consensusText` になること（要件 2.5）。
- 差し戻しを経ていないセッションで、既存の `ConsensusResult` が上書きされないこと（要件 3.9）。
