# 画面・ロール・新機能の事実一覧（タスク 1.2）

調査対象: `frontend/src/App.tsx`、`frontend/src/components/Navigation.tsx`、`frontend/src/pages/*.tsx`、`frontend/src/components/*.tsx`、`frontend/src/i18n/locales/ja/*.json`、`backend/src/handlers/*.ts` の JSDoc、`.kiro/specs/*/design.md` と `tasks.md`。
参照要件: 1.1, 6.7（本 spec の requirements.md）。アプリのコードは変更していない。
文言は `frontend/src/i18n/locales/ja/` の値をそのまま転記した。括弧内は namespace とキー。

## 1. ルート一覧（`App.tsx` の `<Routes>`）

`BrowserRouter` の `basename` は `import.meta.env.BASE_URL` から決まる（`basePath` 設定時は `/{basePath}` 配下）。未ログイン時は `LoginForm` のみ表示し、以下のルートはすべてログイン後に有効。`<Route>` は 11 個で、ワイルドカード（404）ルートはない。

| パス | 画面 | ページコンポーネント | アクセス可能ロール | 備考 |
|---|---|---|---|---|
| `/` | セッション一覧（`校閲セッション一覧`） | `SessionListPage`（`SessionListPageWrapper`、scope=all） | 全ロール | ADMIN / TEAM_LEADER のみ「セッション一覧」「割当・進捗」の切替が出る（§3） |
| `/assigned` | 自分のタスク（タイトル `自分の割り当てセッション`） | `SessionListPage`（scope=assigned） | 全ロール | `GET /sessions/assigned`。常に呼び出し者自身にスコープされる |
| `/joinable` | 参加可能なセッション（タイトル `参加可能なセッション`） | `SessionListPage`（scope=joinable） | 全ロール | `GET /sessions/joinable`。自チームの PENDING で未参加のセッション。ADMIN は未参加の PENDING 全件 |
| `/sessions/:sessionId` | 校閲画面（aria-label `校閲画面`） | `ReviewPage` | 全ロール（セッションへのアクセス権が必要） | 画面の一部機能がロールで変わる（§4 の表） |
| `/upload` | メディアアップロード | `MediaUploadPage` + `TranscriptionJobForm` + `MediaFileList` | 全ロール | ルート側にロール制限なし |
| `/language-models` | 言語モデル管理 | `LanguageModelPage` | ADMIN / TEAM_LEADER | `LanguageModelPage` 内で `hasAccess` を判定。REVIEWER は画面内でアクセス不可表示。メニューも非表示 |
| `/glossary` | 用語集 | `GlossaryPage` | 全ロール（閲覧）。編集・CSV は TEAM_LEADER 以上 | REVIEWER は読み取り専用（§5.2） |
| `/admin` | 管理画面 | `AdminPage` | ADMIN のみ | ADMIN 以外は `/` へ `Navigate`（`replace`） |
| `/ranking` | ランキング | `RankingPage` | 全ロール | |
| `/consensus/:sessionId` | Consensus 確認画面 | `ConsensusPage` | ADMIN のみ | ADMIN 以外は `/` へ `Navigate`。メニューには出ない。校閲画面の「Consensus を確認」から遷移する |
| `/profile` | プロファイル編集（`プロファイル編集`） | `ProfilePage` | 全ロール | メニューには出ない。ナビゲーション右端の表示名リンクから遷移する |

- `*`（未定義パス）用の 404 ルートや、`/` 以外へのリダイレクトは定義されていない。
- 校閲画面はビューポート高に固定したレイアウト（Navigation が上部固定）。他の画面は通常スクロール。
- 画面共通: `OfflineBanner`（`オフライン — インターネット接続がありません`）、`SessionTimeoutWarning`（`セッションがまもなく期限切れになります` / ボタン `続行`）。

## 2. ナビゲーションのロール別メニュー（`Navigation.tsx`）

`<nav aria-label="メインナビゲーション">`（`navigation:ariaLabel`）。メニューは `role="menubar"` の中に `role="menuitem"` の `NavLink` が並ぶ。`allowedRoles` がない項目は全ロールに表示される。

| 順 | 表示文言（navigation） | パス | REVIEWER | TEAM_LEADER | ADMIN |
|---|---|---|---|---|---|
| 1 | セッション一覧（`sessionList`） | `/` | 表示 | 表示 | 表示 |
| 2 | 自分のタスク（`myTasks`） | `/assigned` | 表示 | 表示 | 表示 |
| 3 | 参加可能なセッション（`joinableSessions`） | `/joinable` | 表示 | 表示 | 表示 |
| 4 | メディアアップロード（`mediaUpload`） | `/upload` | 表示 | 表示 | 表示 |
| 5 | 言語モデル管理（`languageModels`） | `/language-models` | 非表示 | 表示 | 表示 |
| 6 | 用語集（`glossary`） | `/glossary` | 表示 | 表示 | 表示 |
| 7 | ランキング（`ranking`） | `/ranking` | 表示 | 表示 | 表示 |
| 8 | 管理（`admin`） | `/admin` | 非表示 | 非表示 | 表示 |

