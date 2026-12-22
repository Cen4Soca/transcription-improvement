# Bugfix Requirements Document

## Introduction

校閲画面（ReviewPage）でセグメントを修正している最中に、セグメントをクリックするとメディアファイルの読み込みに失敗することがある。発生はランダムに見えるが、実際は校閲画面を開いてからの経過時間に依存する。セッション一覧に戻って校閲画面を開き直すと、再び正常に再生できる。

メディアは `GET /sessions/{sessionId}/media-url` で取得した署名付きURL（S3 presigned、有効期限300秒）で再生される。このURLは校閲画面を開いたときに1回しか取得されない。300秒を過ぎるとURLが失効し、セグメントクリックによるシーク（Range リクエスト）が403で失敗する。このとき `MediaPlayer` はエラー状態に固定され、画面を開き直すまで復旧しない。

本修正では、署名付きURLの失効前に先回りして新しいURLを取得し、一時停止中またはシーク直前にURLを差し替える。差し替えが間に合わず読み込みエラーが発生した場合も、URLを再取得して再生位置を復元する。有効期限そのものは延ばさない（URL漏えい時の影響を増やさないため）。

なお、読み込みエラー発生後にURLを1回再取得して再生位置を復元する処理（以下「エラー時再取得」）は実装済みである。本スペックはそれを含めて挙動を定義し、先回り更新を追加する。

## Bug Analysis

### Current Behavior (Defect)

署名付きURLの有効期限を過ぎると、再取得されないまま失効URLで再生を続けようとして失敗する。

1.1 WHEN 校閲画面を開いてから署名付きURLの有効期限（300秒）を過ぎた後に、ユーザーがセグメントをクリックしてシークする THEN the system は失効したURLにリクエストを送り、403で読み込みエラーとなってメディアを再生できない

1.2 WHEN 署名付きURLの失効により読み込みエラーが発生する THEN the system はURLを再取得せずにエラー状態に固定し、校閲画面を開き直すまで復旧しない

1.3 WHEN 署名付きURLの有効期限が近づく THEN the system はURLを更新せず、期限切れの発生を事前に防げない
1.4 WHEN 再生中にセグメントをクリックして新しいURLへ差し替えた後、`play()` がブラウザの自動再生制限で拒否される THEN the system は再生中の表示のまま再生ボタンが `pause()` だけを呼び、ユーザーが再生を再開できない
1.5 WHEN 残り10秒以下で保持URLがない状態でセグメントをクリックする THEN the system は `seekTo` が直後に `null` へ戻ることでシーク要求を古いものと判定し、URLの差し替えもシークも行わない

### Expected Behavior (Correct)

有効期限の前にURLを更新し、更新できなかった場合も読み込みエラーから自動的に復旧する。URLの差し替えは再生を中断しない時点でのみ行う。

2.1 WHEN 現在の署名付きURLの残り有効期間が60秒以下になる THEN the system SHALL 新しい署名付きURLを取得して保持する（この時点ではプレイヤーのURLを差し替えない）

2.2 WHEN 新しい署名付きURLを保持していて、かつメディアが一時停止中である THEN the system SHALL 再生位置と再生速度を保ったままプレイヤーのURLを新しいURLに差し替える

2.3 WHEN ユーザーがセグメントをクリックしてシークを要求し、かつ新しい署名付きURLを保持している THEN the system SHALL シークの前にプレイヤーのURLを新しいURLに差し替え、再生位置をシーク先に合わせる

2.4 WHEN ユーザーがセグメントをクリックしてシークを要求し、現在のURLの残り有効期間が10秒以下で、かつ新しいURLを保持していない THEN the system SHALL シークの前に新しい署名付きURLを取得して差し替え、再生位置をシーク先に合わせる

2.5 WHILE メディアを再生中である THE system SHALL シーク要求（2.3、2.4）と読み込みエラーからの復旧（2.8）を除き、プレイヤーのURLを差し替えず、再生を中断しない

2.6 WHEN タブがバックグラウンドから復帰した、またはPCがスリープから復帰した THEN the system SHALL 現在のURLの残り有効期間を再評価し、2.1 の条件を満たしていれば新しいURLを取得する

2.7 IF 先回りのURL取得に失敗した THEN the system SHALL 現在のURLを使い続け、エラーを表示せず、有効期限まで30秒間隔で再取得を試みる

2.8 WHEN メディアの読み込みエラーが発生し、かつ再取得をまだ試みていない THEN the system SHALL 再生位置・再生状態・再生速度を保存して署名付きURLを1回再取得し、再読み込み後にそれらを復元する

2.9 IF URLの再取得に失敗した、または再取得したURLでも読み込みエラーになった THEN the system SHALL 読み込みエラーを表示し、再取得を繰り返さない

2.10 WHEN メディアのメタデータが正常に読み込まれた THEN the system SHALL エラー時再取得の試行回数をリセットし、次のエラーで再び1回再取得できるようにする
2.11 WHEN URLの差し替えによりメディア要素が読み込み直される（`emptied`）、または `play()` が拒否される THEN the system SHALL 再生状態の表示を一時停止に戻し、再生ボタンで再生を再開できるようにする
2.12 WHEN 再生ボタンまたは Space キーで再生を切り替える THEN the system SHALL 画面側の状態ではなくメディア要素の実際の状態（`paused`）に基づいて再生または一時停止する
2.13 WHEN `seekTo` が `null` に戻る THEN the system SHALL 進行中のシーク要求を無効にせず、取得後の差し替えとシークを完了させる
2.14 WHEN URLの差し替え後に再生位置の復元（`loadedmetadata`）が完了し、その時点でメディアが一時停止中で、かつ先回り取得したURLを保持している THEN the system SHALL 次の再生・一時停止を待たずに、位置と再生速度を保って保持URLへ差し替える

### Unchanged Behavior (Regression Prevention)

署名付きURLの仕様、初回取得の失敗表示、通常の再生操作は変更しない。

3.1 WHEN 署名付きURLが生成される THEN the system SHALL CONTINUE TO 有効期限300秒のURLを返し、バックエンド（`GET /sessions/{sessionId}/media-url`）の仕様を変更しない

3.2 WHEN 校閲画面を開いた時点の署名付きURL取得が403または404で失敗する THEN the system SHALL CONTINUE TO 失敗理由を校閲画面に表示する

3.3 WHEN 署名付きURLが有効である THEN the system SHALL CONTINUE TO 再生・一時停止・シークバー・再生速度変更・Spaceキーによる再生切替を従来どおり動作させる

3.4 WHEN メディアが削除済みである THEN the system SHALL CONTINUE TO メディアプレイヤーを表示せず、削除済みである旨を表示する

3.5 WHEN 署名付きURLの有効期間が十分に残っている THEN the system SHALL CONTINUE TO プレイヤーのURLを差し替えず、`media-url` API を追加で呼び出さない
