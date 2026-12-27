# Bugfix Requirements Document

## Introduction

`frontend/`、`backend/`、`infra/` に、現在の呼び出し元を持たないコードと、保守性を下げる構造が残っている。
knip、`tsc --noUnusedLocals --noUnusedParameters`、`grep` による調査で次の項目を確認した。
`tsc` は 3 パッケージとも未使用のローカル変数・引数を報告していない。

**frontend**
- 本番コードから import されないファイル。
  - `components/SpeakerLabel.tsx`
  - `components/TranscriptionJobStatus.tsx`(`JobStatusPoller` が実際に使われている)
  - `services/auth-context.tsx`(テストの `vi.mock` 文字列でのみ参照)
  - `types/index.ts`
  - `types/media.ts`
- 未使用の依存 `@aws-amplify/ui-react`。
- 外部から参照されない `export` の関数・定数(9 件)と型(19 件)。

**backend**
- 定義のみで、本番コードにもテストにも参照がない関数。
  - `session-repository.ts` の `getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`claimSession`
  - `utils/deleted-sentinel.ts` の `isDeletedText`
  - `audit-resource-name-service.ts` の `getSessionNameForAudit`
- 未使用の依存 `@aws-sdk/client-ssm` と `@aws-sdk/cloudfront-signer`(`backend/src` に参照なし)。
- 外部から参照されない `export` の関数・定数(21 件)と型(19 件)。`types/index.ts` の 30 個以上の型 export を含む。
- 参照がテストにもなく、同名の別実装が混在している可能性があり、個別確認が必要な関数。
  - `listByUploader`、`isParticipant`、`getMonthPartitions`、`lookupCognitoUser`
  - `listPublishedScreenLines`、`getTranscriptTextForSession`
  - `getCorrectionHistoryCandidates`、`getReferenceCandidates`
  - `isSessionInScope`、`getSessionLastActivityAt`、`isUnassignedSession`
  - `resolveEligibleTeamIds`、`filterCompletedModels`、`checkModelNameDuplicate`

**infra**
- 非推奨の `CdnStackProps.rateLimitPerFiveMinutes` は、`bin/app.ts` とテストのどちらからも渡されていない。フォールバック分岐だけが残っている。
- `DEFAULT_OCR_CONCURRENCY`、`DEFAULT_PIPELINE_TIMEOUT_SECONDS`、`MIN_STALLED_THRESHOLD_DAYS`、`MAX_STALLED_THRESHOLD_DAYS` は、定義ファイル内でのみ参照されているが `export` されている。
- `api-stack.ts` に、コメントで「現在の呼び出し元なし」とされた `DELETE /admin/audit-logs` ルートが残っている。フロントエンドは `POST /admin/audit-logs/delete` を使う。
- `api-stack.ts` は約 1,580 行あり、Lambda 定義、ルート登録、インライン Custom Resource コードが 1 ファイルに集まっている。
- `CfnOutput` 54 件の利用先が確認できていない。

**リポジトリルート**
- `seed.spec.ts` が `e2e/` の外にある。

このスペックはリファクタリングである。アプリケーションの外部から観測できる振る舞いと、デプロイされるリソースは変えない。
削除や整理は、参照されていないことを確認できたものに限る。確認できない項目は残し、その旨を記録する。

knip は、CDK が PascalCase 名で生成する Lambda ハンドラ(`get-me.ts`、`get-segments.ts`、`score-update.ts` など)を「未使用ファイル」と誤検出する。これらは削除対象に含めない。

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN 開発者が `frontend/src` を読む THEN the system は、本番コードから import されないコンポーネント、サービス、型ファイルを含んでおり、実際に使われている `JobStatusPoller` や `SpeakerLabelEditor` と区別しにくい。
1.2 WHEN `frontend/` の依存関係をインストールする THEN the system は、参照されない `@aws-amplify/ui-react` を取り込む。
1.3 WHEN 開発者が `backend/src` の repository と service を読む THEN the system は、定義のみで呼び出し元がない関数(`getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`claimSession`、`isDeletedText`、`getSessionNameForAudit`)を含んでおり、現行の仕様と誤解しやすい。
1.4 WHEN `backend/` の依存関係をインストールする THEN the system は、参照されない `@aws-sdk/client-ssm` と `@aws-sdk/cloudfront-signer` を取り込む。
1.5 WHEN 開発者が `frontend/`、`backend/`、`infra/` の export を確認する THEN the system は、外部から参照されない関数・定数・型を `export` しており、公開 API に見える。利用してよいかどうかが判断できない。
1.6 WHEN `CdnStack` が WAF レート制限を決定する THEN the system は、どこからも渡されない非推奨の `rateLimitPerFiveMinutes` へフォールバックする分岐を保持している。
1.7 WHEN `/admin/audit-logs` の API ルートが合成される THEN the system は、呼び出し元がないレガシーな `DELETE /admin/audit-logs` ルートを公開し続ける。管理者向け削除エンドポイントの攻撃面が不必要に広がっている。
1.8 WHEN 開発者が `api-stack.ts` を変更する THEN the system は、約 1,580 行の単一ファイルの中で Lambda 定義、ルート登録、インライン Custom Resource コードを扱わせる。変更箇所の特定とレビューが難しい。
1.9 WHEN CloudFormation の出力を参照する THEN the system は、利用者が確認できない `CfnOutput` を 54 件出力している。不要な出力と必要な出力を区別できない。
1.10 WHEN 開発者がリポジトリルートを確認する THEN the system は、Playwright の `seed.spec.ts` を `e2e/` の外に置いており、E2E テストの配置規約(`structure.md`)から外れている。

### Expected Behavior (Correct)

