# Implementation Plan

## Overview

`frontend/`、`backend/`、`infra/` の未使用コード・未使用依存・肥大化した `api-stack.ts` を、外部の振る舞いを変えずに取り除く。
順序は、(1) 修正前に未使用であることを示す検証を作る、(2) 修正前に保存する基準を取得する、(3) 修正する、(4) 回帰を確認する、の順とする。
修正は低リスクなものから進め、各段階でテストとビルドを通す。

## Tasks

- [x] 1. バグ条件の探索テストを作成する(修正前のコードで失敗する)
  - [x] 1.1 未使用要素を検出する静的検査を追加する
    - 各パッケージで knip の実行手順を整える。誤検知(PascalCase 名で生成される Lambda ハンドラ)を除外する設定を用意する。設定ファイルは追加する場合も各パッケージ直下に置き、新しいトップレベルディレクトリは作らない。
    - 次の削除対象が検出されることを確認する。修正前は検出される(失敗に相当する)。
      - `frontend`: `SpeakerLabel.tsx`、`TranscriptionJobStatus.tsx`、`services/auth-context.tsx`、`types/index.ts`、`types/media.ts`、`@aws-amplify/ui-react`
      - `backend`: `claimSession`、`getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`isDeletedText`、`getSessionNameForAudit`、`@aws-sdk/client-ssm`、`@aws-sdk/cloudfront-signer`
      - `infra`: 4 つの未使用 export
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - [x] 1.2 `DELETE /admin/audit-logs` と非推奨プロパティの存在を示すテストを追加する
    - `infra/test/api-stack.test.ts` に、`DELETE /admin/audit-logs` ルートが存在しないことを期待するテストを追加する。修正前は失敗する。
    - `infra/test/cdn-stack.test.ts` に、`rateLimitPerFiveMinutes` を渡しても WAF レート制限値に影響しないことを確認するテストを追加する。
    - _Requirements: 1.6, 1.7_
  - [x] 1.3 `api-stack.ts` の肥大化を示す確認を追加する
    - 行数と責務の集中を記録し、分割後に比較する。ファイル行数の上限をテストにはせず、記録のみとする。
    - _Requirements: 1.8_

- [x] 2. 保存する基準を取得する(修正前のコードで成功する)
  - [x] 2.1 合成テンプレートの基準を保存する
    - `cd infra && npx cdk synth` を `dev`、`staging`、`prod` で実行し、出力を一時ディレクトリに保存する(リポジトリには追加しない)。
    - `infra/test/__snapshots__` が現在成功することを確認する。
    - _Requirements: 3.4, 3.6, 3.7, 3.8_
  - [x] 2.2 テストとビルドの基準を取得する
    - `frontend`、`backend`、`infra` の `npx vitest --run` とビルドを実行し、成功数と失敗数を記録する。
    - 修正前から失敗しているテストがあれば、一覧を `Notes` に記録する。
    - _Requirements: 3.1, 3.2, 3.5, 3.9, 3.10_
  - [x] 2.3 参照ゼロを再確認する
    - 削除対象ごとに、`frontend/src`、`backend/src`、`infra/lib`、`infra/bin`、`infra/test`、`e2e/`、ルートのスクリプトを `grep` する。
    - 参照が見つかったものは削除対象から外し、`Notes` に理由を記録する。
    - 要件 2.6 の個別確認対象(14 関数)は、同名の別実装ではなく実際の呼び出し元がないことを 1 つずつ判定し、`Notes` に結果を記録する。
    - _Requirements: 2.1, 2.3, 2.6_

- [x] 3. 修正を実装する
  - [x] 3.1 frontend の未使用要素を削除する
    - 2.3 で参照ゼロと確認した `SpeakerLabel.tsx`、`TranscriptionJobStatus.tsx`、`TranscriptionJobStatus.test.tsx`、`services/auth-context.tsx`、`types/index.ts`、`types/media.ts` を削除する。
    - `__tests__/accessibility.test.tsx` の `vi.mock('../services/auth-context', ...)` を削除し、テストが成功することを確認する。
    - `@aws-amplify/ui-react` を `package.json` から外し、`npm install` で `package-lock.json` を更新する。`aws-amplify` 本体は残す。
    - 外部から参照されない `export` を外し、完全に未使用の定数・型を削除する。i18n の `locales` には触れない。
    - _Requirements: 2.1, 2.2, 2.5_
  - [x] 3.2 backend の未使用関数を削除する
    - 2.3 で参照ゼロと確認した `claimSession`、`getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`isDeletedText`、`getSessionNameForAudit` を削除する。
    - 2.3 で未使用と判定した個別確認対象の関数を削除し、内部でのみ使われるものは `export` のみ外す。
    - 外部から参照されない `export` を外す。`types/index.ts` の型は、他ファイルが参照していないものだけを対象にし、フロントエンドとの重複定義の規約を守る。
    - 影響を受けるテストがあれば同時に修正する。
    - _Requirements: 2.3, 2.5, 2.6_
  - [x] 3.3 backend の未使用依存を外す
    - `@aws-sdk/client-ssm` と `@aws-sdk/cloudfront-signer` を `backend/package.json` から外し、`npm install` で `package-lock.json` を更新する。
    - `infra/lib/stacks/api-stack.ts` のインライン Custom Resource が Lambda ランタイム同梱の SDK を使うため、影響しないことを確認する。
    - _Requirements: 2.4_
  - [x] 3.4 infra の非推奨プロパティと export を整理する
    - `CdnStackProps.rateLimitPerFiveMinutes` と `?? props.rateLimitPerFiveMinutes` を削除する。`WafIpAllowlist` 側のプロパティは変更しない。
    - `DEFAULT_OCR_CONCURRENCY`、`DEFAULT_PIPELINE_TIMEOUT_SECONDS`、`MIN_STALLED_THRESHOLD_DAYS`、`MAX_STALLED_THRESHOLD_DAYS` から `export` を外す。テストが import している場合は、import を外すか、公開が必要なものとして残す。
    - _Requirements: 2.5, 2.7_
  - [x] 3.5 `DELETE /admin/audit-logs` ルートを削除する
    - 3.1 の呼び出し元調査で、`frontend`、`e2e`、運用手順に呼び出しがないことを再確認する。
    - `api-stack.ts` のルート登録と、`infra/test/api-stack.test.ts` の該当アサーションを削除する。`deleteAuditLogsHandler` は `POST` からも使われるため残す。
    - `backend/src/handlers/audit-logs.ts` のコメントで「DELETE /admin/audit-logs」を示す箇所を実態に合わせる。
    - _Requirements: 2.8_
  - [x] 3.6 `CfnOutput` の参照を調べ、不要なものを削除する
    - 54 件の出力について、他スタックの `Fn::ImportValue`、`deploy.sh`、`deploy-and-test.sh`、`e2e-test.sh`、`e2e/`、`README.md` からの参照を調べる。
    - 参照が確認できないものだけを削除する。`exportName` を持つ出力は、他スタックの参照を特に注意して確認する。確認できないものは残し、`Notes` に理由を記録する。
    - _Requirements: 2.10_
  - [x] 3.7 `api-stack.ts` を責務ごとに分割する
    - 新しい `Construct` 子要素は作らず、`ApiStack` を受け取るヘルパー関数で切り出す。コンストラクタ ID の文字列は変更しない。
    - 切り出す単位は、ルート登録、インライン Custom Resource コード(CloudFront キーペア、S3 通知)、機能別の Lambda 定義とする。ファイルは `infra/lib/stacks/` または `infra/lib/constructs/` の既存構造の範囲に置き、命名は kebab-case とする。
    - 分割ごとに `cdk diff --all` で、リソースの置換が出ないことを確認する。
    - _Requirements: 2.9, 3.6_
  - [x] 3.8 ルートの `seed.spec.ts` を整理する
    - `e2e/` の設定(`testDir`)と `seed.spec.ts` の参照元を確認する。不要であれば削除し、必要であれば `e2e/` に移動して参照元を更新する。
    - _Requirements: 2.11_
  - [x] 3.9 探索テストと保存基準を再実行して確認する
    - [x] 3.9.1 探索テストが成功することを確認する
      - **Property 1: Bug Condition** - 未使用要素の除去
      - **IMPORTANT**: タスク 1 で作成した同じテストを再実行する。新しいテストは書かない。
      - 各パッケージで knip を再実行し、削除対象が報告されないことを確認する。タスク 1.2 のテストが成功することを確認する。
      - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.10, 2.11_
    - [x] 3.9.2 保存基準が引き続き成功することを確認する
      - **Property 3: Preservation** - 合成テンプレートの同一性
      - **IMPORTANT**: タスク 2 で取得した同じ基準と比較する。
      - `cdk synth` を `dev`、`staging`、`prod` で再実行し、タスク 2.1 の出力と比較する。`DELETE /admin/audit-logs` に関する差分以外が出ないことを確認する。
      - _Requirements: 3.3, 3.4, 3.6, 3.7, 3.8_

