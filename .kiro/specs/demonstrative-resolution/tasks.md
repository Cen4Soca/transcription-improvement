# 実装計画: 指示語（こそあど言葉）の画面テキストによる補完

- [x] 1. Spec 文書の作成（requirements / design / tasks）
- [x] 2. 指示語の事前判定（`backend/src/utils/demonstrative-detection.ts`）
- [x] 3. 補完の組み立てと検証（`backend/src/utils/reference-resolution.ts`、閾値の設定）
- [x] 4. CLM 学習データから補完の括弧を除去（`training-text.ts`、`generateTrainingData`）
- [x] 5. 修正候補への統合（`suggestion-service.ts`）
- [x] 6. 修正候補ポップアップに「画面上の語」を表示（フロントエンド）
- [x] 7. 指示語を含むセグメントへのバッジ表示と結線（フロントエンド）
- [ ] 8. 全体の動作確認とドキュメントの仕上げ
  - [x] バックエンド・フロントエンドの全テストと型チェック
  - [x] spec の更新
  - [ ] dev 環境での目視確認（design.md §10 の手順。デプロイが必要なため未実施）
