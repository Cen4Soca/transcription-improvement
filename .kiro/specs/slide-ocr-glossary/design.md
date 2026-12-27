# Design Document

## 1. 概要

Web 会議の録画動画から画面内のテキストを抽出し、(A) AI 修正候補、(B) 校閲画面の補助表示、(C) チーム単位の用語集、(D) CLM 学習データに活用する。要件は `requirements.md`（以下 R1〜R16）を正とする。

### 1.1 PoC から得た設計上の前提

| 事実（PoC 実測） | 設計への反映 |
|---|---|
| シーン変化のしきい値 0.1 では文字中心スライドの切替の約78%を取りこぼす。0.005 前後で再現率98%、誤検出0（合成1時間） | 既定しきい値 0.004 の低い値 + 候補を多めに取り、後段で間引く（§5） |
| 1時間の合成動画で候補94枚、実録画（Excel 22分）で298枚、同（PowerPoint 編集画面 45分）で348回の検出（3秒の最小間隔で158枚） | 最大枚数の上限と**均等な間引き**（R2.3、§5.3） |
| 画面全文の類似度による統合では、スクロールや操作の多い画面で件数が減らない（類似度0.97で248件） | 保存単位を**行ごとの表示区間**にする（ScreenLine、§6） |
| 行単位の集約で、信頼度80%以上の18,826行が1,377件（7%）、4,616行が830件（18%）に集約 | 同上。1時間あたり 数千件以内に収まる |
| Zoom 録画に焼き込みタイムスタンプ、共有前後の名前タイルがある | 行フィルタと名前タイル判定（§6.2、§6.3） |
| 出現ウィンドウ率70%以上の行は UI 部品。スライド領域の誤除外は0件。時間・位置・セル多様性の単純ルールは不可 | §6.4 のウィンドウ出現率ルール |
| ローカルでの ffmpeg 全デコード速度は約24〜31倍速（1080p）。Textract は1枚あたり実測 1.3〜8.6 秒（6並列で 158 枚が約231秒） | Lambda 1回で抽出が収まる見込み。OCR はフレームごとに分離して並列実行（§4） |

### 1.2 設計方針
- 既存の層構造（Handler → Service → Repository）、単一テーブル、EventBridge、CDK のスタック階層に従う。新規ディレクトリは作らない。
- 実行基盤は Lambda（ffmpeg はレイヤー）+ Step Functions。Docker を要求しない。Lambda 上の実測で不十分なら、同じ処理を Fargate に移せるよう、抽出処理を純粋な関数と薄いアダプターに分ける（§4.4）。
- アルゴリズム（間引き、行の集約、名前タイル判定、CSV、優先度など）は `utils/` の**純粋関数**にし、property-based テストで検証する。
- 用語集の参照範囲は、必ず `EligibleTeams`（§9.2）を通す。

## 2. アーキテクチャ

```mermaid
flowchart LR
  U[Browser] -- presigned PUT --> S3M[(Media Bucket)]
  S3M -- ObjectCreated --> PU[process-upload]
  PU -- S3ObjectCreated --> MS[malware-scan]
  MS -- MediaScanCompleted(CLEAN) --> EB{{AppEventBus}}
  EB --> ST[start-screen-text-job]
  API[POST /media/id/screen-text/extract] --> SVC[screen-text-service]
  ST --> SVC
  SVC -- StartExecution --> SFN[[Step Functions: ScreenTextPipeline]]
  SFN --> EX[extract-frames Lambda<br/>ffmpeg layer, 10GB, 15min]
  EX --> S3D[(Data Bucket<br/>screen-text/ 1日で失効)]
  SFN --> MAP{{Map: OCR 並列度6}}
  MAP --> OCR[ocr-frame Lambda] --> TX[Textract DetectDocumentText]
  OCR --> S3D
  SFN --> AG[aggregate Lambda] --> DDB[(DynamoDB 単一テーブル)]
  SFN --> TERM[extract-terms Lambda] --> BR[Bedrock Claude<br/>JP geo profile]
  TERM --> DDB
  SFN --> FIN[finalize Lambda]
  FIN --> DDB
```

### 2.1 処理フロー（正常系）

1. `malware-scan` が `CLEAN` を記録した直後に、`MediaScanCompleted` イベントを `AppEventBus` に発行する（失敗は握りつぶしてログ。後から手動実行できるため）。
2. `start-screen-text-job`（EventBridge ターゲット）が、動画かつ OCR 設定が有効なら状態を `PENDING` にして Step Functions を開始する。無効なら `DISABLED` を記録して終了する（R1.1、R1.3、R16.3）。
3. `extract-frames`: 動画から候補フレームを1パスで抽出し、間引いて S3 に保存し、フレーム一覧（時刻・S3 キー）を返す。
4. `ocr-frame`（Map、並列度は設定値）: 各フレームを Textract で OCR し、結果（行・信頼度・座標）を S3 に JSON で保存する。成功したらフレーム画像を削除する。
5. `aggregate`: OCR 結果を時刻順に読み、§6 のルールで ScreenLine を作り、DynamoDB に新しい世代として書き込む。
6. `extract-terms`: ScreenLine を Bedrock に渡して用語を抽出し、MEDIA パーティションに保存する。失敗しても全体は成功扱い（R5.7）。
7. `finalize`: 公開する世代を切り替え、旧世代と一時データを削除し、状態を `COMPLETED` にしてメトリクスを出力する。
8. 失敗・タイムアウトは Catch で `finalize`（失敗モード）へ送り、`FAILED` と失敗理由を記録し、フレームと一時データを削除する（R1.7、R4.2、R15.3）。

## 3. データモデル（DynamoDB 単一テーブル）

既存のキー設計（`PK`/`SK`、`GSI1`、`GSI2`）を踏襲する。新しい GSI は作らない。

| エンティティ | PK | SK | 主な属性 |
|---|---|---|---|
| MediaFile（既存に属性追加） | `MEDIA#{mediaFileId}` | `METADATA` | `ocrEnabled`、`screenTextStatus`、`screenTextJobId`（最新の実行）、`screenTextActiveJobId`（公開中の世代）、`screenTextExecutionArn`、`screenTextErrorCode`、`screenTextUpdatedAt`、`screenTextStats`（候補数・採用数・間引き有無・行数・失敗フレーム数・所要秒） |
| ScreenLine | `MEDIA#{mediaFileId}` | `SCREENLINE#{jobId}#{startPad}#{hash8}` | `text`、`textKey`（空白除去）、`startSec`、`endSec`、`confidence` |
| ScreenTermSource（抽出直後の用語） | `MEDIA#{mediaFileId}` | `TERMSRC#{jobId}#{termKey}` | `term`、`intervals`（最大20件の開始・終了）、`lineCount`、`familiarity`（1〜5、任意）、`familiarityReason`（任意） |
| ScreenTerm（セッションごとの状態） | `SESSION#{sessionId}` | `SCREENTERM#{termKey}` | `term`、`status`（`CANDIDATE`/`APPROVED`/`REJECTED`）、`approvedTeamIds`、`lineCount`、`intervals`、`mediaFileId`、`updatedBy`、`updatedAt` |
| GlossaryTerm | `TEAM#{teamId}` | `GLOSSARY#{termKey}` | `term`、`reading`、`category`、`note`、`source`（`SCREEN`/`CSV`/`MANUAL`）、`approvedBy`、`createdAt`、`updatedAt` |