- 右端（`onLogout` が渡されたときのみ）: ユーザー表示名のリンク（`data-testid="nav-display-name"`、`title` に表示名、クリックで `/profile`）と、ボタン「ログアウト」（`common:logout`）。表示名が空なら、リンクは出ない。
- 言語切替（`LanguageSelector`）はナビゲーションにはない。使われているのは `ProfilePage` だけ（§5.9）。
- メニュー項目の順序に「プロファイル」はない。プロファイル画面へはナビ右端の表示名リンクだけで到達する。

## 3. セッション一覧画面の要素

### 3.1 共通（`SessionListPage`）

- 見出し（`h1`）: scope に応じて `校閲セッション一覧`（`sessionList.defaultTitle`）／`自分の割り当てセッション`（`assignedTitle`）／`参加可能なセッション`（`joinableTitle`）。`role="main"` の aria-label も同じ。
- ステータス絞り込み: `role="tablist"`、aria-label `ステータスフィルター`。タブは `全て`／`未着手`／`進行中`／`完了`。
- 一覧: aria-label `セッション一覧`。空のとき `校閲セッションがありません`。
- 各行のボタン: `校閲画面を開く`（aria-label `校閲画面を開く（{{name}} - {{status}}）`）。
- ページネーション（aria-label `ページネーション`）は scope=all のときだけ有効。`前へ`／`次へ`、`{{totalItems}}件中 {{start}}〜{{end}}件を表示`。assigned / joinable ではサーバー駆動のページ送りとステータス制御は使わず、ローカルフィルターで動く。
- セッション名編集: aria-label `セッション名を編集`、名前入力 `セッション名`。

### 3.2 担当の表示と操作（`SessionAssignmentControls`）

aria-label `担当の割り当て・引き受け操作`（`role="group"`）。現在の担当表示は次のいずれか。

- `自分が引き受け中`（`assignment.claimedByMe`）
- `割り当て済み（{{userId}}）`
- `チーム {{teamId}} に割り当て（未引き受け）`
- `未割り当て`

ボタンと条件:

| 要素 | 文言 | 表示条件 |
|---|---|---|
| 参加ボタン | `参加`（`assignment.join`） | scope=joinable のとき。セッションが `PENDING`、`assignedTeamId` あり、かつ `assignedUserId` が自分でない |
| 引き受けボタン | `引き受ける`（`assignment.claim`） | scope=all / assigned のとき、`assignedUserId` が未設定 |
| 割り当てボタン | `担当者を割り当て`（`aria-expanded`） | ADMIN / TEAM_LEADER のみ |

割り当てフォーム（ADMIN / TEAM_LEADER のみ）:
- 種類の切替: aria-label `割り当て先の種類`。`チームに割り当て`／`ユーザーに割り当て`。
- `チーム`（プレースホルダー `チームを選択`）。ユーザー割り当て時は `メンバー`（`先にチームを選択`、`読み込み中...`、`メンバーがいません`、`メンバーを選択`）。
- 保存ボタン: `割り当てを保存`。検証メッセージ `割り当て先のチームを選択してください。`／`割り当て先のユーザーを選択してください。`。失敗時 `引き受けに失敗しました。`／`割り当てに失敗しました。`。
- 書き込み API: `PATCH /sessions/{sessionId}/assignment`（ADMIN は任意、TEAM_LEADER は自チーム内のみ、REVIEWER は 403）。参加は `POST /sessions/{sessionId}/join`、引き受けは `POST /sessions/{sessionId}/self-assign`（REVIEWER / TEAM_LEADER は自チームのセッションのみ、ADMIN は全セッション）。

ADMIN / TEAM_LEADER にだけ追加で出る操作:
- `SessionAggregateControls`: ボタン `強制集約して確定`（確認 `実行する`）。
- `SessionReopenControls`: ボタン `進行中に戻す`（確認 `実行する`）。`完了したセッションのみ差し戻せます。`

### 3.3 セッション・モニタリング（ADMIN / TEAM_LEADER のみ、`/` の scope=all のみ）

`showMonitoringSwitch = canManage && scope === 'all'`。`/assigned` と `/joinable` には切替がない。REVIEWER には切替自体が出ない。

