# Transcription Review App

Amazon Transcribe が生成した文字起こし結果を、人間の校閲者（Reviewer）が確認・修正するための Web アプリケーションです。複数の Reviewer による多数決（Consensus）で信頼性の高い正答を確定し、AI による修正候補の提示やチームベースのアクセス制御を備えています。

> **言語ルール**: UI は日本語と英語を切り替えて表示できます（react-i18next。既定は日本語）。言語の決定順は「プロフィール設定 > localStorage > ブラウザ言語 > 既定(ja)」で、プロフィール画面の「表示言語」から切り替えます。コード・コメント・コミットメッセージは英語、Spec・Steering・ドキュメントは日本語です。規約の詳細は `.kiro/steering/product.md` と `.kiro/steering/i18n-and-errors.md` を参照してください。

## 主な機能

- セグメント単位での文字起こしテキストの閲覧・インライン編集
- 音声・動画との同期再生による校閲
- AI 下書きの自動生成: Transcribe ジョブ完了後に Bedrock が全セグメントの下書きを 1 回だけ生成し、編集開始時に入力欄の初期値として入ります（`draftSuggestionsEnabled` で無効化可能。無効時は従来どおり手入力）
- AI 修正候補の提示（Amazon Bedrock (Claude) + Amazon Comprehend + 過去の修正履歴 + 画面内テキスト・用語集）
- 画面内テキストの抽出（OCR）: 動画に映るスライド等の文字を抽出し、校閲画面の「画面内テキスト」パネルで確認できます。TEAM_LEADER 以上は「用語候補」パネルで用語候補を承認・却下できます
- チームごとの用語集: `/glossary` で閲覧（全ロール）。追加・編集・削除と CSV の取り込み・書き出しは TEAM_LEADER 以上
- 指示語補完: 「これ」「それ」などの指示語を、画面内テキストと用語集の語で補う修正候補の提示
- セグメント分割と取り消し: 複数の話者が混ざったセグメントを話者ごとに分割し、分割を取り消して元に戻せます
- フィラー削除の多数決: 「えーと」等だけのセグメントを検出し、削除を Correction として提出。Consensus の多数決で確定します
- セッション割り当て: ADMIN / TEAM_LEADER が担当チーム・担当ユーザーを設定。REVIEWER は「参加可能なセッション」から参加、または引き受けができます
- 割り当て済み／参加可能セッション一覧: 「自分のタスク」（`/assigned`）と「参加可能なセッション」（`/joinable`）
- セッション・モニタリング: ADMIN / TEAM_LEADER 向けに、セッション別・ユーザー別の割り当てと進捗、未割当・滞留の表示
- 複数 Reviewer の修正を集約した Consensus（多数決）による正答確定
- チームベースのアクセス制御と監査ログ
- コントリビューターランキング
- 日本語 / 英語の UI 切り替えとプロフィール編集（`/profile`）

## ロールと権限

ロール階層: **ADMIN > TEAM_LEADER > REVIEWER**（上位ロールは下位の権限を包含）

| Role | 権限 | スコープ |
|------|------|----------|
| Reviewer | 文字起こしの閲覧・修正、自分のセッション管理 | 自分のデータのみ |
| TeamLeader | Reviewer 権限 + メンバー管理、レビュー割り当て | 自チーム内 |
| Admin | 全権限（ユーザー管理、Consensus 設定、IP 制御、監査ログ） | システム全体 |

## アーキテクチャ

```
React 19 SPA (Vite 8) ──> API Gateway (HTTP API + JWT Authorizer) ──> Lambda (Handler → Service → Repository)
        │                                                                      │
   Cognito (認証)                                              DynamoDB (single-table) / S3 + CloudFront
        │                                                      Bedrock (Claude) / Comprehend / EventBridge
      WAF v2                                                              KMS (CMK)

Transcribe ジョブ完了
   └─> process-job-complete (Lambda)
         └─> SQS キュー (DraftQueue) ──> generate-draft-suggestions (Lambda) ──> Bedrock (Claude) ──> DynamoDB (draftText)
                   └─ 失敗時 ─> DLQ (DraftDlq) ──> CloudWatch アラーム

動画のスキャン完了 (MediaScanCompleted) ──> EventBridge ──> start-screen-text-job (Lambda) ──> Step Functions (フレーム抽出 → Textract OCR → 集約)
```

