# 設定・運用スクリプトの事実一覧（タスク 1.1）

調査対象: `infra/cdk.json`、`frontend/.env.example`、`infra/package.json`、`e2e/package.json`、`.nvmrc`、リポジトリルートと `infra/scripts/` のシェルスクリプト。
参照要件: 2.1, 2.2, 2.4, 2.5, 5.1, 5.5。アカウント ID などの秘密情報は記載しない（`cdk.json` の `account` 等は空文字）。

## 1. `.nvmrc`

- 値: `26`（Node.js 26.x）。
- `infra/scripts/check-node-version.sh <.nvmrc のパス>` が実行環境のメジャーバージョンと比較し、不一致なら終了コード 1 で停止する。`deploy.sh` がクローン直後に呼ぶ。

## 2. `infra/cdk.json` の context キー（全 53 キー）

「cdk.json の値」はリポジトリ内 `cdk.json` に書かれた値。「コード側の既定」は、cdk.json で未設定または不正値のときにコードが使う値。
値の検証は `Number()` + 整数 + 下限ガードで、不正なら既定に戻る。例外は `stalledThresholdDays`（不正値は synth 失敗）と `draftSuggestionsEnabled`（true/false 以外は synth 失敗）。

### 2.1 環境・アカウント（`infra/bin/app.ts`）

| キー | cdk.json の値 | コード側の既定 | 用途 / 参照箇所 |
|---|---|---|---|
| `env` | `dev` | `dev` | 環境名。スタック名の接頭辞。`prod` のときデータ系リソースが RETAIN、それ以外は DESTROY（foundation-stack）。`bin/app.ts`, `foundation-stack.ts`, `api-stack.ts`, `api-stack-custom-resources.ts` |
| `account` | 空 | 未設定時は環境変数 `CDK_DEFAULT_ACCOUNT`（`bin/app.ts` 13〜14 行） | デプロイ先アカウント ID（値は記載しない） |
| `region` | `ap-northeast-1` | `ap-northeast-1` | デプロイ先リージョン |

### 2.2 Cognito（既存プール取り込み。`foundation-stack.ts`）

| キー | cdk.json の値 | 既定 | 用途 |
|---|---|---|---|
| `cognitoUserPoolId` | 空 | 空 | 設定すると既存 User Pool を取り込む。空なら新規作成 |
| `cognitoUserPoolClientId` | 空 | 空 | 既存 App Client の ID |
| `cognitoDomain` | 空 | 空 | Cognito Hosted UI ドメイン |
| `initialAdminEmail` | 空 | 空 | 初期 Admin ユーザーのメールアドレス |

### 2.3 CloudFront・配信パス

| キー | cdk.json の値 | 既定 | 用途 / 参照箇所 |
|---|---|---|---|
| `cloudFrontDistributionId` | 空 | 空 | 既存（共有）ディストリビューションの ID。`bin/app.ts`, `foundation-stack.ts`（KMS キーポリシー） |
| `cloudFrontKeyPairId` | 空 | 空 | 署名付き URL 用キーペア ID。`bin/app.ts` |
| `cloudFrontPrivateKeyParam` | 空 | 空 | 署名用秘密鍵を保存した SSM パラメータ名。`bin/app.ts` |
| `basePath` | 空 | 空 | 共有 CloudFront で `/{basePath}/` 配下に SPA を配信するためのパス。`deploy.sh` が読み、Vite の `VITE_BASE_PATH` として渡す |
| `cloudFrontGeoAllowlist` | `["JP"]` | `["JP"]` | CloudFront の国別許可リスト（空配列なら制限なし）。`bin/app.ts` → CdnStack |

### 2.4 Bedrock・AI 下書き

