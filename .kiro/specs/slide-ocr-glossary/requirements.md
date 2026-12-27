# Requirements Document
## Introduction
Web会議の録画動画（PowerPointなどの画面共有）に映る画面上の文字を、校閲作業と文字起こし精度の改善に活用するための機能である。

動画のアップロード後、画面が変化した時点のフレームを抽出し、Amazon Textract で OCR を行い、画面に表示された**行ごとに**、表示区間（最初に見えた時刻と最後に見えた時刻）を付けて保存する（ScreenLine）。ScreenLine からは用語候補（ScreenTerm）を抽出する。

活用方法は次の4つである。

- **A. AI修正候補への文脈注入**: Bedrock による修正候補の生成時に、表示中スライドの文字と承認済み用語集（GlossaryTerm）を文脈として渡す。
- **B. 画面内テキストの軽量表示**: 校閲画面で、再生位置に表示されている画面内テキストを補助パネルに表示する。
- **C. 用語集の管理**: スライド由来の用語候補を TeamLeader 以上が承認して用語集に登録する。CSV による一括登録とエクスポートにも対応する。
- **D. CLM学習データの拡張**: カスタム言語モデル（CLM）の学習データに、画面内テキストを加える。

### 設計方針
- Amazon Transcribe では、CLM が有効な間はカスタム語彙の効果が反映されない。このため、用語集は Bedrock の修正候補でのみ使用し、文字起こしジョブ（StartTranscriptionJob）には渡さない。
- 用語集はチーム単位で管理し、他チームの用語を閲覧者に見せない。
- フレーム画像は OCR 完了後に削除し、保持するデータを最小化する。
- 画面内テキストは、画面全体ではなく**行単位**で、表示区間を付けて保存する。スクロール・セル選択・アニメーションなどで画面の一部だけが変わる場合でも、重複を吸収して保存量を抑えられる（PoC: 22分の Excel 共有録画で、信頼度80%以上の18,826行が、ユニークな行1,110個に集約された）。
- 録画サービスが焼き込むタイムスタンプ、低信頼度の行、極端に短い行は、保存対象から除外する。
- 参加者名の表示（名前タイル、サムネイルのラベル）は対象外とし、保存しない。
- 対象は動画ファイルのスライド画面のみとする。発表者の顔、チャット欄、字幕は対象外である。
- 共有画面とウェブカメラ映像が混在するレイアウトは稀であるため、クロップ処理は本スコープに含めない。
- すべてのリソースは `ap-northeast-1` に作成する。

## Glossary
> 用語定義は `.kiro/specs/transcription-review-app/requirements.md` の Glossary を単一の正とする。本ドキュメントで参照するコア用語と、本機能で新規に導入する用語を以下に示す。
- **App（アプリケーション）**: 本Webアプリケーション全体を指す。
- **Admin（管理者）**: ロール階層の最上位の User。
- **TeamLeader（チームリーダー）**: 自チームのメンバー管理およびReviewAssignmentを行う権限を持つ User。
- **Reviewer（校閲者）**: 文字起こしの確認・修正を行う User。
- **Team（チーム）**: 複数の User をグループ化した単位。
- **ReviewSession（校閲セッション）**: 一つの Transcription に対する Review の作業単位。
- **TeamAssignment（チーム割り当て）**: ReviewSession を特定の Team に割り当てる設定。1つの ReviewSession は複数の Team に割り当てられる場合がある。
- **MediaFile（メディアファイル）**: S3 に保存された音声・動画ファイル。
- **CustomLanguageModel（CLM）**: Amazon Transcribe のカスタム言語モデル。
- **SlideFrame（スライドフレーム）**: 動画から抽出した、画面が変化した時点の静止画像。OCR 完了後に削除される一時データ。
- **ScreenLine（画面内テキスト行）**: 画面に表示された1行のテキストと、その表示区間（最初に見えた時刻・最後に見えた時刻）、OCR 信頼度。同じテキストの行は、連続して見えている間は1件にまとめる。MediaFile に紐づく。表示区間の終了時刻は、行が最後に観測された時刻ではなく、行が見えなくなったことを初めて確認したフレームの時刻（動画の終端まで見えていた場合は動画の長さ）とする。
- **OCR設定（ScreenTextSetting）**: MediaFile ごとの、画面内テキストの抽出を自動で実行するかどうかの設定（有効・無効）。動画の既定は有効。音声ファイルは対象外である。
- **ScreenTerm（用語候補）**: ScreenLine から抽出した固有名詞・専門用語・略語。ReviewSession に紐づき、状態（候補・承認済み・却下）を持つ。
- **GlossaryTerm（用語集の用語）**: Team に紐づく承認済みの用語。修正候補の生成に使用する。
- **EligibleTeams（有効チーム）**: 対象 ReviewSession に割り当てられた Team と、操作している User が所属する Team の積集合。Admin の場合は、対象 ReviewSession に割り当てられた Team すべて。
- **ScreenTextService**: フレーム抽出・OCR・ScreenLine 管理を行うバックエンドのサービス層コンポーネント。
- **GlossaryService**: 用語候補の承認・用語集の管理・CSV 入出力を行うバックエンドのサービス層コンポーネント。
- **SuggestionService**: 修正候補を生成する既存のバックエンドのサービス層コンポーネント（`backend/src/services/suggestion-service.ts`）。
- **LanguageModelService**: CLM の作成・管理を行う既存のバックエンドのサービス層コンポーネント（`backend/src/services/language-model-service.ts`）。
- **ScreenTextPanel（画面内テキストパネル）**: 校閲画面で、再生位置に表示されている ScreenLine を表示する補助パネル。
---
## Requirements
### Requirement 1: スライド抽出ジョブの起動
**User Story:** Admin・TeamLeader・Reviewer として、動画をアップロードしたとき、スライドの文字が自動で抽出されてほしい。そうすることで、追加の操作なしに校閲で活用できる。
#### Acceptance Criteria
1. WHEN 動画の MediaFile のマルウェアスキャン結果が `CLEAN` になり、かつ OCR設定が有効であるとき、THE App SHALL スライド抽出ジョブを非同期に起動する。
2. IF MediaFile のマルウェアスキャン結果が `INFECTED` であるとき、THEN THE App SHALL スライド抽出ジョブを起動しない。
3. IF MediaFile が音声ファイルであるとき、THEN THE App SHALL スライド抽出ジョブを起動しない。
4. THE App SHALL スライド抽出ジョブを、Amazon Transcribe の文字起こしジョブとは独立して実行し、文字起こしの開始および完了を待たない。
5. THE App SHALL スライド抽出ジョブの状態（`PENDING`・`IN_PROGRESS`・`COMPLETED`・`FAILED`・`DISABLED`）を MediaFile に紐づけて記録する。`DISABLED` は、OCR設定が無効のため実行していない状態を表す。
6. WHEN 同一の MediaFile に対してスライド抽出ジョブの起動要求が重複して届いたとき、THE App SHALL ジョブを重複して実行しない。
7. IF スライド抽出ジョブが失敗したとき、THEN THE App SHALL 状態を `FAILED` として失敗理由を記録し、文字起こしと校閲の機能に影響を与えない。