- [x] 4. チェックポイント: 回帰とビルドを確認する
  - `frontend`、`backend`、`infra` の `npx vitest --run` を実行し、タスク 2.2 の基準と比較する。
  - **Property 4: Preservation** - アプリケーション挙動の同一性。`vitest-axe` の違反が増えていないことを確認する。
  - 3 パッケージのビルド(`tsc -b && vite build`、`tsc -p tsconfig.build.json`、`tsc`)が成功することを確認する。
  - **Property 2: Bug Condition** - `api-stack.ts` の行数と責務が、タスク 1.3 の記録から改善していることを確認する。
  - 疑問があればユーザーに確認する。
  - _Requirements: 2.9, 3.1, 3.2, 3.5, 3.9, 3.10_

## Notes

- knip は、CDK が PascalCase 名で生成する Lambda ハンドラを未使用ファイルと誤検出する。次のファイルは削除対象に含めない: `get-me.ts`、`get-media-files.ts`、`get-segments.ts`、`get-session-detail.ts`、`score-update.ts`、`screen-text-*.ts`、`admin-sync-user.ts`、`post-segment-split.ts`、`post-segment-unsplit.ts`。
- タスク 2.3 の参照確認の結果(参照が見つかって削除対象から外したもの、判断できずに残したもの)は、実装時にこの欄へ追記する。
- 修正前から失敗しているテストがあれば、タスク 2.2 の結果としてここに記録する。
- 本番デプロイは、このスペックの範囲に含めない。`cdk diff --all` の確認までとする。
- api-stack.ts baseline (タスク 1.3、修正前に記録。`infra/lib/stacks/api-stack.ts`): 1,584 lines。`ApiStack` コンストラクタが 55〜1,500 行付近(約 1,450 行)を占め、`createLambda` / `grantCommonPermissions` / `addRoute` / `toHttpMethod` / `toPascalToKebab` ヘルパーは 1,510〜1,584 行。責務ごとの行範囲:
  - Lambda 定義(`this.createLambda(...)` 約 65 件): 408〜1,100 行(API / 管理系 Lambda、898 行から文字起こしワークフロー)、1,235〜1,340 行(非同期処理・管理設定 Lambda)。計約 800 行。
  - ルート登録(`this.addRoute(...)` 65 件): 1,369〜1,483 行(約 115 行)。JWT Authorizer と HttpApi 定義は 1,340〜1,368 行。
  - インライン Custom Resource コード: CloudFront キーペア用ハンドラ(`Code.fromInline`)は 221〜350 行(周辺の鍵ペア関連 IAM・Custom Resource を含む範囲は 168〜365 行)。S3 通知用ハンドラ(`Code.fromInline`)は 1,166〜1,209 行(通知設定ブロック全体は 1,139〜1,220 行)。計約 175 行。
  - その他: 共通環境変数・Bedrock・EventBridge・OCR・WAF IP Set などの基盤定義 93〜167 行、Transcribe ロール・環境変数 370〜407 行、EventBridge ルール 1,221〜1,309 行、DLQ 1,118〜1,138 行、CfnOutput 1,485〜1,500 行。
  - 分割後(タスク 4)は、この行数と上記範囲を比較する。行数の上限をテストにはしない(記録のみ)。