| キー | cdk.json の値 | 既定 | 用途 / 参照箇所 |
|---|---|---|---|
| `bedrockModelId` | `jp.anthropic.claude-haiku-4-5-20251001-v1:0` | 同左 | 使用モデル（ジオ別クロスリージョン推論プロファイル）。`jp.` と `eu.` のみ対応（`apac.` / `us.` / `global.` は synth で拒否）。EU データレジデンシーでは `eu.anthropic.claude-sonnet-5-5`。`api-stack.ts` |
| `draftSuggestionsEnabled` | `true` | `true`（未設定時） | AI 下書き生成（SQS・DLQ・Lambda）のスイッチ。`false` で生成停止。true/false 以外は synth 失敗。`api-stack.ts`, `draft-suggestion-nested-stack.ts` |
| `suggestionScreenContextMaxChars` | `1500` | backend 側既定（`backend/src/utils/screen-text-config.ts`） | 修正候補プロンプトに含める画面テキストの最大文字数 |
| `suggestionGlossaryMaxTerms` | `50` | 同上 | 修正候補プロンプトに含める用語集の最大件数（許容範囲 1〜500） |
| `suggestionContextPaddingSeconds` | `5` | 同上 | セグメント前後に付加する画面テキストの秒数 |

### 2.5 アクセス制御・アップロード・KMS・Transcribe

| キー | cdk.json の値 | 既定 | 用途 / 参照箇所 |
|---|---|---|---|
| `allowedIpCidrs` | `[]` | `[]` | WAF の IP 許可リスト（CIDR）。`bin/app.ts` |
| `kmsKeyAdminArns` | `[]` | `[]` | KMS キー管理者の ARN 一覧。`foundation-stack.ts` |
| `transcribeDataAccessRoleArn` | 空 | 空 | Transcribe カスタム言語モデル用のデータアクセスロール ARN。`bin/app.ts` |
| `allowedUploadOrigins` | 空 | 空のとき `*` | S3 への署名付き URL 直接アップロードで許可する CORS オリジン（カンマ区切り）。`foundation-stack.ts` |
| `presignedUrlExpirySeconds` | `300` | `300`（1 以上） | アップロード署名付き URL の有効秒数。`api-stack.ts` |

### 2.6 ストレージのライフサイクル（`foundation-stack.ts`）

| キー | cdk.json の値 | 既定 | 用途 |
|---|---|---|---|
| `mediaGlacierTransitionDays` | `14` | `14`（1 以上） | メディアを Glacier Instant Retrieval へ移行する日数。Deep Archive へはこの値 + 90 日 |
| `dataTranscriptionExpirationDays` | `30` | `30`（1 以上） | Data バケットの `transcriptions/{jobId}/output.json` を削除するまでの日数 |

### 2.7 WAF（`bin/app.ts` → CloudFrontWafStack / CdnStack）

| キー | cdk.json の値 | 既定 | 用途 |
|---|---|---|---|
| `wafAuthRateLimitPer5Min` | `25` | `25` | 認証系パスの IP 別レート制限（5 分あたり） |
| `wafGeneralRateLimitPer5Min` | `500` | `500` | CloudFront WAF の一般レート制限（5 分あたり、IP 別） |
| `wafGeneralIpRateLimitPer5Min` | `2000` | `2000` | リージョナル WAF の IP 別レート制限（5 分あたり） |
| `wafManagedRuleAction` | `block` | `count`（`block` 以外はすべて `count`） | AWS マネージドルールの動作。`count` は観測のみ、`block` は遮断 |

### 2.8 監視アラーム（`bin/app.ts` → MonitoringStack）

| キー | cdk.json の値 | 既定 | 用途 |
|---|---|---|---|
| `alarmLambdaErrorRatePercent` | `5` | `5` | Lambda エラー率（%）のしきい値 |
| `alarmDynamoThrottleCount` | `10` | `10` | DynamoDB スロットリング件数のしきい値 |
| `alarm4xxRatePercent` | `10` | `10` | API 4xx 率（%）のしきい値 |
| `alarm5xxRatePercent` | `1` | `1` | API 5xx 率（%）のしきい値 |

### 2.9 業務ルール