### Requirement 2: スライドフレームの抽出
**User Story:** TeamLeader として、1時間程度の会議録画から、画面が変化した時点だけが抽出されてほしい。そうすることで、OCR のコストと処理時間を抑えられる。
#### Acceptance Criteria
1. WHEN スライド抽出ジョブが実行されたとき、THE ScreenTextService SHALL 動画から画面の変化（スライドの切り替わり、スクロール、操作など）を検出し、変化した時点のフレームを SlideFrame として抽出する。
2. WHILE 画面の変化が一定時間検出されない間、THE ScreenTextService SHALL 保険として一定間隔ごとに SlideFrame を1枚抽出する。
3. THE ScreenTextService SHALL 抽出する SlideFrame の最大枚数（既定500枚）を設定し、抽出の候補が最大枚数を超えるとき、抽出を打ち切らずに、動画の全体から間引いて最大枚数以内に収める。
   - 動画を等しい長さの区間に分け、各区間に割り当てる枚数が均等になるようにする。
   - 各区間では、画面の変化量（シーン変化スコア）が大きい候補を優先して残す。
   - 候補がある区間は、間引き後も1枚以上を残す。動画の後半が丸ごと欠けないようにする。
   - 保険抽出のフレームは、間引きの対象から除外する。
4. THE ScreenTextService SHALL 各 SlideFrame に、動画内の時刻（秒）を対応付けて保持する。
5. THE ScreenTextService SHALL SlideFrame を、メディア用とは別の接頭辞を持つ S3 キーに保存する。
6. THE ScreenTextService SHALL シーン変化の検出しきい値、保険抽出の間隔、抽出の最小間隔、最大枚数を、コードに固定せず設定値として変更可能にする。
7. THE ScreenTextService SHALL 1つの MediaFile のフレーム抽出を、最大2GBの動画ファイルに対して完了できる構成で実行する。
8. THE ScreenTextService SHALL 前回の抽出から最小間隔（既定3秒）以内の画面変化では、フレームを抽出しない。
9. THE ScreenTextService SHALL シーン変化の検出しきい値の既定値を、文字中心の画面の切り替わりを検出できる低い値（PoC 実測: 0.004 前後。0.1 では合成スライドの切替の約8割を取りこぼした）に設定する。
10. WHEN 間引きが発生したとき、THE ScreenTextService SHALL 間引き前の候補数と、間引き後の枚数を、スライド抽出ジョブに記録し、CloudWatch のメトリクスまたはログにも出力する。