- `startPad` は、既存の `process-job-complete.ts` の `formatStartTimeForSK` と同じ書式（`00123.456`）にする。ハンドラーからの import は避け、同じ関数を `utils/` に置いて共通化する。`hash8` は `textKey` と開始時刻のハッシュで、再実行しても同じキーになる（冪等）。
- `termKey` は、用語を NFKC 正規化・小文字化・空白除去したものの SHA-1 の先頭16文字。チーム内で同一の用語を一意にする（R8.7、R10.8）。
- **世代管理**: ScreenLine は `jobId` ごとに書き、`finalize` が `screenTextActiveJobId` を切り替えたあとで旧世代を削除する。再実行中も、読み手は旧世代を見続ける（空の期間がない）。読み手は常に `SK begins_with SCREENLINE#{activeJobId}#` で取得する。
- **MediaFile に状態を持たせる**理由は、MediaFile の一覧と校閲画面で状態を結合なしで表示するため（R16.11）。ジョブの重複防止（R1.6）は、MediaFile 項目への条件付き更新（`screenTextStatus` が `PENDING`/`IN_PROGRESS` でないこと）で行う。
- **セッション ⇒ メディアの解決**: `ReviewSession` に `mediaFileId` を非正規化して持たせる。既存セッションには値がないため、`media-service` の `resolveMediaFileFallback` と同じ「セッション → ジョブ → mediaFileId」で解決して書き戻す（self-heal）。`getBySessionId` は Scan なので、修正候補のような呼び出しの多い経路では使わない。
- **ScreenTerm の作成は遅延**: `GET /sessions/{sessionId}/screen-terms` の初回に、ScreenTermSource から作る（R5.8）。再実行（R15.4）では、`CANDIDATE`/`REJECTED` の ScreenTerm を削除して作り直し、`APPROVED` は残す。
- **S3**: データバケットに `screen-text/{mediaFileId}/{jobId}/frames/` と `.../ocr/` を作り、ライフサイクルルール `screen-text-expiration`（prefix `screen-text/`、1日で失効）を追加する（R4.3）。フレームのキーは ScreenLine に保存しない（R4.5）。

## 4. 実行基盤

### 4.1 構成の決定

| 項目 | 決定 | 理由 |
|---|---|---|
| オーケストレーション | Step Functions（Standard） | OCR の並列度制御、再試行、タイムアウト、完了待ちが宣言的にできる。自前の SQS + カウンターより実装が少ない |
| フレーム抽出 | Lambda（arm64、メモリ 10,240MB、一時ストレージ 10,240MB、15分）+ ffmpeg レイヤー | Docker 不要で、既存の esbuild による CDK のビルドを変えずに済む |
| OCR | Lambda（Node、512MB、60秒）を Map で並列実行 | 1枚あたりの処理が短い |
| 集約・用語抽出・確定 | Lambda（Node） | 通常のバックエンド関数 |

### 4.2 ffmpeg の入手
- 実行方式は、レイヤー方式で決定済み。レイヤーは、固定バージョンの静的ビルド（arm64、LGPL ビルドを優先）を `infra/scripts/` の取得スクリプトでダウンロードし、SHA-256 を検証して `infra/` 配下のアセットとして取り込む。バイナリはリポジトリにコミットしない。
- ライセンス（GPL/LGPL）は、採用するビルドで確認する。本アプリは ffmpeg を再配布せず、アカウント内の Lambda で実行するだけである。
- Lambda ランタイムは `nodejs26.x`（`lambda-runtime.ts`）。レイヤーのバイナリは、実行環境の glibc と互換であることを、Phase 0 のベンチマークで確認する。

### 4.3 動画の読み取り
- 動画は、AWS SDK で `/tmp` にダウンロードしてから、ローカルのファイルとして ffmpeg / ffprobe に渡す（一時ストレージ 10GB。8GiB を超える動画は失敗として扱う）。
- 当初は、メディアバケットの署名付き URL を ffmpeg に直接渡す設計だった。dev での実測で、静的ビルドの ffmpeg が https の URL を開けず（`Input/output error`）、失敗したため、ダウンロード方式に切り替えた（原因は、おそらく静的ビルドが Lambda の CA 証明書を見つけられないこと）。ダウンロード方式なら、ffmpeg が TLS を扱わず、シークも自由になる。
- 処理は、ffprobe で動画の長さを取得してから始める。最大長（既定 10,800 秒）を超える動画は、`SCREEN_TEXT_VIDEO_TOO_LONG` で失敗にする。ffmpeg の実行には 13分のウォッチドッグを付け、Lambda の 15分制限より前に打ち切って失敗を記録する。

### 4.4 Lambda で足りなかった場合の逃げ道
Phase 0 のベンチマーク（実際の Lambda 上で、1時間・2時間の動画）で、所要時間が 10分を超えるとき、`extract-frames` を ECS Fargate タスク（同じコードをコンテナ化）に差し替える。Step Functions では、Lambda タスクを `ecs:runTask.sync` に置き換えるだけで、後続のステートは変わらない。このため、抽出のロジックは `utils/frame-extraction.ts`（ffmpeg の引数組み立て、出力の解析）と、薄い実行アダプターに分ける。

## 5. フレーム抽出

### 5.1 ffmpeg の実行（1パス）
候補の検出とフレームの書き出しを、1回のデコードで行う。PoC で検証した式を使う。

```
ffmpeg -i <ダウンロードした動画ファイル> -an \
  -vf "select='isnan(prev_selected_t)+gte(t-prev_selected_t,SAFETY)+gt(scene,THRESHOLD)*gte(t-prev_selected_t,MIN_GAP)',
       metadata=print:key=lavfi.scene_score:file=/tmp/scores.txt,showinfo" \
  -fps_mode vfr -q:v 3 /tmp/cand/c_%05d.jpg
```