- 表示切替: `role="group"`、aria-label `表示の切り替え`。ボタン `セッション一覧`／`割当・進捗`（`aria-pressed`）。
- 割当・進捗の下位切替（`SessionMonitoringPanel`）: `role="tablist"`、aria-label `割当・進捗の表示単位`。タブ `セッション別`／`ユーザー別`。
- セッション別:
  - 見出し `セッションの割当・進捗`、表の aria-label `セッションの割当・進捗一覧`。
  - 絞り込み（aria-label `セッションの絞り込み`）: `ステータス`（`すべて`／`未着手`／`進行中`／`完了`）、`チーム`、`Reviewer`、チェックボックス `未割当のみ`、`滞留のみ`。
  - 列: `セッション名`／`ステータス`／`割当チーム`／`割当ユーザー`／`参加人数`／`注意`／`最終活動`／`操作`。
  - バッジ（`注意` 列）: `未割当`、`滞留`。
  - 行の操作: `進捗`（展開。aria-label `{{name}} の Reviewer 別進捗を表示`／`…を閉じる`）、`校閲`（aria-label `{{name}} の校閲画面を開く`）。
  - 展開すると `Reviewer 別の進捗`（表の aria-label `Reviewer 別進捗`、列 `Reviewer`／`進捗`／`修正済み / 全体`／`最終活動`、バーの aria-label `{{name}} の進捗 {{corrected}} / {{total}} セグメント`、`活動なし`）。
  - ページ送り: aria-label `ページ送り`、`前へ`／`次へ`、`{{current}} / {{total}}`。
  - 空: `条件に一致するセッションがありません。`
- ユーザー別: 見出し `ユーザー別の担当状況`、表の aria-label `ユーザー別の担当状況一覧`。列 `ユーザー`／`ロール`／`担当数`／`進行中`／`滞留`／`操作`。行の操作 `担当セッション`（aria-label `{{name}} の担当セッションを表示`）。展開すると `担当セッションと進捗`（列 `セッション名`／`ステータス`／`割当チーム`／`進捗`／`最終活動`）。
- 権限（バックエンド）: `GET /sessions/monitoring`、`GET /sessions/{sessionId}/progress`、`GET /monitoring/users`、`GET /monitoring/users/{userId}/sessions`。ADMIN は全件、TEAM_LEADER は自チームのみ、REVIEWER は 403。
- 滞留しきい値は `cdk.json` の `stalledThresholdDays`（既定 7、1〜90）。UI からは変えられない。
- 管理画面のユーザー管理にも「担当数・進行中・滞留」の列と、担当セッションの展開がある（`session-assignment-monitoring` の design.md の「画面」節。`AdminPage` → `UserManagement` が `workload` と `loadUserSessions` を受け取る。ユーザー別表示の `UserWorkloadTable` は `SessionMonitoringPanel` から使われる）。

## 4. 校閲画面（`ReviewPage`）のロール別の差

| 要素 | REVIEWER | TEAM_LEADER | ADMIN | 根拠 |
|---|---|---|---|---|
| セグメントの編集・確定、分割、削除、フィラー検出 | 可 | 可 | 可 | `editingEnabled`（保存ハンドラーあり、かつ読み取り専用でない）。ロール条件なし |
| 削除済みセグメントの「復元」 | 不可 | 可 | 可 | `canDelete(role)`（ADMIN / TEAM_LEADER） |
| 用語候補パネル（`用語候補`） | 非表示 | 表示（動画のみ） | 表示（動画のみ） | `canReviewTerms` |
| 画面内テキストパネル | 表示（動画のみ） | 同左 | 同左 | ロール条件なし |
| `Consensus を確認` ボタン | 非表示 | 非表示 | 表示 | `resolvedRole === 'ADMIN'` |
| メディア削除／Transcription 削除 | 非表示 | 表示 | 表示 | `showDeleteButtons = canDelete(role)` |

