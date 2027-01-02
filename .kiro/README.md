# .kiro — Kiro ドキュメント

Kiro によるこのプロジェクトの継続的開発で参照する仕様・ガイダンス・設定をまとめています。
各ドキュメントの役割と「単一の正（single source of truth）」の所在を以下に示します。

## ディレクトリ構成

```
.kiro/
├── steering/   # 常時適用ルール（Kiro が全やり取りで自動参照）
├── specs/      # 機能仕様（requirements → design → tasks）
├── agents/     # Playwright 用エージェント定義
├── skills/     # Kiro 用スキル（プロジェクト固有の手順・知識）
└── settings/   # Kiro 設定（mcp.json）
```

## steering/ — 常時適用ルール

Kiro が全てのやり取りで自動的に読み込む、プロジェクト横断のルールです。
以下の 3 ファイルが各テーマの**単一の正**です。

| ファイル | 役割（single source of truth） |
|---------|------|
| `steering/product.md` | プロダクト概要・ドメインモデル・ロール/権限・ビジネスルール・言語ルール |
| `steering/tech.md` | 技術スタック・コマンド・アーキテクチャ規約・コーディング/テスト規約・Bedrock リージョン方針 |
| `steering/structure.md` | ディレクトリ構成・ファイル配置ルール・構造的制約 |

> バージョン・コマンド・規約などの運用ルールは steering を正とし、specs 側は重複させず steering を参照します。

## specs/ — 機能仕様

`specs/` 直下の全ディレクトリの一覧です。種別は、`bugfix.md` があれば「バグ修正」、`requirements.md` があれば「機能」、`design.md` のみなら「設計のみ」です。状態は `tasks.md` の `- [x]` と `- [ ]` の個数から算出し、`tasks.md` が無いものは「設計のみ」とします（`n/m` は完了数 / 全体数）。

| スペック | 種別 | 状態 | 内容 |
|---------|------|------|------|
| `specs/audit-log-resource-display/` | 機能 | 完了（34/34） | 監査ログ一覧のリソース列を「種別 + 名前」主表示、ID 補助表示にする |
| `specs/auto-draft-suggestions/` | 設計のみ | 進行中（28/30） | Transcribe 完了時に Bedrock で全セグメントの AI 下書きを 1 回生成する。実装済みで、未完了は dev 環境での確認のみ。design.md 冒頭の「未実装」は古い記述 |
| `specs/dead-code-cleanup/` | バグ修正 | 完了（21/21） | frontend / backend / infra に残る未使用コードと保守性を下げる構造の除去 |
| `specs/demonstrative-resolution/` | 機能 | 進行中（9/11） | 指示語（これ・それ等）を画面内テキストで補う修正候補の提示。実装済みで、未完了は dev 環境での目視確認のみ |
| `specs/docs-and-manual-refresh/` | 機能 | 完了（23/23） | README・E2E 文書・マニュアル生成を直近の機能追加に追従させる（本 spec） |
| `specs/download-missing-unedited-segments-fix/` | バグ修正 | 完了（7/7） | Consensus 確定後のダウンロードで未修正セグメントが欠落する不具合の修正 |
| `specs/force-confirm-consensus-display-fix/` | バグ修正 | 完了（7/7） | Consensus 確定後の校閲画面で、確定テキストでなく個人の修正が表示される不具合の修正 |
| `specs/language-model-source-session-team-match/` | 機能 | 完了（17/17） | カスタム言語モデル作成時、ソースセッションが指定チームに割り当て済みであることを検証する |
| `specs/media-url-expiry-refresh/` | バグ修正 | 完了（36/36） | 署名付き URL の失効でメディア読み込みが失敗する不具合の修正（先回り更新と再取得） |
| `specs/missing-frontend-consensus-and-team-assignment/` | バグ修正 | 完了（14/14） | Consensus 閲覧・チームへのセッション割り当てのフロント欠落に対する修正 |
| `specs/multilingual-bedrock-prompts/` | 調査メモ | 設計のみ | Bedrock / Comprehend プロンプトの多言語対応の調査メモ（notes.md のみ、未着手） |
| `specs/nodejs-26-runtime-upgrade/` | 機能 | 進行中（29/32） | Node.js を 24.x から 26.x へ更新する。未完了は任意（`*`）の確認タスクのみ |
| `specs/reopen-session-confirmed-segments-locked-fix/` | バグ修正 | 完了（22/22） | 差し戻し後も確定済みセグメントが編集できない不具合の修正（確定解除） |
| `specs/reviewer-media-playback-fix/` | バグ修正 | 進行中（5/7） | Reviewer / TeamLeader がメディアを再生できない不具合の修正 |
| `specs/reviewer-transcription-view-fix/` | バグ修正 | 進行中（5/7） | Reviewer / TeamLeader に文字起こしが表示されない不具合の修正（userId 解決の不一致） |
| `specs/reviewer-uploaded-session-not-visible/` | バグ修正 | 完了（23/23） | アップロード由来セッションが一覧に出ない・メディア取得に失敗する不具合の修正 |
| `specs/role-change-session-invalidation/` | バグ修正 | 完了（12/12） | ロール変更時に対象ユーザーの既存セッション（JWT）を無効化する |
| `specs/session-assignment-monitoring/` | 設計のみ | 設計のみ | セッション割当・進捗モニタリングの設計メモ。tasks.md は無いが、実装済み |
| `specs/slide-ocr-glossary/` | 機能 | 進行中（61/68） | 動画の画面内テキスト OCR と用語集。実装済みで、未完了は Phase 0 の計測と dev 環境での最終確認 |
| `specs/solution-manual/` | 機能 | 完了（38/38） | Playwright の E2E 実行から操作マニュアル HTML を半自動生成する |
| `specs/speaker-correction-save-fix/` | バグ修正 | 進行中（5/7） | 話者ラベルの変更が永続化されない不具合の修正 |
| `specs/speaker-dropdown-master-labels-fix/` | バグ修正 | 進行中（13/14） | 話者プルダウンにマスタの追加ラベルが出ない不具合の修正 |
| `specs/speaker-label-ime-confirm-fix/` | バグ修正 | 完了（8/8） | 話者名の IME 変換確定の Enter で名前変更が確定してしまう不具合の修正 |
| `specs/team-departure-revokes-uploaded-session-visibility/` | バグ修正 | 完了（10/10） | チーム離脱時にアップロード由来セッションの可視性が失われる不具合の修正 |
| `specs/transcription-review-app/` | 機能 | 完了（178/178） | 本体アプリの全要件・設計・実装計画 |

- 用語定義の**単一の正**は `specs/transcription-review-app/requirements.md` の Glossary です。
- `specs/transcription-review-app/design.md` は設計上の意思決定記録（なぜその技術/構成を選んだか）に焦点を当て、運用ルールは steering を参照します。

## 新しい機能・修正を Kiro で進めるには

1. steering（product / tech / structure）に目を通し、既存ルールを把握する。
2. `specs/` に新しいスペックディレクトリを作成し、requirements → design → tasks の順で合意する。
3. 既存の規約・用語は steering と `requirements.md` の Glossary を正として再利用し、重複定義を作らない。
4. コードと乖離が生じたら、まず steering と該当 spec を最新化してからコミットする。

## 関連

- プロジェクト全体の README・セットアップ・デプロイ手順はリポジトリ直下の `README.md`。
- Playwright テストプランの置き場所はリポジトリ直下の `specs/`（`.kiro/specs/` とは別物）。
