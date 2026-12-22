# Implementation Plan

## Overview

署名付きメディアURLの有効期限切れによる読み込み失敗を修正する。順序は、探索テスト（修正前に失敗）、保全テスト（修正前に通る）、修正の実装、回帰テストとする。

## Tasks

- [x] 1. 探索テストを書く（修正前のコードで失敗することを確認する）
  - [x] 1.1 `MediaPlayer.test.tsx` に、失効条件を再現する探索テストを追加する
    - `vi.useFakeTimers()` と `HTMLMediaElement.prototype.load` / `play` のスタブを用意する
    - 有効期限が60秒後のURLを渡し、60秒進めたときに `onRefreshUrl` が呼ばれることを確認する（修正前は呼ばれず失敗する）
    - エラー時再取得の後に再生速度が元の値（例: 1.5x）に戻っていることを確認する（修正前は 1.0x に戻り失敗する）
    - 失敗した内容（反例）を記録する
    - _Requirements: 1.3, 2.1, 2.8_

- [x] 2. 保全テストを書く（修正前のコードで通ることを確認する）
  - [x] 2.1 `MediaPlayer.test.tsx` に、失効条件を満たさない入力の保全テストを追加する
    - 有効期間が十分（例: 残り200秒）のとき、`onRefreshUrl` が呼ばれず `src` が変わらない
    - 再生・一時停止・シークバー・再生速度変更・Spaceキーの切替が従来どおり動作する
    - `onRefreshUrl` 未指定で読み込みエラーが起きたとき、エラーが表示される
    - 全テストで `expect(container).toHaveNoViolations()` を確認する
    - _Requirements: 3.3, 3.5_
  - [x] 2.2 既存の `ReviewPage.test.tsx` と `App` 関連テストを実行し、保全対象が現状で通ることを確認する
    - 初回のメディアURL取得失敗（403/404）の理由表示と、メディア削除済みの表示が対象
    - _Requirements: 3.2, 3.4_

- [x] 3. 判定ロジックを純粋関数として実装する
  - [x] 3.1 `frontend/src/utils/media-url-expiry.ts` を作成する
    - 定数 `PREFETCH_LEAD_SECONDS = 60`、`SEEK_SAFETY_MARGIN_SECONDS = 10`、`PREFETCH_RETRY_INTERVAL_MS = 30000`
    - `remainingSeconds`、`prefetchDelayMs`、`decideIdleAction`、`decideSeekAction`、`recoveryReducer` を設計どおりに実装する
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.8, 2.9, 2.10_
  - [x]* 3.2 Property 1 のプロパティテストを書く（`media-url-expiry.property.test.ts`）
    - **Property 1: 先回り取得の待ち時間**
    - 任意の残り秒数で、60秒以下なら0、超なら `(r - 60) * 1000`、かつ単調非減少であること（`numRuns: 100`）
    - **Validates: Requirements 2.1, 3.5**
  - [x]* 3.3 Property 2 のプロパティテストを書く（同ファイル）
    - **Property 2: 再生中は差し替えない**
    - `isPlaying` と `hasPending` の任意の組合せで、再生中は常に `'none'`、一時停止かつ保持ありのときだけ `'swap'`（`numRuns: 100`）
    - **Validates: Requirements 2.2, 2.5**
  - [x]* 3.4 Property 3 のプロパティテストを書く（同ファイル）
    - **Property 3: シーク時の判定の網羅性**
    - 任意の残り秒数と保持有無で、`decideSeekAction` の結果が設計の規則と一致すること（`numRuns: 100`）
    - **Validates: Requirements 2.3, 2.4**
  - [x]* 3.5 Property 4 のプロパティテストを書く（同ファイル）
    - **Property 4: エラー時再取得は成功ロードの間に高々1回**
    - 任意のイベント列で、`'refresh'` の回数が連続する `metadata-loaded` の間で高々1回であり、`metadata-loaded` の直後の最初の `load-error` は `'refresh'` を返すこと（`numRuns: 100`）
    - **Validates: Requirements 2.8, 2.9, 2.10**

