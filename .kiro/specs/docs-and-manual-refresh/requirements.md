# Requirements Document

## Introduction

本機能は、直近の機能追加（AI 下書き自動生成、画面内テキスト OCR と用語集、指示語補完、セグメント分割、フィラー削除の多数決、セッション割り当て・モニタリング、多言語 UI など）に対して、README と手書きドキュメント、および E2E マニュアル生成の内容が追従していない状態を解消する。更新対象は、リポジトリ直下の README.md、`.kiro/README.md`、`specs/README.md`、`e2e/SETUP.md`、`e2e/test-plan.md`、および `e2e/manual/` 配下のマニュアル用 spec と Manual_Builder の章構成である。アプリケーションコードの挙動は変更しない。

## Glossary

- **Root_README**: リポジトリ直下の `README.md`。
- **Kiro_README**: `.kiro/README.md`。`.kiro/` 配下のドキュメント構成と spec 一覧を記載する。
- **E2E_Docs**: `e2e/SETUP.md` と `e2e/test-plan.md`。
- **Manual_Spec**: `e2e/manual/{NN}-{section}.spec.ts` に置く Playwright の spec。実行中に Manual_Recorder で手順とスクリーンショットを収集する。
- **Manual_Recorder**: `e2e/manual/manual-recorder.ts`。手順メタデータと PNG を `e2e/manual/output/` に出力する。
- **Manual_Builder**: `e2e/manual/build-manual.ts`。`output/steps/*.json` から単一の `output/manual.html` を生成する。
- **Manual_Section**: Manual_Builder が並べるマニュアルの章。既存の章構成は `solution-manual` spec の Glossary を正とする。
- **Doc_Set**: Root_README、Kiro_README、`specs/README.md`、E2E_Docs の総称。
- **Codebase_Fact**: コード、`cdk.json`、`package.json`、`.env.example`、ルーティング定義、spec の tasks.md から確認できる事実。
- **New_Feature**: 本 spec の対象とする機能。AI 下書き自動生成、画面内テキスト OCR と用語集、指示語補完、セグメント分割と取り消し、フィラー削除の多数決、セッション割り当て、セッション・モニタリング、割り当て済み／参加可能セッション一覧、プロフィールと言語切替。
- **Steering_Files**: `.kiro/steering/` 配下の product.md、tech.md、structure.md、i18n-and-errors.md。

## Requirements

### Requirement 1: Root_README の機能説明の更新

**User Story:** As a 新規参加の開発者, I want README の機能説明が現状のアプリと一致していること, so that 製品の全体像を正しく把握できる

#### Acceptance Criteria

1. THE Root_README SHALL 「主な機能」に、各 New_Feature を 1 項目以上で記載する。
2. THE Root_README SHALL 「ロールと権限」の表を Steering_Files の product.md と矛盾しない内容で記載する。
3. THE Root_README SHALL アーキテクチャ図に、Transcribe ジョブ完了後の AI 下書き生成を担う SQS キューと Lambda を含める。
4. THE Root_README SHALL 言語ルールの説明に、UI の日本語・英語切替（i18n）を含める。
5. THE Root_README SHALL Codebase_Fact と一致しない記述を残さない。

### Requirement 2: Root_README のセットアップ・設定情報の更新

**User Story:** As a デプロイ担当者, I want README のセットアップ手順と設定キーが実際の設定ファイルと一致していること, so that 迷わず環境を構築できる

#### Acceptance Criteria

1. THE Root_README SHALL CDK コンテキストの表に、`infra/cdk.json` の context に存在する主要キーを、用途別にまとめて記載する。
2. THE Root_README SHALL 主要キーに、`bedrockModelId`、`draftSuggestionsEnabled`、`basePath`、`minReviewersForAutoConsensus`、`stalledThresholdDays`、`glossaryMaxTermsPerTeam`、および `screenText` で始まる OCR 関連キーを含める。
3. THE Root_README SHALL `bedrockModelId` の説明に、JP／EU のジオ別クロスリージョン推論プロファイルのみを使用し、APAC を使用しないことを記載する。
4. THE Root_README SHALL Frontend の環境変数の表を `frontend/.env.example` と同じキー集合で記載する。
5. THE Root_README SHALL `infra/package.json` に定義された運用スクリプト（`backfill:review-assignments`、`backfill:team-assignments`、`backfill:draft-suggestions`）を、用途と実行例付きで記載する。
6. THE Root_README SHALL `destroy.sh`、`deploy-and-test.sh`、`e2e-test.sh` の用途を記載する。

### Requirement 3: Root_README のテスト・マニュアル手順の更新

**User Story:** As a 開発者, I want テストとマニュアル生成のコマンドが README から分かること, so that 検証とマニュアル再生成を自分で実行できる

#### Acceptance Criteria

1. THE Root_README SHALL 「ドキュメント」節に、Doc_Set の各文書へのリンクと役割を記載する。
2. THE Root_README SHALL マニュアル生成の手順として、`npm run manual`、`npm run manual:build`、`npm run manual:test` の順序と前提条件を記載する。
3. THE Root_README SHALL マニュアル生成の出力先が `e2e/manual/output/manual.html` であることを記載する。

### Requirement 4: Kiro_README と specs/README.md の更新

**User Story:** As a 開発者, I want `.kiro/README.md` の spec 一覧が実在する spec と一致していること, so that 過去の設計判断を探せる

#### Acceptance Criteria

