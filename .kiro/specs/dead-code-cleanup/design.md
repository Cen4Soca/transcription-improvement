# Bugfix Design Document

## Overview

`frontend/`、`backend/`、`infra/` に残る未使用コード・未使用依存・肥大化したスタック定義を、外部から観測できる振る舞いを変えずに取り除く。

修正方針は次の 3 点である。

1. **削除は参照の再確認に基づく。** knip の出力だけで削除せず、削除対象ごとに `grep` で本番コード・テスト・CDK・スクリプトの参照を再確認する。
2. **削除を段階化する。** 低リスク(未使用ファイル・依存・export)から、挙動に近いもの(API ルート)、構造変更(`api-stack.ts` の分割)の順に進める。各段階でテストとビルドを通す。
3. **CloudFormation の論理 ID を変えない。** `api-stack.ts` の分割では、新しい `Construct` 子要素を作らない。論理 ID は構築パスから決まるため、子 Construct を挟むとリソースが置換される。スタックを `scope` とするヘルパー関数で分割する。

## Glossary

- **Bug_Condition (C)**: 参照されないコード・依存・ルート・出力が残っている状態、または `api-stack.ts` が単一ファイルに集中している状態。
- **Property (P)**: 削除・整理後も、外部から観測できる振る舞い(画面、API、合成されるテンプレート)が変わらない。
- **Preservation**: 削除対象以外のコードが生成する成果物(テンプレート、ビルド結果、テスト結果)が変わらない。
- **knip**: 未使用ファイル・依存・export を静的に検出するツール。CDK が PascalCase 名で生成する Lambda ハンドラを未使用ファイルと誤検出する。
- **論理 ID**: CloudFormation テンプレート内のリソース識別子。変更するとリソースが置換される。
- **ハンドラ誤検知**: knip が「未使用ファイル」と報告するが、`api-stack.ts` の `createLambda('GetMe', ...)` のように名前規約で参照されているファイル。

## Bug Details

### Bug Condition

次のいずれかが成立するとき、バグ条件が成立する。

```pascal
FUNCTION isBugCondition(X)
  INPUT: X, a code unit (file, symbol, dependency, route, CfnOutput, or file structure)
  OUTPUT: boolean

  RETURN (X.kind IN {file, symbol, dependency, route, output}
          AND NOT referencedByAnyProductionPath(X)      // 本番コード、CDK、スクリプト、E2E、運用手順
          AND NOT isNameConventionEntry(X))             // CDK が PascalCase 名で生成するハンドラ
      OR (X.kind = stackFile AND lineCount(X) > 1500 AND mixesResponsibilities(X))
END FUNCTION
```

### Examples

- `frontend/src/components/SpeakerLabel.tsx` は、`App.tsx` などからも import されない。
- `backend/src/repositories/session-repository.ts` の `claimSession` は、定義のみで呼び出し元がない。
- `CdnStack` の `props.wafRegionalIpRateLimitPerFiveMinutes ?? props.rateLimitPerFiveMinutes` は、後者が常に `undefined` である。
- `DELETE /admin/audit-logs` は、コメントで「現在の呼び出し元なし」とされている。フロントエンドは `POST /admin/audit-logs/delete` を使う。
- `backend/src/handlers/get-me.ts` は knip に「未使用」と報告されるが、`createLambda('GetMe', ...)` が参照している。**これはバグ条件に含まれない。**

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- 画面表示、API 応答、認可、i18n 表示、エラーコードは変わらない(3.1、3.2)。
- 全 Lambda ハンドラが引き続き CDK に含まれる(3.3)。
- WAF レート制限値の決定結果が変わらない(3.4)。
- 定数の値と検証動作が変わらない(3.5)。
- 論理 ID、IAM 権限、ルートが、削除対象の `DELETE /admin/audit-logs` を除いて同一である(3.6)。
- 参照されている `CfnOutput` の名前と値が変わらない(3.7)。
- スタックの依存順序と環境別設定が変わらない(3.8)。
- テストとビルドが成功し、`vitest-axe` の違反が増えない(3.9、3.10)。

**Scope:**
バグ条件を満たさないすべてのコード(使用中のコンポーネント、関数、ルート、出力)は、この修正の影響を受けない。

## Hypothesized Root Cause

1. **機能の置き換え後に削除されなかった。** 新しいコンポーネントや API に移行した後、旧実装(`TranscriptionJobStatus` → `JobStatusPoller`、`DELETE` → `POST /admin/audit-logs/delete`)が残った。
2. **将来利用を見込んだヘルパーの先行実装。** repository や service に、呼び出し元のない関数が追加された。
3. **`export` の過剰付与。** テストしやすさのために `export` した関数・定数・型が、テスト側でも使われなくなった。
4. **スタックへの機能追加が 1 ファイルに集中した。** 画面 OCR、セグメント削除、言語モデルなどの機能追加のたびに `api-stack.ts` へ追記され、約 1,580 行に膨らんだ。
5. **依存の取り残し。** 実装方針の変更後も `package.json` から依存が外されなかった。`client-ssm` は `api-stack.ts` のインライン Custom Resource 内で `require` されているが、これは Lambda ランタイム同梱の SDK を使うもので、`backend/` の依存とは無関係である。