- 合成テンプレート基準 (タスク 2.1、修正前に取得): `/tmp/dead-code-cleanup-baseline/{dev,staging,prod}`(リポジトリ外)。取得コマンドは `cd infra && npx cdk synth --all -q -c env=<env> -o /tmp/dead-code-cleanup-baseline/<env>`。AWS 認証・lookup は不要で、dummy context なしで synth できた(account は未解決のため `unknown-account`)。比較時は同じコマンドを別出力先に実行し、`*.template.json` と `*.nested.template.json` を diff する。`manifest.json`、`tree.json`、`asset.*` はパスやハッシュを含むため比較対象外とする。ApiStack は 498 リソースで、上限 500 に近い(INFO のみ)。
- `infra/test/__snapshots__` のスナップショットテスト(api-stack / cdn-stack / foundation-stack の 3 ファイル、`toMatchSnapshot` 5 件)は修正前に成功する。この 3 ファイルは 173 件成功、2 件失敗で、失敗はタスク 1.2 で追加した意図的な 2 件(`does not create the legacy DELETE /admin/audit-logs route`、`does not affect the WAF rate limit when wafRegionalIpRateLimitPerFiveMinutes is unset`)のみ。
- テスト・ビルド基準 (タスク 2.2、修正前に取得):
  - frontend `npx vitest --run`: 148 ファイル成功、1,700 テスト成功、失敗 0。
  - backend `npx vitest --run`: 180 ファイル成功・8 スキップ(188 中)、2,146 テスト成功・92 スキップ(2,238 中)、失敗 0。
  - infra `npx vitest --run`: 11 ファイル中 9 成功・2 失敗、274 テスト中 272 成功・2 失敗。失敗はタスク 1.2 の意図的な 2 件のみ。修正前から失敗している他のテストはない。
  - ビルド: frontend `tsc -b && vite build`、backend `tsc -p tsconfig.build.json`、infra `tsc` はいずれもエラーなしで成功。
  - 生成物 `frontend/dist`、`backend/dist`、`infra/dist` は git 管理外(`.gitignore` で除外)。ビルド後の `git status` に tracked ファイルの変更は増えていない。