- `THRESHOLD` 0.004、`MIN_GAP` 3秒、`SAFETY` 60秒が既定（R2.2、R2.8、R2.9）。
- 出力の `showinfo` から、各フレームの `pts_time` を、`scores.txt` から変化量を得る。変化量が `THRESHOLD` 未満のフレームは、保険抽出として印を付ける。
- 候補は `/tmp` に JPEG で書き出す。最大でも `動画の長さ ÷ MIN_GAP` 枚（3時間で3,600枚、約1GB）で、一時ストレージ 10GB に収まる。
- 採用したフレームだけを S3 にアップロードする。

### 5.2 間引き（R2.3）
`utils/frame-thinning.ts` の純粋関数にする。

```ts
export interface FrameCandidate { index: number; timeSec: number; score: number; isSafety: boolean }
export function thinFrames(
  candidates: FrameCandidate[], durationSec: number, maxFrames: number
): { selected: FrameCandidate[]; thinned: boolean }
```

アルゴリズム（候補が `maxFrames` を超えるときだけ働く）:

1. 保険抽出のフレームは無条件に残し、残りの枠 `B = maxFrames − 保険の枚数` を求める。
2. 動画を、長さ `bucketSec = max(60, ceil(durationSec / B))` の等しい区間に分ける。区間の数は `B` 以下になる。
3. 各区間の候補数 `c_i` に対して、枠 `B` を**水量配分**（water-filling）で割り当てる。まず各区間に `floor(B / 区間数)` を割り当て、候補が足りない区間の余りを、まだ足りない区間に再配分する。収束するまで繰り返す。これで、要件で未決だった余りの再配分が決まる。
4. 各区間では、変化量が大きい候補から、割り当て数だけ残す（同点は時刻の早い順）。
5. 結果を時刻順に並べて返す。

性質（property test）: 結果の枚数は `maxFrames` 以下。結果は入力の部分集合。保険抽出のフレームはすべて残る。候補のある区間は 1枚以上残る（`B` ≥ 空でない区間の数のとき）。候補が `maxFrames` 以下なら入力と同じ。結果は時刻順。

## 6. OCR と ScreenLine の生成

### 6.1 OCR（`ocr-frame`）
- Textract `DetectDocumentText` を、S3 オブジェクトの参照（`S3Object`）で呼ぶ。画像のバイト列を Lambda に読み込まない。
- 結果は、行ごとに `text`、`confidence`、`bbox`（左・上・幅・高さ、0〜1）を持つ JSON として `.../ocr/{index}.json` に保存する。座標は、名前タイルの判定にだけ使い、DynamoDB には保存しない（R3.6）。
- スロットリング（`ThrottlingException`、`ProvisionedThroughputExceededException`）は、例外として投げ、Step Functions の `Retry`（指数バックオフ）に任せる。
- 画像が不正など、再試行しても直らないエラーは、そのフレームを失敗として結果に記録し、残りの処理を継続する（R3.10）。
- 成功したら、フレーム画像を S3 から削除する（R4.1）。

### 6.2 行のフィルタ（R3.5）
`utils/screen-line-aggregation.ts` の `filterLines` で、次の行を落とす。
- 信頼度 `< MIN_CONF`（80）
- 空白を除いた文字数 `< MIN_CHARS`（3）
- 日付と時刻の形式（`YYYY-MM-DD hh:mm:ss`）を含む行

### 6.3 名前タイルの判定（R3.6）
フレームで、フィルタ後に残った行が2行以下、全行の外接矩形の面積の合計がフレーム面積の 1.5% 未満、かつ各行の中心が中央付近（`|cx − 0.5| < 0.1` かつ `|cy − 0.5| < 0.15`）のとき、そのフレームの行をすべて捨てる。ただし、そのフレームは「観測」として扱い、直前までの行を終了させる（§6.4）。

### 6.4 表示区間の集約（R3.3、R3.4、R3.7）

```ts
export interface OcrFrame { timeSec: number; lines: { text: string; confidence: number; bbox: Bbox }[] }
export interface ScreenLineInterval { text: string; startSec: number; endSec: number; confidence: number }
export function aggregateScreenLines(frames: OcrFrame[], durationSec: number, opts: AggregateOptions): ScreenLineInterval[]
```

1. フレームを時刻順に処理する。各フレームで、§6.2・§6.3 を適用した行を、空白除去したテキスト（`textKey`）で扱う。
2. `textKey` ごとに、開いている区間 `{start, lastSeen, maxConf}` を持つ。観測されたとき、`t − lastSeen ≤ MERGE_GAP`（既定 90秒）なら区間を延ばして `lastSeen = t`、超えていれば区間を閉じて新しい区間を開く。この許容は、OCR の信頼度のゆらぎで区間が細切れになるのを防ぐ。
3. 区間の終了時刻は、`lastSeen` の次のフレームの時刻とする。次のフレームがなければ、動画の長さとする（R3.7）。
4. **UI 部品の除外（R3.5）**: 集約後に、動画を `CHROME_WINDOW`（120秒）のウィンドウに区切り、`textKey` ごとに、観測されたウィンドウの割合を求める。割合が `CHROME_COVERAGE`（0.7）以上のテキストは、すべての区間を捨てる。
   - **割合の分母は、「1行でも観測されたウィンドウ」（有効なウィンドウ）とする。** 画面共有が動画の一部だけのとき（長い前置きなど）、行のないウィンドウが分母を薄めて、常に表示されるメニューが残ったため（dev の実測。11 ウィンドウのうち有効なのは 8）。
   - 適用の条件は、フレームのあるウィンドウが `CHROME_MIN_WINDOWS`（10）以上、かつ有効なウィンドウが `CHROME_MIN_ACTIVE_WINDOWS`（5）以上。全編が共有された動画では、有効なウィンドウ＝全ウィンドウなので、従来と同じ結果になる。
   - 限界: 複数のアプリを順に共有すると、各アプリのメニューは共有の一部の間しか出ないため、除外できない（例: PowerPoint のあとに Excel）。dev の既定値は、誤除外を避けるため `CHROME_COVERAGE` を 0.85 にしている。
   - **短い動画の誤判定を防ぐため、フレームのあるウィンドウ数が `CHROME_MIN_WINDOWS`（10。20分相当）未満の動画には適用しない。** PoC で確認した範囲は 22分と 45分で、数分の動画では、1枚のスライドが全体に映るだけで除外されてしまうためである。この条件は、要件3.5 に反映する（§17）。
5. **件数の上限（R3.8）**: 区間が `MAX_LINES`（5,000）を超えるときは、信頼度の高い順、同じなら表示時間の長い順で、上限まで残す。時刻順の打ち切りは、動画の後半が抜けるので使わない。
6. `confidence` は、区間中の最大値を保存する。

性質（property test）: すべての区間で `start < end`。同じ `textKey` の区間は互いに重ならない。区間の数は、`MAX_LINES` 以下。フィルタに引っかかる行は結果に現れない。フレームの順序を保ったまま行を追加しても、既存の区間の開始時刻は変わらない。