AI 下書きの生成は SQS キューと Lambda で非同期に行います。キューは KMS で暗号化され、処理に失敗したメッセージは DLQ に送られて CloudWatch アラームで検知します。

### 技術スタック

- **Frontend**: React 19 + TypeScript (ESM), Vite 8, TailwindCSS 4, react-router-dom v7, aws-amplify v6 (Cognito), react-i18next（日本語 / 英語）
- **Backend**: AWS Lambda (TypeScript, ESM), API Gateway HTTP API + JWT Authorizer, DynamoDB (single-table), S3 + CloudFront (署名付き URL), Bedrock (Claude) + Comprehend, EventBridge, SQS（AI 下書き生成のキューと DLQ）, Step Functions + Textract（画面内テキストの OCR）
- **Infrastructure**: AWS CDK (TypeScript), WAF v2, KMS (CMK), Cognito User Pools
- **Region**: `ap-northeast-1`（Bedrock はジオ別クロスリージョン推論プロファイルを使用）
- **Testing**: Vitest + React Testing Library + fast-check（Property-based）+ vitest-axe（WCAG 2.1 AA）, Playwright (E2E)

## リポジトリ構成

```
transcription-improvement/
├── frontend/   # React 19 SPA (Vite 8, TailwindCSS 4)
├── backend/    # AWS Lambda handlers (ESM, TypeScript) — Handler → Service → Repository
├── infra/      # AWS CDK (TypeScript) — Foundation → API → CDN → Monitoring
├── e2e/        # Playwright E2E テスト
└── .kiro/      # Spec / Steering / 設定
```

モノレポですが workspace レベルのパッケージマネージャは使いません。各パッケージ（`frontend/`, `backend/`, `infra/`, `e2e/`）で個別に `npm install` を実行してください。

## 前提条件

- Node.js 26（バージョンは `.nvmrc` を参照）
- npm
- AWS アカウントと認証情報（AWS CLI プロファイル等）
- デプロイ先リージョンでの Amazon Bedrock モデルアクセスの有効化

## セットアップ

```bash
# 各パッケージで個別に依存をインストール
cd frontend && npm install
cd ../backend && npm install
cd ../infra   && npm install
cd ../e2e     && npm install   # E2E を実行する場合のみ
```

### 環境変数（Frontend）

`frontend/.env.example` をコピーして `frontend/.env` を作成し、デプロイ済みリソースの値を設定します。

```bash
cp frontend/.env.example frontend/.env
```

| 変数 | 説明 |
|------|------|
| `VITE_BASE_PATH` | SPA のベースパス（ルート配信なら空） |
| `VITE_USER_POOL_ID` | Cognito User Pool ID |
| `VITE_USER_POOL_CLIENT_ID` | Cognito App Client ID |
| `VITE_API_ENDPOINT` | API Gateway HTTP API のエンドポイント |
| `VITE_COGNITO_DOMAIN` | Cognito Hosted UI ドメイン（任意） |

> `.env` および `.env.production` は実際の AWS リソース ID を含むため、リポジトリにはコミットされません（`.gitignore` 対象）。

### CDK コンテキスト（Infrastructure）

`infra/cdk.json` の `context` にデプロイ対象のアカウント ID やリソース ID を設定します。公開リポジトリでは値は空のプレースホルダになっています。環境ごとに別ファイルを用意し、デプロイ時に差し替えることもできます（`deploy.sh -c <path>`）。

キーは用途別に分類しています。値はすべて `infra/cdk.json` の `context` に書きます。数値は整数・下限などの検証があり、不正値のときは既定値に戻ります（例外は `stalledThresholdDays` と `draftSuggestionsEnabled` で、不正値は synth が失敗します）。

#### 基本（環境・アカウント）