## Correctness Properties

Property 1: Bug Condition - 未使用要素の除去

_For any_ 要素 X(ファイル、シンボル、依存、ルート、出力)について、`isBugCondition(X)` が成立し、かつ参照の再確認で未使用と確認できたもの、修正後のコードベースは X を含まない。再確認で参照が見つかった X は残り、残した理由が記録される。

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.10, 2.11**

Property 2: Bug Condition - スタックの責務分離

_For any_ `ApiStack` の合成結果について、`api-stack.ts` を分割した後、責務ごとのファイルが存在し、`api-stack.ts` 本体はスタックの組み立てに集中する。

**Validates: Requirements 2.9**

Property 3: Preservation - 合成テンプレートの同一性

_For any_ 環境(`dev`、`staging`、`prod`)について、修正後の `cdk synth` が出力するテンプレートは、削除対象の `DELETE /admin/audit-logs` ルートに関する差分を除き、修正前と同一である。論理 ID、IAM 権限、ルート、参照されている出力、スタック依存順序が変わらない。

**Validates: Requirements 3.3, 3.4, 3.6, 3.7, 3.8**

Property 4: Preservation - アプリケーション挙動の同一性

_For any_ 削除対象でないコード(画面、API ハンドラ、サービス、リポジトリ)について、修正後のテストスイートの結果は修正前と同一であり、ビルドが成功する。

**Validates: Requirements 3.1, 3.2, 3.5, 3.9, 3.10**

## Fix Implementation

### Changes Required

#### 1. frontend

**Files**: `frontend/src/components/`、`services/`、`types/`、`package.json`、`__tests__/accessibility.test.tsx`

1. `SpeakerLabel.tsx`、`TranscriptionJobStatus.tsx`、`TranscriptionJobStatus.test.tsx`、`services/auth-context.tsx`、`types/index.ts`、`types/media.ts` を削除する前に、`grep` で参照ゼロを再確認する。
2. `accessibility.test.tsx` の `vi.mock('../services/auth-context', ...)` は、削除するファイルを指す。ブロックを削除し、他のモックと `AuthContext` の実際の利用先(`auth-context-value.ts`)に影響がないことを確認する。
3. `@aws-amplify/ui-react` を `package.json` から外し、`package-lock.json` を更新する。`aws-amplify` 本体は残す。
4. 外部から参照されない `export` を外す。完全に未使用の定数・型は削除する。i18n の `locales` には触れない。

#### 2. backend

**Files**: `repositories/session-repository.ts`、`utils/deleted-sentinel.ts`、`services/audit-resource-name-service.ts`、`package.json`、各 service の export

1. 定義のみの 5 関数を削除する前に、`grep` で参照ゼロを再確認する。
2. 要件 2.6 の個別確認対象の関数(14 個)は、次の手順で 1 つずつ判定する。
   - 同名の別実装(`mediaFileRepository.listByUploader` と別ファイルの同名関数など)ではなく、実際の呼び出し元がないことを確認する。
   - 呼び出し元がなく、テストもなければ削除する。
   - 内部でのみ使われているなら `export` のみ外す。
   - 判断できなければ残し、理由を `tasks.md` の記録欄に書く。
3. `@aws-sdk/client-ssm`、`@aws-sdk/cloudfront-signer` を `backend/package.json` から外す。インライン Custom Resource の `require('@aws-sdk/client-ssm')` は Lambda ランタイム同梱のものを使うため影響しない。
4. `types/index.ts` の型 export は、フロントエンドとの重複定義の規約に従い、型そのものは削除しない。他のファイルが参照していない型だけを対象にする。

#### 3. infra

**Files**: `lib/stacks/cdn-stack.ts`、`lib/stacks/api-stack.ts`、`lib/constructs/screen-text-pipeline.ts`、`lib/constructs/stalled-threshold.ts`、`test/`