### 6.5 保存（`aggregate`）
- `PutItem`（`BatchWriteItem`）で、`SCREENLINE#{jobId}#...` に書く。キーが決定的なので、再試行しても同じ結果になる。
- 書き込み後、`screenTextStats` に件数などを記録する。公開（世代の切替）は `finalize` で行う。

## 7. 用語抽出（R5）

`extract-terms` が、ScreenLine を開始時刻順に、1回あたり 4,000 文字以内でまとめて Bedrock に渡す（`temperature: 0`）。dev の録画（794 行）で3回ずつ比べると、12,000 文字では毎回同じ用語が出る割合が 88%、4,000 文字では 95% で、組織固有の用語も多く拾えた。時間は約 1.6 倍（13 秒 → 21 秒）。

- モデルは既存の `BEDROCK_MODEL_ID`（JP ジオ推論プロファイル）。リージョンは、既存の `resolveBedrockRegion` で導出する。画像は渡さない（R5.2）。
- プロンプトの要点: 固有名詞、専門用語、製品名、略語を抽出する。アプリケーションのメニューや、UI の文言、一般的な語、日付や数値だけの語、チケット番号・管理番号・表やファイルの番号のような識別子は含めない（製品名の一部の数字は含めてよい）。コードでも、英字1〜5文字に5桁以上の数字が続く番号（INC0012359 など）を除外する。各用語に、モデル自身の既知度（1〜5。5: 世界的に有名で意味が一つ、4: 広く知られた製品名・技術用語・公的機関名、3: 業界では知られるが意味や表記が揺れうる、2: 特定の組織・業界の用語らしい、1: 組織固有。短い略語は確信がなければ低く）と理由を付けさせる。出力は JSON の `[{"term","familiarity","reason"}]`（最大100件）。出力が増えるため、`max_tokens` は 8192、Lambda のタイムアウトは 600 秒、タスクのタイムアウトは 11 分とする。文字列だけの要素も受け付ける（既知度なし）。同じ用語が複数の塊で評価されたときは、低いほうを採る（R8.13）。
- 出力は、コードブロックの除去と JSON の検証を行う。壊れた出力は、その塊を失敗として記録し、残りを続ける。
- 全体で重複を除き（`termKey`）、各用語について、表示区間（最大20件）と、その用語を含む ScreenLine の数を数えて、ScreenTermSource に保存する（R5.4、R5.5、R5.6）。
- Bedrock の失敗は、用語抽出だけの失敗として `screenTextStats` に記録し、ジョブは `COMPLETED` にする（R5.7）。

### 7.1 用語候補の優先度（R8.12）
一覧の取得時に、セッションのセグメント本文と照らして計算する（保存しない）。

| 優先度 | 条件 |
|---|---|
| 高 | 完全一致がない一方で、似た表記（正規化した編集距離が 25% 以内の部分文字列）が本文にある。または、2つ以上の表示区間に現れる |
| 中 | 本文に完全一致がある |
| 低 | 完全一致も似た表記も、本文にない |

実装は `utils/term-ranking.ts` の純粋関数。

### 7.2 一般的な用語の折りたたみ（R8.13〜R8.16）
一覧の取得時に、ScreenTermSource の既知度（セッションの ScreenTerm ではなく、公開済みの最新の抽出結果から引く）とチームの設定で `isGeneral` を計算する（保存しない）。実装は `utils/term-familiarity.ts` の純粋関数 `isGeneralTerm`。
| 条件 | `isGeneral` |
|---|---|
| 既知度なし、または文字起こしに似た別表記がある（`rankTerms` の `similarSpelling`。複数の表示区間に出るだけの「高」は含まない）、または表記を編集済み、または状態が未処理でない | false |
| 文字数（コードポイント）が `generalShortTermMaxChars`（既定5）以下で、既知度が `generalShortTermMinFamiliarity`（既定4）以上 | true |
| それより長く、既知度が `generalTermMinFamiliarity`（既定3）以上 | true |
設定は環境変数 `SCREEN_TERM_GENERAL_MIN_FAMILIARITY`、`SCREEN_TERM_GENERAL_SHORT_MIN_FAMILIARITY`、`SCREEN_TERM_GENERAL_SHORT_MAX_CHARS`（`screen-text-config.ts`）。画面は、`isGeneral` の候補を「一般的な用語（N 件）」の折りたたみに入れ、既知度を併記する。再抽出しない限り、既知度のない動画（この機能の前に抽出したもの）は折りたたまれない。

## 8. バックエンドの構成

既存の配置規則に従う。

### 8.1 ハンドラー（`backend/src/handlers/`）
| ファイル | 内容 |
|---|---|
| `start-screen-text-job.ts` | EventBridge `MediaScanCompleted` のターゲット。ジョブ開始または `DISABLED` の記録 |
| `post-screen-text-extract.ts` | `POST /media-files/{mediaFileId}/screen-text/extract`（後からの実行、再実行） |
| `get-screen-text.ts` | `GET /sessions/{sessionId}/screen-text` |
| `get-screen-terms.ts` | `GET /sessions/{sessionId}/screen-terms` |
| `patch-screen-term.ts` | `PATCH /sessions/{sessionId}/screen-terms/{termKey}` |
| `get-glossary.ts`、`post-glossary.ts`、`put-glossary.ts`、`delete-glossary.ts` | 用語集の一覧・追加・編集・削除 |
| `post-glossary-import.ts`、`get-glossary-export.ts` | CSV の一括登録、エクスポート |
| `screen-text-extract-frames.ts`、`screen-text-ocr-frame.ts`、`screen-text-aggregate.ts`、`screen-text-extract-terms.ts`、`screen-text-finalize.ts` | Step Functions のタスク |

既存の変更: `malware-scan.ts`（完了イベントの発行）、`upload-url.ts`（`ocrEnabled`）、`create-language-model.ts`（学習データへの追加）、`get-suggestions.ts`（`user` を渡す）、`get-media-files.ts`（状態の返却）。

### 8.2 サービス（`backend/src/services/`）
| ファイル | 責務 |
|---|---|
| `screen-text-service.ts` | ジョブの開始・状態・再実行、ScreenLine の取得、セッション ⇒ メディアの解決、CLM 用の行の取得 |
| `screen-term-service.ts` | ScreenTerm の遅延作成、一覧（優先度付き）、承認・却下・編集 |
| `glossary-service.ts` | 用語集の CRUD、CSV の取り込みとエクスポート、`EligibleTeams` による参照範囲の制御 |

既存の変更: `suggestion-service.ts`、`language-model-service.ts`（学習データの生成の入力に ScreenLine を追加する関数）、`deletion-service.ts`（§12）、`upload-service.ts`、`media-service.ts`（解決の共通化）。