- [x] 4. チェックポイント: 純粋関数のテストが通ることを確認する
  - `cd frontend && npx vitest --run src/utils/media-url-expiry` を実行する
  - 問題があればユーザーに確認する

- [x] 5. `MediaPlayer.tsx` を修正する
  - [x] 5.1 `activeUrl` / `activeExpiresAt` の内部保持と props の変更を実装する
    - `mediaUrlExpiresAt` を追加し、`onRefreshUrl` の戻り値を `{ url, expiresAt } | null` に変更する
    - `mediaUrl` prop が変わったら `activeUrl` を置き換える
    - `src` には `activeUrl` を使う
    - _Requirements: 2.1, 2.2_
  - [x] 5.2 差し替え処理 `applyUrl` を実装する
    - 位置・再生状態・再生速度を `resumeRef` に保存し、`activeUrl` を更新する
    - 新URLが同じ文字列なら `load()` を呼ぶ
    - `loadedmetadata` で位置・再生速度・再生状態を復元する（自動再生がブロックされたら一時停止のままにする）
    - _Requirements: 2.2, 2.8_
  - [x] 5.3 先回り取得を実装する
    - `activeExpiresAt` に応じて `prefetchDelayMs` でタイマーを張り、`onRefreshUrl` の結果を `pendingRef` に保持する
    - 失敗時はエラーを表示せず、期限まで30秒間隔で再試行する
    - `visibilitychange` で可視になったときに残り有効期間を再評価する
    - アンマウント時にタイマーとリスナーを解除する
    - _Requirements: 2.1, 2.6, 2.7_
  - [x] 5.4 一時停止時の差し替えを実装する
    - `pause` イベントと先回り取得の完了時に `decideIdleAction` を評価し、`'swap'` なら現在位置を保って `applyUrl` する
    - _Requirements: 2.2, 2.5_
  - [x] 5.5 シーク時の差し替えを実装する
    - `seekTo` の変化で `decideSeekAction` を評価する
    - `swap-pending` と `refresh-then-swap` ではシーク先を位置にして `applyUrl` し、再生中だったなら再生を再開する
    - `refresh-then-swap` の取得に失敗した場合は通常のシークにフォールバックする
    - _Requirements: 2.3, 2.4, 2.5_
  - [x] 5.6 エラー時再取得を `recoveryReducer` に置き換える
    - `error` イベントで `load-error` を、取得失敗で `refresh-failed` を、`loadedmetadata` で `metadata-loaded` を発行する
    - `show-error` のときのみ `hasError` を立てて `onError` を呼ぶ
    - _Requirements: 2.8, 2.9, 2.10_

- [x] 6. 呼び出し側を修正する
  - [x] 6.1 `App.tsx` を修正する
    - `handleRefreshMediaUrl` は `setMediaUrl` を呼ばず、`{ url, expiresAt }` を返す
    - 初回取得の `expiresAt` を state に保持して `ReviewPage` に渡す
    - _Requirements: 2.1, 3.2_
  - [x] 6.2 `ReviewPage.tsx` を修正する
    - `mediaUrlExpiresAt` を props に追加して `MediaPlayer` に渡し、`onRefreshMediaUrl` の型を変更する
    - _Requirements: 2.1_

- [x] 7. 単体テストを追加する
  - [x] 7.1 先回り取得と差し替えのテストを `MediaPlayer.test.tsx` に追加する
    - 残り60秒で取得され、`src` は変わらない（2.1）
    - 一時停止中に差し替わり、位置と再生速度が復元される（2.2）
    - 再生中は差し替わらず、`pause` で差し替わる（2.5）
    - 再生中のシークで、保持URLがあれば差し替えてシーク先に合わせ再生を再開する（2.3）
    - 保持なし・残り10秒以下のシークで、取得してから差し替える（2.4）
    - `visibilitychange` で再評価される（2.6）
    - 先回り取得の失敗でエラーが出ず、30秒後に再試行される（2.7）
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x] 7.2 エラー時再取得のテストを `MediaPlayer.test.tsx` に追加する
    - 位置・再生状態・再生速度が復元される（2.8）
    - 再取得失敗、再取得後の再失敗でエラーが表示され、再取得は繰り返されない（2.9）
    - メタデータ読み込み後に再び1回再取得できる（2.10）
    - 全テストで `expect(container).toHaveNoViolations()` を確認する
    - _Requirements: 2.8, 2.9, 2.10_

