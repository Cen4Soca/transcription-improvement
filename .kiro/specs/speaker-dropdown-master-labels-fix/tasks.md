# Implementation Plan

## Overview

話者管理で追加したラベルが話者プルダウンに表示されない不具合を、`TranscriptionEditor` に話者マスタを渡して `mergeSpeakerLabels` で選択肢を算出することで修正する。

## Tasks

- [x] 1. バグ条件探索テストを作成する（修正前に実施）
  - **Property 1: Bug Condition** - マスタ上の未割り当てラベルがプルダウンに表示される
  - **CRITICAL**: このテストは未修正コードで FAIL しなければならない。失敗がバグの存在を証明する
  - **DO NOT**: テストが失敗してもテストやコードを修正しようとしないこと
  - **GOAL**: 原因分析（`TranscriptionEditor` がマスタを使わない）を確証する反例を得る
  - ファイル: `frontend/src/components/TranscriptionEditor.test.tsx`（既存ファイルに追記）
  - 話者 `A` を持つセグメントとマスタ `['A', 'B']`（`B` は未割り当て）を渡し、話者編集を開いてプルダウンに `B` が表示されることを検証する
  - 未修正コードでは `masterSpeakerLabels` prop が存在せずプルダウンに `B` が出ない。この失敗を記録した時点でタスク完了とする
  - _Requirements: 1.1, 1.2, 1.3_

- [x] 2. 保持（Preservation）テストを作成する（修正前に実施）
  - **Property 2: Preservation** - マスタに未割り当てラベルがない場合の挙動
  - **IMPORTANT**: 観測優先。未修正コードで非バグ入力の挙動を観測し、その挙動を検証するテストを書く
  - [x] 2.1 `speaker-labels.property.test.ts` に Property 2 のテストを追加する
    - *For any* セグメント一覧と、そのセグメント由来ラベルの部分集合であるマスタについて、`mergeSpeakerLabels(segments, master)` が `getUniqueSpeakerLabels(segments)` と等しいことを検証する。fast-check、`numRuns: 100`
    - コメントに `Feature: speaker-dropdown-master-labels-fix, Property 2` と `**Validates: Requirements 3.1**` を記載する
    - _Requirements: 3.1_
  - [x] 2.2 `TranscriptionEditor.test.tsx` に保持テストを追加する
    - マスタ未指定ではプルダウンにセグメント由来ラベルだけが表示される（Req 3.1）
    - 話者ラベルを持たないセグメントに話者編集 UI が表示されない（Req 3.2）
    - 同一ラベルの再選択で Correction を生成しない（Req 3.3）
    - 未修正コードで実行し、PASS することを確認する
    - _Requirements: 3.1, 3.2, 3.3_

- [x] 3. 話者プルダウンの選択肢をマスタとの和集合にする修正
  - [x] 3.1 `TranscriptionEditor` を修正する
    - ファイル: `frontend/src/components/TranscriptionEditor.tsx`
    - `TranscriptionEditorProps` に任意 prop `masterSpeakerLabels?: string[]` を追加する
    - `getUniqueSpeakerLabels(segments)` を `mergeSpeakerLabels(segments, masterSpeakerLabels)` に置き換え、import を更新する
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 3.2 `ReviewPage` からマスタを渡す
    - ファイル: `frontend/src/pages/ReviewPage.tsx`
    - `TranscriptionEditor` の呼び出しに `masterSpeakerLabels={masterSpeakerLabels}` を追加する
    - _Requirements: 2.1, 2.2, 2.4_
  - [x] 3.3 探索テストが PASS することを確認する
    - タスク 1 のテストを再実行する。新しいテストは書かない
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 3.4 保持テストが PASS することを確認する
    - タスク 2 のテストを再実行し、回帰がないことを確認する
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 4. 追加テストを作成する
  - [x] 4.1 `TranscriptionEditor.test.tsx` に選択動作のテストを追加する
    - 未割り当てラベル `B` を選ぶと `onSpeakerChange(segmentId, 'A', 'B')` が呼ばれる（Req 2.3）
    - `vitest-axe` で違反ゼロを確認する
    - _Requirements: 2.3_
  - [x] 4.2 `ReviewPage.test.tsx` にテストを追加する
    - `masterSpeakerLabels` の未割り当てラベルがセグメントの話者プルダウンに表示される（Req 2.1, 2.2）
    - `masterSpeakerLabels` の再描画で、削除されたラベルがプルダウンから消える（Req 2.4）
    - COMPLETED セッションでは話者編集 UI が表示されない（Req 3.4）
    - _Requirements: 2.1, 2.2, 2.4, 3.4_
  - [ ]* 4.3 `speaker-labels.property.test.ts` に Property 1 のテストを追加する
    - *For any* セグメント一覧と任意のマスタ一覧（空文字を含む）について、結果に重複がなく、セグメント由来ラベルが初出順で先頭に並び、非空のマスタのみのラベルが続き、それ以外を含まないことを検証する。fast-check、`numRuns: 100`
    - コメントに `Feature: speaker-dropdown-master-labels-fix, Property 1` と `**Validates: Requirements 2.1, 2.2**` を記載する
    - _Requirements: 2.1, 2.2_

- [x] 5. チェックポイント
  - `cd frontend && npx vitest --run` を実行し、全テストの通過を確認する。問題があればユーザーに確認する

## Notes

- タスクは上から順に実行する。タスク 1 と 2 は修正前に実施し、タスク 3 で修正する。
- バックエンドの変更はない。
