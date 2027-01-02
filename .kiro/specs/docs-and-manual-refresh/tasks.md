# Implementation Plan

- [x] 1. 事実の収集
  - [x] 1.1 `infra/cdk.json` の context キー、`frontend/.env.example`、`infra/package.json` と `e2e/package.json` の scripts、`.nvmrc` を読み、各 context キーの用途を `infra/` の参照箇所から確認して一覧にする
    - _Requirements: 2.1, 2.2, 2.4, 2.5, 5.1, 5.5_
  - [x] 1.2 `App.tsx` と `Navigation.tsx` からルートとロール別メニューを、各 New_Feature の spec（`.kiro/specs/*/design.md`）から機能の概要を確認する
    - _Requirements: 1.1, 6.7_

- [x] 2. Root_README の更新
  - [x] 2.1 「主な機能」「アーキテクチャ」「技術スタック」を更新する
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - [x] 2.2 CDK コンテキストの表を用途別に再構成し、Bedrock のジオ方針と Frontend 環境変数の表を `.env.example` に合わせる
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 2.3 運用スクリプト、マニュアル生成、ドキュメントの各節を追加・更新する
    - _Requirements: 2.5, 2.6, 3.1, 3.2, 3.3, 9.1, 9.2, 9.4_

- [x] 3. `.kiro/README.md` と `specs/README.md` の更新
  - [x] 3.1 `.kiro/specs/` の全ディレクトリの種別と状態を機械的に集計し、spec 一覧の表とディレクトリ構成図を更新する
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_
  - [x] 3.2 `specs/README.md` に `e2e/test-plan.md` への参照を追記する
    - _Requirements: 4.6_

- [x] 4. E2E_Docs の更新
  - [x] 4.1 `e2e/SETUP.md` の scripts 表、`manual` project の実行方法、Node.js バージョンを更新し、実在しない参照を修正する
    - _Requirements: 5.1, 5.2, 5.4, 5.5_
  - [x] 4.2 `e2e/test-plan.md` を `e2e/tests/` の 9 ディレクトリと突き合わせて更新する
    - _Requirements: 5.2, 5.3_

- [x] 5. チェックポイント: 文書の整合性確認
  - README の context キー集合と `cdk.json` の差分、`.kiro/specs/` の一覧と表の差分、文書内のコマンドとパスの実在を確認する。問題があれば修正する。

- [x] 6. Manual_Builder の章構成
  - [x] 6.1 `e2e/manual/build-manual.ts` の `SECTION_ORDER` に「割り当て」「用語集」「プロフィール」を追加する
    - _Requirements: 8.1, 8.2, 8.5_
  - [x] 6.2 `SECTION_ORDER` を固定している既存テストを更新し、新章の配置を確認する例示テストを `build-manual.test.ts` に追加する
    - _Requirements: 8.1, 8.3, 8.4_

- [x] 7. マニュアル用 Manual_Spec の追加・更新
  - [x] 7.1 `e2e/manual/09-assignment.spec.ts` を追加する
    - _Requirements: 6.1, 6.2, 6.6, 6.7, 6.8_
  - [x] 7.2 `e2e/manual/10-glossary.spec.ts` を追加する
    - _Requirements: 6.3, 6.6, 6.7, 6.8_
  - [x] 7.3 `e2e/manual/11-profile.spec.ts` を追加する
    - _Requirements: 6.5, 6.6, 6.7_
  - [x] 7.4 `e2e/manual/03-review.spec.ts` に AI 下書き、分割と取り消し、フィラー削除、指示語補完、画面内テキストと用語パネルの手順を追加し、「修正候補を表示」の説明を更新する
    - _Requirements: 6.4, 6.6, 6.7, 6.8, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_

- [x] 8. 最終チェックポイント
  - `cd e2e && npx tsc --noEmit` と `npm run manual:test` を実行して成功を確認する。デプロイ済み環境と `e2e/.env` がある場合のみ `npm run manual` と `npm run manual:build` を実行する。環境がなければ未実行と報告する。
  - _Requirements: 8.4, 9.3_

## Task Dependency Graph

```json
{
"waves": [
  { "id": 0, "tasks": ["1.1", "1.2"] },
  { "id": 1, "tasks": ["2.1", "3.1", "4.1", "6.1"] },
  { "id": 2, "tasks": ["2.2", "3.2", "4.2", "6.2"] },
  { "id": 3, "tasks": ["2.3", "7.1", "7.2", "7.3", "7.4"] },
  { "id": 4, "tasks": ["5"] },
  { "id": 5, "tasks": ["8"] }
]
}
