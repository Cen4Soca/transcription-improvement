# Implementation Plan

## Overview

差し戻し（`reopenSession`）で確定を解除し、差し戻したセッションの全セグメントを再校閲できるようにする。順序は、探索テスト、保存テスト、修正、回帰確認とする。

## Tasks

- [x] 1. バグ条件の探索テストを書く（修正前のコードで失敗させる）
  - [x] 1.1 Property 1 の探索用プロパティテストを書く
    - **Property 1: Bug Condition - 差し戻しは確定だけを解除し、それ以外を保持する**
    - **重要**: このテストは未修正コードで実行し、失敗することを確認する。失敗がバグの存在を示す
    - 修正前にテストを直したり、コードを直したりしない。失敗したら記録する
    - `backend/src/services/session-service.reopen.property.test.ts` に作成する。DynamoDB を模したインメモリのフェイクで `reopenSession` を実行する
    - fast-check で、`CONFIRMED` / `CONFLICT` / `UNDECIDED` が混在するセグメントの集合、`ConsensusResult`、Correction、参加者、割り当てチーム、セッション名をランダム生成する（`numRuns: 100`）
    - 差し戻し後に、セッションが `IN_PROGRESS`、`CONFIRMED` のセグメントなし、`consensusText` なし、`CONSENSUS#` なし、`CONFLICT` / `UNDECIDED` のセグメント不変、Correction・参加者・チーム・名前不変を検証する
    - describe 名は `Feature: reopen-session-confirmed-segments-locked-fix, Property 1: ...`、docstring に `**Validates: Requirements 2.1, 3.7, 3.8**` を記載する
    - 期待される結果: 未修正コードで失敗する（反例: 差し戻し後も `CONFIRMED` と `consensusText`、`CONSENSUS#` が残る）
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1_

- [x] 2. 保存テストを書く（修正前のコードで成功させる。修正の前に行う）
  - [x] 2.1 Property 3 の保存用プロパティテストを書く
    - **Property 3: Preservation - 検証に失敗した差し戻しはデータを変更しない**
    - **重要**: 観察優先の方法に従う。未修正コードで拒否パターンの挙動を観察してから、その挙動を表すテストを書く
    - `backend/src/services/session-service.reopen.property.test.ts` に追加する。ステータスが `COMPLETED` 以外、REVIEWER、他チームの TEAM_LEADER をランダム生成し、400 / 403 のエラーと、書き込みが 1 回も行われないことを検証する（`numRuns: 100`）
    - describe 名は `Feature: reopen-session-confirmed-segments-locked-fix, Property 3: ...`、docstring に `**Validates: Requirements 3.3, 3.4**` を記載する
    - 期待される結果: 未修正コードで成功する（保存すべき挙動の確認）
    - _Requirements: 3.3, 3.4_

  - [x] 2.2 フロントエンドの保存テスト（例示）を書く
    - `TranscriptionEditor` / `ReviewPage` の既存テストの隣に追加する。`COMPLETED` のセッションが読み取り専用で通知が出ること、差し戻しを経ていない `IN_PROGRESS` のセッションで `CONFIRMED` のセグメントが確定テキストの読み取り専用で表示され、編集・話者変更・候補・修正前に戻す・ホバー候補が無効なことを検証する
    - `expect(container).toHaveNoViolations()`（vitest-axe）を含める
    - 期待される結果: 未修正コードで成功する
    - _Requirements: 3.1, 3.2_

  - [x] 2.3 Consensus 集約の上書き禁止の保存テストを書く
    - `backend/src/handlers/consensus-aggregation.test.ts` に追加する。既存の `ConsensusResult` がある場合に `PutCommand` の条件式（`attribute_not_exists(PK) AND attribute_not_exists(SK)`）が付いていること、条件違反時に上書きされないことを検証する
    - 期待される結果: 未修正コードで成功する
    - _Requirements: 3.9_

