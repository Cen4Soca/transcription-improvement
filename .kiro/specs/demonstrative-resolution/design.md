# 設計書: 指示語（こそあど言葉）の画面テキストによる補完

要件は `requirements.md`（R1〜R6）を正とする。

## 1. 概要

```mermaid
flowchart LR
  A[セグメント] --> B{指示語を含む?<br/>ルール事前判定}
  B -- いいえ --> X[候補なし]
  B -- はい --> C[前後セグメント + 時刻付近のScreenLine]
  C --> D[Bedrock: JSONで返す<br/>surface / term / confidence]
  D --> E{検証: surfaceが原文にある<br/>termが画面/用語集に実在<br/>確信度 >= 閾値}
  E -- いいえ --> X
  E -- はい --> F[コードが「これ（用語）」を組み立てる]
  F --> G[候補 source=screen-reference<br/>+ annotation]
  G --> H[Reviewer採用 → TEXT Correction]
  H --> I[確定 → ダウンロード/議事録]
  H --> J[CLM作成時に括弧を除去]
```

## 2. 設計方針

1. **LLM には構造化データだけを返させる。** `{surface, term, confidence}` の配列を JSON で返す。採用する文字列は `applyAnnotation` が決まった形式で作る。
2. **グラウンディング検証。** `term` は、プロンプトに渡した画面テキストの行または用語集の語に含まれていなければ捨てる（NFKC・空白除去で比較）。
3. **事前のルール判定。** 指示語がなければ Bedrock を呼ばない（コストと誤補完の抑制）。最終判断は LLM。
4. **既存の候補と独立。** 補完の失敗は、ログのみで、既存の候補に影響させない。
5. **層構造は変えない。** 新しいハンドラー・テーブル・IAM は追加しない。既存の `get-suggestions` に統合する。Bedrock のモデルとリージョンは、既存の `BEDROCK_MODEL_ID` と `bedrock-region.ts` の導出をそのまま使う。

## 3. 構成要素

### 3.1 バックエンド

| ファイル | 内容 |
|---|---|
| `utils/demonstrative-detection.ts` | `findDemonstratives(text)`、除外リスト、CLM 除去と共有するパターン定義（純粋関数） |
| `utils/reference-resolution.ts` | `buildReferencePrompt`、`parseReferenceResponse`、`validateResolutions`、`applyAnnotation`（純粋関数） |
| `utils/training-text.ts` | `stripReferenceAnnotations(text)` を追加 |
| `utils/screen-text-config.ts` | `referenceMinConfidence`（`SUGGESTION_REFERENCE_MIN_CONFIDENCE`、既定 0.7）を追加 |
| `services/suggestion-service.ts` | `ReferenceResolutionProvider`、`source = 'screen-reference'`、`annotation`、`generateSuggestions` への統合、`mergeSuggestions` の `annotation` 保持 |
| `services/language-model-service.ts` | `generateTrainingData` で `stripReferenceAnnotations` を適用 |

### 3.2 フロントエンド

| ファイル | 内容 |
|---|---|
| `services/suggestion-api.ts`、`hooks/useSuggestionPopup.ts` | 型に `'screen-reference'` と `annotation` を追加 |
| `components/SuggestionPopup.tsx` | 補完候補に「画面上の語」を表示 |
| `utils/demonstrative-detection.ts` | バックエンドと同じ定義の複製（共有パッケージは作らない） |
| `components/DemonstrativeBadge.tsx` | 指示語を含むセグメントのバッジ |
| `i18n/locales/{ja,en}/review.json` | UI 文字列 |

## 4. 指示語の事前判定（R3）

- 単独の語: これ、それ、あれ、ここ、そこ、あそこ、こちら、そちら、あちら。
- 連体詞＋名詞: この/その/あの＋漢字・かな・カタカナ 1〜6 文字（例: この資料、その件）。
- 除外: これから、これまで、これら、それぞれ、それでは、それで、それから、それなり、それほど、あれこれ、そこで、ここまで、など。語の途中（例: 「それぞれ」の「それ」）は、前後の文字で判定して除外する。
- 事前判定は広めでよい。最終的な「名詞的な使い方か」は LLM が判断し、確信度が閾値未満なら捨てる。

## 5. 補完の検証と組み立て（R2）

- プロンプトは、対象セグメント、前後の文脈、画面テキスト、用語集、検出済みの指示語（出現位置つき）を渡し、JSON 配列のみで返させる。画面テキストと用語集に載っている語以外を `term` にしないよう指示する。
- プロンプトでは、検出済みの指示語に 1 から番号（`id`）を付けて渡す（最大 5 件）。応答は `[{ "id": 1, "term": "売上予測モデル", "confidence": 0.9 }]`。指示語の位置は、モデルに答えさせず、`id` からコードが引く（位置の取り違えを防ぐ）。
- 検証（`validateResolutions`）:
  1. `id` が、渡した指示語を指していて、同じ `id` が 1 回だけである。
  2. `term` が、渡した画面テキストの行または用語集の語に、NFKC・空白除去後の部分文字列として含まれる。
  3. `confidence` が閾値以上（`SUGGESTION_REFERENCE_MIN_CONFIDENCE`、既定 0.7）。
  4. `term` の長さが 2〜60 文字で、括弧・改行を含まず、指示語そのものではない。
