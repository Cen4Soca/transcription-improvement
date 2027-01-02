# E2E テスト実行 事前準備ガイド

## 目次

1. [前提条件](#1-前提条件)
2. [Playwright のインストール](#2-playwright-のインストール)
3. [環境変数の設定](#3-環境変数の設定)
4. [テスト対象環境の準備](#4-テスト対象環境の準備)
5. [Admin テストユーザーの準備](#5-admin-テストユーザーの準備)
6. [シードデータの投入](#6-シードデータの投入)
7. [globalSetup / globalTeardown の実装](#7-globalsetup--globalteardown-の実装)
8. [Playwright 設定ファイル](#8-playwright-設定ファイル)
9. [認証フィクスチャ](#9-認証フィクスチャ)
10. [実行手順](#10-実行手順)（npm scripts 一覧、マニュアルの生成を含む）
11. [トラブルシューティング](#11-トラブルシューティング)

### 補足

- [MediaFile シードデータの投入方法](#補足-mediafile-シードデータの投入方法)

---

## 1. 前提条件

以下がローカル環境にインストールされていること：

| ツール | 最低バージョン | 確認コマンド |
|--------|--------------|-------------|
| Node.js | 26.x（リポジトリ直下の `.nvmrc` と同じ。`nvm use` で切り替え） | `node --version` |
| npm | Node.js 26 に同梱のバージョン | `npm --version` |
| AWS CLI | 2.x | `aws --version` |

### AWS 認証情報

テスト対象の AWS アカウントに対する認証情報が設定されていること：

```bash
# プロファイル確認
aws sts get-caller-identity --profile <your-profile>
```

必要な IAM 権限（テストデータ投入・Cognito ユーザー操作用）:
- `cognito-idp:AdminCreateUser`
- `cognito-idp:AdminSetUserPassword`
- `cognito-idp:AdminDisableUser`
- `cognito-idp:AdminDeleteUser`
- `cognito-idp:AdminUpdateUserAttributes`
- `cognito-idp:AdminInitiateAuth`
- `dynamodb:PutItem`, `dynamodb:BatchWriteItem`, `dynamodb:DeleteItem`

---

## 2. Playwright のインストール

`e2e/` ディレクトリには独立した `package.json`（コミット済み）がある。依存関係を入れてブラウザを用意する：

```bash
cd e2e
npm install
npx playwright install --with-deps chromium
```

> **補足**: `chromium` のみインストールすることで CI の時間とストレージを節約。
> マルチブラウザテストが必要な場合は `npx playwright install` で全ブラウザを追加。

### ディレクトリ構成（最終形）

```
e2e/
├── package.json
├── package-lock.json
├── playwright.config.ts
├── tsconfig.json
├── .env                      # ローカル用（.gitignore 対象）
├── .env.example              # テンプレート（Git 管理）
├── .gitignore
├── global-setup.ts
├── global-teardown.ts
├── test-plan.md              # テストプラン
├── .auth/                    # 固定テストユーザー情報（.gitignore 対象）
│   └── test-users.json
├── fixtures/
│   └── auth.ts
├── helpers/
│   ├── api-helper.ts         # テスト用 API 直接呼び出し
│   ├── axe-helper.ts         # アクセシビリティ検査
│   ├── cognito-helper.ts     # Cognito Admin SDK ラッパー
│   ├── dynamodb-helper.ts    # DynamoDB 直接操作
│   └── ui-helper.ts          # UI 操作の共通処理
├── seed/
│   ├── seed-data.ts          # DynamoDB シードデータ投入
│   ├── seed-media-files.ts   # メディアファイルの S3 / DynamoDB 投入
│   └── media-files/          # マニュアル用の実メディア置き場
├── tests/                    # バグ検出 E2E（project: chromium）
│   ├── accessibility/ admin/ auth/ error-handling/
│   └── language-models/ navigation/ ranking/ sessions/ upload/
└── manual/                   # マニュアル生成（project: manual）
    ├── {NN}-{section}.spec.ts
    ├── manual-recorder.ts
    ├── build-manual.ts
    └── output/               # 生成物（.gitignore 対象）
```

---

## 3. 環境変数の設定

`.env.example` を `.env` にコピーし、各値を設定する：

```bash
cp .env.example .env
```

### `.env.example` の内容

```env
# テスト対象のフロントエンド URL
BASE_URL=https://dev.example.com

# API エンドポイント URL（Admin API 直接呼び出し用）
API_ENDPOINT=https://api-dev.example.com

# Cognito 設定（Admin SDK 操作用）
COGNITO_USER_POOL_ID=ap-northeast-1_XXXXXXXXX
COGNITO_CLIENT_ID=xxxxxxxxxxxxxxxxxxxxxxxxxx
COGNITO_REGION=ap-northeast-1

# Admin ユーザー認証情報（事前に Cognito に登録済み）
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=<Admin のパスワード>

# テストユーザーに設定するパスワード
TEST_USER_PASSWORD=<テストユーザーのパスワード>

# AWS プロファイル（DynamoDB シード投入に使用）
AWS_PROFILE=dev
AWS_REGION=ap-northeast-1

# DynamoDB テーブル名
DYNAMODB_TABLE_NAME=TranscriptionReviewApp

# メディアバケット名（seed:media で使用）
MEDIA_BUCKET_NAME=transcription-review-media-123456789012

# シードデータの所有者にする Admin の userId（任意。未設定時は e2e-admin-user-001）
ADMIN_USER_ID=e2e-admin-user-001
```

`e2e/.env.example` が正であり、上記はその抜粋。値はダミーで、実際の値は `.env`（Git 管理外）にのみ記載する。

### 値の取得方法

| 変数 | 取得方法 |
|------|---------|
| `BASE_URL` | `aws cloudformation describe-stacks --stack-name dev-CdnStack` の Outputs（`DistributionDomainName`）から CloudFront URL |
| `API_ENDPOINT` | `aws cloudformation describe-stacks --stack-name dev-ApiStack` の Outputs（`HttpApiUrl`）から API URL |
| `COGNITO_USER_POOL_ID` | `aws cognito-idp list-user-pools --max-results 10` |
| `COGNITO_CLIENT_ID` | `aws cognito-idp list-user-pool-clients --user-pool-id <pool-id>` |
| `MEDIA_BUCKET_NAME` | `aws cloudformation describe-stacks --stack-name dev-FoundationStack` の Outputs から `MediaBucketName` |
| `ADMIN_USER_ID` | 事前登録済み Admin の DynamoDB userId（任意。未設定時は `e2e-admin-user-001`） |

### コマンド例（dev・プロファイル指定）

```bash
PROFILE=dev
REGION=ap-northeast-1

# API_ENDPOINT — 末尾スラッシュなし・ステージ込みのベース URL を取得する。
# スタック名は `{env}-ApiStack` 形式（例: dev-ApiStack）。まず一覧で確認する:
aws cloudformation list-stacks \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE \
  --query "StackSummaries[].StackName" --output text \
  --region "$REGION" --profile "$PROFILE"

# Outputs から API URL を絞り込む
aws cloudformation describe-stacks --stack-name dev-ApiStack \
  --query "Stacks[0].Outputs[?OutputKey=='HttpApiUrl'].OutputValue" \
  --output text --region "$REGION" --profile "$PROFILE"

# 代替: API Gateway から直接
aws apigatewayv2 get-apis \
  --query "Items[].{Name:Name,Endpoint:ApiEndpoint}" \
  --output table --region "$REGION" --profile "$PROFILE"

# BASE_URL — CloudFront URL（basePath 配下配信なら完全パスまで含める。例: https://xxxx.cloudfront.net/transcription-improvement-dev/）
aws cloudformation describe-stacks --stack-name dev-CdnStack \
  --query "Stacks[0].Outputs" --output table \
  --region "$REGION" --profile "$PROFILE"

# MEDIA_BUCKET_NAME — Foundation スタックの Output
aws cloudformation describe-stacks --stack-name dev-FoundationStack \
  --query "Stacks[0].Outputs[?OutputKey=='MediaBucketName'].OutputValue" \
  --output text --region "$REGION" --profile "$PROFILE"
```

> **疎通確認**: `curl -i "<API_ENDPOINT>/admin/users"` が `401`（JWT 認証エラー）を返せば URL は到達可能。
> `404` の場合はステージ名やパスの付け方（HTTP API の `$default` ステージか名前付きステージか）を見直す。
> `API_ENDPOINT` は `helpers/api-helper.ts` が `${API_ENDPOINT}/admin/users` のように連結するため、**末尾スラッシュを付けない**。

---

## 4. テスト対象環境の準備

### 方式 A: デプロイ済み dev 環境に対してテスト（推奨）

```bash
# dev 環境にデプロイ済みであることを確認
cd infra
npx cdk diff --all
```

テストは CloudFront 経由で配信されたフロントエンド + API Gateway に対して実行する。
この場合 `BASE_URL` はデプロイ済みの CloudFront URL を設定する。

### 方式 B: ローカル開発サーバーに対してテスト

```bash
# フロントエンド起動
cd frontend
npm install
npm run dev
# → http://localhost:5173

# .env に設定
# BASE_URL=http://localhost:5173
# API_ENDPOINT は dev 環境の API Gateway URL を指定
```

> **注意**: ローカルの場合でも API は dev 環境（AWS）のものを使用する。
> Cognito 認証も実際の User Pool に対して行われる。

---

## 5. Admin テストユーザーの準備

テスト実行には **1 名の Admin ユーザー** が Cognito に事前登録されている必要がある。
このユーザーは `globalSetup` で TeamLeader / Reviewer を作成するために使用する。

### 5.1 Cognito に Admin ユーザーを作成（初回のみ）

```bash
# ユーザー作成
aws cognito-idp admin-create-user \
  --user-pool-id ap-northeast-1_XXXXXXXXX \
  --username admin-e2e@example.com \
  --user-attributes \
    Name=email,Value=admin-e2e@example.com \
    Name=email_verified,Value=true \
    Name=custom:role,Value=ADMIN \
    Name=custom:displayName,Value="E2E Admin" \
  --temporary-password '<一時パスワード>' \
  --message-action SUPPRESS \
  --region ap-northeast-1
```

### 5.2 パスワードを確定する（FORCE_CHANGE_PASSWORD 解除）

```bash
aws cognito-idp admin-set-user-password \
  --user-pool-id ap-northeast-1_XXXXXXXXX \
  --username admin-e2e@example.com \
  --password '<Admin のパスワード>' \
  --permanent \
  --region ap-northeast-1
```

### 5.3 DynamoDB にも Admin ユーザーレコードを登録

```bash
aws dynamodb put-item \
  --table-name TranscriptionReviewApp \
  --item '{
    "PK": {"S": "USER#<userId>"},
    "SK": {"S": "PROFILE"},
    "userId": {"S": "<userId>"},
    "email": {"S": "admin-e2e@example.com"},
    "displayName": {"S": "E2E Admin"},
    "role": {"S": "ADMIN"},
    "isActive": {"BOOL": true},
    "createdAt": {"S": "2024-01-01T00:00:00.000Z"},
    "GSI1PK": {"S": "ROLE#ADMIN"},
    "GSI1SK": {"S": "USER#<userId>"}
  }' \
  --region ap-northeast-1
```

> `<userId>` は UUID v4 で生成: `uuidgen | tr '[:upper:]' '[:lower:]'`

### 5.4 ログイン確認

```bash
aws cognito-idp admin-initiate-auth \
  --user-pool-id ap-northeast-1_XXXXXXXXX \
  --client-id <client-id> \
  --auth-flow ADMIN_USER_PASSWORD_AUTH \
  --auth-parameters \
    USERNAME=admin-e2e@example.com,PASSWORD='<Admin のパスワード>' \
  --region ap-northeast-1
```

`AuthenticationResult.IdToken` が返れば準備完了。

---

## 6. シードデータの投入

テストが依存するデータを DynamoDB に事前投入する。
投入スクリプトは `e2e/seed/seed-data.ts`（`npm run seed`）と `e2e/seed/seed-media-files.ts`（`npm run seed:media`）。

### 必要なシードデータ

| データ種別 | 件数 | 用途 |
|-----------|------|------|
| ReviewSession (PENDING) | 20+ | フィルターテスト |
| ReviewSession (IN_PROGRESS) | 20+ | フィルターテスト |
| ReviewSession (COMPLETED) | 20+ | フィルターテスト + ページネーション |
| MediaFile (音声) | 3+ | 校閲画面テスト |
| MediaFile (動画) | 1+ | 動画再生テスト |
| Transcription + Segments | 3+ | セグメント編集テスト |
| Correction | 10+ | Consensus テスト |
| Team | 2+ | チーム管理テスト |
| ランキングデータ | 30+ | ページネーション・フィルターテスト |
| IP Allowlist エントリ | 3+ | IP 管理テスト |
| 監査ログ | 50+ | 監査ログ検索・ページネーションテスト |

### シードスクリプトの実行

```bash
cd e2e
npm run seed          # セッション・文字起こし・チーム等（seed/seed-data.ts）
npm run seed:media    # メディアファイル（seed/seed-media-files.ts。後述の補足を参照）
```

> **注意**: シードデータは冪等に設計する（再実行しても重複しない）。
> テスト固有の ID プレフィックス `e2e-` を付与して本番データと区別する。

---

## 7. globalSetup / globalTeardown の実装

テスト用ユーザーは毎回作らず、**固定メールアドレスのユーザーを再利用**する（Cognito のメール送信上限を避けるため）。
実装は `e2e/global-setup.ts` / `e2e/global-teardown.ts` を正とする。

### 7.1 globalSetup の処理フロー

1. `e2e/.auth/test-users.json` が既にあれば、Cognito / DynamoDB の確認をせずに再利用して終了する。
   `E2E_FORCE_USER_PROVISION=1` を付けると再プロビジョニングする。
2. TeamLeader（`e2e-leader@test.example.com`）を、Cognito（`MessageAction: SUPPRESS`、メール送信なし）と DynamoDB のユーザーレコードの両方に作成する。既にあれば再利用する。
3. Reviewer（`e2e-reviewer@test.example.com`）を同様に作成する。
4. DynamoDB のレコードの `userId` を正として、`.auth/test-users.json` に保存する。所属チームは `seed/seed-data.ts` が作る `e2e-team-001`。

Admin ユーザーは globalSetup では作らない。セクション 5 で事前に登録し、`.env` の `ADMIN_EMAIL` / `ADMIN_PASSWORD` で指定する。

#### `.auth/test-users.json` の構造

```json
{
  "createdAt": "2024-12-01T10:00:00.000Z",
  "teamLeader": {
    "userId": "uuid-xxx",
    "email": "e2e-leader@test.example.com",
    "displayName": "E2E テストリーダー",
    "role": "TEAM_LEADER",
    "password": "<TEST_USER_PASSWORD の値>"
  },
  "reviewer": {
    "userId": "uuid-yyy",
    "email": "e2e-reviewer@test.example.com",
    "displayName": "E2E テストレビュアー",
    "role": "REVIEWER",
    "password": "<TEST_USER_PASSWORD の値>"
  },
  "teamId": "e2e-team-001"
}
```

このファイルにはパスワードが入るため Git に含めない（`.gitignore` 対象）。

### 7.2 globalTeardown の処理

固定ユーザーと共有チーム `e2e-team-001` は再利用するため、**何も削除しない**（ログ出力のみ）。
テスト中に作成した一時データ（例: ユーザー管理テストで作るユーザー、一時チーム、IP 許可リストのエントリ）は、各テストの中で後始末する。

---

---

## 8. Playwright 設定ファイル

### `e2e/playwright.config.ts`

設定の正は `e2e/playwright.config.ts`。要点は次のとおり。

- ESM のため `__dirname` は `fileURLToPath(import.meta.url)` から作り、`.env` を読み込む。
- `workers: 1`、`fullyParallel: false`（固定ユーザーを共有するため順次実行）。CI では `retries: 2`。
- `globalSetup` / `globalTeardown` は全 project で共通。
- `use`: `baseURL` は `BASE_URL`、`locale: 'ja-JP'`、`timezoneId: 'Asia/Tokyo'`。

| project | testDir | 対象 | 用途 |
|---------|---------|------|------|
| `chromium`（既定） | `./tests` | `tests/` 配下の spec | バグ検出 E2E |
| `manual` | `./manual` | `manual/**/*.spec.ts` | マニュアル用のスクリーンショットと手順の収集（viewport 1280×720、16:9。縦長の全画面撮影はせず、ビューポート内のみ撮影する） |

`manual` project は `*.spec.ts` のみを対象にするため、Manual_Builder 用の `*.test.ts`（`node:test`）は Playwright に拾われない。

### `e2e/tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": ".",
    "resolveJsonModule": true
  },
  "include": ["**/*.ts"],
  "exclude": ["node_modules", "dist"]
}
```

### `e2e/.gitignore`

```
node_modules/
dist/
.auth/
.env
test-results/
playwright-report/
blob-report/
```

---

## 9. 認証フィクスチャ

### `e2e/helpers/cognito-helper.ts`

Cognito Admin SDK のラッパー。主な関数は `adminAuth`（`ADMIN_USER_PASSWORD_AUTH` でログインして IdToken を取得）、`setUserPassword`、`createForceChangePasswordUser`、`deleteUser`、`getCognitoUserSub`、`ensureCognitoUser`（メール送信なしで作成し、再利用する）。

### `e2e/fixtures/auth.ts`

Playwright のテストに次のフィクスチャを提供する。

| フィクスチャ | 内容 |
|-------------|------|
| `loginAsAdmin(page)` | `.env` の `ADMIN_EMAIL` / `ADMIN_PASSWORD` でログインフォームからログインし、「管理」メニューの表示まで待つ |
| `loginAsTeamLeader(page)` | `.auth/test-users.json` の TeamLeader でログインし、「言語モデル管理」メニューの表示まで待つ |
| `loginAsReviewer(page)` | 同 Reviewer でログインする |
| `testUsers` | `.auth/test-users.json` の内容 |

いずれも `page.goto('./')` でトップへ移動し、`LoginForm`（`frontend/src/components/LoginForm.tsx`）のメールアドレス・パスワード欄と「ログイン」ボタンで認証する。
ログイン後はセッション一覧（`aria-label="校閲セッション一覧"`）またはメインナビゲーションの表示を待つ。

> **注意**: E2E は Cognito の SRP 認証を使う `LoginForm` 経由でログインする（Hosted UI 経由のログインは対象外）。
> ブラウザ経由のログインは SRP を使うため、App Client の既定設定で動く。
> 一方、Admin SDK の `adminAuth`（`cognito-helper.ts`）は `ADMIN_USER_PASSWORD_AUTH` を使う。使用するのは `tests/admin/role-change-session-invalidation.spec.ts` と `tests/sessions/team-departure-visibility.spec.ts` の 2 本で、マニュアル生成（`manual` project）は使わない。
> dev 環境の App Client（`describe-user-pool-client` で確認）は `ALLOW_ADMIN_USER_PASSWORD_AUTH` / `ALLOW_USER_SRP_AUTH` / `ALLOW_REFRESH_TOKEN_AUTH` が有効で、追加の設定は不要。
> CDK が新規作成する App Client（`foundation-stack.ts`）は SRP とリフレッシュトークンのみ有効なため、既存の App Client を使わず CDK 作成のクライアントで E2E を行う環境では、上記 2 本のために `ALLOW_ADMIN_USER_PASSWORD_AUTH` を追加する。

---

## 10. 実行手順

### 初回セットアップ（一度だけ）

```bash
# 1. e2e ディレクトリに移動
cd e2e

# 2. 依存関係インストール
npm install

# 3. Playwright ブラウザインストール
npx playwright install --with-deps chromium

# 4. 環境変数ファイル作成
cp .env.example .env
# → .env を実際の値で埋める

# 5. Admin ユーザーが Cognito + DynamoDB に存在することを確認
# （セクション5参照）

# 6. シードデータ投入
npm run seed
npm run seed:media
```

### テスト実行

```bash
# 全テスト実行（project: chromium）
npm test

# 特定スイートのみ
npx playwright test tests/auth/
npx playwright test tests/admin/
npx playwright test tests/sessions/

# UI モードで実行（デバッグ用）
npm run test:ui

# headed モードで実行（ブラウザ表示）
npm run test:headed

# デバッグ実行（Playwright Inspector）
npm run test:debug

# 特定テストのみ
npx playwright test -g "セッション一覧"
```

### テストレポート確認

```bash
npm run report
```

### npm scripts 一覧

`e2e/package.json` の `scripts` に定義された全コマンド。`e2e/` ディレクトリで実行する。

| コマンド | 実体 | 用途 |
|---------|------|------|
| `npm test` | `playwright test` | E2E テストを実行する（既定は project `chromium`、`tests/` 配下） |
| `npm run test:headed` | `playwright test --headed` | ブラウザを表示して実行する |
| `npm run test:ui` | `playwright test --ui` | Playwright の UI モードで実行する |
| `npm run test:debug` | `playwright test --debug` | Playwright Inspector でデバッグ実行する |
| `npm run report` | `playwright show-report` | HTML レポート（`playwright-report/`）を開く |
| `npm run seed` | `tsx seed/seed-data.ts` | DynamoDB にテストデータ（セッション、セグメント、Correction、チーム、ランキング、IP 許可リスト、監査ログ）を投入する |
| `npm run seed:media` | `tsx seed/seed-media-files.ts` | テスト用メディアファイルを S3 へアップロードし、MediaFile レコードを DynamoDB に投入する |
| `npm run manual` | `playwright test --project=manual` | マニュアル用 spec（`manual/*.spec.ts`）を実行し、スクリーンショットと手順データを `manual/output/` に出力する |
| `npm run manual:build` | `tsx manual/build-manual.ts` | `manual/output/steps/*.json` から単一の `manual/output/manual.html` を生成する |
| `npm run manual:test` | `tsx --test manual/build-manual*.test.ts`（8 ファイルを個別指定） | マニュアルビルダー（`build-manual.ts`）のユニットテストとプロパティテストを実行する。AWS 環境は不要 |

### マニュアルの生成（project: `manual`）

`manual` は `playwright.config.ts` に定義された Playwright project で、`manual/` 配下の `*.spec.ts` を実行して、画面の手順とスクリーンショットを収集する。
収集したデータから HTML マニュアルを 1 ファイルで組み立てる。

**前提条件**

- セクション 3〜6 が完了していること（`.env` の設定、Admin ユーザー、シードデータ。メディアの表示には `npm run seed:media` も必要）。
- `BASE_URL` のアプリが、デプロイ済みまたはローカルで到達可能であること。
- `manual` project も `globalSetup` を通るため、固定テストユーザー（`.auth/test-users.json`）が使われる。

**実行手順（この順に実行する）**

```bash
cd e2e

# 1. 手順とスクリーンショットを収集（manual/output/steps/*.json と screenshots/ を出力）
npm run manual

# 2. 収集したデータから HTML マニュアルを生成
npm run manual:build

# 3. ビルダーのユニット・プロパティテストを実行（生成ロジックを変更したときに実行）
npm run manual:test
```

| 項目 | 内容 |
|------|------|
| 出力先 | `e2e/manual/output/manual.html` |
| 中間ファイル | `e2e/manual/output/steps/*.json`（手順）、`e2e/manual/output/screenshots/`（PNG） |
| Git 管理 | `manual/output/` は `.gitignore` 対象（生成物はコミットしない） |
| 特定の章のみ収集 | `npx playwright test --project=manual manual/03-review.spec.ts` |
| 書き込み操作 | manual の各 spec は書き込みを実行せず、画面の説明だけを記録する |

> `manual:build` は `manual:test` に依存しない。`manual:test` は `npm run manual` の出力がなくても実行できる。

### CI/CD での実行

```yaml
# GitHub Actions 例
- name: Run E2E tests
  working-directory: e2e
  env:
    BASE_URL: ${{ secrets.E2E_BASE_URL }}
    API_ENDPOINT: ${{ secrets.E2E_API_ENDPOINT }}
    COGNITO_USER_POOL_ID: ${{ secrets.COGNITO_USER_POOL_ID }}
    COGNITO_CLIENT_ID: ${{ secrets.COGNITO_CLIENT_ID }}
    COGNITO_REGION: ap-northeast-1
    ADMIN_EMAIL: ${{ secrets.E2E_ADMIN_EMAIL }}
    ADMIN_PASSWORD: ${{ secrets.E2E_ADMIN_PASSWORD }}
    TEST_USER_PASSWORD: ${{ secrets.E2E_TEST_USER_PASSWORD }}
  run: |
    npm ci
    npx playwright install --with-deps chromium
    npm test
```

---

## 11. トラブルシューティング

### 認証関連

| 問題 | 原因 | 対処 |
|------|------|------|
| `NotAuthorizedException` | パスワード不一致 or ユーザー無効 | `.env` の認証情報を確認。Cognito コンソールでユーザー状態を確認 |
| `UserNotFoundException` | ユーザーが存在しない | セクション 5 の手順で Admin ユーザーを再作成 |
| `InvalidParameterException` | Admin SDK の認証フローが App Client で無効 | Cognito App Client で `ALLOW_ADMIN_USER_PASSWORD_AUTH` を有効化（`adminAuth` が使用。CDK が新規作成するクライアントは SRP のみ。dev 環境は有効化済み） |
| ログインフォームが表示されない | `BASE_URL` の誤り（basePath 配下配信なのにパスが欠けている等） | `BASE_URL` を CloudFront のパスまで含めて確認する |
| `FORCE_CHANGE_PASSWORD` | パスワード未確定 | `admin-set-user-password --permanent` を実行 |

### globalSetup 失敗

| 問題 | 原因 | 対処 |
|------|------|------|
| Cognito / DynamoDB への操作が失敗する | AWS 認証切れ、権限不足 | `aws sts get-caller-identity --profile <your-profile>` で確認。セクション 1 の IAM 権限を確認 |
| ユーザー作成が失敗する | `TEST_USER_PASSWORD` が User Pool のパスワードポリシーを満たさない | `.env` の値を見直す |
| `.auth/test-users.json` がない | globalSetup 未実行 or 失敗 | `npm test` で自動実行される。ログを確認。作り直すときは `E2E_FORCE_USER_PROVISION=1 npm test` |

### 手動クリーンアップ

固定テストユーザーは teardown で削除されない。作り直したいときだけ、次のように手動で削除する。

```bash
# Cognito からテストユーザーを削除
aws cognito-idp admin-delete-user \
  --user-pool-id ap-northeast-1_XXXXXXXXX \
  --username "e2e-leader@test.example.com" \
  --region ap-northeast-1

aws cognito-idp admin-delete-user \
  --user-pool-id ap-northeast-1_XXXXXXXXX \
  --username "e2e-reviewer@test.example.com" \
  --region ap-northeast-1

# DynamoDB のユーザーレコードを確認（e2e- プレフィックスや固定メールで検索）
aws dynamodb scan \
  --table-name TranscriptionReviewApp \
  --filter-expression "contains(email, :e)" \
  --expression-attribute-values '{":e":{"S":"@test.example.com"}}' \
  --region ap-northeast-1
```

その後 `.auth/test-users.json` を削除して `E2E_FORCE_USER_PROVISION=1 npm test` を実行すると作り直せる。

### テスト実行時

| 問題 | 原因 | 対処 |
|------|------|------|
| タイムアウト | ページ読み込み遅延 | `timeout` を増やす。ネットワーク状態を確認 |
| 要素が見つからない | UI テキスト変更 | aria-label やロールベースのロケータを使用 |
| テストが不安定 (flaky) | アニメーション・非同期処理 | `waitForSelector` / `waitForResponse` を追加 |
| スクリーンショットが真っ白 | SPA ルーティング未完了 | `waitForURL` で遷移完了を待つ |

---

## チェックリスト（実行前確認）

- [ ] Node.js 26.x（`.nvmrc` と同じメジャーバージョン）がインストールされている
- [ ] `e2e/` で `npm install` 済み
- [ ] Playwright ブラウザがインストール済み
- [ ] `.env` ファイルが全項目設定済み
- [ ] Cognito に Admin ユーザーが存在し、ログインできる
- [ ] API エンドポイントにアクセスできる（CORS / WAF 設定確認）
- [ ] DynamoDB にシードデータが投入済み
- [ ] テスト対象の Web アプリがアクセス可能（`BASE_URL` に疎通確認）
- [ ] Cognito App Client で、Admin SDK の認証（`ADMIN_USER_PASSWORD_AUTH`）を使うために `ALLOW_ADMIN_USER_PASSWORD_AUTH` が有効（dev 環境は有効化済み。CDK が新規作成するクライアントを使う環境では追加が必要）
- [ ] テスト実行元の IP が WAF 許可リストに含まれている


---

## 補足: MediaFile シードデータの投入方法

MediaFile のシードデータは **DynamoDB レコード投入 + S3 オブジェクト配置** の 2 ステップが必要。

### アーキテクチャ概要

```
通常フロー:
  ユーザー → POST /upload-url → presignedURL 取得
  ユーザー → PUT (S3) → ファイルアップロード
  S3 Event → process-upload Lambda → DynamoDB に MediaFile レコード作成

シードデータ投入:
  手動で DynamoDB にレコードを直接作成
  手動で S3 にサンプルファイルを配置
  （process-upload Lambda はスキップ）
```

### ステップ 1: サンプルメディアファイルの準備

テスト用の短い音声・動画ファイルを用意する（著作権フリーのもの）。

```
e2e/seed/media-files/
├── README.md                       # 置き方の説明（Git 管理）
├── sample-audio.mp3                # 音声ファイル
├── sample-audio.wav                # WAV 形式のサンプル
├── sample-audio-for-delete.mp3     # メディア削除テスト用
└── sample-video.mp4                # 動画ファイル
```

実ファイルは任意で、`.gitignore` により Git 管理外。なければ `seed:media` がダミーを生成する。

> **Tips**: `ffmpeg` で無音のダミーファイルを生成できる：
> ```bash
> # 5秒の無音 MP3
> ffmpeg -f lavfi -i anullsrc=r=44100:cl=mono -t 5 -q:a 9 seed/media-files/sample-audio.mp3
> # 5秒の無音 WAV
> ffmpeg -f lavfi -i anullsrc=r=44100:cl=mono -t 5 seed/media-files/sample-audio.wav
> # 5秒のダミー動画（黒画面＋無音）
> ffmpeg -f lavfi -i color=c=black:s=320x240:d=5 -f lavfi -i anullsrc=r=44100:cl=mono -t 5 -shortest seed/media-files/sample-video.mp4
> ```

---

### ステップ 2: S3 にメディアファイルをアップロード

S3 のキー構造は `media/{mediaFileId}/{filename}` である。

```bash
# バケット名の取得
MEDIA_BUCKET=$(aws cloudformation describe-stacks \
  --stack-name dev-FoundationStack \
  --query "Stacks[0].Outputs[?OutputKey=='MediaBucketName'].OutputValue" \
  --output text \
  --region ap-northeast-1)

echo "Media Bucket: $MEDIA_BUCKET"

# サンプルファイルのアップロード
aws s3 cp seed/media-files/sample-audio.mp3 \
  "s3://${MEDIA_BUCKET}/media/e2e-media-001/sample-audio.mp3" \
  --content-type "audio/mpeg" \
  --region ap-northeast-1

aws s3 cp seed/media-files/sample-audio.wav \
  "s3://${MEDIA_BUCKET}/media/e2e-media-002/sample-audio.wav" \
  --content-type "audio/wav" \
  --region ap-northeast-1

aws s3 cp seed/media-files/sample-video.mp4 \
  "s3://${MEDIA_BUCKET}/media/e2e-media-003/sample-video.mp4" \
  --content-type "video/mp4" \
  --region ap-northeast-1

aws s3 cp seed/media-files/sample-audio.mp3 \
  "s3://${MEDIA_BUCKET}/media/e2e-media-004/sample-audio-for-delete.mp3" \
  --content-type "audio/mpeg" \
  --region ap-northeast-1
```

> **注意**: S3 アップロードすると `process-upload` Lambda が自動トリガーされ、
> DynamoDB にレコードが作成される。ただし `uploadedBy` は `"system"` になる。
> テストで特定ユーザーの所有として扱いたい場合は、ステップ 3 で上書きする。

---

### ステップ 3: DynamoDB に MediaFile レコードを投入（上書き or 直接作成）

S3 トリガーで自動作成されたレコードをテスト用に上書きするか、
トリガーを待たずに直接 DynamoDB にレコードを作成する。

#### DynamoDB の MediaFile レコード構造

| 属性 | 型 | 値の例 | 説明 |
|------|------|--------|------|
| `PK` | String | `MEDIA#e2e-media-001` | パーティションキー |
| `SK` | String | `METADATA` | ソートキー（固定値） |
| `entityType` | String | `MediaFile` | エンティティ識別子 |
| `mediaFileId` | String | `e2e-media-001` | UUID（テスト用プレフィックス付き） |
| `filename` | String | `sample-audio.mp3` | 元のファイル名 |
| `s3Key` | String | `media/e2e-media-001/sample-audio.mp3` | S3 オブジェクトキー |
| `s3Bucket` | String | `transcription-review-media-123456789012` | S3 バケット名 |
| `contentType` | String | `audio/mpeg` | MIME タイプ |
| `fileSize` | Number | `48000` | バイト数 |
| `uploadedBy` | String | `<admin-userId>` | アップロードユーザーの userId |
| `teamId` | String | `e2e-team-001` | チーム ID（オプション） |
| `status` | String | `COMPLETED` | ステータス |
| `scanStatus` | String | `CLEAN` | マルウェアスキャン結果 |
| `sessionId` | String | `e2e-session-001` | 紐づくセッション ID（オプション） |
| `createdAt` | String | `2024-06-01T00:00:00.000Z` | ISO 8601 |
| `updatedAt` | String | `2024-06-01T00:00:00.000Z` | ISO 8601 |
| `uploadedAt` | String | `2024-06-01T00:00:00.000Z` | アップロード日時 |
| `GSI1PK` | String | `TEAM#e2e-team-001` | GSI1 パーティションキー |
| `GSI1SK` | String | `MEDIA#2024-06-01T00:00:00.000Z#e2e-media-001` | GSI1 ソートキー |
| `GSI2PK` | String | `USER#<admin-userId>` | GSI2 パーティションキー |
| `GSI2SK` | String | `MEDIA#2024-06-01T00:00:00.000Z#e2e-media-001` | GSI2 ソートキー |

---

#### AWS CLI での投入例

```bash
TABLE_NAME="TranscriptionReviewApp"
MEDIA_BUCKET="transcription-review-media-123456789012"  # 実際のバケット名に置き換え
ADMIN_USER_ID="<admin-userId>"                          # Admin の userId
TEAM_ID="e2e-team-001"
TIMESTAMP="2024-06-01T00:00:00.000Z"

# MediaFile #1: 音声 (mp3) — COMPLETED + CLEAN
aws dynamodb put-item \
  --table-name "$TABLE_NAME" \
  --item "{
    \"PK\": {\"S\": \"MEDIA#e2e-media-001\"},
    \"SK\": {\"S\": \"METADATA\"},
    \"entityType\": {\"S\": \"MediaFile\"},
    \"mediaFileId\": {\"S\": \"e2e-media-001\"},
    \"filename\": {\"S\": \"sample-audio.mp3\"},
    \"s3Key\": {\"S\": \"media/e2e-media-001/sample-audio.mp3\"},
    \"s3Bucket\": {\"S\": \"$MEDIA_BUCKET\"},
    \"contentType\": {\"S\": \"audio/mpeg\"},
    \"fileSize\": {\"N\": \"48000\"},
    \"uploadedBy\": {\"S\": \"$ADMIN_USER_ID\"},
    \"teamId\": {\"S\": \"$TEAM_ID\"},
    \"status\": {\"S\": \"COMPLETED\"},
    \"scanStatus\": {\"S\": \"CLEAN\"},
    \"sessionId\": {\"S\": \"e2e-session-001\"},
    \"createdAt\": {\"S\": \"$TIMESTAMP\"},
    \"updatedAt\": {\"S\": \"$TIMESTAMP\"},
    \"uploadedAt\": {\"S\": \"$TIMESTAMP\"},
    \"GSI1PK\": {\"S\": \"TEAM#$TEAM_ID\"},
    \"GSI1SK\": {\"S\": \"MEDIA#${TIMESTAMP}#e2e-media-001\"},
    \"GSI2PK\": {\"S\": \"USER#$ADMIN_USER_ID\"},
    \"GSI2SK\": {\"S\": \"MEDIA#${TIMESTAMP}#e2e-media-001\"}
  }" \
  --region ap-northeast-1

# MediaFile #2: 音声 (wav) — COMPLETED + CLEAN
aws dynamodb put-item \
  --table-name "$TABLE_NAME" \
  --item "{
    \"PK\": {\"S\": \"MEDIA#e2e-media-002\"},
    \"SK\": {\"S\": \"METADATA\"},
    \"entityType\": {\"S\": \"MediaFile\"},
    \"mediaFileId\": {\"S\": \"e2e-media-002\"},
    \"filename\": {\"S\": \"sample-audio.wav\"},
    \"s3Key\": {\"S\": \"media/e2e-media-002/sample-audio.wav\"},
    \"s3Bucket\": {\"S\": \"$MEDIA_BUCKET\"},
    \"contentType\": {\"S\": \"audio/wav\"},
    \"fileSize\": {\"N\": \"441044\"},
    \"uploadedBy\": {\"S\": \"$ADMIN_USER_ID\"},
    \"teamId\": {\"S\": \"$TEAM_ID\"},
    \"status\": {\"S\": \"COMPLETED\"},
    \"scanStatus\": {\"S\": \"CLEAN\"},
    \"sessionId\": {\"S\": \"e2e-session-002\"},
    \"createdAt\": {\"S\": \"2024-06-02T00:00:00.000Z\"},
    \"updatedAt\": {\"S\": \"2024-06-02T00:00:00.000Z\"},
    \"uploadedAt\": {\"S\": \"2024-06-02T00:00:00.000Z\"},
    \"GSI1PK\": {\"S\": \"TEAM#$TEAM_ID\"},
    \"GSI1SK\": {\"S\": \"MEDIA#2024-06-02T00:00:00.000Z#e2e-media-002\"},
    \"GSI2PK\": {\"S\": \"USER#$ADMIN_USER_ID\"},
    \"GSI2SK\": {\"S\": \"MEDIA#2024-06-02T00:00:00.000Z#e2e-media-002\"}
  }" \
  --region ap-northeast-1

# MediaFile #3: 動画 (mp4) — COMPLETED + CLEAN
aws dynamodb put-item \
  --table-name "$TABLE_NAME" \
  --item "{
    \"PK\": {\"S\": \"MEDIA#e2e-media-003\"},
    \"SK\": {\"S\": \"METADATA\"},
    \"entityType\": {\"S\": \"MediaFile\"},
    \"mediaFileId\": {\"S\": \"e2e-media-003\"},
    \"filename\": {\"S\": \"sample-video.mp4\"},
    \"s3Key\": {\"S\": \"media/e2e-media-003/sample-video.mp4\"},
    \"s3Bucket\": {\"S\": \"$MEDIA_BUCKET\"},
    \"contentType\": {\"S\": \"video/mp4\"},
    \"fileSize\": {\"N\": \"1024000\"},
    \"uploadedBy\": {\"S\": \"$ADMIN_USER_ID\"},
    \"teamId\": {\"S\": \"$TEAM_ID\"},
    \"status\": {\"S\": \"COMPLETED\"},
    \"scanStatus\": {\"S\": \"CLEAN\"},
    \"sessionId\": {\"S\": \"e2e-session-003\"},
    \"createdAt\": {\"S\": \"2024-06-03T00:00:00.000Z\"},
    \"updatedAt\": {\"S\": \"2024-06-03T00:00:00.000Z\"},
    \"uploadedAt\": {\"S\": \"2024-06-03T00:00:00.000Z\"},
    \"GSI1PK\": {\"S\": \"TEAM#$TEAM_ID\"},
    \"GSI1SK\": {\"S\": \"MEDIA#2024-06-03T00:00:00.000Z#e2e-media-003\"},
    \"GSI2PK\": {\"S\": \"USER#$ADMIN_USER_ID\"},
    \"GSI2SK\": {\"S\": \"MEDIA#2024-06-03T00:00:00.000Z#e2e-media-003\"}
  }" \
  --region ap-northeast-1

# MediaFile #4: 削除テスト用 — COMPLETED + CLEAN
aws dynamodb put-item \
  --table-name "$TABLE_NAME" \
  --item "{
    \"PK\": {\"S\": \"MEDIA#e2e-media-004\"},
    \"SK\": {\"S\": \"METADATA\"},
    \"entityType\": {\"S\": \"MediaFile\"},
    \"mediaFileId\": {\"S\": \"e2e-media-004\"},
    \"filename\": {\"S\": \"sample-audio-for-delete.mp3\"},
    \"s3Key\": {\"S\": \"media/e2e-media-004/sample-audio-for-delete.mp3\"},
    \"s3Bucket\": {\"S\": \"$MEDIA_BUCKET\"},
    \"contentType\": {\"S\": \"audio/mpeg\"},
    \"fileSize\": {\"N\": \"48000\"},
    \"uploadedBy\": {\"S\": \"$ADMIN_USER_ID\"},
    \"teamId\": {\"S\": \"$TEAM_ID\"},
    \"status\": {\"S\": \"COMPLETED\"},
    \"scanStatus\": {\"S\": \"CLEAN\"},
    \"sessionId\": {\"S\": \"e2e-session-004\"},
    \"createdAt\": {\"S\": \"2024-06-04T00:00:00.000Z\"},
    \"updatedAt\": {\"S\": \"2024-06-04T00:00:00.000Z\"},
    \"uploadedAt\": {\"S\": \"2024-06-04T00:00:00.000Z\"},
    \"GSI1PK\": {\"S\": \"TEAM#$TEAM_ID\"},
    \"GSI1SK\": {\"S\": \"MEDIA#2024-06-04T00:00:00.000Z#e2e-media-004\"},
    \"GSI2PK\": {\"S\": \"USER#$ADMIN_USER_ID\"},
    \"GSI2SK\": {\"S\": \"MEDIA#2024-06-04T00:00:00.000Z#e2e-media-004\"}
  }" \
  --region ap-northeast-1
```

---

### ステップ 4: シードスクリプトで一括投入（推奨）

上記の手順は `e2e/seed/seed-media-files.ts` にまとめてある（`npm run seed:media`）。
4 件の MediaFile（`e2e-media-001`〜`004`）について、S3 へのアップロードと DynamoDB レコードの作成を行う。

- 前提: `.env` に `AWS_REGION`、`DYNAMODB_TABLE_NAME`、`MEDIA_BUCKET_NAME` が設定済みであること。`ADMIN_USER_ID` は任意（未設定時は `e2e-admin-user-001`）。
- `seed/media-files/` に実ファイルがあればそれをアップロードする。なければ再生可能な最小のダミー（無音の mp3・wav など）を自動生成する。置くファイル名は `seed/media-files/README.md` を参照。
- DynamoDB への PutItem は冪等で、何度実行しても上書きされるだけである。

```bash
cd e2e
npm run seed:media
```

---

### ステップ 5: クリーンアップ

シードをやり直すときなどに、メディアデータを削除する（`globalTeardown` は削除しない）：

```bash
# S3 からテスト用メディアファイルを削除
aws s3 rm "s3://${MEDIA_BUCKET}/media/e2e-media-001/" --recursive --region ap-northeast-1
aws s3 rm "s3://${MEDIA_BUCKET}/media/e2e-media-002/" --recursive --region ap-northeast-1
aws s3 rm "s3://${MEDIA_BUCKET}/media/e2e-media-003/" --recursive --region ap-northeast-1
aws s3 rm "s3://${MEDIA_BUCKET}/media/e2e-media-004/" --recursive --region ap-northeast-1

# DynamoDB からテスト用レコードを削除
for ID in e2e-media-001 e2e-media-002 e2e-media-003 e2e-media-004; do
  aws dynamodb delete-item \
    --table-name "$TABLE_NAME" \
    --key "{\"PK\": {\"S\": \"MEDIA#${ID}\"}, \"SK\": {\"S\": \"METADATA\"}}" \
    --region ap-northeast-1
done
```

---

### 注意事項

| 項目 | 説明 |
|------|------|
| S3 トリガーとの競合 | S3 にファイルをアップロードすると `process-upload` Lambda が自動実行される。DynamoDB レコードを直接作成する場合は、S3 アップロード後に 3〜5 秒待ってから PutItem で上書きすること |
| マルウェアスキャン | `scanStatus: 'CLEAN'` を設定しないと、CloudFront 経由のメディアアクセスが S3 バケットポリシーでブロックされる |
| KMS 暗号化 | メディアバケットは KMS 暗号化されている。`aws s3 cp` は自動で暗号化するが、SDK から直接アップロードする場合は `ServerSideEncryption: 'aws:kms'` と `SSEKMSKeyId` の指定が必要な場合がある |
| ID のプレフィックス | テストデータには必ず `e2e-` プレフィックスを付与し、本番データと区別する |
| 冪等性 | DynamoDB の PutItem は同じキーで再実行すると上書きされるため、シードスクリプトは何度実行しても安全 |
