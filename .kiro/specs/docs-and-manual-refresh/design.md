# Design Document

## Overview

アプリケーションコードは変更せず、ドキュメントと E2E マニュアル生成のみを更新する。更新は 3 系統に分ける。

1. **手書きドキュメント**: Root_README、Kiro_README、`specs/README.md`、E2E_Docs。
2. **マニュアル用 Manual_Spec**: 新章の追加と `03-review.spec.ts` の更新。
3. **Manual_Builder**: `SECTION_ORDER` への新章の追加。

### 主な決定

| # | 決定 | 理由 |
|---|------|------|
| 1 | 事実は Codebase_Fact から確認して書く。記憶や古い文書から転記しない。 | 現状の README と実装の乖離が本件の原因であるため。 |
| 2 | 規約の説明は Steering_Files を参照し、重複させない。 | `.kiro/README.md` の方針と一致させる。 |
| 3 | `manual.html` と `output/` 配下の生成物は手で編集しない。 | E2E の再実行で再生成される成果物であるため。 |
| 4 | 新章は既存の `{NN}-{section}.spec.ts` 命名に従い、`09-` 以降の連番を使う。 | 既存の配置規約に合わせる。 |
| 5 | Manual_Spec は書き込み操作を実行しない。 | 既存方針（`08-admin.spec.ts`）と同じ。 |
| 6 | 章の追加で Manual_Builder の公開関数の契約は変えない。`SECTION_ORDER` への追記のみ行う。 | 既存の property テストを維持するため。 |

## Architecture

```mermaid
flowchart LR
  F[Codebase_Fact<br/>cdk.json / package.json / .env.example / routes / tasks.md] --> D[Doc_Set 更新]
  F --> S[Manual_Spec 追加・更新]
  S -->|npm run manual| O[output/steps/*.json + screenshots]
  O -->|npm run manual:build| H[output/manual.html]
  B[build-manual.ts SECTION_ORDER] --> H
  T[npm run manual:test] --> B
```

## Components and Interfaces

### 1. Root_README（Requirement 1, 2, 3）

既存の節構成を維持し、次を更新する。

| 節 | 更新内容 |
|----|----------|
| 主な機能 | New_Feature を追記（AI 下書き、画面内テキストと用語集、指示語補完、セグメント分割、フィラー削除、割り当て、モニタリング、多言語 UI）。 |
| アーキテクチャ | 図に SQS キュー（下書き生成）と DLQ を追加。 |
| 技術スタック | react-i18next を追記。 |
| CDK コンテキスト | 用途別（基本／Bedrock／AI 下書き／画面内テキスト OCR／用語集／WAF・アラーム／運用）に表を分割し、`cdk.json` の全キーを網羅。 |
| 運用スクリプト（新設） | `backfill:*` の 3 スクリプト、`destroy.sh`、`deploy-and-test.sh`、`e2e-test.sh`。 |
| マニュアル生成（新設） | `manual` → `manual:build` → `manual:test` の手順。 |
| ドキュメント | Doc_Set へのリンクと役割の表。 |

各 context キーの用途は、`infra/` の参照箇所とコメントから確認する。用途が確認できないキーは「要確認」とせず、参照コードを読んで記載する。

### 2. Kiro_README と specs/README.md（Requirement 4）

`.kiro/specs/` 直下の全ディレクトリを列挙し、次の列で表にする。

| 列 | 算出方法 |
|----|----------|
| スペック | ディレクトリ名。 |
| 種別 | `bugfix.md` があれば「バグ修正」、`requirements.md` があれば「機能」、`design.md` のみなら「設計のみ」。 |
| 状態 | `tasks.md` の `- [x]` と `- [ ]`（`- [ ]*` の任意タスクを含む）を数え「完了（n/m）」または「進行中（n/m）」。 |
| 内容 | 各 spec の冒頭の概要から 1 行で要約。 |

件数は手計算せず、`grep -c` で機械的に数える。

### 3. E2E_Docs（Requirement 5）

- `e2e/package.json` の scripts を表にして `SETUP.md` に追記する。
- `SETUP.md`（1168 行）は、存在しない画面・コマンド・ファイルへの参照を grep で洗い出して修正する。全面書き換えはしない。
- `test-plan.md` は `e2e/tests/` 配下の 9 ディレクトリ（accessibility、admin、auth、error-handling、language-models、navigation、ranking、sessions、upload）との対応を確認し、不足を追記する。