### Requirement 3: OCR と ScreenLine の保存
**User Story:** Reviewer として、画面に表示された文字が、表示されていた時間とともにテキストで保存されてほしい。そうすることで、校閲中に参照できる。
#### Acceptance Criteria
1. WHEN SlideFrame が抽出されたとき、THE ScreenTextService SHALL Amazon Textract のテキスト検出を `ap-northeast-1` で実行し、日本語を含むテキストを行単位で取得する。
2. THE ScreenTextService SHALL 各行を、空白を除去した正規化テキストで同一性を判定する。
3. WHEN 取得した行の正規化テキストが、同じ MediaFile の既存の ScreenLine と同一であり、かつ直前の観測から一定時間（既定: 保険抽出の間隔の1.5倍）以内であるとき、THE ScreenTextService SHALL 新しい ScreenLine を作らず、既存の ScreenLine の「最後に観測された時刻」を更新する。
4. WHEN 同じテキストの行が、一定時間を超えて途切れたあとに再び観測されたとき、THE ScreenTextService SHALL 別の表示区間として、新しい ScreenLine を作成する。
5. THE ScreenTextService SHALL 次の行を保存対象から除外する。
   - OCR 信頼度が下限（既定80%）未満の行
   - 文字数が下限（既定3文字）未満の行
   - 日付と時刻の形式で構成される、録画サービスが焼き込むタイムスタンプの行
   - 動画全体のほぼすべての時間ウィンドウ（既定: 2分）に出現し続ける行（出現するウィンドウの割合が下限（既定70%）以上のもの）。メニューなどのアプリケーションの UI 部品を除外するためのルールである。フレームのあるウィンドウの数が下限（既定10。20分相当）未満の動画には適用しない。
6. WHEN フレームで保存対象となる行が2行以下であり、かつ、それらの行の外接矩形の面積の合計がフレーム面積の一定割合（既定1.5%）未満であり、かつ、行がフレームの中央付近にあるとき、THE ScreenTextService SHALL そのフレームを参加者名の表示（名前タイル）とみなし、そのフレームのすべての行を保存対象から除外する。
   - 判定には OCR が返す行の座標（バウンディングボックス）を用いる。座標は判定にのみ使用し、保存しない。
7. THE ScreenTextService SHALL 各 ScreenLine を、MediaFile ID、テキスト、表示区間の開始時刻（最初に観測されたフレームの時刻）と終了時刻、OCR 信頼度とともに保存する。
   - 終了時刻は、その行が見えなくなったことを初めて確認したフレームの時刻とする。
   - 動画の終端まで見えていた行の終了時刻は、動画の長さとする。
   - 1つのフレームでしか観測されなかった行の終了時刻は、その次に抽出されたフレームの時刻とする。
8. THE ScreenTextService SHALL 1つの MediaFile あたりの ScreenLine の最大件数を上限として設定し、超える場合は、OCR 信頼度の高い順、同じ場合は表示区間の長い順に、上限まで残して保存する。
9. IF SlideFrame のテキストが検出されなかったとき、THEN THE ScreenTextService SHALL その SlideFrame に対する ScreenLine を作成しない。
10. IF 1つの SlideFrame の OCR が失敗したとき、THEN THE ScreenTextService SHALL 失敗した SlideFrame を記録し、残りの SlideFrame の処理を継続する。
11. WHEN すべての SlideFrame の OCR が完了または失敗として確定したとき、THE ScreenTextService SHALL スライド抽出ジョブの状態を `COMPLETED` に更新する。
12. IF すべての SlideFrame の OCR が失敗したとき、THEN THE ScreenTextService SHALL スライド抽出ジョブの状態を `FAILED` に更新する。

### Requirement 4: SlideFrame の削除
**User Story:** Admin として、スライド画像が長期間残らないようにしたい。そうすることで、保持するデータを最小化できる。
#### Acceptance Criteria
1. WHEN SlideFrame の OCR が完了または失敗として確定したとき、THE ScreenTextService SHALL 当該 SlideFrame を S3 から削除する。
2. IF スライド抽出ジョブが失敗したとき、THEN THE ScreenTextService SHALL ジョブに関連するすべての SlideFrame を S3 から削除する。
3. THE App SHALL SlideFrame の S3 接頭辞に、短期間（1日）で自動削除されるライフサイクルルールを設定する。
4. THE App SHALL SlideFrame の画像を、API のレスポンスおよび校閲画面に表示しない。
5. THE ScreenTextService SHALL SlideFrame の S3 キーを ScreenLine に保存しない。

