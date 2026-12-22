# Bugfix Requirements Document

## Introduction

完了（COMPLETED）したセッションを ADMIN / TEAM_LEADER が「進行中に戻す」（`POST /sessions/{sessionId}/reopen`）と、セッションのステータスは `IN_PROGRESS` になる。しかし、校閲画面（ReviewPage）でセグメントのテキスト修正も話者の修正もできない。

原因は、差し戻しがセッションのステータスしか更新せず（ポリシー A）、各セグメントの `consensusStatus = 'CONFIRMED'`、`consensusText`、および `ConsensusResult` レコードをそのまま残すことにある。校閲画面は `consensusStatus === 'CONFIRMED'` のセグメントを確定済みとして読み取り専用にする（`force-confirm-consensus-display-fix` で導入した仕様）。この判定はセッションのステータスを参照しない。そのため、差し戻し後も、確定済みだったセグメントは編集操作（テキスト編集、修正候補、修正前に戻す、話者変更、ホバー候補）をすべて受け付けない。

また、バックエンドの Consensus 集約は `ConsensusResult` が存在する場合に上書きしない（条件付き書き込み）。確定結果が残っている限り、再校閲しても再確定できない。

用語の前提:
- **差し戻し**: COMPLETED のセッションを IN_PROGRESS に戻す操作（`reopenSession`）。
- **確定済みセグメント**: `consensusStatus` が `CONFIRMED` のセグメント。`ConsensusResult`（`SK = CONSENSUS#{segmentId}`）と `consensusText` を持つ。
- **確定解除**: 確定済みセグメントの `ConsensusResult` を削除し、セグメントの `consensusStatus` を `UNDECIDED` に戻して `consensusText` を除去すること。

## Bug Analysis

### Current Behavior (Defect)

差し戻しは `updateSessionStatus(sessionId, 'IN_PROGRESS')` のみを実行し、確定結果を残す。校閲画面は残った `CONFIRMED` を理由に、差し戻し後のセグメントを編集不可にする。

1.1 WHEN ADMIN または TEAM_LEADER が COMPLETED のセッションを差し戻し、校閲画面を開いて `CONFIRMED` のセグメントのテキストを編集しようとする THEN the system は編集を開始できない（`onStartEdit` / `onUpdateText` / `onConfirm` / `onCancel` が無効のまま）

1.2 WHEN 差し戻したセッションの校閲画面で `CONFIRMED` のセグメントの話者ラベルを変更しようとする THEN the system は話者変更を受け付けない（`onSpeakerChange` が無効のまま）

1.3 WHEN 差し戻したセッションの校閲画面で `CONFIRMED` のセグメントに対し、修正候補の要求、修正前に戻す、ホバー候補のいずれかを操作しようとする THEN the system はそれらの操作を提供しない

1.4 WHEN 差し戻し後に、いずれかの Reviewer が `CONFIRMED` だったセグメントの Correction を保存できたとしても THEN the system は残存する `ConsensusResult` を上書きせず、`consensusText` も更新しないため、再集約で新しい結果に確定できない

1.5 WHEN 差し戻したセッションを校閲画面で開く THEN the system は確定時の `consensusText` を表示したままにし、再校閲の対象であることをユーザーに示さない

### Expected Behavior (Correct)

差し戻しは、セッションのステータス更新に加えて確定を解除する。解除後のセグメントは、未確定セグメントと同じ手順で再校閲できる。

2.1 WHEN ADMIN または TEAM_LEADER が COMPLETED のセッションを差し戻す THEN the system SHALL そのセッションの全セグメントについて、`ConsensusResult` を削除し、`consensusStatus` を `UNDECIDED` に戻し、`consensusText` を除去したうえで、セッションのステータスを `IN_PROGRESS` に更新する

2.2 WHEN 差し戻したセッションの校閲画面で、確定を解除したセグメントのテキストを編集する THEN the system SHALL 編集の開始、更新、確定、キャンセルを受け付け、Correction を保存する

2.3 WHEN 差し戻したセッションの校閲画面で、確定を解除したセグメントの話者ラベルを変更する THEN the system SHALL 話者変更を受け付け、`SPEAKER` の Correction を保存する

2.4 WHEN 差し戻したセッションの校閲画面で、確定を解除したセグメントに対し、修正候補の要求、修正前に戻す、ホバー候補を操作する THEN the system SHALL 未確定セグメントと同じく操作を受け付ける

2.5 WHEN 確定を解除したセグメントに対する Correction が保存され、Consensus 集約の条件（最低 Reviewer 数、閾値）を満たす THEN the system SHALL 新しい `ConsensusResult` を保存し、セグメントを `CONFIRMED` と新しい `consensusText` で再確定する

2.6 WHEN 差し戻したセッションの校閲画面を開く THEN the system SHALL 確定を解除したセグメントの表示テキストを、ログイン中の Reviewer の個人 Correction の最新 `afterText`、無ければ `originalText` の順で解決して表示する

2.7 WHEN 差し戻しの確定解除が途中で失敗する THEN the system SHALL セッションのステータスを `COMPLETED` のままにしてエラーを返し、同じ差し戻しを再実行すると残りの確定を解除して完了できる状態にする

### Unchanged Behavior (Regression Prevention)

3.1 WHEN セッションが `COMPLETED` のまま校閲画面を開く THEN the system SHALL CONTINUE TO 校閲画面を読み取り専用にし、読み取り専用の通知を表示する

3.2 WHEN セッションが `IN_PROGRESS` または `PENDING` で、セグメントが `CONFIRMED` である（強制確定や自動集約で確定した直後など、差し戻しを経ていない） THEN the system SHALL CONTINUE TO そのセグメントを確定テキスト（`consensusText`）で読み取り専用として表示する

3.3 WHEN 差し戻し対象のセッションが `COMPLETED` でない THEN the system SHALL CONTINUE TO 400（`SESSION_NOT_COMPLETED`）を返し、`ConsensusResult` もセグメントも変更しない

3.4 WHEN REVIEWER が差し戻しを要求する、または TEAM_LEADER が自チーム以外のセッションの差し戻しを要求する THEN the system SHALL CONTINUE TO 403 を返し、`ConsensusResult` もセグメントも変更しない

3.5 WHEN セッションが存在しない THEN the system SHALL CONTINUE TO 404 を返す

3.6 WHEN 差し戻しが成功する THEN the system SHALL CONTINUE TO 監査ログに `SESSION_REOPENED` を 1 件記録する

3.7 WHEN 差し戻しを実行する THEN the system SHALL CONTINUE TO 既存の Correction（`CORRECTION#`）、参加者、割り当てチーム、セッション名など、確定結果以外のデータを保持する

3.8 WHEN `CONFLICT` または `UNDECIDED` のセグメントを持つセッションを差し戻す THEN the system SHALL CONTINUE TO それらのセグメントの状態を変更しない（`CONFLICT` は確定結果を持たないため解除対象外）

3.9 WHEN 差し戻しを経ていないセッションで Consensus 集約が `ConsensusResult` の既存レコードに出会う THEN the system SHALL CONTINUE TO 既存の確定結果を上書きしない（要件 10.5: 自動確定結果は変更しない）