- 完了済み（COMPLETED）のセッションは読み取り専用（`完了したセッションのため編集できません。`）。`isReadOnly` のとき、編集・候補・分割・削除は出ない。
- ヘッダーの主な要素（review namespace）: 見出し `校閲`、`未修正のみ移動`（チェックボックス。aria-label `Tab移動を未修正セグメントのみに絞る`）、`フィラーを検出`、`削除済みを表示`（削除済みがあるときのみ。aria-label `削除済みのセグメントを表示する`）、`話者ラベル管理`（aria-label `話者ラベル管理を開く`）、`上下分割`／`左右分割`（レイアウト切替。aria-label `レイアウトを上下分割に切り替え`／`…左右分割に切り替え`）、検索（aria-label `テキスト検索`、入力 `検索キーワード`、`前へ`／`次へ`、`検索クリア`、`未修正のみ`）。
- パネル: メディアパネル（aria-label `メディアパネル`）、文字起こしパネル（aria-label `文字起こしパネル`）、進捗（aria-label `校閲進捗`、`{{done}} / {{total}} 件 修正済み（{{percent}}%）`）。
- セグメント行: aria-label `セグメント {{time}}`、`修正済`／`未修正`、`修正前`／`修正後`、`修正前に戻す`。編集中は `確定`／`キャンセル`（aria-label `編集を確定`／`編集をキャンセル`）、編集欄の aria-label `編集テキスト`、ヒント `Ctrl+Enter で確定 / Esc でキャンセル`。
- 修正候補ボタン: aria-label `修正候補を表示`（`suggestion.showButtonAriaLabel`。電球アイコンのみでテキストなし）。ポップアップのタイトルは `修正候補`、`候補を取得中...`、`候補がありません`、`直接編集する`。根拠表示は `画面内テキストと用語集を参照しています`／`画面内テキストを参照しています`／`用語集を参照しています`。候補の出典ラベルに `画面の語で補完`、補足に `画面上の語: {{term}}（「{{surface}}」の補完）`。

## 5. New_Feature ごとの状態と UI 要素

状態の判定は、コード（ハンドラー、コンポーネント、インフラ）の実在と、各 spec の tasks.md のチェック数に基づく。「dev 環境での確認」はデプロイが必要なため、どの spec でも未実施のまま残っている。これは実装の有無とは別。

| # | New_Feature | 実装状態 | 根拠 |
|---|---|---|---|
| 5.1 | AI 下書き自動生成 | 実装済み（dev 確認のみ未実施） | `auto-draft-suggestions/tasks.md`: 完了 28、未完了 2（6. 全体の動作確認、6.2 dev 環境での確認）。`draftSuggestionsEnabled: true`（`cdk.json`）、`generate-draft-suggestions` ハンドラー、`DraftSuggestionNestedStack` |
| 5.2 | 画面内テキスト OCR と用語集 | 実装済み（Phase 0 の計測と dev 最終確認のみ未実施） | `slide-ocr-glossary/tasks.md`: 完了 61、未完了 7（0.3、0.5、10.1〜10.3 とその親） |
| 5.3 | 指示語補完 | 実装済み（dev 確認のみ未実施） | `demonstrative-resolution/tasks.md`: 完了 9、未完了 2（8 の dev 環境での目視確認） |
| 5.4 | セグメント分割と取り消し | 実装済み（専用 spec なし） | `post-segment-split.ts`、`post-segment-unsplit.ts`、`SegmentSplitDialog.tsx`、`SegmentEditor` の `onSplit`／`onUnsplit`。`.kiro/specs/` に該当 spec はない |
| 5.5 | フィラー削除の多数決 | 実装済み（専用 spec なし） | `post-filler-detection.ts`、`FillerCandidatesPanel.tsx`、`useFillerDetection`。削除は `correctionType: 'DELETE'` の Correction で、Consensus の多数決で確定する |
| 5.6 | セッション割り当て | 実装済み | `patch-session-assignment.ts`、`post-session-self-assign.ts`、`SessionAssignmentControls.tsx`。専用 spec はなく、設計メモは `session-assignment-monitoring/design.md` |
| 5.7 | セッション・モニタリング | 実装済み（`tasks.md` なし。設計のみの spec ディレクトリ） | `session-assignment-monitoring/` には `design.md` だけがある（「設計メモ」）。`get-session-monitoring.ts` ほか 4 ハンドラー、`SessionMonitoringPanel.tsx`、`UserWorkloadTable.tsx` が存在 |
| 5.8 | 割り当て済み／参加可能セッション一覧 | 実装済み | `/assigned`、`/joinable` ルート、`get-assigned-sessions.ts`、`get-joinable-sessions.ts` |
| 5.9 | プロフィールと言語切替 | 実装済み | `ProfilePage.tsx`、`LanguageSelector.tsx`、`update-me.ts`、`get-me.ts`。`i18n` は `ja`／`en` |

注意（Kiro_README の「状態」算出で使う値）: 5.7 の spec ディレクトリ `session-assignment-monitoring/` は tasks.md がないため、要件 4.5 により状態は「設計のみ」と書く。ただし機能自体は実装済みである。`auto-draft-suggestions/design.md` 冒頭の `ステータス: 設計案（未実装）` は古い記述で、実装（`generate-draft-suggestions`、SQS、`draftText`）は存在する。

### 5.1 AI 下書き自動生成