1. THE Kiro_README SHALL `.kiro/specs/` 直下に実在する全ディレクトリを、種別・状態・内容付きの表に記載する。
2. THE Kiro_README SHALL 各 spec の状態を、当該 spec の tasks.md のチェック状況から算出した値で記載する。
3. THE Kiro_README SHALL ディレクトリ構成の図に、`.kiro/skills/` を含める。
4. THE Kiro_README SHALL 本 spec のディレクトリ `docs-and-manual-refresh/` を一覧に含める。
5. WHERE `.kiro/specs/{name}/` に tasks.md が存在しない, THE Kiro_README SHALL 状態を「設計のみ」と記載する。
6. THE `specs/README.md` SHALL `e2e/test-plan.md` への参照を含める。

### Requirement 5: E2E_Docs の更新

**User Story:** As a E2E 担当者, I want E2E のセットアップ文書とテストプランが現状と一致していること, so that テスト環境を再現できる

#### Acceptance Criteria

1. THE E2E_Docs SHALL `e2e/package.json` の scripts に定義された全コマンドの用途を記載する。
2. THE E2E_Docs SHALL 実在しない画面・ファイル・コマンドへの参照を含めない。
3. THE `e2e/test-plan.md` SHALL `e2e/tests/` 配下の全ディレクトリに対応するテスト領域を記載する。
4. THE `e2e/SETUP.md` SHALL マニュアル生成用 Playwright project（`manual`）の実行方法を記載する。
5. THE `e2e/SETUP.md` SHALL Node.js のバージョンを `.nvmrc` と一致させて記載する。

### Requirement 6: マニュアルの章の追加

**User Story:** As a エンドユーザー, I want 新機能の操作手順がマニュアルに載っていること, so that 新機能を使いこなせる

#### Acceptance Criteria

1. THE Manual_Spec 群 SHALL 割り当て済みセッション一覧と参加可能セッション一覧の操作手順を記録する。
2. THE Manual_Spec 群 SHALL セッション割り当て（担当者の設定）と、セッション・モニタリングパネルの確認手順を記録する。
3. THE Manual_Spec 群 SHALL 用語集画面の閲覧、CSV 取り込み・エクスポートの手順を記録する。
4. THE Manual_Spec 群 SHALL 校閲画面の画面内テキストパネルと用語パネルの確認手順を記録する。
5. THE Manual_Spec 群 SHALL プロフィール画面と表示言語の切替手順を記録する。
6. WHEN Manual_Spec が手順を記録する, THE Manual_Spec SHALL description を日本語で記述する。
7. WHEN Manual_Spec が手順を記録する, THE Manual_Spec SHALL roles に、その操作を実行できるロールだけを設定する。
8. WHEN Manual_Spec が書き込み操作を伴う, THE Manual_Spec SHALL 既存の Manual_Spec と同じく、書き込みを実行せず画面の説明だけを記録する。

### Requirement 7: 既存の校閲セクションの更新

**User Story:** As a Reviewer, I want 校閲画面の手順に AI 下書きと分割・削除操作が含まれること, so that 現在の操作と手順が一致する

#### Acceptance Criteria

1. THE `03-review.spec.ts` SHALL AI 下書きが入力欄の初期値として入ること、および下書き由来であることを示す表示の手順を記録する。
2. THE `03-review.spec.ts` SHALL 「修正候補を表示」の説明を、AI 下書きの導入後の挙動と一致させる。
3. THE `03-review.spec.ts` SHALL 話者によるセグメント分割と、分割の取り消しの手順を記録する。
4. THE `03-review.spec.ts` SHALL フィラーセグメントの削除を多数決で確定する手順を記録する。
5. THE `03-review.spec.ts` SHALL 指示語を画面内テキストで補完する候補の手順を記録する。
6. IF 下書き生成が無効、または下書きのないセグメントを開く, THEN THE 手順の description SHALL 従来どおり手入力で編集できることを説明する。

### Requirement 8: Manual_Builder の章構成と整合性

**User Story:** As a マニュアル作成担当者, I want 新しい章が既存のビルドとテストに組み込まれること, so that マニュアル全体を 1 つの HTML で配布できる

#### Acceptance Criteria

1. THE Manual_Builder SHALL 新しい Manual_Section を、既存の章の順序を保ったまま、定義済みの順序位置に配置する。
2. THE Manual_Builder SHALL 章の追加後も、見出し階層が飛ばない構造を維持する。
3. THE Manual_Builder SHALL 章の追加後も、全スクリーンショット画像に日本語の alt テキストを設定する。
4. THE `npm run manual:test` SHALL 章の追加後も全件が成功する。
5. IF 章名が Manual_Builder の定義済み順序に存在しない, THEN THE Manual_Builder SHALL その章を既知の章の後ろへ配置する。

### Requirement 9: ドキュメントの言語と事実整合性

**User Story:** As a 保守担当者, I want 文書の言語と事実が規約どおりであること, so that 後続の更新で迷わない

#### Acceptance Criteria

1. THE Doc_Set SHALL 本文を日本語で記述し、コマンド・パス・識別子を原文のまま記載する。
2. THE Doc_Set SHALL 秘密情報（アカウント ID、リソース ID、認証情報）を含めない。
3. THE Manual_Spec SHALL アプリケーションコードを変更しない。
4. WHEN 文書が Steering_Files の内容を説明する, THE Doc_Set SHALL Steering_Files を正として参照し、規約を重複定義しない。