### Requirement 5: 用語候補の抽出
**User Story:** TeamLeader として、スライドから固有名詞や専門用語が自動で候補として挙がってほしい。そうすることで、用語集への登録の手間が減る。
#### Acceptance Criteria
1. WHEN スライド抽出ジョブの OCR が完了したとき、THE ScreenTextService SHALL 保存された ScreenLine を表示開始時刻の順にまとめて Amazon Bedrock（Claude）に渡し、固有名詞・専門用語・製品名・略語の一覧を抽出する。
2. THE ScreenTextService SHALL Bedrock の呼び出しに、画像ではなく OCR 済みのテキストのみを渡す。
3. THE ScreenTextService SHALL Bedrock の呼び出しを、既存の Bedrock リージョン導出規則（`jp.` または `eu.` のジオ別推論プロファイル）に従って実行する。
4. THE ScreenTextService SHALL 抽出した各用語を、ReviewSession に紐づく ScreenTerm（状態は `CANDIDATE`）として保存する。
5. WHEN 同一の ReviewSession に同じ用語が複数の表示区間から抽出されたとき、THE ScreenTextService SHALL 1つの ScreenTerm にまとめ、出現した表示区間の一覧を保持する。
6. THE ScreenTextService SHALL ScreenTerm に、文字起こし本文での出現の有無と、画面での出現回数（表示区間の数）を、優先度の判定用に保持する。
7. IF Bedrock の呼び出しが失敗したとき、THEN THE ScreenTextService SHALL ScreenLine の保存を維持し、用語候補の抽出のみを失敗として記録する。
8. WHEN ReviewSession が MediaFile に紐づけられる前に ScreenLine が保存されたとき、THE ScreenTextService SHALL 紐づけが完了した時点で ScreenTerm を作成する。

### Requirement 6: 修正候補への文脈注入（A）
**User Story:** Reviewer として、AI の修正候補に、スライドの文字と承認済みの用語が反映されてほしい。そうすることで、固有名詞や専門用語の誤変換を正しく直せる。
#### Acceptance Criteria
1. WHEN SuggestionService が修正候補を生成するとき、THE SuggestionService SHALL 表示区間が、対象セグメントの時間範囲と重なる ScreenLine を特定する。
2. THE SuggestionService SHALL ScreenLine の特定に、セグメントの時間範囲の前後に数秒の余裕を持たせる。
3. WHEN 対応する ScreenLine が存在するとき、THE SuggestionService SHALL それらの行を、最初に見えた時刻の順に並べ、既存の前後セグメントの文脈に加えて Bedrock のプロンプトに含める。
4. THE SuggestionService SHALL ScreenLine が多い場合、既存の文脈と合わせた文字数が上限を超えないよう、セグメントの時間範囲に表示区間が近い行を優先して、切り詰める。
5. WHEN EligibleTeams に GlossaryTerm が存在するとき、THE SuggestionService SHALL それらの GlossaryTerm を、優先度の高い順に上限件数まで Bedrock のプロンプトに含める。
6. THE SuggestionService SHALL GlossaryTerm の取得を、EligibleTeams に属するものに限定する。
7. IF EligibleTeams が空であるとき、THEN THE SuggestionService SHALL GlossaryTerm をプロンプトに含めない。
8. THE SuggestionService SHALL GlossaryTerm を Amazon Transcribe の文字起こしジョブに渡さない。
9. IF ScreenLine または GlossaryTerm の取得に失敗したとき、THEN THE SuggestionService SHALL それらを除いた状態で修正候補の生成を継続する。
10. WHERE 修正候補が ScreenLine または GlossaryTerm を根拠に含むプロンプトから生成された場合、THE App SHALL 修正候補の根拠として、参照した画面内テキストまたは用語集の存在を示す情報をレスポンスに含める。

### Requirement 7: 画面内テキストの表示（B）
**User Story:** Reviewer として、再生中のスライドに書かれた文字を校閲画面で確認したい。そうすることで、正しい表記を見ながら修正できる。
#### Acceptance Criteria
1. WHILE 動画の MediaFile を再生中の間、THE ScreenTextPanel SHALL 現在の再生位置が表示区間に含まれる ScreenLine を、最初に見えた時刻の順に表示する。
2. WHEN 再生位置の移動により、表示区間に含まれる ScreenLine の集合が変わったとき、THE ScreenTextPanel SHALL 表示内容を更新する。
3. WHEN ユーザーが ScreenTextPanel の各行のコピー操作を行ったとき、THE ScreenTextPanel SHALL その行のテキストをクリップボードにコピーする。
4. IF 現在の再生位置に対応する ScreenLine が存在しないとき、THEN THE ScreenTextPanel SHALL 該当なしを示すメッセージを表示する。
5. IF MediaFile が音声ファイルであるとき、またはスライド抽出ジョブが完了していないとき、THEN THE App SHALL ScreenTextPanel を表示しないか、処理状況を示す表示にする。
6. THE ScreenTextPanel SHALL ScreenLine の取得を、ReviewSession へのアクセス権（`checkSessionAccess`）を持つ User にのみ許可する。
7. THE ScreenTextPanel SHALL キーボード操作とスクリーンリーダーで利用できるアクセシビリティを備える。
8. THE ScreenTextPanel SHALL すべての表示テキストと aria-label を翻訳キー化し、日本語・英語の両方を提供する。