仕組み（コードの事実）:
- Transcribe ジョブ完了後に `process-job-complete` がキューへ投入し、`generate-draft-suggestions` Lambda が Bedrock で全セグメントの下書きを 1 回だけ生成し、セグメントの `draftText` に保存する。投入側は `backend/src/utils/draft-queue.ts`（環境変数 `DRAFT_QUEUE_URL`）。
- **キューは SQS**（`infra/lib/constructs/draft-suggestion-nested-stack.ts` の `DraftQueue` と `DraftDlq`、`SqsEventSource`、`batchSize: 1`）。design.md の図は EventBridge ルール経由と書かれているが、実装は SQS。README のアーキテクチャ図は実装（SQS + Lambda）に合わせること（要件 1.3）。DLQ アラームは `monitoring-stack.ts` の `DraftSuggestionsDlqAlarm`。
- 有効化スイッチは `cdk.json` の `draftSuggestionsEnabled`（現在 `true`）。既存メディアは対象外（バックフィルは `infra/package.json` の `backfill:draft-suggestions` で手動）。
- `GET /sessions/{sessionId}/segments` は、保存時の元テキストのハッシュと現在の `originalText` が一致するときだけ `draftText` を返す。
- 下書きは Correction ではない。確定操作で初めて Correction になる。ランキングと Consensus には確定した Correction だけが入る。

UI 上の要素:
- 下書きがあり、未確定（CONFIRMED でない）で、自分の修正がないセグメントの行に、小さなマーカー `下書き`（`draft.markerLabel`）。`role="img"`、aria-label `AI の下書きあり`、`title` は `AI の下書きがあります。編集を開始すると入力欄に入ります`。
- 編集を開始（クリックまたは Enter）すると、入力欄の初期値が下書きになる。変更前テキストは元のテキストのまま。確定ボタンは `確定`（aria-label `編集を確定`）。
- 新しいボタンは追加されていない（ツールバーに下書き専用ボタンはない）。`修正候補を表示` ボタンと修正候補ポップアップは残っている。
- 下書きがないセグメント、または生成が無効な環境では、マーカーが出ず、従来どおり元のテキストから手入力で編集する（要件 7.6）。
- 下書きの設計上の決定: 全 Reviewer に同じ下書きを入れる。`画面内テキスト` は下書きの生成には使わない（設計の決定 4）。

### 5.2 画面内テキスト OCR と用語集

画面内テキスト（動画のみ）:
- アップロード画面（`MediaUploadPage`）: 動画ファイルを選んだときだけ、チェックボックス `画面内テキストを抽出する`（既定オン。`aria-describedby="ocr-enabled-description"`）と説明 `動画のスライドなどに表示された文字を読み取り、AIの修正候補に活用します。オフにしても、あとから実行できます。`。
- メディアファイル一覧（`MediaFileList`、同じ `/upload` 画面の「メディアファイル一覧」セクション、aria-label `メディアファイル一覧セクション`）: 動画ごとに状態バッジと操作ボタン。
  - バッジ: `画面内テキスト: 未処理`／`未抽出`／`抽出待ち`／`抽出中`／`抽出済み`／`抽出失敗`。
  - ボタン（状態で切替）: `画面内テキストを抽出する`（未処理・未抽出）、`画面内テキストの抽出を再実行`（失敗）、`画面内テキストを再抽出`（完了）。実行中・待機中はボタンなし。押下中は `開始中...`。aria-label は `{{filename}}: {{action}}`。
  - 開始 API は `POST /media-files/{mediaFileId}/screen-text/extract`（アップロード者、そのチームのリーダー、ADMIN）。
- 校閲画面の画面内テキストパネル（動画のみ。メディアが削除済みなら出ない）: `<section>` の aria-label `画面内テキストパネル`、見出し `画面内テキスト`、行数 `{{count}} 行`。
  - 再生位置に表示されている文字の一覧（`ul` の aria-label `再生位置に表示されている文字`）。各行にボタン `コピー`（押下後 `コピーしました`、aria-label `「{{text}}」をコピー`）。
  - 空: `この再生位置に表示されている文字はありません。`
  - 未処理: `このメディアの画面内テキストは、まだ抽出されていません。`／OFF でアップロード: `このメディアは、アップロード時に画面内テキストの抽出がオフでした。`＋`抽出すると、スライドなどの文字を、AIの修正候補と校閲の参考に使えます。`／実行中: `画面内テキストを抽出しています。完了すると自動で表示されます。`／失敗: `画面内テキストの抽出に失敗しました。`
  - パネル内にも抽出系ボタン（`画面内テキストを抽出する` ほか）がある。
- 閲覧は、セッションへのアクセス権があれば全ロール（`GET /sessions/{sessionId}/screen-text`）。