### 8.3 リポジトリ（`backend/src/repositories/`）
`screen-text-repository.ts`（ScreenLine、ScreenTermSource）、`screen-term-repository.ts`、`glossary-repository.ts`。MediaFile の属性は `media-file-repository.ts` に追加する。

### 8.4 ユーティリティ（`backend/src/utils/`、純粋関数）
`frame-thinning.ts`、`frame-extraction.ts`、`screen-line-aggregation.ts`、`term-ranking.ts`、`term-familiarity.ts`、`glossary-csv.ts`（取り込みの解析、エクスポートのエスケープ）、`eligible-teams.ts`、`screen-text-config.ts`（環境変数から設定値を読む）。

### 8.5 型・エラー・監査
- 型は `types/index.ts` と `types/media-file.ts` に追加する。
- `error-codes.ts` に追加するコード: `SCREEN_TEXT_MEDIA_NOT_VIDEO`、`SCREEN_TEXT_MEDIA_OBJECT_MISSING`、`SCREEN_TEXT_JOB_IN_PROGRESS`、`SCREEN_TEXT_VIDEO_TOO_LONG`、`SCREEN_TEXT_EXTRACTION_FAILED`、`SCREEN_TERM_NOT_FOUND`、`SCREEN_TERM_TEAM_NOT_ELIGIBLE`、`SCREEN_TERM_ACTION_INVALID`、`GLOSSARY_TERM_NOT_FOUND`、`GLOSSARY_TERM_DUPLICATE`、`GLOSSARY_TERM_INVALID`、`GLOSSARY_LIMIT_EXCEEDED`、`GLOSSARY_TEAM_REQUIRED`、`GLOSSARY_CSV_TOO_LARGE`、`GLOSSARY_CSV_TOO_MANY_ROWS`、`GLOSSARY_CSV_INVALID`、`MODEL_TRAINING_DATA_INVALID`。既存の `MEDIA_FILE_NOT_FOUND`、`MEDIA_SCAN_PENDING`、`MEDIA_MALWARE_DETECTED`、`SESSION_NOT_FOUND` も使う。
- `AuditOperationType` に追加: `SCREEN_TEXT_EXTRACTION_STARTED`、`SCREEN_TERM_APPROVED`、`SCREEN_TERM_REJECTED`、`SCREEN_TERM_EDITED`、`GLOSSARY_TERM_CREATED`、`GLOSSARY_TERM_UPDATED`、`GLOSSARY_TERM_DELETED`、`GLOSSARY_CSV_IMPORTED`、`GLOSSARY_CSV_EXPORTED`。

## 9. 認可とチーム分離

### 9.1 アクセス規則
| 操作 | 条件 |
|---|---|
| OCR の後からの実行、再実行（R15.5、R16.4） | `canAccessMediaFile(user, media.uploadedBy)`。満たさなければ 404 |
| 画面内テキストの取得（R7.6） | `checkSessionAccess(user, sessionId)` |
| 用語候補の一覧・承認・却下・編集（R8） | `checkSessionAccess` + `requireRole(user, 'TEAM_LEADER')` |
| 用語集の一覧 | 全ロール。所属チームの用語集のみ（ADMIN は `teamId` を指定） |
| 用語集の追加・編集・削除・CSV（R10、R11） | `requireRole(user, 'TEAM_LEADER')` + 対象チームへの所属（ADMIN は除く） |
| 所属していないチームの用語 | 404 で存在を隠す（R9.4） |

用語集の一覧を全ロールに許可するのは、Reviewer の修正候補にすでにその語が使われており、自チームの用語を確認できるほうが運用しやすいためである（決定済み。Reviewer は閲覧のみで、追加・編集・削除・CSV は TeamLeader 以上）。

### 9.2 EligibleTeams（R9.5、R9.6）
```ts
// utils/eligible-teams.ts
export function computeEligibleTeams(
  sessionTeamIds: string[], userTeamIds: string[], isAdmin: boolean
): string[]  // isAdmin ? sessionTeamIds : sessionTeamIds ∩ userTeamIds
```
- セッションの割り当てチームは、`GSI1PK = SESSION#{sessionId}` かつ `GSI1SK begins_with TEAM#` の Query で取得する（`hasAnyTeamAssignment` と同じパターンを、`team-repository.ts` に `getTeamIdsForSession` として追加）。
- ユーザーのチームは、既存の `getUserTeamIds`。
- 修正候補、承認先の検証、用語集の参照のすべてが、この関数を通す。性質（property test）: 結果は常に `sessionTeamIds` の部分集合。Admin 以外では `userTeamIds` の部分集合。積集合が空なら用語集は使わない。

## 10. 修正候補への統合（A）

`suggestion-service.ts` の既存の構造（`getSuggestionContext` が文脈の文字列を作り、`BedrockSuggestionProvider.getSuggestions(originalText, context)` に渡す）を保つ。プロバイダーのインターフェースは変えない。

1. `generateSuggestions(sessionId, segmentId, originalText, user, ...)` に `user` を加える（`get-suggestions.ts` が渡す）。
2. `getSuggestionContext` は、`{ context: string; evidence: { screenText: boolean; glossary: boolean } }` を返す。
   - 既存のセグメント文脈（上限 2,000 文字）に加えて、次の2節を、別々の上限で足す。
   - **画面内テキスト**（上限 1,500 文字、`SCREEN_CONTEXT_MAX_CHARS`）: 対象セグメントの `[start − 5秒, end + 5秒]` と表示区間が重なる ScreenLine を、セグメントに近い順に選び、開始時刻順に並べる（R6.1〜R6.4）。
   - **用語集**（上限 50 件、`GLOSSARY_PROMPT_MAX_TERMS`）: `EligibleTeams` の GlossaryTerm のうち、セグメント本文または選んだ ScreenLine に（部分一致または近い表記で）現れるものを優先し、残りは更新日の新しい順に足す（R6.5〜R6.7）。
3. プロンプトの追記: 「用語集は正しい表記である。文字起こしが用語集の語と似ているが違うときは、用語集の表記に直す」「アプリケーションのメニューなど、UI の文言は無視する」。
4. ScreenLine と GlossaryTerm の取得は、Lambda のインスタンス内でメモリキャッシュする（キー: `mediaFileId` / `teamId`、TTL 5分）。連続して候補を取る操作でも、DynamoDB の読み取りを増やさない。
5. 取得に失敗したときは、その節を除いて候補の生成を続ける（R6.9）。用語集は文字起こしのジョブには渡さない（R6.8。`transcription-job-service.ts` は変更しない）。
6. `SuggestionResult` に `evidence?: { screenText: boolean; glossary: boolean }` を追加し、フロントが根拠を表示する（R6.10）。