| キー | cdk.json の値 | 既定 | 用途 / 参照箇所 |
|---|---|---|---|
| `minReviewersForAutoConsensus` | `3` | `3`（1 以上） | Consensus 自動集約を開始する最低 Reviewer 数。`api-stack.ts` |
| `stalledThresholdDays` | `7` | `7`（1〜90 の整数。範囲外は synth 失敗） | レビュー活動がなく IN_PROGRESS のセッションを「停滞」と判定する日数。`constructs/stalled-threshold.ts` |

### 2.10 画面テキスト抽出パイプライン（`constructs/screen-text-pipeline.ts`）

`SETTING_ENV_VARS` により、キーが設定されていれば対応する環境変数（`SCREEN_TEXT_*`）として Lambda に渡される。未設定・空なら環境変数を渡さず、backend 側の既定（`backend/src/utils/screen-text-config.ts`）が使われる。範囲外の値も backend 側で既定に戻る。
`screenTextOcrConcurrency` と `screenTextPipelineTimeoutSeconds` は CDK 側でも使う（Step Functions の Map 並列数とパイプライン全体のタイムアウト）。

| キー | cdk.json の値 | 用途 |
|---|---|---|
| `screenTextSceneThreshold` | `0.004` | シーン切替検出のしきい値（backend 許容 0.0001〜1） |
| `screenTextMinGapSeconds` | `3` | フレーム抽出の最小間隔（秒） |
| `screenTextSafetyIntervalSeconds` | `60` | 変化がなくても抽出する安全間隔（秒） |
| `screenTextMaxFrames` | `500` | 抽出するフレーム数の上限 |
| `screenTextMaxLines` | `5000` | 保存するテキスト行数の上限 |
| `screenTextMinConfidence` | `80` | OCR の最小信頼度 |
| `screenTextMinChars` | `3` | 採用する行の最小文字数 |
| `screenTextMergeGapSeconds` | `90` | 同一テキストを 1 区間に結合する最大間隔（秒） |
| `screenTextChromeWindowSeconds` | `120` | 固定 UI（chrome）判定の時間窓（秒） |
| `screenTextChromeCoverage` | `0.85` | 固定 UI と判定する出現率 |
| `screenTextChromeMinWindows` | `10` | 固定 UI 判定に必要な最小窓数 |
| `screenTextChromeMinActiveWindows` | `5` | 固定 UI 判定に必要な最小アクティブ窓数 |
| `screenTextNameTileMaxAreaRatio` | `0.015` | 参加者名タイルとみなす面積比の上限 |
| `screenTextOcrConcurrency` | `2` | OCR Lambda の同時実行数（CDK 側の既定 2、範囲 1〜40） |
| `screenTextMaxVideoSeconds` | `10800` | 処理対象とする動画の最大長（秒） |
| `screenTextPipelineTimeoutSeconds` | `3600` | パイプライン全体のタイムアウト（秒）（CDK 側の既定 3600、範囲 600〜86400） |

### 2.11 用語集（`constructs/screen-text-pipeline.ts` の `SETTING_ENV_VARS`、backend `screen-text-config.ts`）

| キー | cdk.json の値 | 用途 |
|---|---|---|
| `glossaryMaxTermsPerTeam` | `2000` | チームごとの用語数の上限（backend 許容 1〜100000） |
| `glossaryCsvMaxBytes` | `1048576` | 用語集 CSV のインポート上限サイズ（バイト） |
| `glossaryCsvMaxRows` | `5000` | 用語集 CSV のインポート上限行数 |

### 2.12 グループ別キー数の確認

環境 3 + Cognito 4 + CloudFront 5 + Bedrock/AI 5 + アクセス制御等 5 + ストレージ 2 + WAF 4 + アラーム 4 + 業務ルール 2 + 画面テキスト 16 + 用語集 3 = 53。
（`node` で数えた `cdk.json` の context キー数と一致）

注記: 未使用のキーはない。全キーが `infra/` 内で参照されている。

## 3. `frontend/.env.example`

Vite のビルド時環境変数。`.env` にコピーして使い、`.env` / `.env.production` はコミットしない。