2.1 WHEN 開発者が `frontend/src` を読む THEN the system SHALL 本番コードから参照されないコンポーネント、サービス、型ファイル(`SpeakerLabel.tsx`、`TranscriptionJobStatus.tsx` とそのテスト、`auth-context.tsx`、`types/index.ts`、`types/media.ts`)を含まない。ただし、削除前に参照がないことを再確認し、`accessibility.test.tsx` の `vi.mock('../services/auth-context')` など、削除対象を指す参照は同時に取り除く。
2.2 WHEN `frontend/` の依存関係をインストールする THEN the system SHALL `@aws-amplify/ui-react` を含まない。
2.3 WHEN 開発者が `backend/src` の repository と service を読む THEN the system SHALL 呼び出し元がないと確認できた関数(`getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`claimSession`、`isDeletedText`、`getSessionNameForAudit`)を含まない。
2.4 WHEN `backend/` の依存関係をインストールする THEN the system SHALL `@aws-sdk/client-ssm` と `@aws-sdk/cloudfront-signer` を含まない。
2.5 WHEN 開発者が export を確認する THEN the system SHALL 同一ファイル内でのみ使われる関数・定数・型の `export` を外し、全く使われないものは削除する。`backend/src/types/index.ts` のようにフロントエンド側と意図的に重複させている型定義は、規約(共有パッケージを作らない)に従い、別パッケージとの整合を壊さない。
2.6 WHEN 参照がテストにもない個別確認対象の関数が見つかる THEN the system SHALL 1 つずつ呼び出し元を確認し、真に未使用と確認できたものは削除し、確認できないものは残して理由を記録する。
2.7 WHEN `CdnStack` が WAF レート制限を決定する THEN the system SHALL `wafRegionalIpRateLimitPerFiveMinutes` のみを参照し、非推奨の `rateLimitPerFiveMinutes` プロパティとフォールバック分岐を持たない。`WafIpAllowlist` 側の `rateLimitPerFiveMinutes` プロパティは別のものとして維持する。
2.8 WHEN `/admin/audit-logs` の API ルートが合成される THEN the system SHALL 呼び出し元がないことを確認した上で `DELETE /admin/audit-logs` を公開せず、`POST /admin/audit-logs/delete` のみを提供する。
2.9 WHEN 開発者が `api-stack.ts` を変更する THEN the system SHALL Lambda 定義、ルート登録、インライン Custom Resource コードを責務ごとのファイルに分けて提供する。分割は `infra/lib/stacks/` と `infra/lib/constructs/` の既存構造の範囲で行う。
2.10 WHEN 削除候補の `CfnOutput` を判断する THEN the system SHALL 他スタック、スクリプト、E2E、運用手順のいずれからも参照されないことを確認できた出力のみを削除する。確認できない出力は残し、その旨を記録する。
2.11 WHEN 開発者がリポジトリルートを確認する THEN the system SHALL `seed.spec.ts` が `e2e/` にあるか、不要であれば削除されている。移動する場合は参照元(`e2e/` の設定やスクリプト)も同時に更新する。

### Unchanged Behavior (Regression Prevention)

3.1 WHEN ユーザーが画面を操作する THEN the system SHALL CONTINUE TO 同じ画面表示、同じ API 呼び出し、同じ i18n 表示(ja / en)を維持する。`SpeakerLabelEditor`、`SpeakerLabelManager`、`JobStatusPoller` は変更しない。
3.2 WHEN 各 API エンドポイントが呼ばれる THEN the system SHALL CONTINUE TO 同じ認可、同じレスポンス形状、同じエラーコードで処理する。`GET /admin/audit-logs` と `POST /admin/audit-logs/delete` を含む。
3.3 WHEN CDK が Lambda ハンドラを生成する THEN the system SHALL CONTINUE TO `get-me.ts`、`get-media-files.ts`、`get-segments.ts`、`get-session-detail.ts`、`score-update.ts`、`screen-text-*.ts`、`admin-sync-user.ts`、`post-segment-split.ts`、`post-segment-unsplit.ts` を含む全ハンドラを含める。
3.4 WHEN `wafRegionalIpRateLimitPerFiveMinutes` が指定される、または指定されない THEN the system SHALL CONTINUE TO 現在と同じ WAF レート制限値(既定 2000)を WebACL に設定する。
3.5 WHEN `screen-text-pipeline.ts` と `stalled-threshold.ts` が定数を使用する THEN the system SHALL CONTINUE TO 同じ値と同じ検証動作でパイプライン・閾値を構成する。
3.6 WHEN `api-stack.ts` の内容を分割する THEN the system SHALL CONTINUE TO 同じ論理 ID のリソース、同じ IAM 権限、同じルートを生成する。削除対象の `DELETE /admin/audit-logs` ルートを除き、`cdk diff --all` に差分が出ない。
3.7 WHEN 参照されている `CfnOutput` を評価する THEN the system SHALL CONTINUE TO それらの出力名と値を維持する。
3.8 WHEN `dev`、`staging`、`prod` のスタック構成(CloudFrontWafStack → FoundationStack → ApiStack → CdnStack → MonitoringStack)が合成される THEN the system SHALL CONTINUE TO 同じスタック依存順序と同じ環境別設定を保つ。
3.9 WHEN 各パッケージのテスト(`frontend` の vitest、`backend` の vitest、`infra` の vitest)を実行する THEN the system SHALL CONTINUE TO 削除対象を直接検証するテスト以外のすべてが成功する。`vitest-axe` の違反ゼロも維持する。
3.10 WHEN 各パッケージをビルドする(`frontend` の `tsc -b && vite build`、`backend` の `tsc -p tsconfig.build.json`、`infra` の `tsc`) THEN the system SHALL CONTINUE TO エラーなくビルドできる。