### Requirement 8: 用語候補の承認と却下（C）
**User Story:** TeamLeader として、スライド由来の用語候補を確認し、用語集に登録するか却下するかを決めたい。そうすることで、OCR の誤りや一般語が用語集に混ざることを防げる。
#### Acceptance Criteria
1. THE GlossaryService SHALL ScreenTerm の一覧取得、承認、却下、編集の操作を、TeamLeader 以上のロールにのみ許可する。
2. IF 操作を要求した User のロールが Reviewer であるとき、THEN THE GlossaryService SHALL HTTPステータス403 の `FORBIDDEN` を返す。
3. WHEN ScreenTerm の一覧を取得するとき、THE GlossaryService SHALL ReviewSession へのアクセス権（`checkSessionAccess`）を検証する。
4. WHEN TeamLeader が ScreenTerm を承認するとき、THE GlossaryService SHALL 承認先の Team を指定させ、その Team が EligibleTeams に含まれることを検証する。
5. IF 指定された承認先の Team が EligibleTeams に含まれないとき、THEN THE GlossaryService SHALL HTTPステータス403 の `FORBIDDEN` を返し、承認を行わない。
6. WHEN ScreenTerm の承認が成功したとき、THE GlossaryService SHALL 指定された Team の GlossaryTerm を作成し、ScreenTerm の状態を承認済みに更新する。
7. WHEN 承認時に同じ Team に同一の用語がすでに存在するとき、THE GlossaryService SHALL 重複した GlossaryTerm を作成せず、既存の用語を維持する。
8. WHEN TeamLeader が ScreenTerm を却下したとき、THE GlossaryService SHALL ScreenTerm の状態を却下に更新する。
9. WHEN TeamLeader が承認前に用語の表記、読み、カテゴリを編集したとき、THE GlossaryService SHALL 編集後の値で GlossaryTerm を作成する。
10. WHERE 複数の Team が同じ ReviewSession に割り当てられている場合、THE GlossaryService SHALL 各 Team が個別に同じ ScreenTerm を承認できるようにする。
11. THE GlossaryService SHALL 承認、却下、編集のすべてを監査ログ（AuditLog）に記録する。
12. THE App SHALL 用語候補を、文字起こし本文に現れない語を低い優先度、文字起こしで表記ゆれが出ている語と複数のスライドに出る語を高い優先度として並べて表示する。
13. WHEN 用語候補を抽出するとき、THE ScreenTextService SHALL モデル（Bedrock）に、各用語を「この画面の文脈での意味で、どのくらい知っているか」を、段階ごとの意味を定めた基準で1〜5の整数（既知度）として答えさせ、理由を一言添えて用語ごとに保存する。
14. THE App SHALL 既知度が基準以上の未処理の用語候補を「一般的な用語」として、確認が必要な候補とは別に、既定で折りたたんで表示する。折りたたんだ用語も、承認、却下、編集ができる。
15. THE App SHALL 「一般的な用語」の基準を、6文字以上の用語は既知度3以上、5文字以下の用語は既知度4以上（既定）とし、文字数の境界と各しきい値を、コードに固定せず設定値として変更可能にする。判定は一覧の取得時に行い、設定を変えても再抽出を要しない。
16. THE App SHALL 次の用語候補を、既知度にかかわらず「一般的な用語」としない: 文字起こしに似た別表記があり、誤認識の疑いがある候補（複数のスライドに出ることだけで優先度が高い候補は対象外とし、既知度で判定する）、承認済みまたは却下済みの候補、表記を編集した候補、既知度の評価がない候補。

### Requirement 9: 用語集のチーム分離
**User Story:** Admin として、他チームの用語が閲覧者に見えないようにしたい。そうすることで、チーム間の情報分離を保てる。
#### Acceptance Criteria
1. THE GlossaryService SHALL GlossaryTerm を、必ず1つの Team に紐づけて保存する。
2. WHEN User が用語集の一覧を取得するとき、THE GlossaryService SHALL 所属する Team の GlossaryTerm のみを返す。
3. WHEN Admin が用語集の一覧を取得するとき、THE GlossaryService SHALL 取得対象の Team を指定させ、指定された Team の GlossaryTerm を返す。
4. IF User が所属していない Team の GlossaryTerm を取得、編集、削除しようとしたとき、THEN THE GlossaryService SHALL HTTPステータス404 の `NOT_FOUND` を返し、存在を隠蔽する。ただし Admin は除く。
5. THE SuggestionService SHALL 修正候補の生成に使用する GlossaryTerm を、EligibleTeams（対象 ReviewSession に割り当てられた Team と User の所属 Team の積集合）の GlossaryTerm に限定する。
6. WHEN 呼び出し元が Admin であるとき、THE SuggestionService SHALL 対象 ReviewSession に割り当てられた Team の GlossaryTerm を使用する。
7. THE App SHALL 他チームの GlossaryTerm の内容を、用語集の一覧 API・ScreenTerm の一覧 API・エラーメッセージのいずれにも含めない。