| キー | 用途 |
|---|---|
| `VITE_BASE_PATH` | SPA のベースパス。ルート配信なら空。cdk.json の `basePath` に対応 |
| `VITE_USER_POOL_ID` | Cognito User Pool ID。cdk.json の `cognitoUserPoolId` に対応 |
| `VITE_USER_POOL_CLIENT_ID` | Cognito App Client ID。`cognitoUserPoolClientId` に対応 |
| `VITE_API_ENDPOINT` | API Gateway HTTP API のエンドポイント URL |
| `VITE_COGNITO_DOMAIN` | Cognito Hosted UI ドメイン（任意）。`cognitoDomain` に対応 |

`deploy.sh` は `VITE_API_ENDPOINT` を意図的に渡さない。実行時に CDK が生成する `aws-config.json` から取得し、ビルド時の値はフォールバック扱い。

## 4. `infra/package.json` の scripts

| スクリプト | コマンド | 用途 |
|---|---|---|
| `build` | `tsc` | TypeScript のコンパイル |
| `watch` | `tsc -w` | 監視ビルド |
| `cdk` | `cdk` | CDK CLI の呼び出し |
| `test` | `vitest --run` | CDK テスト（snapshot / assertion）の実行 |
| `test:watch` | `vitest` | テストの監視実行 |
| `deploy` | `cdk deploy --all --require-approval never` | 全スタックのデプロイ（承認なし） |
| `deploy:foundation` | `cdk deploy *-FoundationStack` | FoundationStack のみデプロイ |
| `diff` | `cdk diff --all` | 差分表示 |
| `synth` | `cdk synth --all` | CloudFormation テンプレート生成 |
| `knip` | `npx --yes knip@6.58.0` | 未使用コード・依存の検出 |
| `backfill:review-assignments` | `ts-node scripts/backfill-review-assignments.ts` | 既存セッションのレビュー割り当てデータのバックフィル |
| `backfill:team-assignments` | `ts-node scripts/backfill-team-assignments.ts` | 既存データのチーム割り当てのバックフィル |
| `backfill:draft-suggestions` | `ts-node scripts/backfill-draft-suggestions.ts` | 既存データへの AI 下書き生成のバックフィル（SQS へ投入） |

`infra/scripts/` にはほかに `destroy.sh`、`check-node-version.sh`、`fetch-ffmpeg-layer.sh` がある（後述）。

## 5. `e2e/package.json` の scripts

| スクリプト | コマンド | 用途 |
|---|---|---|
| `test` | `playwright test` | E2E テストの実行 |
| `test:headed` | `playwright test --headed` | ブラウザを表示して実行 |
| `test:ui` | `playwright test --ui` | Playwright UI モード |
| `test:debug` | `playwright test --debug` | デバッグ実行 |
| `report` | `playwright show-report` | HTML レポートの表示 |
| `seed` | `tsx seed/seed-data.ts` | テストデータの投入 |
| `seed:media` | `tsx seed/seed-media-files.ts` | テスト用メディアファイルの投入 |
| `manual` | `playwright test --project=manual` | マニュアル用 Manual_Spec（`e2e/manual/*.spec.ts`）の実行。スクリーンショットと手順データを生成 |
| `manual:build` | `tsx manual/build-manual.ts` | 生成データから HTML マニュアルを組み立てる |
| `manual:test` | `tsx --test manual/build-manual*.test.ts`（8 ファイルを個別指定） | Manual_Builder のユニット・プロパティテスト |