用語候補パネル（校閲画面。TEAM_LEADER 以上、動画のみ）:
- `<details>` の `<summary>` が `用語候補`。開いたときだけ取得する。パネルの aria-label は `用語候補パネル`。
- 説明 `動画の画面に表示されていた用語です。承認すると、選んだチームの用語集に登録されます。`
- `登録先のチーム` の選択、用語ごとに `優先度: 高／中／低`、`未確認／承認済み／却下`、`{{count}} 行に表示`。ボタン `承認`（aria-label `「{{term}}」を承認`）、`却下`、`編集`（保存 `保存`／`キャンセル`、項目 `表記`／`読み`／`カテゴリ`）。チェックボックス `却下した候補も表示する`。
- 一般的な用語は折りたたみ `一般的な用語（{{count}} 件）`（`AI の既知度: {{score}}/5`）。
- 承認できるチームがないとき: `承認できるチームがありません。` と原因の説明。
- 空: `用語候補はありません。`／`確認が必要な用語候補はありません。`
- 権限: `GET /sessions/{sessionId}/screen-terms`、`PATCH /sessions/{sessionId}/screen-terms/{termKey}` は TEAM_LEADER 以上でセッションにアクセスできること。

用語集画面（`/glossary`、全ロール閲覧）:
- 見出し `用語集`、説明 `チームごとの用語集です。AI が修正候補を作るときに、正しい表記として使われます。`、`チーム` の選択。所属チームがないとき `所属しているチームがありません。`。
- 一覧（aria-label `用語の一覧`）の列: `用語`／`読み`／`カテゴリ`／`メモ`／`出典`／`操作`。出典の値は `画面内テキスト`／`CSV`／`手動`。件数表示 `{{count}} 件`。空は `このチームには、まだ用語が登録されていません。`
- REVIEWER は読み取り専用。表示される注記: `用語の追加・編集・削除、CSV の取り込みと書き出しは、チームリーダー以上のみ行えます。`
- TEAM_LEADER 以上（`canManage`）に出る操作:
  - `用語を追加`（フォーム `用語を追加`／`用語（必須）`／`読み`／`カテゴリ`／`メモ`、`保存`／`キャンセル`）。
  - 各行 `編集`（aria-label `「{{term}}」を編集`）、`削除`（aria-label `「{{term}}」を削除`、確認 `「{{term}}」を削除しますか？`、`削除する`）。
  - CSV の取り込み: セクション `CSV で一括登録`、`CSV ファイルを選択`（`ファイルが選択されていません`）、`取り込む`（実行中 `取り込み中...`）。列は `term`（必須）、`reading`、`category`、`note`。結果 `登録 {{created}} 件、更新 {{updated}} 件、変更なし {{unchanged}} 件、重複 {{duplicates}} 件、失敗 {{failed}} 件`。行ごとの結果（aria-label `取り込みの行ごとの結果`、列 `行`／`用語`／`結果`／`理由`、チェックボックス `登録・更新されなかった行だけを表示する`）。
  - CSV の書き出し: ボタン `CSV を書き出す`（実行中 `書き出し中...`）。
- バックエンド: `GET /glossary`（全ロール）、`POST /glossary`、`PUT /glossary/...`、`DELETE /glossary/...`、`POST /glossary/import`、`GET /glossary/export?teamId=`（いずれも TEAM_LEADER 以上でチームのメンバー。ADMIN は免除）。1 チームの上限は `cdk.json` の `glossaryMaxTermsPerTeam`。
- 用語集は AI 修正候補と下書きの生成に使われる。ジョブ実行ユーザーの所属チームに応じて選ぶ（`auto-draft-suggestions` の決定 8）。

i18n の namespace: `screenText`、`glossary`。

### 5.3 指示語補完

- 修正候補（`get-suggestions`）の一部として動く。指示語（これ・それ・あれ等）を含むセグメントについて、画面内テキストと用語集の語で補う候補を作る（出典 `screen-reference`）。新しいハンドラーはない。
- 事前条件: 画面内テキストの抽出が完了している（`screenText.view?.status === 'COMPLETED'`）こと、かつ修正候補が有効なこと（`demonstrativeBadgeEnabled`）。
- UI 上の要素:
  - 指示語を含むセグメントのバッジ `指示語`（`DemonstrativeBadge`。aria-label `指示語を含むセグメント。画面上の語で補う候補を表示`）。クリックで修正候補（補完を含む）を開く。
  - 修正候補ポップアップ内: 候補の出典ラベル `画面の語で補完`、補足 `画面上の語: {{term}}（「{{surface}}」の補完）`、根拠 `画面内テキストと用語集を参照しています` ほか。
- 採用すると、括弧付きの補完（`これ（用語）` の形）が TEXT Correction になる。CLM の学習データ作成時には括弧部分が除去される（`stripReferenceAnnotations`）。
- しきい値は `SUGGESTION_REFERENCE_MIN_CONFIDENCE`（既定 0.7）。