| キー | 説明 |
|------|------|
| `env` | 環境名（`dev` / `staging` / `prod`）。スタック名の接頭辞。`prod` のときデータ系リソースは RETAIN、それ以外は DESTROY |
| `account` | デプロイ先アカウント ID。空なら環境変数 `CDK_DEFAULT_ACCOUNT` を使用 |
| `region` | デプロイ先リージョン（既定 `ap-northeast-1`） |

#### Cognito

| キー | 説明 |
|------|------|
| `cognitoUserPoolId` | 設定すると既存 User Pool を取り込む。空なら新規作成 |
| `cognitoUserPoolClientId` | 既存 App Client の ID |
| `cognitoDomain` | Cognito Hosted UI ドメイン |
| `initialAdminEmail` | 初期 Admin ユーザーのメールアドレス |

#### CloudFront・配信

| キー | 説明 |
|------|------|
| `cloudFrontDistributionId` | 既存（共有）ディストリビューションの ID |
| `cloudFrontKeyPairId` | 署名付き URL 用キーペア ID |
| `cloudFrontPrivateKeyParam` | 署名用秘密鍵を保存した SSM パラメータ名 |
| `basePath` | 共有 CloudFront で `/{basePath}/` 配下に SPA を配信するパス。`deploy.sh` が Vite の `VITE_BASE_PATH` として渡す |
| `cloudFrontGeoAllowlist` | CloudFront の国別許可リスト（既定 `["JP"]`、空配列なら制限なし） |

#### Bedrock

| キー | 説明 |
|------|------|
| `bedrockModelId` | 使用する Bedrock モデル。JP または EU のジオ別クロスリージョン推論プロファイルのみ使用します（`jp.` / `eu.`）。APAC は使用しません。`us.` / `apac.` / `global.` は synth 時に拒否されます。既定は `jp.anthropic.claude-haiku-4-5-20251001-v1:0`。EU データレジデンシーでは `eu.anthropic.claude-sonnet-5-5` を指定（EU 宛先リージョンでモデルアクセスの有効化が必要） |

#### AI 下書き・修正候補

| キー | 説明 |
|------|------|
| `draftSuggestionsEnabled` | AI 下書き生成（SQS・DLQ・Lambda）のスイッチ（既定 `true`）。`false` で生成停止。`true` / `false` 以外は synth 失敗 |
| `suggestionScreenContextMaxChars` | 修正候補プロンプトに含める画面テキストの最大文字数 |
| `suggestionGlossaryMaxTerms` | 修正候補プロンプトに含める用語集の最大件数（1〜500） |
| `suggestionContextPaddingSeconds` | セグメント前後に付加する画面テキストの秒数 |

#### 画面内テキスト OCR

キーを設定すると Lambda の環境変数（`SCREEN_TEXT_*`）として渡されます。未設定なら backend 側の既定値が使われます。

| キー | 説明 |
|------|------|
| `screenTextSceneThreshold` | シーン切替検出のしきい値（0.0001〜1） |
| `screenTextMinGapSeconds` | フレーム抽出の最小間隔（秒） |
| `screenTextSafetyIntervalSeconds` | 変化がなくても抽出する安全間隔（秒） |
| `screenTextMaxFrames` | 抽出するフレーム数の上限 |
| `screenTextMaxLines` | 保存するテキスト行数の上限 |
| `screenTextMinConfidence` | OCR の最小信頼度 |
| `screenTextMinChars` | 採用する行の最小文字数 |
| `screenTextMergeGapSeconds` | 同一テキストを 1 区間に結合する最大間隔（秒） |
| `screenTextChromeWindowSeconds` | 固定 UI（chrome）判定の時間窓（秒） |
| `screenTextChromeCoverage` | 固定 UI と判定する出現率 |
| `screenTextChromeMinWindows` | 固定 UI 判定に必要な最小窓数 |
| `screenTextChromeMinActiveWindows` | 固定 UI 判定に必要な最小アクティブ窓数 |
| `screenTextNameTileMaxAreaRatio` | 参加者名タイルとみなす面積比の上限 |
| `screenTextOcrConcurrency` | OCR の Step Functions Map 並列数（既定 2、1〜40） |
| `screenTextMaxVideoSeconds` | 処理対象とする動画の最大長（秒） |
| `screenTextPipelineTimeoutSeconds` | パイプライン全体のタイムアウト（秒。既定 3600、600〜86400） |