`e2e/.env.example` のキー: `BASE_URL`, `API_ENDPOINT`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_REGION`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `TEST_USER_PASSWORD`, `AWS_REGION`, `AWS_PROFILE`, `DYNAMODB_TABLE_NAME`, `MEDIA_BUCKET_NAME` ほか（seed の Admin userId 指定など）。

## 6. 運用スクリプト

### 6.1 リポジトリルート

共通: 冒頭で AWS プロファイル（プレースホルダ）を設定する。`deploy.sh` と `destroy.sh` は GitHub から `/tmp/transcription-improvement` へ `git clone --depth 1` して、そこで作業する。`cdk.json` は `-c` で差し替える。

| スクリプト | 用途 | 主なオプション |
|---|---|---|
| `deploy.sh` | クローン → `.nvmrc` の Node バージョン確認 → `cdk.json` の差し替え → `basePath` / Cognito 値を cdk.json から読み Vite に渡して frontend をビルド → ビルド結果の asset パス検証（不一致ならデプロイ中止）→ backend 依存のインストール → ffmpeg レイヤー取得 → infra 依存のインストール → `cdk bootstrap` → `cdk diff --all` → `cdk deploy --all --require-approval never` | `-c, --cdk-context PATH`（cdk.json のパス）, `-h` |
| `destroy.sh` | クローン → infra 依存のインストール → `infra/scripts/destroy.sh` を呼んでスタックと残存リソースを削除。既定は dry-run。prod で `--execute` のときは `DELETE PRODUCTION` の入力が必要 | `-c, --cdk-context PATH`, `-e, --env dev\|staging\|prod`（既定 dev）, `--execute`, `-h` |
| `e2e-test.sh` | `/tmp/transcription-improvement/e2e`（deploy.sh が作成）で、(1) `.env` の確認と配置、(2) 依存のインストールと Playwright chromium、(3) seed-data.ts / seed-media-files.ts による投入、(4) E2E 実行、(5) 結果表示。`deploy.sh` 実行後が前提 | `-e, --env PATH`（既定 `~/e2e.env`）, `--headed`, `--ui`, `--grep/-g PATTERN`, `--skip-install`, `--skip-seed`, `-h` |
| `deploy-and-test.sh` | `~/deploy.sh` でデプロイし、10 秒待ってから `~/e2e-test.sh` で E2E を実行するパイプライン | `-c, --cdk-context PATH`（既定 `~/cdk.json`）, `-e, --env PATH`（既定 `~/e2e.env`）, `--skip-deploy`, `--skip-test`, `--skip-seed`, `--test-headed`, `--test-grep PATTERN`, `-h` |

### 6.2 `infra/scripts/`

| スクリプト | 用途 |
|---|---|
| `destroy.sh` | 削除の本体。`--dryrun`（既定）/ `--execute`、`--env ENV`、スタック名の個別指定に対応。ap-northeast-1 のスタックに加え us-east-1 の CloudFrontWafStack、SSM パラメータ（`/transcription-review/*`）、自動生成の Lambda ロググループ、この solution の Data バケット `training-data/` で学習した Transcribe カスタム言語モデルを削除する。prod では KMS / DynamoDB / S3 / Cognito が RETAIN のため個別にクリーンアップ（KMS は最短 7 日のスケジュール削除）。取り込み済み Cognito プール、CDK bootstrap、GenU のリソースには触れない |
| `check-node-version.sh` | `.nvmrc` のメジャーバージョンと実行中の Node.js を比較し、不一致ならエラー終了 |
| `fetch-ffmpeg-layer.sh` | 静的 ffmpeg / ffprobe（linux arm64、バージョン 6.0.1、SHA-256 検証付き）を `infra/assets/ffmpeg-layer/bin/` に配置する。画面テキスト抽出パイプラインの Lambda レイヤー用。バイナリは git 管理外で、`cdk synth` / `cdk deploy` の前に実行が必要 |
| `backfill-*.ts` | 上記 4 章の `backfill:*` スクリプトの実体 |

## 7. 後続タスクへの注意

- ルート README の CDK コンテキスト表は上記 2 章のグループ（2.1〜2.11）で再構成し、キー集合を `cdk.json` と一致させる（53 キー）。
- Bedrock のジオ方針は `jp.` / `eu.` のみ。`apac.` / `us.` / `global.` は synth 時に拒否される。
- Node.js は 26（`.nvmrc`）。`e2e/SETUP.md` の Node バージョン記述はこれに合わせる。
- `deploy.sh` は `cdk.json` の `basePath` / `cognito*` を Vite 環境変数に変換する。`.env.example` との対応は 3 章の表のとおり。
- ルートのシェルスクリプトは GitHub からのクローンを前提にしており、ローカルの作業ツリーをそのままデプロイするものではない。