## 11. CLM 学習データへの追加（D）

- `create-language-model.ts` のリクエストに `includeScreenText?: boolean`（既定 `true`）を追加する。
- ハンドラーは、現在 `fetchConfirmedSegments` で DynamoDB を直接参照している。この関数と同様の処理を、新規に `screen-text-service.getTrainingLines(sessionIds)` として切り出し、ハンドラーは直接参照しない。既存の `fetchConfirmedSegments` は、今回は触らない。
- `getTrainingLines` は、各セッションの `mediaFileId` を解決し、公開中の世代の ScreenLine の `text` を開始時刻順に取り、同一のテキストは1回だけにする（R12.1、R12.2）。GlossaryTerm の単独の行は含めない（R12.3）。
- 結果を `ConfirmedSegment`（`{ text, confirmed: true }`）に変換して、既存の `generateTrainingData` に渡す。ScreenLine がなければ、従来どおり確定済みセグメントのみ（R12.4）。
- ソースセッションが対象チームに割り当てられている既存の検証（`hasTeamAssignment`）をそのまま通るので、チーム分離は変わらない（R12.6）。
- 監査ログのメタデータに `screenLineCount` を追加する（R12.7）。
- Transcribe の学習データの最小量などの入力要件は未確認。要件12.8 の検証は、実装前に公式ドキュメントで確認して、`MODEL_TRAINING_DATA_INVALID` の条件を決める。

## 12. 削除との連動（R13）

`deletion-service.ts` を拡張する。
- `deleteMediaFile`: 既存の S3・メタデータ・ジョブの削除に加えて、`PK = MEDIA#{id}` の `SCREENLINE#`、`TERMSRC#` を Query して削除する。`screen-text/{mediaFileId}/` の S3 オブジェクトも削除する。
- `PARTIAL_DELETION_FAILURE` の記録は、既存の仕組みを使う。再実行で完了できるよう、各ステップは冪等にする（R13.5）。
- 抽出ジョブが `IN_PROGRESS` のときにメディアが削除されたら、Step Functions の実行を停止（`StopExecution`）する。`aggregate` と `finalize` は、書き込み前に MediaFile の存在を確認し、なければ結果を保存せずに終了する（R13.6）。
- `cascadeDeleteSession`: セッションの `SCREENTERM#` をすべて削除する。承認済みの内容は GlossaryTerm に残っているので、削除してよい（要件13.3 は未承認と却下のみを記しているが、承認済みの ScreenTerm は状態のマーカーなので、あわせて削除する）。GlossaryTerm は削除しない（R13.4）。

## 13. API

既存の API Gateway HTTP API + JWT オーソライザーに追加する。応答は `successResponse` / `errorResponse`、エラーは英語メッセージ + `errorCode`。

| メソッド・パス | 内容 |
|---|---|
| `POST /upload-url`（変更） | ボディに `ocrEnabled?: boolean`（動画のみ有効、既定 `true`）を追加 |
| `GET /media-files`（変更） | 各項目に `ocrEnabled`、`screenTextStatus` を追加 |
| `POST /media-files/{mediaFileId}/screen-text/extract` | 後からの実行・再実行。応答 202。`DISABLED`/未開始/`FAILED`/`COMPLETED` から開始 |
| `GET /sessions/{sessionId}/screen-text` | `{ status, lines: [{ id, text, startSec, endSec }] }`（公開中の世代のすべて） |
| `GET /sessions/{sessionId}/screen-terms` | 優先度つきの用語候補と、承認できるチーム（`eligibleTeams`） |
| `PATCH /sessions/{sessionId}/screen-terms/{termKey}` | `{ action: 'approve' \| 'reject' \| 'edit', teamId?, term?, reading?, category? }` |
| `GET /glossary?teamId=` | 用語集の一覧（所属チームのみ。ADMIN は `teamId` 必須） |
| `POST /glossary`、`PUT /glossary/{termKey}`、`DELETE /glossary/{termKey}` | `teamId` は、ボディ（POST、PUT）またはクエリ（DELETE）で指定 |
| `POST /glossary/import` | `{ teamId, csv }`（JSON。UTF-8、BOM 可）。応答は行ごとの結果 |
| `GET /glossary/export?teamId=` | `{ data: { filename, csv } }`（`csv` は UTF-8、BOM 付き、CRLF）。API クライアントが JSON のみを扱えるよう、CSV を JSON の中に入れて返す |

- `GET /sessions/{sessionId}/screen-text` は、校閲画面が1回取得し、再生位置でのフィルタはクライアントで行う（行は数千件、数百 KB 以内）。
- 後からの実行（`POST .../extract`）の検証順: アクセス権（404）→ 動画であること → S3 にメディア実体があること（`HeadObject`）→ スキャンが `CLEAN`（未完了は `MEDIA_SCAN_PENDING`、感染は `MEDIA_MALWARE_DETECTED`）→ 条件付き更新で `PENDING`（重複は `SCREEN_TEXT_JOB_IN_PROGRESS`、409）→ `ocrEnabled = true` → Step Functions 開始 → 監査ログ。
- CSV の取り込み（R10）: 列は `term`（必須）、`reading`、`category`、`note`。上限は 1MB、5,000行。行ごとに検証して、登録・更新・変更なし・重複・失敗（行番号と理由）を返す。同一ファイル内の重複は、最初の行のみを有効にする。**すでにある用語は更新する**: 読み・カテゴリ・メモを CSV の値で置き換え、セルが空の項目は消す。ただし、CSV のヘッダーにない列は変えない（`term` だけの CSV で、既存の読みなどが全消去されるのを防ぐ）。用語の表記・出典・承認者は変えない。値が変わらない行は書き込まない。件数の上限は、新規の登録にだけ効く。監査ログの `count` は、登録と更新の合計。エクスポートでは、セルの先頭が `=`、`+`、`-`、`@` のとき、先頭に `'` を付ける。CSV の解析とエスケープは、`utils/glossary-csv.ts` に置き、往復（書き出してから読み込む）のテストを行う。
- 用語集の件数上限（既定 2,000 件/チーム）は、追加のたびに強整合の `Select: COUNT` で確認する。同時追加でわずかに超えることは許容する。

## 14. フロントエンド

構造規則（`components/` は平坦、ページは PascalCase）に従う。UI のテキストはすべて翻訳キー化し、ja / en の両方を追加する（新規 namespace: `screenText`、`glossary`。エラーは `errors`）。