- [x] 8. 最終チェックポイント: 回帰テストを実行する
  - タスク1.1の探索テストが通ることを確認する
  - タスク2の保全テストが引き続き通ることを確認する
  - `cd frontend && npx tsc --noEmit -p .` と `npx vitest --run` を実行する
  - `cd backend && npx vitest --run` を実行し、バックエンドに影響がないこと（3.1）を確認する
  - 問題があればユーザーに確認する
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

- [x] 9. 実環境で見つかった再生不能の不具合を再現するテストを書く（修正前のコードで失敗することを確認する）
  - [x] 9.1 `MediaPlayer.test.tsx` に探索テストを追加する
    - 再生中に差し替えた後 `play()` が reject されると、再生ボタンの表示が「再生」に戻り、押すと `play()` が呼ばれる（修正前は失敗する）
    - `pause` イベントなしで要素が停止した状態（`emptied` のみ発火）でも、再生ボタンで `play()` が呼ばれる（修正前は失敗する）
    - 保持URLなし・残り10秒以下で `seekTo` を値にした直後に `null` へ戻しても、取得後に差し替えとシークが行われる（修正前は失敗する）
    - _Requirements: 1.4, 1.5, 2.11, 2.12, 2.13_

- [x] 10. `MediaPlayer.tsx` の再生状態とシーク要求の扱いを修正する
  - [x] 10.1 再生状態をメディア要素の実際の状態に合わせる
    - `togglePlayPause` は `el.paused` で判定する
    - `emptied` イベントで `isPlaying` を false にし `onPlayStateChange(false)` を通知する
    - `loadedmetadata` での再開時に `play()` が reject されたら `isPlaying` を false にする
    - ボタン操作の `play()` の reject も握りつぶして状態を一時停止に保つ
    - _Requirements: 2.11, 2.12_
  - [x] 10.2 `seekTo` が `null` に戻ってもシーク要求を無効にしない
    - シークのトークンは `seekTo` が数値のときだけ進める
    - _Requirements: 2.13_

- [x] 11. チェックポイント: 回帰テストを実行する
  - タスク9.1の探索テストが通ることを確認する
  - `cd frontend && npx tsc --noEmit -p tsconfig.app.json`、`npx eslint` 対象ファイル、`npx vitest --run` を実行する
  - _Requirements: 2.11, 2.12, 2.13, 3.3_

- [x] 12. 復元待ち中に保持したURLが適用されない問題を修正する
  - [x] 12.1 `MediaPlayer.test.tsx` に探索テストを追加する
    - URL差し替え直後（`loadedmetadata` 前）に先回り取得が完了し、`loadedmetadata` 後も一時停止のままのとき、保持URLへ差し替わる（修正前は失敗する）
    - `play()` が拒否されて一時停止のままになった場合も同様に差し替わる
    - 復元後に再生中なら差し替わらない（2.5 の保全）
    - _Requirements: 2.5, 2.14_
  - [x] 12.2 `handleLoadedMetadata` の復元後に `swapIfIdle` を再評価する
    - `resumeRef` をクリアした後に `swapIfIdle()` を呼ぶ。`play()` の拒否時（catch）にも再評価する
    - 差し替えの連鎖で再生位置が失われないこと
    - _Requirements: 2.14_
  - [x] 12.3 チェックポイント: `cd frontend && npx tsc --noEmit -p tsconfig.app.json`、eslint 対象ファイル、`npx vitest --run` を実行する
    - _Requirements: 2.5, 2.14, 3.3_

## Notes

- `*` 付きのタスクはオプションです。プロパティテストは設計の Property 1〜4 と1対1に対応します。
- 探索テスト（1.1）は、先回り取得と再生速度の復元が未実装の現行コードで失敗する必要があります。
- エラー時再取得は実装済みですが、再生速度の復元が不足しているため、タスク5.2と5.6で置き換えます。