### 5.4 セグメント分割と取り消し

- 対象: 複数の話者が混ざったセグメントを 2 つに分ける。`POST /sessions/{sessionId}/segments/{segmentId}/split`（セッションにアクセスできる Reviewer なら誰でも）と、`.../unsplit`。監査ログに `SEGMENT_SPLIT` を記録する。
- UI 上の要素（読み取り専用でないとき、全ロール）:
  - セグメント行のボタン `分割`（aria-label `このセグメントを話者ごとに分割`）。
  - 分割で作られたセグメント（`splitFrom` あり）には `分割を取り消す`（aria-label `分割を取り消して元のセグメントに戻す`）。
  - 分割ダイアログ（`SegmentSplitDialog`）: タイトル `セグメントを分割`、説明 `本文をクリックして、後半が始まる位置にカーソルを置いてください。`、テキスト領域の aria-label `分割するテキスト（クリックで分割位置を指定）`、`前半`／`後半`、`再生位置 {{time}} で分割します。`（範囲外のとき `再生位置がこのセグメントの範囲外のため、文字位置から分割時刻を推定します。`）、`後半の話者`（選択肢 `新しい話者ラベル…`、入力の aria-label `新しい話者ラベル`）、ボタン `分割する`／`キャンセル`。前半の話者の注意文 `speakerRevertNotice`、`なし`。
  - 取り消し失敗時はボタン横に `role="alert"` のメッセージが出る。
- 書き込みを伴うため、マニュアルでは実行せず画面説明だけにする（要件 6.8）。

### 5.5 フィラー削除の多数決

- フィラー（えーと等だけのセグメント）を検出して候補にし、確認してから削除する。検出は `POST /sessions/{sessionId}/filler-detection`（Bedrock。結果はセッション単位でキャッシュされ、全 Reviewer で共有）。時間切れのときは `complete: false` で返り、もう一度押すと続きから処理する。
- 削除は `correctionType: 'DELETE'` の Correction（`afterText` が削除マーカー）。Consensus の多数決で確定する。そのため行の表示は 2 段階になる: `削除（確定待ち）` → `削除（確定）`。
- UI 上の要素（読み取り専用でないとき、全ロール）:
  - 校閲画面のヘッダーのボタン `フィラーを検出`（aria-label `フィラー（えーと等）だけのセグメントを検出する`。検出中は無効）。
  - 候補パネル（aria-label `フィラー候補`、見出し `フィラー候補`）: ヒント `「はい」などの短い相づちが含まれていないか確認し、不要なものはチェックを外してから削除してください。`、`検出中…（{{resolved}} / {{total}}）`、`削除候補は見つかりませんでした。`、`一部の区間は判定できませんでした。もう一度検出すると、続きから処理します。`、`もう一度検出`、候補一覧（aria-label `削除候補の一覧`）、各行のチェック（aria-label `この候補を削除対象にする`）と `確認`（aria-label `このセグメントの位置へ移動`）、`{{count}} 件を選択中`、`すべて選択`、`すべて解除`、`選択を削除`（aria-label `チェックした候補を削除`、実行中 `削除中…`）、`閉じる`（aria-label `フィラー候補を閉じる`）、部分失敗 `{{count}} 件の削除に失敗しました。もう一度「選択を削除」を押してください。`
  - 個別の削除: セグメント行の `削除`（aria-label `このセグメントを削除`）、`削除（確定待ち）` のとき `削除を取り消す`、`削除（確定）` のとき `復元`（復元は ADMIN / TEAM_LEADER のみ。aria-label `削除を復元`）。
  - 一括削除バー（aria-label `セグメントの一括操作`）: `{{count}} 件選択中`、`選択を削除`、`すべて選択（{{count}} 件）`、`選択を解除`。行の選択は aria-label `このセグメントを選択`。
- 多数決の閾値: 確定に必要な人数は `minReviewersForAutoConsensus`（`cdk.json`）。ビジネスルールの既定は最低 3 名（`product.md`）。閾値の値は `facts-config.md` を参照。
- 書き込みを伴うため、マニュアルでは実行しない。

### 5.6 セッション割り当て

- 該当 UI は §3.2。`担当者を割り当て`（ADMIN / TEAM_LEADER のみ）で、チームまたはユーザーを選んで `割り当てを保存`。
- REVIEWER には割り当てフォームが出ない。REVIEWER が自分で担当になる手段は `参加`（`/joinable`）と `引き受ける`。
- 割り当てや参加は `REVIEW_ASSIGNMENT_CHANGE` の監査ログに記録される。

### 5.7 セッション・モニタリング