#### 用語集

| キー | 説明 |
|------|------|
| `glossaryMaxTermsPerTeam` | チームごとの用語数の上限（1〜100000） |
| `glossaryCsvMaxBytes` | 用語集 CSV のインポート上限サイズ（バイト） |
| `glossaryCsvMaxRows` | 用語集 CSV のインポート上限行数 |

#### アクセス制御・アップロード・暗号化

| キー | 説明 |
|------|------|
| `allowedIpCidrs` | WAF の IP 許可リスト（CIDR） |
| `kmsKeyAdminArns` | KMS キー管理者の ARN 一覧 |
| `transcribeDataAccessRoleArn` | Transcribe カスタム言語モデル用のデータアクセスロール ARN |
| `allowedUploadOrigins` | 署名付き URL 直接アップロードで許可する CORS オリジン（カンマ区切り。空なら `*`） |
| `presignedUrlExpirySeconds` | アップロード署名付き URL の有効秒数（既定 300） |

#### ストレージのライフサイクル

| キー | 説明 |
|------|------|
| `mediaGlacierTransitionDays` | メディアを Glacier Instant Retrieval へ移行する日数（既定 14。Deep Archive へはこの値 + 90 日） |
| `dataTranscriptionExpirationDays` | Data バケットの `transcriptions/{jobId}/output.json` を削除するまでの日数（既定 30） |

#### WAF

| キー | 説明 |
|------|------|
| `wafAuthRateLimitPer5Min` | 認証系パスの IP 別レート制限（5 分あたり、既定 25） |
| `wafGeneralRateLimitPer5Min` | CloudFront WAF の一般レート制限（5 分あたり、IP 別、既定 500） |
| `wafGeneralIpRateLimitPer5Min` | リージョナル WAF の IP 別レート制限（5 分あたり、既定 2000） |
| `wafManagedRuleAction` | AWS マネージドルールの動作。`block` で遮断、それ以外は `count`（観測のみ） |

#### 監視アラーム

| キー | 説明 |
|------|------|
| `alarmLambdaErrorRatePercent` | Lambda エラー率（%）のしきい値（既定 5） |
| `alarmDynamoThrottleCount` | DynamoDB スロットリング件数のしきい値（既定 10） |
| `alarm4xxRatePercent` | API 4xx 率（%）のしきい値（既定 10） |
| `alarm5xxRatePercent` | API 5xx 率（%）のしきい値（既定 1） |

#### 運用（業務ルール）

| キー | 説明 |
|------|------|
| `minReviewersForAutoConsensus` | Consensus 自動集約を開始する最低 Reviewer 数（既定 3） |
| `stalledThresholdDays` | レビュー活動がなく IN_PROGRESS のセッションを「停滞」と判定する日数（既定 7、1〜90。範囲外は synth 失敗） |

## 開発

```bash
# Frontend 開発サーバー
cd frontend && npm run dev

# ビルド
cd frontend && npm run build
cd backend  && npm run build
cd infra    && npm run build
```

## テスト

```bash
# Frontend（ユニット + プロパティ + アクセシビリティ）
cd frontend && npm test

# Backend（ユニット + プロパティ）
cd backend && npm test

# Backend 統合テスト（LocalStack が必要）
cd backend && npx vitest --run --config vitest.integration.config.ts

# Infrastructure（CDK スナップショット / アサーション）
cd infra && npm test

# E2E（Playwright。デプロイ済み環境と e2e/.env が必要）
cd e2e && npm test
```

Correction / Consensus / Score / Search / IP filtering / Upload / Download / Deletion / Language Model / Transcription Job などの重要ロジックは fast-check による Property-based テストで要件との整合を検証しています。

## デプロイ