- 組み立て（`applyAnnotations`）: 対象の指示語の直後に「（term）」を挿入する。複数の補完があるときは、後ろの位置から順に挿入して位置がずれないようにする。位置に指示語がない、または直後がすでに括弧のときは、何もしない。
- 候補は 1 セグメントにつき 1 件。検証を通ったすべての補完を 1 つの文字列にまとめ、`annotations`（`[{surface, term}]`）に内訳を持たせる。

## 6. 修正候補への統合

- `getSuggestionContext` は、既存の戻り値（`context`、`evidence`）に加えて、プロンプトに入れた画面テキストと用語集の語を `referenceMaterial` として返す。検証は、この材料に対して行う。
- `generateSuggestions` は、指示語があり、かつ `evidence.screenText` が真のときだけ `ReferenceResolutionProvider` を呼ぶ。
- 補完候補は、`mergeSuggestions` で、履歴の次、Bedrock の前に並べる。上限 5 件で押し出されない。
- 補完の失敗は `console.error` のみ。`hasExternalApiError` は変えない。
- 上限 5 件では、補完候補を先に確保し、残りの枠で他の候補を切る。補完候補は履歴の次に並ぶ。
- `get-suggestions` の Lambda タイムアウトは 60 秒のまま。補完は既存の Bedrock 呼び出しと並列に走り、IAM の追加も不要（同じモデルとリージョン）。

## 7. CLM への影響と Consensus（R5）

- CLM: 学習テキストは CONFIRMED セグメントの `consensusText || originalText`。`generateTrainingData` で `stripReferenceAnnotations` を適用する。パターンは、指示語（§4 と共通）の直後にある全角括弧のみ。
- Consensus: `afterText` の完全一致で多数決する。補完の文字列を、コードが決定的に作ることで、同じ補完なら同一の文字列になる。
- ダウンロード: `consensusText` をそのまま出力するため、変更しない。

## 8. テスト方針

- property test（fast-check、`numRuns: 100`）:
  - `findDemonstratives`: surface は原文の部分文字列、index は昇順で重複しない。
  - `validateResolutions`: 実在しない term は結果に出ない。
  - `applyAnnotation`: 冪等。`stripReferenceAnnotations(applyAnnotation(text, ...)) = text`。
  - `parseReferenceResponse`: 任意の文字列で例外を投げない。
  - `mergeSuggestions`: 重複なし、上限。
- フロント: `vitest-axe` の違反ゼロ。バックエンドとフロントの検出関数を、同じサンプルで検証する。

## 9. 実装で確定した点

- 候補の注釈は、`annotation`（単数）ではなく `annotations`（配列）にした。1 セグメントに複数の指示語があるとき、1 つの候補にまとめるため。
- 事前判定は、除外した語の残りを拾わないよう、除外語の終わりまで読み進める（`あれこれ` の `これ` を拾わない）。すでに括弧が続く指示語は、補完済みとして検出しない。このため、採用後はバッジも出ない。
- フロントのバッジは、画面テキストの抽出が `COMPLETED`、修正候補が有効、セグメントが未修正で未確定のときだけ出す。
- 実データでの閾値（0.7）と除外リストの調整は、dev 環境での確認後に行う（§10）。

## 10. dev 環境での確認手順（未実施）

1. 画面テキストの抽出が完了している動画のセッションを開き、指示語を含むセグメントにバッジが出ることを確認する。
2. バッジまたは修正候補ボタンで候補を開き、「画面上の語: ○○」つきの候補が出ること、画面にない語が出ないことを確認する。
3. 採用して確定し、ダウンロードの文字起こしに「これ（○○）」が含まれることを確認する。
4. そのセッションを使って CLM を作り、`training-data/{modelName}/training.txt` に括弧がないことを確認する。
5. 誤補完や取りこぼしが多い場合は、`SUGGESTION_REFERENCE_MIN_CONFIDENCE`、除外リスト、プロンプトを調整する。

## 11. リスク・未解決事項

| 項目 | 内容 | 対応 |
|---|---|---|
| 誤補完 | LLM が画面にある別の語を選ぶ | グラウンディング検証、確信度閾値、Reviewer の採用必須 |
| CLM の除去漏れ | Reviewer が手で別形式の括弧を書く | 除去対象は指示語直後の括弧のみ。他の括弧は学習に残る（影響は小さい） |
| 検出定義の重複 | フロントとバックエンドで定義が二重になる | 同じサンプルでテストして、ずれを検出する |
| 閾値・除外リスト | 実データでの調整が必要 | dev 環境での目視確認後に、本書へ反映する（タスク 8） |