- [x] 3. 差し戻し時の確定解除を実装する
  - [x] 3.1 `consensus-repository.ts` を作成する
    - `backend/src/repositories/consensus-repository.ts` に `clearSessionConsensus(sessionId)` を実装する（`docClient` と `TABLE_NAME` は `utils/dynamodb-client.js` から import、相対 import は `.js` 拡張子）
    - `CONSENSUS#` のアイテムを `LastEvaluatedKey` でページングして取得し、`BatchWriteCommand` で 25 件ずつ削除する。`UnprocessedItems` は残りがなくなるまで再試行する
    - `SEGMENT#` のうち `consensusStatus = 'CONFIRMED'` のものを Query（`FilterExpression`、ページング）し、`UpdateCommand` で `consensusStatus = 'UNDECIDED'`、`updatedAt` を設定し、`consensusText` を REMOVE する。条件式 `consensusStatus = :confirmed` を付け、条件違反はスキップする
    - 戻り値は `{ deletedConsensusCount, resetSegmentCount }`。JSDoc にべき等であることと対象外のデータ（`CONFLICT` / `UNDECIDED`、Correction）を記載する
    - _Bug_Condition: isBugCondition(input) where input.session.status = 'IN_PROGRESS' AND (EXISTS CONFIRMED segment OR EXISTS ConsensusResult)_
    - _Expected_Behavior: ConsensusResult 削除、CONFIRMED を UNDECIDED に更新、consensusText 除去（Property 1）_
    - _Preservation: CONFLICT / UNDECIDED のセグメント、Correction は変更しない_
    - _Requirements: 2.1, 2.7, 3.7, 3.8_

  - [x] 3.2 `reopenSession` に確定解除を組み込む
    - `backend/src/services/session-service.ts` の `reopenSession` で、`COMPLETED` の検証の後、`updateSessionStatus(sessionId, 'IN_PROGRESS')` の前に `await clearSessionConsensus(sessionId)` を呼ぶ
    - 検証に失敗した場合は `clearSessionConsensus` を呼ばない
    - JSDoc の「Policy A」の説明を、確定解除を行う内容に更新する。`VALID_STATUS_TRANSITIONS` と `changeSessionStatus` は変更しない
    - _Bug_Condition: isBugCondition(input)_
    - _Expected_Behavior: 差し戻し後に CONFIRMED と ConsensusResult が残らない（Property 1）_
    - _Preservation: 400 / 403 / 404 の拒否とデータ不変（Property 3）_
    - _Requirements: 2.1, 2.7, 3.3, 3.4, 3.5_

  - [x] 3.3 差し戻し確認メッセージの文言を更新する
    - `frontend/src/i18n/locales/ja/review.json` と `en/review.json` の `reopen.confirmMessage` を、確定が解除されて再度校閲できる旨の文言に更新する（ja / en のキー集合は一致させる）
    - `SessionReopenControls` の既存テストが旧文言を直書きしていれば、翻訳キー経由の期待値に直す
    - _Requirements: 2.1_

  - [x] 3.4 探索テストが成功することを確認する
    - **Property 1: Expected Behavior - 差し戻しは確定だけを解除し、それ以外を保持する**
    - **重要**: タスク 1.1 のテストを再実行する。新しいテストは書かない
    - 実行: `cd backend && npx vitest --run src/services/session-service.reopen.property.test.ts`
    - 期待される結果: 成功する（バグが修正されたことの確認）
    - _Requirements: 2.1, 3.7, 3.8_

  - [x] 3.5 保存テストが引き続き成功することを確認する
    - **Property 3: Preservation - 検証に失敗した差し戻しはデータを変更しない**
    - **重要**: タスク 2.1、2.2、2.3 のテストを再実行する。新しいテストは書かない
    - 期待される結果: すべて成功する（回帰がないことの確認）
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.9_

  - [x]* 3.6 Property 2 のプロパティテストを書く
    - **Property 2: Bug Condition - 確定解除はべき等で、途中失敗しても再実行で完了する**
    - `backend/src/repositories/consensus-repository.property.test.ts` に作成する。`ConsensusResult` の削除、Segment の更新、セッションステータスの更新の各書き込み位置に失敗を注入する
    - 失敗後にセッションが `COMPLETED` のままであること、失敗なしで再実行した最終状態が 1 回実行した場合と等しいこと、`clearSessionConsensus` を 2 回実行しても状態が変わらないことを検証する（`numRuns: 100`）
    - describe 名は `Feature: reopen-session-confirmed-segments-locked-fix, Property 2: ...`、docstring に `**Validates: Requirements 2.7**` を記載する
    - _Requirements: 2.7_

  - [x]* 3.7 バックエンドの単体テストを追加する
    - `backend/src/repositories/consensus-repository.test.ts`: ページング、`UnprocessedItems` の再試行、Segment 更新の条件式と条件違反のスキップ、`CONFLICT` / `UNDECIDED` を更新しないこと
    - `backend/src/services/session-service.test.ts`: `reopenSession` が `clearSessionConsensus` を `updateSessionStatus` の前に呼ぶこと、検証失敗時に呼ばないこと
    - _Requirements: 2.1, 2.7, 3.3, 3.4_

  - [x]* 3.8 フロントエンドの単体テストを追加する
    - 差し戻し後のセグメント（`UNDECIDED`、`consensusText` なし）で、テキスト編集の開始・確定・キャンセル、話者変更、修正候補、修正前に戻す、ホバー候補が有効になることを検証する
    - 解除後のセグメントの表示テキストが、個人 Correction の最新 `afterText`、無ければ `originalText` の順で解決されることを検証する
    - `SessionReopenControls` の確認メッセージが新しい文言を表示することを検証する
    - すべてのテストで `expect(container).toHaveNoViolations()`（vitest-axe）を含める
    - _Requirements: 2.2, 2.3, 2.4, 2.6_