```bash
cd infra

# 差分確認
npm run diff

# 全スタックをデプロイ（Foundation → API → CDN → Monitoring）
npm run deploy
```

ルートの `deploy.sh` はフロントエンドのビルドから CDK デプロイまでを一括実行するスクリプトです。使用前に `AWS_PROFILE` を自分の環境に合わせて設定してください（リポジトリ上はプレースホルダになっています）。

```bash
./deploy.sh                       # 既定の cdk.json を使用
./deploy.sh -c path/to/cdk.json   # 別の CDK コンテキストで上書き
```

## 運用スクリプト

### データのバックフィル（`infra/`）

`infra/package.json` の scripts から実行します。いずれも既定は dry-run（書き込みなし）で、`--execute` を付けたときだけ書き込みます。`--env prod` の実行時は対話での確認が必要です。AWS 認証情報は AWS SDK の標準の解決順で取得します。対象テーブルとリージョンは環境変数 `DYNAMODB_TABLE_NAME`（既定 `TranscriptionReviewApp`）と `AWS_REGION`（既定 `ap-northeast-1`）で変更できます。

| スクリプト | 用途 |
|------------|------|
| `backfill:review-assignments` | Reviewer / TeamLeader がアップロードしたセッションのうち、ReviewAssignment も TeamAssignment もないものに、アップロードした本人の ReviewAssignment を作成し、セッション一覧に表示されるようにします |
| `backfill:team-assignments` | セッション一覧から担当チームを割り当てたのに TeamAssignment が作成されていないセッションに、TeamAssignment を作成します。`--include-session ID` で、監査ログの保持期間（90 日）より古い割り当ても個別に対象にできます |
| `backfill:draft-suggestions` | AI 下書きの生成に失敗（FAILED / PARTIAL）または生成依頼が失われたセッションについて、生成依頼を SQS キューへ再送します。`--session-id ID` で単一セッション、`--limit N` で 1 回の投入数を制限できます。`--execute` には環境変数 `DRAFT_QUEUE_URL`（CDK の出力値）が必要で、DRAFTJOB が存在しないセッションを対象にするには `DRAFT_FEATURE_START_AT`（機能のデプロイ時刻、ISO 8601）も必要です |

```bash
cd infra

# 1. 変更内容の確認（dry-run、書き込みなし）
npm run backfill:review-assignments
npm run backfill:team-assignments
npm run backfill:draft-suggestions

# 2. dev 環境へ実際に書き込む（オプションは -- の後ろに渡す）
npm run backfill:review-assignments -- --execute
npm run backfill:team-assignments -- --execute
DRAFT_QUEUE_URL=<キューの URL> npm run backfill:draft-suggestions -- --execute --limit 20

# prod は --env prod を指定し、対話の確認に答える
npm run backfill:review-assignments -- --execute --env prod
```

各スクリプトのオプションの詳細は、`infra/scripts/backfill-*.ts` の冒頭のコメントを参照してください。

### シェルスクリプト（リポジトリルート）

`deploy.sh` と `destroy.sh` は GitHub から `/tmp/transcription-improvement` へ `git clone --depth 1` して作業します。ローカルの作業ツリーをそのままデプロイ・削除するものではありません。使用前に、各スクリプト冒頭の `AWS_PROFILE` を自分の環境に合わせてください（リポジトリ上はプレースホルダです）。