- `frontend/` と `backend/` の `types/index.ts` は、規約により重複定義が意図されている。型の削除は、他ファイルが参照していないものに限る。
- 参照ゼロの再確認結果 (タスク 2.3、コード変更なし)。検索は `grep -rnw`(`node_modules`、`dist`、`cdk.out` 除外)で、`frontend/src`、`backend/src`、`infra/lib`、`infra/bin`、`infra/test`、`e2e/`、ルートの `*.sh`、`README.md` を対象にした。結論は 3.x の実装で従う。結果として、参照が見つかって削除対象から外したものは **なし**。ただし下記の注意点がある。

  **frontend**

  | 対象 | 検出した参照 | 判定 |
  |---|---|---|
  | `components/SpeakerLabel.tsx` | 自ファイル内の定義のみ。`SpeakerLabelEditor` / `SpeakerLabelManager` は別名のコンポーネント(`-w` で一致しない) | 削除 |
  | `components/TranscriptionJobStatus.tsx` + `.test.tsx` | 定義と専用テストのみ。`JobStatusPoller.tsx`、`useTranscriptionJob.ts` の `TranscriptionJobStatus` は `services/transcription-api.ts` の型で別物 | 削除(テストも同時) |
  | `services/auth-context.tsx`(`AuthContextProvider`) | `__tests__/accessibility.test.tsx:26` の `vi.mock('../services/auth-context', ...)` のみ。`AuthContextProvider` の利用先なし。`auth-context-value.ts`(`AuthContext`、`useAuth.ts` が使用)は別ファイルで残す | 削除。同時に `accessibility.test.tsx` 26〜31 行のモックブロックを削除 |
  | `types/index.ts` | `from '.../types'` / `types/index` の import なし。`types/media.ts` を再 export するのみ | 削除 |
  | `types/media.ts` | `types/index.ts` からの再 export のみ。実コードが使う `TranscriptionJob` / `TranscriptionJobStatus` は `services/transcription-api.ts` の定義 | 削除(`types/index.ts` と同時) |
  | `@aws-amplify/ui-react` | `frontend/package.json:17` と `package-lock.json` のみ。`src`、`index.html`、設定ファイルに import や CSS 参照なし | 外す(`aws-amplify` は残す) |

  **backend**

  | 対象 | 検出した参照 | 判定 |
  |---|---|---|
  | `claimSession`(`session-repository.ts:520`) | backend 内は定義のみ。frontend の `sessionApi.claimSession`(`App.tsx`、`session-api.ts`)は別実装(HTTP クライアント) | 削除 |
  | `getSessionsByTeamIdPaginated`(`:182`) | 定義のみ | 削除 |
  | `getSessionsByAssignedUserId`(`:407`) | 定義のみ | 削除 |
  | `isDeletedText`(`backend/src/utils/deleted-sentinel.ts:13`) | backend 内は定義のみ。`frontend/src/utils/deleted-sentinel.ts` の同名関数は frontend が使用中(`ConsensusPage`、`ConflictResolutionPanel`) | backend 側のみ削除。frontend 側は残す。`deleted-sentinel.ts` に他の export があるか、削除後にファイルが空にならないかを 3.2 で確認する |
  | `getSessionNameForAudit`(`audit-resource-name-service.ts:54`) | 定義のみ | 削除 |
  | `@aws-sdk/client-ssm` | `backend/package.json:22` のみ。`backend/src` に `SSMClient` なし。`infra/lib/stacks/api-stack.ts:223` はインライン Custom Resource の `require`(Lambda 同梱 SDK) | 外す。`infra/package.json` にも同名依存なし |
  | `@aws-sdk/cloudfront-signer` | `backend/package.json:26` のみ。`backend/src` に import なし(メディア URL は `@aws-sdk/s3-request-presigner` を使用) | 外す |

  Lambda のバンドルは `externalModules: ['@aws-sdk/*']`(`infra/lib/constructs/lambda-function.ts:92`)のため、依存を外してもバンドル内容は変わらない。

  **要件 2.6 の 14 関数(backend)**

  | 関数 | 実際の呼び出し元 | 判定 |
  |---|---|---|
  | `listByUploader`(`media-file-repository.ts:176`) | `handlers/get-media-files.ts:103,129` が `import * as mediaFileRepository` 経由で呼ぶ(同名のオブジェクトメソッドではなくモジュール関数) | **残す**(使用中) |
  | `isParticipant`(`session-repository.ts:676`) | なし。`monitoring-service.ts:265` は同名のローカル変数。テストの参照もなし | **削除** |
  | `getMonthPartitions`(`audit-repository.ts:326`) | 同ファイル `:286` のみ | export のみ外す |
  | `lookupCognitoUser`(`cognito-service.ts:213`) | `handlers/admin-sync-user.ts:14,79` が import して呼ぶ | **残す**(使用中。export も必要) |
  | `listPublishedScreenLines`(`screen-text-service.ts:318`) | 同ファイル `:343,:382` のみ | export のみ外す |
  | `getTranscriptTextForSession`(`session-name-suggestion-service.ts:131`) | 同ファイル `:173` のみ。`segment-repository.ts:29` はコメントでの言及のみ | export のみ外す |
  | `getCorrectionHistoryCandidates`(`suggestion-service.ts:181`) | 同ファイル `:829` のみ | export のみ外す |
  | `getReferenceCandidates`(`suggestion-service.ts:710`) | 同ファイル `:845` のみ | export のみ外す |
  | `isSessionInScope`(`monitoring-service.ts:183`) | 同ファイル `:416,486,534` のみ | export のみ外す |
  | `getSessionLastActivityAt`(`monitoring-service.ts:211`) | 同ファイル `:242` のみ | export のみ外す |
  | `isUnassignedSession`(`monitoring-service.ts:278`) | 同ファイル `:270,390` のみ | export のみ外す |
  | `resolveEligibleTeamIds`(`screen-term-service.ts:89`) | 同ファイル `:192,240` のみ | export のみ外す |
  | `filterCompletedModels`(`language-model-service.ts:181`) | 同ファイル `:918` のみ | export のみ外す |
  | `checkModelNameDuplicate`(`language-model-service.ts:303`) | 同ファイル `:393` のみ | export のみ外す |

  上記 14 関数は、`backend/src`(テストを含む)、`frontend/src`、`infra`、`e2e`、スクリプトのいずれにも、ここに挙げた以外の参照がない。
  `listByUploader` と `lookupCognitoUser` は knip の誤検出ではなく、そもそも要件 2.6 の「参照がテストにもない」という前提に当てはまらない。3.2 では削除も export 変更もしない。
  「export のみ外す」の 11 件は、外した後に `tsc` と knip で、同一ファイル内の使用が残っていることを確認する。

  **`DELETE /admin/audit-logs`**

  | 場所 | 検出した参照 | 判定 |
  |---|---|---|
  | `frontend/src` | `services/admin-api.ts:374` は `GET`、`:387` は `POST /admin/audit-logs/delete`。`DELETE` の呼び出しなし | 呼び出し元なし |
  | `e2e/tests` | `audit-logs.spec.ts` は `GET` と `POST /audit-logs/delete` のみ。`role-change-session-invalidation.spec.ts` は `GET` | 呼び出し元なし |
  | ルートの `*.sh`、`README.md` | `audit-logs` の記述なし | 呼び出し元なし |
  | `e2e/BUG_REPORT.md:26` | 「旧 `DELETE /admin/audit-logs` ルートは呼び出し元なしの dead route」(ドキュメントのみ) | 削除可。BUG_REPORT は経緯の記録として変更しない |

  3.5 の変更範囲は次のとおり。
  - `infra/lib/stacks/api-stack.ts:1450` のルート登録と、直前のコメント(`:1446〜1447` 付近)。
  - `infra/test/api-stack.test.ts:620` の `creates DELETE /admin/audit-logs route`(同ファイル `:627` の `does not create ...` は残す)。
  - `backend/src/handlers/audit-logs.ts:4,163` のコメントと、`audit-logs.test.ts:388` の describe 名(`DELETE /admin/audit-logs` を `POST /admin/audit-logs/delete` に合わせる)。
  - `api-stack.ts:891` の Lambda `description: 'DELETE /admin/audit-logs - Delete audit logs'` は、変更すると Lambda の `Description` が変わり、3.6(テンプレート同一性)に差分が出る。3.5 では変更せず、差分を許容するかどうかを実装時に判断する(既定は変更しない)。

  **`seed.spec.ts`**

  - ルートの `seed.spec.ts` は Playwright の雛形で、中身は空のテスト(`test('seed', ... // generate code here.)`)1 件のみ。
  - ルートに `playwright.config` はない。`e2e/playwright.config.ts` の `testDir` は `./tests`(`chromium`)と `./manual`(`manual`、`**/*.spec.ts`)で、ルートの `seed.spec.ts` は実行対象外。
  - 参照元は、`.kiro/agents/playwright-test-generator.md:34,48` の `tests/seed.spec.ts` のみ。これは `e2e/tests/seed.spec.ts` を指す例示で、`e2e/tests/` にそのファイルは存在せず、ルートの `seed.spec.ts` を参照する設定・スクリプトもない。`e2e/package.json`、`.gitignore`、`README.md` にも参照なし。
  - 判定: **削除**(移動しない)。`e2e/tests/` へ移すと、`chromium` プロジェクトが空テストを実行対象に加えるため。`.worktrees/manual-generator/` 配下のコピーは別ワークツリーのため対象外。
  - タスク 3.8 の結果: 参照元を再確認(`.kiro/agents/playwright-test-generator.md:34,48` の例示パスのみ。`.worktrees/` 配下のコピーを除く)。ルートの `seed.spec.ts` を `git rm -- seed.spec.ts`(単体指定)で削除した。例示パスは変更していない。