### Requirement 10: 用語集の CSV 一括登録とエクスポート（C）
**User Story:** TeamLeader として、用語を CSV でまとめて登録・書き出したい。そうすることで、既存の用語リストを手作業なしで取り込める。
#### Acceptance Criteria
1. THE GlossaryService SHALL CSV による一括登録を、TeamLeader 以上のロールにのみ許可し、登録先の Team を指定させる。
2. IF 指定された Team に User が所属していないとき（Admin を除く）、THEN THE GlossaryService SHALL HTTPステータス403 の `FORBIDDEN` を返す。
3. THE GlossaryService SHALL CSV の列として `term`（必須）、`reading`、`category`、`note` を受け付ける。
4. THE GlossaryService SHALL CSV を UTF-8 として解釈し、BOM の有無のどちらも受け付ける。
5. THE GlossaryService SHALL CSV のファイルサイズと行数に上限を設け、超過した場合は HTTPステータス400 の `VALIDATION_ERROR` を返す。
6. WHEN CSV を取り込むとき、THE GlossaryService SHALL 行ごとに検証し、成功した行を登録して、失敗した行を行番号と理由とともに結果として返す。
7. IF CSV の行の `term` が空であるとき、THEN THE GlossaryService SHALL その行を失敗として報告する。
8. WHEN CSV の行の用語が、同じ Team にすでに存在するとき、THE GlossaryService SHALL その用語の読み・カテゴリ・メモを CSV の値で置き換え（セルが空の項目は消し、CSV にない列は変えない）、行の結果を「更新」として報告する。用語の表記、出典、承認者は変えない。値が変わらない行は「変更なし」として報告し、書き込まない。
9. WHEN CSV の同一ファイル内に同じ用語の行が複数あるとき、THE GlossaryService SHALL 最初の行のみを登録し、残りを重複として報告する。
10. THE GlossaryService SHALL CSV のセルが `=`、`+`、`-`、`@` で始まるとき、取り込み時にそのまま保存し、エクスポート時に先頭へ `'` を付加して数式として解釈されないようにする。
11. THE GlossaryService SHALL 指定された Team の GlossaryTerm を、同じ列構成の CSV としてエクスポートできるようにする。
12. THE GlossaryService SHALL CSV の一括登録とエクスポートを、監査ログ（AuditLog）に記録する。

### Requirement 11: 用語集の手動管理
**User Story:** TeamLeader として、用語集の用語を手動で追加、編集、削除したい。そうすることで、スライド由来以外の用語も管理できる。
#### Acceptance Criteria
1. THE GlossaryService SHALL GlossaryTerm の手動追加、編集、削除を、TeamLeader 以上のロールにのみ許可する。
2. THE GlossaryService SHALL GlossaryTerm に、用語、読み、カテゴリ、メモ、出典（スライド・CSV・手動）、承認者、作成日時を保持する。
3. THE GlossaryService SHALL 用語の長さ、読みの長さ、メモの長さに上限を設け、超過した場合は HTTPステータス400 の `VALIDATION_ERROR` を返す。
4. THE GlossaryService SHALL 追加、編集、削除のすべてを監査ログ（AuditLog）に記録する。
5. THE GlossaryService SHALL 1つの Team が保持できる GlossaryTerm の件数に上限を設ける。

### Requirement 12: CLM学習データへの画面内テキストの追加（D）
**User Story:** TeamLeader として、CLM を作成するとき、画面内テキストも学習データに含めたい。そうすることで、次回以降の文字起こしで専門用語の文脈を認識できる。
#### Acceptance Criteria
1. WHEN LanguageModelService が CLM の学習データを生成するとき、THE LanguageModelService SHALL 既存の確定済みセグメントのテキストに加えて、対象 Team に割り当てられたソース ReviewSession の ScreenLine のテキストを、同一のテキストは1回のみ含める。
2. THE LanguageModelService SHALL 学習データに加える ScreenLine を、ソース ReviewSession の MediaFile に紐づくものに限定する。
3. THE LanguageModelService SHALL GlossaryTerm の用語単体の行を、学習データに含めない。
4. WHERE ScreenLine が存在しない場合、THE LanguageModelService SHALL 従来どおり確定済みセグメントのみで学習データを生成する。
5. WHEN CLM の作成フォームで、学習データへの画面内テキストの追加を選択できるとき、THE App SHALL 既定値を追加する側に設定し、ユーザーが除外することもできるようにする。
6. THE LanguageModelService SHALL 学習データの生成を、既存のチーム分離ルール（ソース ReviewSession が対象 Team に割り当てられていること）の下で実行する。
7. THE LanguageModelService SHALL 学習データに加えたScreenLine の件数を、監査ログ（AuditLog）のメタデータに記録する。
8. IF ScreenLine の追加により学習データが Amazon Transcribe の入力要件を満たさなくなるとき、THEN THE LanguageModelService SHALL HTTPステータス400 の `VALIDATION_ERROR` を返し、要件を満たさない理由を詳細コードで示す。

### Requirement 13: メディア削除時のクリーンアップ
**User Story:** Admin として、メディアを削除したとき、スライド由来のデータも一緒に削除されてほしい。そうすることで、削除したメディアの情報が残らない。
#### Acceptance Criteria
1. WHEN MediaFile が削除されたとき、THE App SHALL その MediaFile に紐づく ScreenLine をすべて削除する。
2. WHEN MediaFile が削除されたとき、THE App SHALL その MediaFile に紐づくスライド抽出ジョブの記録と、残っている SlideFrame を削除する。
3. WHEN ReviewSession が削除されたとき、THE App SHALL その ReviewSession に紐づく、未承認（`CANDIDATE`）または却下の ScreenTerm を削除する。
4. THE App SHALL 承認済みの GlossaryTerm を、MediaFile や ReviewSession の削除では削除しない。
5. IF クリーンアップの一部が失敗したとき、THEN THE App SHALL 既存の `PARTIAL_DELETION_FAILURE` の監査ログに失敗内容を記録し、再実行で完了できるようにする。
6. WHILE スライド抽出ジョブが `IN_PROGRESS` の間に MediaFile が削除された場合、THE App SHALL 実行中のジョブの結果を保存せずに破棄する。