| 追加・変更 | 内容 |
|---|---|
| `components/ScreenTextPanel.tsx` | 再生位置を含む ScreenLine を開始時刻順に表示。各行にコピーボタン。該当なしと処理中の表示（R7） |
| `components/ScreenTermPanel.tsx` | TeamLeader 以上向けの用語候補の一覧。優先度表示、承認先チームの選択、承認・却下・編集 |
| `components/ScreenTextStatusBadge.tsx` | 状態（`DISABLED`/`PENDING`/`IN_PROGRESS`/`COMPLETED`/`FAILED`）の表示と「画面内テキストを抽出する」ボタン（R16.11） |
| `pages/GlossaryPage.tsx` | チームの切替、用語の一覧、追加・編集・削除、CSV の取り込みとエクスポート |
| `hooks/useScreenText.ts`、`hooks/useGlossary.ts` | データの取得・更新 |
| `services/screen-text-api.ts`、`services/glossary-api.ts` | API クライアント |
| `types/screen-text.ts`、`types/glossary.ts` | 型 |
| `pages/MediaUploadPage.tsx`（変更） | 動画のとき「画面内テキストを抽出する」のチェックボックス（既定オン）。`hooks/useMediaUpload.ts` に `ocrEnabled` を渡す |
| `components/MediaFileList.tsx`（変更） | 状態バッジと実行ボタン |
| `pages/ReviewPage.tsx`（変更） | `useMediaSync` が返す `currentTime` を `ScreenTextPanel` に渡す。TeamLeader 以上には `ScreenTermPanel` を表示 |
| `components/SuggestionPopup.tsx`（変更） | `evidence` がある場合に、「画面内テキスト・用語集を参照」の表示 |
| `pages/LanguageModelPage.tsx`（変更） | 「画面内テキストを学習データに含める」のチェックボックス（既定オン）（R12.5） |
| ルーティング・ナビゲーション | `/glossary` を追加 |

すべてのコンポーネントのテストで、`vitest-axe` の違反ゼロを維持する。

## 15. インフラ（CDK）

- 新規の L3 コンストラクト `infra/lib/constructs/screen-text-pipeline.ts` に、Step Functions、タスク用 Lambda、EventBridge ルール、DLQ をまとめる。`ApiStack` から、テーブル、バケット、KMS キー、イベントバスを渡して作る（スタックの階層は変えない）。
- `lambda-function.ts` の `LambdaFunction` に、後方互換のオプションを追加する: `ephemeralStorageSize`、`layers`、`architecture`。既存の関数には影響しない。
- EventBridge ルール `MediaScanCompleted-ScreenText`（`AppEventBus`、`source: transcription-review-app`、`detailType: MediaScanCompleted`）→ `start-screen-text-job`（DLQ 付き）。
- IAM（関数ごとの最小権限）: Textract（`textract:DetectDocumentText`）、データバケットとメディアバケットの読み書き（フレームと中間データ、メディアの読み取り）、KMS、DynamoDB、Bedrock（既存の `bedrock-comprehend.ts` の推論プロファイルの権限の仕組みに合わせる）、Step Functions の `StartExecution`、`StopExecution`、`CloudWatch` のメトリクスの書き込み。
- データバケット: ライフサイクルルール `screen-text-expiration`（prefix `screen-text/`、1日）を追加する。
- ステートマシン: 全体のタイムアウト 3,600 秒（R15.3）、`extract-frames` に `Retry` なし（再試行はコストが大きい。失敗は `FAILED`）、`ocr-frame` に指数バックオフの `Retry`、`extract-terms` の失敗は `Catch` して継続、それ以外の失敗は `finalize`（失敗モード）へ。
- 設定値は `cdk.json` の context に追加し、Lambda の環境変数に渡す。
  `screenTextSceneThreshold`(0.004)、`screenTextMinGapSeconds`(3)、`screenTextSafetyIntervalSeconds`(60)、`screenTextMaxFrames`(500)、`screenTextMaxLines`(5000)、`screenTextMinConfidence`(80)、`screenTextMinChars`(3)、`screenTextMergeGapSeconds`(90)、`screenTextChromeWindowSeconds`(120)、`screenTextChromeCoverage`(0.85)、`screenTextChromeMinWindows`(10)、`screenTextChromeMinActiveWindows`(5)、`screenTextNameTileMaxAreaRatio`(0.015)、`screenTextOcrConcurrency`(2。東京の `DetectDocumentText` が 1 TPS のため)、`screenTextMaxVideoSeconds`(10800)、`screenTextPipelineTimeoutSeconds`(3600)、`glossaryMaxTermsPerTeam`(2000)、`glossaryCsvMaxBytes`(1048576)、`glossaryCsvMaxRows`(5000)、`suggestionScreenContextMaxChars`(1500)、`suggestionGlossaryMaxTerms`(50)、`suggestionContextPaddingSeconds`(5)。
- 監視: ステートマシンの `ExecutionsFailed` / `ExecutionsTimedOut`、各 Lambda のエラー率、DLQ の深さに対するアラームを、既存の `monitoring-stack.ts` の方式に合わせて追加する。カスタムメトリクス（名前空間 `TranscriptionReview/ScreenText`）: 候補数、採用数、間引きの有無、ScreenLine 数、OCR 失敗数、所要秒数（R15.2）。
- CDK のテスト（スナップショット）は、`SKIP_BUNDLING` のときにレイヤーのアセットが不要になるよう、既存の方式に合わせる。

### 15.1 実装で確定した変更点

- **ネストされたスタックに分離した。** `ApiStack` は、実装前の時点でCloudFormationのリソース数が約495個で、上限の500に近い（`cdk synth` が「497 is approaching」と警告する）。パイプラインを足すと541個になり、`TooManyResourcesInStack` で失敗した。ルート1本（Route、Integration、Permission）で3個増えるため、ルートも親スタックには足せない。そのため、パイプライン、機能のAPI用Lambda、**ルートの登録**を `ScreenTextNestedStack`（`infra/lib/constructs/screen-text-nested-stack.ts`）に置いた。`ApiStack` は、このスタックを1つ持ち、`addRoutes(httpApi, authorizer)` を呼ぶだけである。**今後この機能で足すLambdaとルート（用語集、用語候補など）も、このネストされたスタックに置く。**
- ステートマシンとDLQは固定名にした（`transcription-review-screen-text`、`transcription-review-screen-text-start-dlq`）。`ApiStack`（削除用Lambdaの `StopExecution`）と `MonitoringStack`（アラーム）は、名前からARNを組み立てるので、ネストされたスタックへの参照が増えない。
- ffmpeg は、`infra/scripts/fetch-ffmpeg-layer.sh` が、**johnvansickle.com の静的ビルド 6.0.1（linux arm64、GPLビルド）**を、SHA-256を固定して取得する（`infra/assets/ffmpeg-layer/`、gitには含めない）。公開されているのはMD5のみで、SHA-256は初回取得時の値を固定した。`cdk synth` / `cdk deploy` の前に、このスクリプトを実行する必要がある（無いと、分かりやすいエラーで失敗する）。LGPLビルドへの切り替え方は、スクリプトのコメントに記載した。
- ルートのパスは、既存の命名に合わせて `POST /media-files/{mediaFileId}/screen-text/extract`、`GET /sessions/{sessionId}/screen-text` とした。
- **Step Functions の `Map` ステートには、タイムアウトの指定がない。** 全体のタイムアウト（既定 3600秒 + 15分）で `TIMED_OUT` になった場合は、失敗用の `finalize` に到達しない。この場合に備えて、更新から（タイムアウト + 30分）以上経過した `PENDING` / `IN_PROGRESS` を、読み取り側で `FAILED` として扱い（`effectiveScreenTextState`）、新しい実行の開始も許可する（`tryStartScreenTextJob` の `staleBefore`）。要件15.3 は、この方式で満たす。
- 監視には、ステートマシンの `ExecutionsFailed` + `ExecutionsTimedOut` と、起動用DLQの滞留に対するアラームを足した。