### 4. Manual_Spec（Requirement 6, 7）

新章の計画。各 spec は `ManualRecorder` を使い、`capture({ title, description, roles, ... })` で記録する。

| ファイル | section | roles | 内容 |
|----------|---------|-------|------|
| `09-assignment.spec.ts` | 割り当て | REVIEWER, TEAM_LEADER, ADMIN | 割り当て済み／参加可能セッション一覧（`/assigned`、`/joinable`）。TEAM_LEADER 以上は担当者設定とモニタリングパネル。 |
| `10-glossary.spec.ts` | 用語集 | TEAM_LEADER, ADMIN | `/glossary` の閲覧、CSV 取り込み・エクスポートの説明。 |
| `11-profile.spec.ts` | プロフィール | REVIEWER, TEAM_LEADER, ADMIN | `/profile` と言語切替。 |

`roles` は実装のルーティングとロール判定（`App.tsx`、`Navigation.tsx`）を読み、実際に操作できるロールに合わせる。上表はその確認前の初期案である。

`03-review.spec.ts` には次を追加・更新する。

- AI 下書き（入力欄の初期値、下書きマーカー）。下書きがないか生成が無効な場合は手入力になることを説明する。
- 「修正候補を表示」の説明の更新。
- 話者によるセグメント分割と取り消し。
- フィラー削除の多数決。
- 画面内テキストによる指示語補完、画面内テキストパネルと用語パネル。

既存のテスト用データで撮影できない画面は、既存 spec と同じく `.catch(() => {})` で待機を緩め、画面に表示される要素だけを記録する。撮影不能な手順は、description に前提（メディアに映像がある、など）を明記する。

### 5. Manual_Builder（Requirement 8）

`build-manual.ts` の `SECTION_ORDER` に新章名を、既存の「言語モデル管理」「ランキング」「管理」の順序を保って追加する。配置は「ホーム」の後ろに「割り当て」、「言語モデル管理」の後ろに「用語集」、「管理」の前に「プロフィール」とする。`sectionRank` は未知カテゴリを末尾に置く仕様のため、追加漏れがあっても章は失われない。`build-manual.property-sectionorder.test.ts` など、`SECTION_ORDER` の長さや要素を固定している既存テストがあれば同時に更新する。

## Data Models

新規のデータ型は追加しない。`Manual_Step` と `Steps_JSON` は既存のまま使う。

## Error Handling

| 状況 | 対応 |
|------|------|
| 文書の記述と Codebase_Fact が食い違う | Codebase_Fact を正として文書を直す。コードは変更しない。 |
| 新章の撮影に必要なデータがテスト環境にない | 該当手順の待機を緩め、前提条件を description に記す。 |
| `manual:test` が新章の追加で失敗する | 失敗したテストが固定している期待値（章数・順序）を、`SECTION_ORDER` の新しい内容に合わせて更新する。 |
| `manual` の実行にデプロイ済み環境がない | 実行を行わず、`manual:build` と `manual:test` のみ検証して報告する。 |

## Testing Strategy

本機能は文書とマニュアル用 spec の更新であり、入力空間に対する普遍的な性質が新たに生じないため、新しい Property-based テストは追加しない。検証方法は次のとおり。

| 対象 | 方法 |
|------|------|
| Manual_Builder の章順と HTML 構造 | 既存の `npm run manual:test`（fast-check を含む `build-manual.property-*.test.ts`）を実行する。追加した章が `SECTION_ORDER` に含まれることを `build-manual.test.ts` に例示テストとして 1 件追加する。 |
| Manual_Spec の型と構文 | `cd e2e && npx tsc --noEmit` |
| ドキュメントの事実整合性 | レビュー。コマンド、パス、context キーは `grep` で実在を確認する（例: README の context キー集合と `cdk.json` の差分）。 |
| マニュアルの再生成 | 環境がある場合のみ `npm run manual` と `npm run manual:build` を実行する。 |

| Requirement | 検証方法 |
|-------------|----------|
| 1, 2, 3 | Root_README のレビュー、context キーと環境変数の差分確認 |
| 4 | Kiro_README の spec 一覧と `ls .kiro/specs` の差分確認 |
| 5 | コマンド・パスの実在確認 |
| 6, 7 | Manual_Spec のレビュー、型チェック、（環境がある場合）`npm run manual` |
| 8 | `npm run manual:test` |
| 9 | レビュー（言語、秘密情報の有無） |