### Requirement 14: エラーの扱いと多言語対応
**User Story:** Reviewer・TeamLeader・Admin として、エラーを自分の言語で理解したい。そうすることで、原因を即座に把握できる。
#### Acceptance Criteria
1. THE App SHALL バックエンドの新規エラーを、英語のメッセージと、`ERROR_CODES` に追加した詳細エラーコードとともに返す。
2. THE App SHALL フロントエンドのエラー表示を、`errorCode` を翻訳キーとして `errors` namespace で翻訳し、未知のコードには返却された `message` を表示する。
3. THE App SHALL 新規 UI のすべてのテキスト、`aria-label`、`placeholder`、`title` を翻訳キー化し、日本語と英語の両方に同じキー集合を追加する。
4. THE App SHALL 新規の namespace（例: `glossary`、`screenText`）の追加を許容する。
5. THE App SHALL 新規の書き込み操作（POST・PUT・DELETE）を、既存の規約どおり監査ログに記録する。

### Requirement 15: 運用とコスト
**User Story:** Admin として、スライド抽出の処理量とコストを把握し、制御したい。そうすることで、想定外のコスト増を防げる。
#### Acceptance Criteria
1. THE App SHALL 1つの MediaFile あたりの Textract 呼び出し回数の上限を、最大 SlideFrame 枚数（要件2.3）によって制限する。
2. THE App SHALL スライド抽出ジョブの処理時間、抽出した SlideFrame の枚数、ScreenLine の件数、失敗した枚数を、CloudWatch で確認できるようにログまたはメトリクスとして出力する。
3. IF スライド抽出ジョブが一定時間を超えて完了しないとき、THEN THE App SHALL ジョブを `FAILED` として扱い、再実行できるようにする。
4. WHEN Admin または TeamLeader が、MediaFile のスライド抽出を再実行する操作を行ったとき、THE App SHALL 既存の ScreenLine と、未承認の ScreenTerm を置き換えて再抽出する。
5. THE App SHALL 再実行を、MediaFile へのアクセス権（要件16.4と同じ規則）を持つ User にのみ許可する。
6. THE App SHALL OCR を、フレーム抽出とは独立した処理としてフレームごとに並列に実行し、Textract の呼び出しの並列度を設定値で制限する。
7. THE App SHALL OCR 全体の所要時間が1回の Lambda 実行時間の上限を超える場合でも、スライド抽出ジョブが完了できる構成にする。

### Requirement 16: OCR の有効・無効と後からの実行
**User Story:** 動画をアップロードした User（Reviewer を含む）や TeamLeader として、アップロード時に OCR を無効にしたメディアでも、動画が残っていれば後から画面内テキストを抽出したい。そうすることで、コストを抑えつつ、必要になったときに修正候補の精度を高められる。
#### Acceptance Criteria
1. WHEN 動画ファイルをアップロードするとき、THE App SHALL OCR設定（有効・無効）を選択できるようにし、既定値を有効にする。
2. IF 音声ファイルをアップロードするとき、THEN THE App SHALL OCR設定の選択肢を表示せず、スライド抽出ジョブを起動しない。
3. WHEN OCR設定が無効の MediaFile のマルウェアスキャン結果が `CLEAN` になったとき、THE App SHALL スライド抽出ジョブを起動せず、状態を `DISABLED` として記録する。
4. WHERE 状態が `DISABLED` の MediaFile のメディア実体が S3 に存在する場合、THE App SHALL MediaFile へのアクセス権を持つ User が、後からスライド抽出を実行できるようにする。
   - MediaFile へのアクセス権は、既存の規則（`canAccessMediaFile`）に従う。すなわち、Admin、アップロード者が所属するチームの TeamLeader、およびアップロードした本人（Reviewer を含む）である。
   - MediaFile へのアクセス権を持たない User には、MediaFile の存在を隠蔽するため、HTTPステータス404 の `NOT_FOUND` を返す。