- 該当 UI は §3.3。ADMIN / TEAM_LEADER が `/` で `割当・進捗` を押して使う。REVIEWER は使えない（切替が出ない。API も 403）。
- 進捗の定義: Reviewer ごとの「TEXT の Correction があるユニークな segmentId 数 ÷ セッションの全セグメント数」。確認だけで確定した場合もカウントされる。
- 滞留の定義: IN_PROGRESS のセッションで、参加者全員の最終 Correction 日時のうち最新のもの（Correction がなければセッション作成日時）が N 日以上前。N は `stalledThresholdDays`。
- 未割当の定義: `assignedUserId` がなく、`assignedReviewerCount` が 0。

### 5.8 割り当て済み／参加可能セッション一覧

- ナビの `自分のタスク`（`/assigned`）: 自分に割り当てられたセッションだけ。`createdAt` の降順。
- ナビの `参加可能なセッション`（`/joinable`）: 自チームの PENDING で、まだ参加していないセッション。各行に `参加` ボタン。押すと `POST /sessions/{sessionId}/self-assign` 相当の参加になり、複数の Reviewer が同じセッションに参加できる（参加は冪等）。
- どちらも、見出しとステータスフィルター（`全て`／`未着手`／`進行中`／`完了`）と `校閲画面を開く` は `/` と同じ。
- ロール: 全ロールが使える。ADMIN / TEAM_LEADER の行には、加えて `担当者を割り当て`、`強制集約して確定`、`進行中に戻す` が出る。書き込み操作（参加・割り当て）はマニュアルでは実行しない。

### 5.9 プロフィールと言語切替

- 画面（`/profile`）: `<main>` の aria-label `プロファイル編集`、見出し `プロファイル編集`。メニューにはなく、ナビ右端の表示名リンクから開く。
- 入力項目: `表示名`（`id="profile-display-name"`、最大 100 文字、必須）、`メールアドレス`（`id="profile-email"`、必須。補足 `メールアドレスを変更すると、次回以降のログインに使用するアドレスが変わります。`）。
- 言語切替: 小見出し `表示言語`（`id="profile-language-heading"`）。`<select>`（aria-label `言語`、`sr-only` の label `言語`）に選択肢 `日本語`／`English`。補足 `選択した言語はこのアカウントに保存され、次回以降のログインにも引き継がれます。`
- 保存ボタン: `保存`（`common:save`。保存中 `保存中...`）。変更がないか必須項目が空のときは無効。成功時 `プロファイルを更新しました。`（`role="status"`）。失敗は `role="alert"`。
- 言語切替だけは保存ボタンを押さなくても、選択した時点で即座に画面の言語が変わり、`localStorage` に保存される。ログイン中はあわせて `PATCH /me { preferredLanguage }` でプロファイルにも保存する（失敗しても UI の言語切替は成立する）。
- 言語決定の優先順位: プロファイル値 > `localStorage` > ブラウザ言語 > 既定 `ja`（`i18n-and-errors.md` が正）。
- 英語に切り替えると、ナビの文言などが英語になる。マニュアル用 spec は、日本語に戻して終えること。

## 6. マニュアル記録（Manual_Spec）に使える ID と注意

- 既存のマニュアル spec は `e2e/manual/01-login.spec.ts`〜`08-admin.spec.ts`。新しい章の追加対象は、次の画面。
  - `/assigned`、`/joinable`: 全ロール。
  - セッション割り当て（`担当者を割り当て` の展開まで）とモニタリング（`割当・進捗`、`セッション別`、`ユーザー別`）: ADMIN / TEAM_LEADER。
  - 用語集（閲覧は全ロール。CSV 取り込み・書き出しの説明は TEAM_LEADER 以上）。
  - 校閲画面の `画面内テキストパネル`（全ロール）と `用語候補パネル`（TEAM_LEADER 以上）。
  - プロフィールと言語切替（全ロール）。
- `roles` には、その操作を実行できるロールだけを設定する（要件 6.7）。上の各項目のロールは §1〜§5 のとおり。
- 校閲画面の画面内テキストパネルと用語パネルは、動画メディアのセッションでのみ出る（音声のみのセッションでは出ない）。メディアが削除済みのセッションでも出ない。
- 書き込みを伴う操作（割り当ての保存、参加、CSV 取り込み、用語の追加・承認、分割、削除、言語の保存）は、画面の説明だけを記録し、実行しない（要件 6.8）。
- 既存 `03-review.spec.ts` に足す内容（要件 7）に使う文言: `下書き`（マーカー）、`修正候補を表示`（aria-label）、`分割`／`分割する`／`分割を取り消す`、`フィラーを検出`／`選択を削除`、`指示語`（バッジ）、`画面上の語: …`。