| スクリプト | 用途 | 主なオプション |
|------------|------|----------------|
| `deploy.sh` | クローン、Node.js バージョン確認（`.nvmrc`）、`cdk.json` の差し替え、frontend のビルド、`cdk bootstrap`、`cdk diff --all`、`cdk deploy --all` を一括で実行します | `-c, --cdk-context PATH`, `-h` |
| `destroy.sh` | クローンして `infra/scripts/destroy.sh` を呼び、スタックと残存リソースを削除します。既定は dry-run です。prod で `--execute` を付けると `DELETE PRODUCTION` の入力が必要です | `-c, --cdk-context PATH`, `-e, --env dev\|staging\|prod`（既定 dev）, `--execute`, `-h` |
| `e2e-test.sh` | `deploy.sh` が作成したクローン内の `e2e/` で、`.env` の配置、依存のインストール、テストデータの投入（seed）、E2E の実行、結果表示を行います。`deploy.sh` の実行後が前提です | `-e, --env PATH`（既定 `~/e2e.env`）, `--headed`, `--ui`, `--grep/-g PATTERN`, `--skip-install`, `--skip-seed`, `-h` |
| `deploy-and-test.sh` | `~/deploy.sh` でデプロイし、10 秒待ってから `~/e2e-test.sh` で E2E を実行するパイプラインです | `-c, --cdk-context PATH`（既定 `~/cdk.json`）, `-e, --env PATH`（既定 `~/e2e.env`）, `--skip-deploy`, `--skip-test`, `--skip-seed`, `--test-headed`, `--test-grep PATTERN`, `-h` |

```bash
./deploy.sh -c path/to/cdk.json            # デプロイ
./destroy.sh -c path/to/cdk.json           # 削除の dry-run（既定）
./destroy.sh -c path/to/cdk.json --execute # 実際に削除
./deploy-and-test.sh --skip-deploy         # デプロイを省略して E2E のみ実行
```

`infra/scripts/` には、削除の本体 `destroy.sh`、Node.js バージョン確認の `check-node-version.sh`、画面内テキスト抽出用の ffmpeg レイヤーを取得する `fetch-ffmpeg-layer.sh` もあります。ffmpeg のバイナリは git 管理外のため、`cdk synth` や `cdk deploy` をローカルで実行する前に `fetch-ffmpeg-layer.sh` を実行してください（`deploy.sh` は自動で実行します）。

## マニュアル生成

操作マニュアル（HTML）は、E2E 環境でアプリを実際に操作しながらスクリーンショットと手順を収集して生成します。`e2e/` で次の順に実行します。

```bash
cd e2e
npm run manual         # 1. Manual_Spec（e2e/manual/*.spec.ts）を実行し、スクリーンショットと手順データを生成
npm run manual:build   # 2. 生成データから単一の HTML を組み立てる
npm run manual:test    # 3. マニュアル生成処理（Manual_Builder）のユニット・プロパティテスト
```

- **前提条件**: `npm run manual` には、デプロイ済みの環境と `e2e/.env`（`e2e/.env.example` をコピーして設定）が必要です。`npm run manual:build` は `npm run manual` の出力を使います。`npm run manual:test` は Manual_Builder 単体のテストで、デプロイ済み環境を必要としません。
- **出力先**: `e2e/manual/output/manual.html`（スクリーンショットは `e2e/manual/output/screenshots/`、手順データは `e2e/manual/output/steps/`）。`e2e/manual/output/` は git 管理外です。
- セットアップの詳細は `e2e/SETUP.md` を参照してください。

## ドキュメント

| 文書 | 役割 |
|------|------|
| [`README.md`](README.md) | プロジェクトの概要、機能、アーキテクチャ、セットアップ、設定キー、運用スクリプト、マニュアル生成の手順（本書） |
| [`.kiro/README.md`](.kiro/README.md) | `.kiro/` 配下（Spec、Steering、設定）の構成と spec 一覧。過去の設計判断を探すときに参照します |
| [`specs/README.md`](specs/README.md) | Playwright E2E / UI のテストプランを置くディレクトリの説明。Kiro の仕様（requirements / design / tasks）は `.kiro/specs/` にあります |
| [`e2e/SETUP.md`](e2e/SETUP.md) | E2E テストのセットアップ手順（前提条件、`e2e/.env`、scripts、`manual` project の実行方法） |
| [`e2e/test-plan.md`](e2e/test-plan.md) | E2E テストの計画と、`e2e/tests/` の各ディレクトリが対象とするシナリオ |

開発規約（技術スタック、構成、i18n とエラーコード）は `.kiro/steering/` の各ファイルを正とします。

## ライセンス

本プロジェクトは [GNU General Public License v3.0](LICENSE)（GPL-3.0）の下で公開されています。詳細は `LICENSE` ファイルを参照してください。