1. `CdnStackProps.rateLimitPerFiveMinutes` と `?? props.rateLimitPerFiveMinutes` を削除する。`WafIpAllowlist` 側の `rateLimitPerFiveMinutes` は別物なので変更しない。
2. 4 つの定数から `export` を外す。`test/stalled-threshold.test.ts` と `test/screen-text-pipeline.test.ts` が import していないことを確認する。
3. `DELETE /admin/audit-logs` ルートを削除する。あわせて `infra/test/api-stack.test.ts` の該当アサーション(620 行付近)も削除する。`deleteAuditLogsHandler` 自体は `POST` からも使うため残す。
4. `api-stack.ts` を分割する。
   - 新しい `Construct` 子要素は作らない。`ApiStack` のインスタンスを受け取るヘルパー関数(`registerRoutes(stack, ...)` のような形)に切り出す。
   - 切り出す単位は、ルート登録(約 1369〜1485 行)、インライン Custom Resource コード(CloudFront キーペア、S3 通知)、機能別の Lambda 定義とする。
   - 論理 ID を決めるコンストラクタ ID の文字列(`'GetSessionDetail'` など)は変更しない。
5. `CfnOutput` は、他スタックの `Fn::ImportValue`、`deploy.sh`、`e2e-test.sh`、`e2e/`、`README.md` から参照されないことを確認できたものだけを削除する。`exportName` を持つ出力は、他スタックが参照していると削除時にデプロイが失敗するため、特に注意する。確認できないものは残す。

#### 4. リポジトリルート

**Files**: `seed.spec.ts`

`e2e/playwright.config` の `testDir` と `seed.spec.ts` の参照元を確認する。不要であれば削除し、必要であれば `e2e/` に移動する。

## Testing Strategy

この修正はリファクタリングであり、ランダム入力で検証する性質のコードではない。したがって、プロパティベーステストは使わず、静的検査、合成テンプレートの比較、既存テストの実行で検証する。

### Validation Approach

修正前に基準を取得し、修正後に比較する。

### Exploratory Bug Condition Checking

**Goal**: 修正前に、バグ条件が成立している対象を機械的に確認する。

**Test Plan**: 各パッケージで knip を実行し、出力を基準として保存する。`grep` で削除対象ごとの参照を再確認する。

**Test Cases**:
1. `frontend/` の knip で、未使用ファイル 4 件と未使用依存 1 件が報告される(修正前は成立する)。
2. `backend/` の knip と `grep` で、5 関数の参照ゼロを確認する(修正前は成立する)。
3. `infra/` の knip で、未使用 export 2 ファイル分が報告される(修正前は成立する)。
4. `api-stack.ts` の行数が 1,500 行を超えている(修正前は成立する)。

**Expected Counterexamples**: 参照が見つかる対象は、バグ条件から外し、削除しない。

### Fix Checking

**Goal**: バグ条件が成立する対象について、修正後に除去されていることを確認する。

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) AND confirmedUnused(X) DO
  ASSERT NOT existsInCodebase(X_fixed, X)
END FOR
```

**Test Plan**: 各パッケージで knip を再実行し、対象が報告されないことを確認する。`api-stack.ts` の行数と責務を確認する。

### Preservation Checking

**Goal**: バグ条件が成立しない対象について、修正前後で挙動が同じであることを確認する。

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT behavior(X_original) = behavior(X_fixed)
END FOR
```

**Testing Approach**: 修正前後の合成テンプレートと既存テストの結果を比較する。

**Test Plan**:
1. 修正前に `cdk synth` を `dev`、`staging`、`prod` で実行して保存する。修正後に再実行し、`DELETE /admin/audit-logs` に関する差分以外が出ないことを確認する。
2. `infra/test/__snapshots__` のスナップショットテストが、`DELETE` ルートに関する差分以外で成功することを確認する。
3. 3 パッケージのテストとビルドを、修正前後で実行して比較する。

**Test Cases**:
1. 論理 ID の同一性: 分割後も `cdk diff --all` にリソースの置換が出ない。
2. 認可の同一性: `GET /admin/audit-logs` と `POST /admin/audit-logs/delete` が JWT Authorizer 付きで残る。
3. ハンドラの網羅: 全 Lambda ハンドラが CDK に含まれる。
4. アクセシビリティ: 全コンポーネントテストで `vitest-axe` の違反ゼロを維持する。

### Unit Tests

- `infra/test/api-stack.test.ts`: `DELETE /admin/audit-logs` のアサーションを削除し、`POST /admin/audit-logs/delete` のアサーションが残ることを確認する。
- `infra/test/cdn-stack.test.ts`: `rateLimitPerFiveMinutes` を使うテストがないことを確認し、WAF レート制限の既定値のテストを残す。
- 削除した関数・コンポーネントを直接検証していたテストがあれば、同時に削除する。

### Integration Tests

- `cd infra && npx cdk diff --all` で、削除対象以外の差分がないことを確認する。
- `cd frontend && npx vitest --run`、`cd backend && npx vitest --run`、`cd infra && npx vitest --run` を実行する。
- 3 パッケージのビルド(`tsc -b && vite build`、`tsc -p tsconfig.build.json`、`tsc`)を実行する。