- [x]* 4. 統合テストを書く
  - `backend/src/__tests__/integration/reopen-session-reconfirm.integration.test.ts` を作成する（LocalStack が必要）
  - 確定済みのセッションを差し戻し → Correction を保存 → 集約を実行 → 新しい `ConsensusResult` が保存され、セグメントが `CONFIRMED` と新しい `consensusText` になることを検証する
  - 差し戻しを経ていないセッションで、既存の `ConsensusResult` が上書きされないことを検証する
  - _Requirements: 2.5, 3.9_

- [x] 5. チェックポイント: すべてのテストが成功することを確認する
  - `cd backend && npx vitest --run`、`cd frontend && npx vitest --run` を実行し、すべて成功することを確認する
  - 疑問点があれば、ユーザーに確認する
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_

- [x] 6. 関連する軽微な不具合を修正する（仕様外）
  - [x] 6.1 バックエンドの未使用 import を削除する
    - `backend/src/services/screen-text-pipeline-service.ts` の未使用の `readdir` import を削除する（TS6133）
    - `cd backend && npx tsc --noEmit` がエラーなしで終わることを確認する

  - [x] 6.2 修正候補ポップアップの aria 違反を直す
    - `TranscriptionEditor.tsx` で `role="list"` の直下に `role="dialog"` のポップアップが描画され、axe の `aria-required-children` に違反する。見た目と挙動を変えずに、list の子が有効になるよう直す
    - ポップアップを開いた後にも `toHaveNoViolations()` を実行するテストを追加する

  - [x] 6.3 ダウンロードパネルの見出しレベルを直す
    - 「修正後 Transcription ダウンロード」の `h3` が `heading-order` に違反する。見出し階層が飛ばないようにレベルを直し、スタイルは変えない
    - 該当パネルで axe を実行するテストを追加する

  - [x] 6.4 全テストと型チェックを実行する
    - backend / frontend それぞれで `npx tsc --noEmit` と `npx vitest --run` を実行し、成功することを確認する

## Notes

- タスクは上から順に実行する。1（探索テスト）は未修正コードで失敗し、2（保存テスト）は未修正コードで成功する状態で終える。その後に 3 で修正し、同じテストが成功することを確認する。
- `*` を付けたタスクは任意。ただし 3.6 は Property 2 の唯一のテストなので、べき等性と再実行の保証を確認したい場合は実施する。
- 統合テスト（4）には LocalStack が必要（`npx vitest --run --config vitest.integration.config.ts`）。
- 実装時の注意: 相対 import は `.js` 拡張子、`import type` の使用、named export のみ、エラーは `AppError` のファクトリで throw する。