## 16. テスト方針

プロパティテスト（fast-check、`numRuns: 100`、既存の記述形式に従う）:
- `thinFrames`: 枚数の上限、部分集合、保険抽出の保持、区間ごとの下限、時刻順（§5.2）。
- `aggregateScreenLines`: 区間の妥当性、重なりなし、上限、フィルタの除外（§6.4）。
- `isNameTileFrame`: 閾値内外の境界。
- `computeEligibleTeams`: 部分集合、Admin の扱い、空の積集合。
- `glossary-csv`: 書き出し → 読み込みの往復、数式の先頭文字のエスケープ、重複の扱い。
- `term-ranking`: 優先度の単調性。
- `term-familiarity`: 既知度が高いほど折りたたまれやすい（単調性）。似た別表記がある・編集済み・既知度なしは折りたたまれない。短い用語は、同じ既知度の長い用語より折りたたまれにくい。

ユニットテスト: 各サービス（認可、チーム分離、重複防止、後からの実行の検証順）、各ハンドラー（AWS SDK は `vi.mock()`）、`suggestion-service` の文脈の組み立て（画面内テキストと用語集の上限、失敗時の継続）、`deletion-service` の連動。フロントは、各コンポーネントとフックのテスト + `vitest-axe`。CDK は、新しい構成要素のスナップショットと主要なアサーション（ルール、ステートマシン、ライフサイクル、IAM）。

統合テスト（LocalStack）: ScreenLine の世代切替と削除。Step Functions と Textract は LocalStack に頼らず、各タスクのハンドラーを個別にテストする。

## 17. リスク・未解決事項

| 項目 | 内容 | 対応 |
|---|---|---|
| Lambda 上の実行時間 | ローカル実測のみ。ffmpeg レイヤーの互換性、署名付き URL 読み取りの速度が未検証 | **Phase 0 で、dev に最小構成をデプロイして、1時間・2時間の動画で計測する。** 10分を超えるなら §4.4 の Fargate に切り替える |
| Textract の東京料金と並列度の上限 | 未確認。レート制限に達すると OCR が遅くなる | Service Quotas を確認し、並列度の既定を調整する |
| UI 部品のルールの限界 | 1枚のスライドが動画の70%以上を占めると、その行が除外される。PoC は22分と45分の2本のみ | 閾値は設定値。PowerPoint のスライドショーの実録画で再確認する |
| 間引きと最小間隔 | アニメーションの最終状態を、3秒の間引きが取りこぼさないか未検証。変化の途中のフレームを拾うと信頼度が下がる | 実録画で確認する。必要なら、検出時刻の後ろに短い待ち時間を足す |
| ScreenLine の上限（R3.8） | 上限超過時は、時刻順の打ち切りではなく、信頼度と表示時間の優先順で残す。要件の「打ち切る」を、この方式として解釈している | 要件3.8 を、この解釈に合わせて明記する |
| Transcribe CLM の入力要件 | 最小量などが未確認。行単位のテキストの断片化が精度に与える影響も未確認 | 実装前に公式ドキュメントで確認。小さく試して効果を測る |
| ライセンス | ffmpeg のビルドの種類 | LGPL ビルドを優先し、採用前に確認する |
| 既存の `getBySessionId`（Scan） | 呼び出しの多い経路では使えない | `ReviewSession.mediaFileId` の非正規化 + self-heal（§3） |

### 17.1 要件への反映が必要な点
1. **R3.5（UI 部品の除外）**: 「フレームのあるウィンドウ数が下限（既定 10）以上の動画にのみ適用する」を追加する。短い動画の誤除外を防ぐため。
2. **R3.8（件数の上限）**: 「超える場合は、信頼度の高い順、同じなら表示時間の長い順で残す」と明記する。

## 18. 実装の順序

| Phase | 内容 | 完了の目安 |
|---|---|---|
| 0 | 最小構成を dev にデプロイし、ffmpeg レイヤーと Lambda の実行時間を計測する。Textract の東京料金と並列度の上限を確認する | 1時間・2時間の動画で処理時間が把握でき、実行基盤が決まる |
| 1 | 純粋関数（間引き、集約、名前タイル、EligibleTeams、CSV、優先度）+ property test | テストが通る |
| 2 | パイプライン（CDK、各タスク、リポジトリ、`malware-scan` のイベント、`upload-url` の `ocrEnabled`、後からの実行 API、削除連動）+ B（API、`ScreenTextPanel`、状態バッジ） | アップロードから表示まで通る |
| 3 | A（`suggestion-service` の統合、`evidence` の表示） | 修正候補に画面内テキストが反映される |
| 4 | C（用語抽出、ScreenTerm、用語集の CRUD、CSV、`GlossaryPage`、`ScreenTermPanel`） | 候補の承認から用語集まで通る |
| 5 | D（CLM 学習データへの追加、画面のチェックボックス） | CLM の作成で ScreenLine が含まれる |

## 19. 要件との対応

| 要件 | 設計の節 |
|---|---|
| R1 起動 | §2.1、§3、§15 |
| R2 フレーム抽出 | §4、§5 |
| R3 OCR と ScreenLine | §6 |
| R4 フレームの削除 | §3、§6.1、§15 |
| R5 用語候補の抽出 | §7 |
| R6 修正候補への注入 | §9.2、§10 |
| R7 画面内テキストの表示 | §13、§14 |
| R8 承認・却下 | §7.1、§9、§13 |
| R9 チーム分離 | §9 |
| R10 CSV | §13 |
| R11 用語集の管理 | §9、§13 |
| R12 CLM | §11 |
| R13 削除連動 | §12 |
| R14 エラー・多言語 | §8.5、§14 |
| R15 運用とコスト | §5.2、§15 |
| R16 有効・無効と後からの実行 | §2.1、§3、§13 |