- タスク 3.6 の結果 (CfnOutput、コード変更なし。**削除 0 件、27 件すべて残す**)。
  - 対象は `infra/lib/stacks/*.ts` の `CfnOutput` 27 件(constructs 配下に `CfnOutput` はない。タスク記載の「約 54 件」は、Output と `exportName` を別々に数えた値と思われる)。全件が `exportName: ${id}-<名前>` を持つ。
  - 調査: `Fn::ImportValue` / `Fn.importValue` / `importValue` は `infra/lib`、`infra/bin` に **0 件**(スタック間参照は `crossRegionReferences: true` と CDK のトークン参照による自動生成で、これらの明示 `exportName` は使われていない)。`deploy.sh`、`deploy-and-test.sh`、`e2e-test.sh`、`destroy.sh`、`infra/scripts`、`README.md`、`frontend/`(.env 生成含む)、`backend/` から出力名・`list-exports` での参照なし。
  - 参照が見つかったもの:
    - `UserPoolId`: `infra/scripts/destroy.sh:225,590` が `describe-stacks` の `OutputKey=='UserPoolId'` で取得 → **残す**(使用中)。
    - `MediaBucketName`: `e2e/SETUP.md:810` が `OutputKey=='MediaBucketName'` で取得 → **残す**。
    - `HttpApiUrl`、`HttpApiId`(`Api` を含む名前)ほか: `e2e/SETUP.md:158,168,173` が `contains(OutputKey,'Api'|'Endpoint'|'Media')` と `Stacks[0].Outputs` 全体表示で運用者が参照 → `HttpApiUrl`、`HttpApiId`、`MediaBucketName`、`MediaBucketArn` は **残す**(運用手順で使用)。
  - 参照が確認できなかったが **保守的に残す** もの(運用者が手動で ARN/名前を参照しうる、または既存スタックの export を除去すると既存デプロイ環境のスタック更新に影響するため。削除による保守上の利得は小さい):
    - FoundationStack: `KmsKeyArn`、`TableName`、`TableArn`、`MediaBucketArn`、`DataBucketName`、`DataBucketArn`、`StaticBucketName`、`StaticBucketArn`、`UserPoolClientId`
    - CloudFrontWafStack: `WebAclArn`、`WebAclId`
    - ApiStack: `EventBusName`、`EventBusArn`
    - CdnStack: `DistributionDomainName`、`DistributionId`(デプロイ後の確認・キャッシュ無効化で手動利用しうる)、`BasePath`、`RegionalWebAclArn`
    - MonitoringStack: `LambdaErrorRateAlarmArn`、`DynamoDbThrottleAlarmArn`、`ApiGateway4xxAlarmArn`、`ApiGateway5xxAlarmArn`、`ScreenTextPipelineFailureAlarmArn`、`ScreenTextStartDlqAlarmArn`(運用者がアラーム ARN を手動参照しうる)
  - 結論: 削除なしのため、スナップショットの更新は不要。テンプレートは変更されず、要件 3.7 を満たす。`vitest` / `tsc` はコード未変更のため再実行していない。将来削除する場合は、各環境で他スタックが当該 export を import していないこと(`aws cloudformation list-imports`)を実環境で確認してから行う。