5. WHEN User が `DISABLED` の MediaFile のスライド抽出を実行したとき、THE App SHALL OCR設定を有効に更新し、スライド抽出ジョブを起動する。
6. IF MediaFile が削除済みである、またはメディア実体が S3 に存在しないとき、THEN THE App SHALL 後からの実行を拒否し、詳細エラーコードを返す。
7. IF MediaFile のマルウェアスキャン結果が `CLEAN` でないとき、THEN THE App SHALL 後からの実行を拒否し、詳細エラーコードを返す。
8. WHILE スライド抽出ジョブが `PENDING` または `IN_PROGRESS` の間、THE App SHALL 同一の MediaFile に対する実行の要求を、重複して受け付けない。
9. WHEN 後からの実行でスライド抽出ジョブが完了したとき、THE ScreenTextService SHALL MediaFile に紐づく ReviewSession がすでに存在すれば、ScreenTerm を作成して、校閲中のセッションで画面内テキストと用語候補を利用できるようにする。
10. WHEN 後からの実行を行うとき、THE App SHALL 文字起こしの結果、セグメント、既存の修正、承認済みの GlossaryTerm を変更しない。
11. THE App SHALL MediaFile の一覧と校閲画面に、スライド抽出の状態（`DISABLED`・`PENDING`・`IN_PROGRESS`・`COMPLETED`・`FAILED`）を表示し、実行できる状態では「画面内テキストを抽出する」操作を提供する。
12. THE App SHALL 後からの実行を、監査ログ（AuditLog）に記録する。
13. THE App SHALL OCR設定を有効から無効に戻す操作を提供しない。
14. THE App SHALL 新規 UI のすべてのテキストと `aria-label` を翻訳キー化し、日本語と英語の両方を提供する。

---
## 補足（PoC の結果と未確定事項）
### PoC で確定した事項（`.kiro/specs/slide-ocr-glossary/poc/` のスクリプトで再現可能）
- Textract は、`ap-northeast-1` で日本語のスライドを高精度に読み取れる（合成スライド94フレームで、行単位の再現率100%）。
- シーン変化のしきい値は、0.1 では文字中心のスライドの切替の約8割を取りこぼす。0.005 前後で再現率98%、誤検出なし（合成スライド、1時間）。
- 実際の Zoom 録画（Excel の画面共有、22分）では、1枚あたりの文字量が多く（中央値約1,200文字）、画面全文の類似度による統合ではスクロール操作を吸収できなかった。行単位の集約では、18,826行が1,377件の ScreenLine（ユニークなテキスト1,110個）に集約された（7%）。
- 実際の Zoom 録画（PowerPoint の編集画面の共有、45分）では、4,616行が830件の ScreenLine（ユニークなテキスト401個）に集約された（18%）。
- Zoom の録画には、タイムスタンプが焼き込まれる。共有開始前と終了後には、参加者名のみが映る画面（名前タイル）がある。名前タイルは、文字が1〜2行、面積比で約1%未満、フレーム中央という共通の特徴を持つ（2本の録画で、条件に合うフレームがすべて該当）。
- UI 部品の除外について、次のルールを比較した。
  - 「最初と最後の観測の幅が動画の半分以上」「同じ位置・同じテキストが繰り返し出る」「位置ごとの文字の多様性が低い」は、スライドの内容を誤って除外した（除外対象の7〜9割がスライド領域内の行）。同じスライドを長く映す場合や、スライドに戻る場合に、UI 部品と区別できないためである。
  - 「2分のウィンドウのうち70%以上に出現する行を除外」は、録画2でスライド領域内の行の誤除外が0件で、UI 部品の約6割（671件）を除外できた。一方、録画1（Excel）では、出現率50%以上を除外対象にすると出現の41%が該当し、実際の内容（列見出しなど）を巻き込むため、70%以上を既定とした。
- 上記のルールで除外しきれなかった UI 部品の文言（メニュー名など）は、用語抽出と修正候補のプロンプトで、アプリケーションの UI 文言を無視するよう指示して対応する。

### design.md の段階で確定する事項
- 間引き（要件2.3）のため、フレーム抽出を「候補の検出（シーン変化スコアの取得）」と「採用したフレームの切り出し」の2段階にする構成と、その実行時間。
- フレーム抽出の実行基盤（Lambda に ffmpeg を載せる、または ECS Fargate）。ローカルでの処理速度は、約24〜31倍速（1080p）。Lambda 上での実行時間は未検証。
- OCR のステージを分離する構成（SQS、または Step Functions の Map）と、Textract の呼び出しの並列度の上限（レート制限は未確認）。OCR の所要時間は、6並列で、録画1が約400秒（298枚）、録画2が約231秒（158枚）。
- PowerPoint のスライドショー形式の実録画での、しきい値と最小間隔の再確認。
- 抽出の最小間隔（3秒）が、アニメーションの最終状態を取りこぼさないかの確認。
- 信頼度の下限（80%）が、小さい実文字を落としていないかの確認（正解データなし）。
- シーン変化のしきい値、保険抽出の間隔、最大 SlideFrame 枚数、ScreenLine の最大件数、文脈の前後の余裕秒数の最終的な既定値。
- GlossaryTerm の件数上限、CSV のサイズ・行数の上限、修正候補のプロンプトに含める用語の上限件数。
- Transcribe CLM の学習データの最小量などの入力要件（公式ドキュメントで未確認）。行単位のテキストを学習データに加えたときの、文の断片化の影響。
- `malware-scan` が CLEAN 判定後に後続イベントを発行する方式の詳細。