- タスク 3.2 の結果 (backend)。
  - 削除: `claimSession`、`getSessionsByTeamIdPaginated`、`getSessionsByAssignedUserId`、`isParticipant`(以上 `session-repository.ts`)、`isDeletedText`(`backend/src/utils/deleted-sentinel.ts`。`DELETED_SENTINEL` が残るためファイルは存続。frontend 側は未変更)、`getSessionNameForAudit`(`audit-resource-name-service.ts`、未使用 import の `getSessionById` も削除)。
  - 追加で削除: `getConsensusSettings`(`admin-consensus-settings.ts`、参照ゼロ。未使用になった `GetCommand` import も削除)、`setS3Client`(`media-service.ts`。他サービスの同名関数は別物で、このモジュールの `setS3Client` を import するテストはない)。
  - export のみ外した(テストの import なしで、外してもテストは壊れなかった): 要件 2.6 の 11 関数、および `isQuotaExceededError`、`isNotFoundError`、`CONFIRMATION_REQUIRED_CODE`、`FILLER_CONTEXT_SIZE`、`FILLER_HARD_DEADLINE_MS`、`FILLER_PROMPT_VERSION`、`defaultFillerProvider`、`TERM_CHUNK_CHARS`、`defaultTermProvider`、`defaultSessionNameProvider`、`defaultReferenceProvider`、`defaultComprehendProvider`、`DEFAULT_CONCURRENCY`、`CANDIDATE_FILE_PATTERN`、`REFERENCE_TERM_MIN_CHARS`、`REFERENCE_TERM_MAX_CHARS`。
  - 残した(knip の誤検出): `listByUploader`、`listAll`(`handlers/get-media-files.ts` が `import * as mediaFileRepository` 経由で呼ぶ)、`lookupCognitoUser`(`admin-sync-user.ts` が使用)、`listTeamMembersHandler`(`infra/lib/stacks/api-stack.ts:785` の `exportedHandler`)。
  - 型(`types/index.ts` ほか)は変更なし。`@aws-sdk/client-ssm`、`@aws-sdk/cloudfront-signer` は 3.2 の対象外。
  - 検証: `vitest --run` は 2,146 成功・92 skip、`npm run build` 成功、`tsc --noEmit` 成功。`npm run lint` は backend に `eslint` が未インストールのため `eslint: command not found`(変更前も同じ)で実行不能。
- タスク 3.7 の結果 (`api-stack.ts` 分割)。**1,584 行 → 467 行**(3.5 で DELETE ルート削除後の分割直前は 1,582 行)。
  - 方針: 新しい `Construct` 子要素は作らず、`ApiStack` インスタンス(`stack`)を scope にしたヘルパー関数で切り出した。コンストラクタ ID の文字列、リソースの作成順序、インライン Custom Resource のコード(末尾の空白を含む)は変更していない。
  - 追加ファイル(すべて `infra/lib/stacks/`、kebab-case、Construct 継承なし):
    - `api-stack-custom-resources.ts`(309 行): `createCloudFrontKeyPair`(CloudFront キーペア Custom Resource と IAM ロール)、`configureMediaUploadNotification`(S3 通知 Custom Resource と `S3InvokePermission`)。
    - `api-stack-routes.ts`(247 行): `registerApiRoutes`(ルート登録 約 115 行)、`addRoute`、`toHttpMethod`。ルート登録順は維持。ネストスタックの `addRoutes` 呼び出し位置も元と同じ。
    - `api-stack-lambdas-review.ts`(348 行): sessions / segments / corrections / suggestions / media URL / consensus / ranking / me。
    - `api-stack-lambdas-admin.ts`(281 行): admin users / teams / team assignments / IP allowlist / audit logs。
    - `api-stack-lambdas-transcription.ts`(275 行): upload / transcription jobs / language models / media・transcription 削除 / process-upload / process-job-complete。
    - `api-stack-lambdas-admin-settings.ts`(49 行): ranking / consensus 設定。
    - `api-stack-lambda-context.ts`(46 行): ヘルパー共通の `ApiLambdaContext`、`CreateLambdaOptions` 型。
  - `createLambda` / `grantCommonPermissions` は `ApiStack` の private メソッドのまま残し、クロージャとして `ApiLambdaContext` 経由でヘルパーへ渡している(公開 API は増やしていない)。`httpApi`、`eventBus`、`malwareScanRoleArn` は維持。`addRoute` / `toHttpMethod` は routes ファイルへ移動した(ルート専用のため)。`ConsensusAggregation` / `ScoreUpdate` Lambda、DLQ、EventBridge ルール、MalwareScan、HttpApi / JWT Authorizer、CfnOutput は `api-stack.ts` に残している。
  - 検証: `tsc --noEmit` 成功、`vitest --run` は 11 ファイル 273 テスト成功(スナップショット含む)。`cdk synth --all -q -c env={dev,staging,prod} -o /tmp/dead-code-cleanup-after/<env>` をベースラインと比較した。比較は 64 桁 hex(アセットハッシュ。3.2 の backend ソース変更でバンドルのハッシュが変わるため)を `HASH` に置換して diff した。分割前(3.5 までの状態)と分割後の diff は 3 環境とも完全に一致し、差分は `HttpApiDELETEadminauditlogs*` の 3 リソース(Integration / Permission / Route、`ApiStack` のみ 82 行の削除)だけ。論理 ID の変更、リソース置換、追加はない。ネストスタックと他スタックの差分はアセットハッシュのみ。
  - 比較スクリプト: `/tmp/dcc-compare.sh <env> <tag> [skip]`(リポジトリ外)。
- タスク 3.9.2 の結果 (Property 3、最終確認)。
  - 先行の小修正: `infra/lib/stacks/api-stack-routes.ts` の `addRoute` と `api-stack-lambda-context.ts` の `ApiLambdaProps` の `export` を外した(同ファイル内でのみ使用)。`cd infra && npm run knip` は無報告。
  - `cdk synth --all -q -c env={dev,staging,prod} -o /tmp/dead-code-cleanup-after-final/<env>` を再実行し、`/tmp/dead-code-cleanup-baseline/<env>` の `*.template.json`(`*.nested.template.json` を含む)と比較した(`/tmp/dcc-compare-final.sh`、64 桁 hex を `HASH` に置換)。
  - 結果: 3 環境とも差分があるのは `<env>-ApiStack.template.json` のみ。内容は 82 行の削除で、追加行は 0。削除されたリソースは `HttpApiDELETEadminauditlogs476B771A`(Route)、`HttpApiDELETEadminauditlogsDELETEadminauditlogsIntegration25C4D62F`(Integration)、`HttpApiDELETEadminauditlogsDELETEadminauditlogsIntegrationPermissionCFDEDA26`(Permission)の 3 つだけ。論理 ID の変更、置換、追加はない。ネストスタックと他スタックのテンプレートは(アセットハッシュのマスク後に)ベースラインと一致。差分は 3.9 前の `post` 比較と同一。
  - `infra` の `npx vitest --run`: 11 ファイル、273 テスト成功。
- タスク 4 の結果 (チェックポイント、コード変更なし・検証のみ)。
  - frontend `npx vitest --run`: 147 ファイル、1,690 テスト成功、失敗 0(基準 148 / 1,700 から `TranscriptionJobStatus.test.tsx` 分の 1 ファイル・10 テスト減で想定どおり)。`npm run build`(`tsc -b && vite build`)成功。
  - backend `npx vitest --run`: 180 ファイル成功・8 スキップ、2,146 テスト成功・92 スキップ、失敗 0(基準と一致)。`npm run build` 成功。
  - infra `npx vitest --run`: 11 ファイル、273 テスト成功、失敗 0(基準の 272 成功 + 意図的 2 失敗のうち、2 件は 1.2 のテストが修正後に成功し、削除した `creates DELETE /admin/audit-logs route` 1 件が減った計算で、合計 274 → 273)。`npx tsc` 成功。
  - vitest-axe: `toHaveNoViolations` を使う 40 ファイルを含む frontend の全テストが成功しており、違反は増えていない。
  - `api-stack.ts`: 1,584 行 → 467 行(分割ヘルパー 7 ファイル、計約 1,555 行へ責務ごとに移動)。
  - `tsc --noEmit --noUnusedLocals --noUnusedParameters`: frontend(`tsconfig.app.json`)と backend(`tsconfig.build.json`、`tsconfig.json`)は無報告。**infra は 2 件を報告**(いずれも 3.7 の分割で生じた未使用 import)。
    - `infra/lib/stacks/api-stack-lambdas-admin-settings.ts:1` `cdk` が未使用。
    - `infra/lib/stacks/api-stack.ts:18` `APP_LAMBDA_RUNTIME` が未使用。
    - 要対応: 該当 import を削除すれば解消する(ビルドとテストには影響しない)。
- 最終確認: infra の未使用 import 2 件(`api-stack-lambdas-admin-settings.ts` の `cdk`、`api-stack.ts` の `APP_LAMBDA_RUNTIME`)を削除。`tsc --noEmit --noUnusedLocals --noUnusedParameters`、infra vitest(273 件)、`npm run knip` は無報告・成功。dev の synth(`/tmp/dcc-final-check`)の 7 テンプレートは `/tmp/dead-code-cleanup-after-final/dev` と asset hash マスク後に同一。
