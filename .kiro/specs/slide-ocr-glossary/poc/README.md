# PoC スクリプト（画面内テキストの抽出）

しきい値の決定に使った、使い捨てのスクリプトです。本番のコードではありません。実装の根拠は `../requirements.md`（「PoC で確定した事項」）と `../design.md` にあります。しきい値を実際の録画で再確認するとき（tasks.md の 10.2）に、参考にします。

## 含まれないもの
- 録画ファイル、フレーム画像、OCR の結果（会議の内容を含むため、リポジトリには入れません）。
- 認証情報。AWS の認証は環境変数から読みます（`aws configure export-credentials --profile <プロファイル> --format env`）。`aws login` の認証情報は、古い boto3 では読めないことがあります。

## スクリプト
| ファイル | 内容 |
|---|---|
| `gen_slides.py` | 合成の「PowerPoint の画面共有」動画（1 時間）の元画像と、正解データ（`truth.json`）を作る。例文はすべて架空。macOS のヒラギノを使う |
| `eval_scores.py` | ffmpeg のシーン変化のスコア（`scores.txt`）と正解データを比べ、しきい値ごとの再現率を出す |
| `ocr_eval.py` | 抽出したフレームに Textract を実行し、正解データと比べる |
| `ocr_nogt.py` | 正解データのない実録画のフレームに Textract を実行し、重複の統計だけを出す（OCR の文字は `ocr_cache.json` に保存し、画面には出さない） |
| `ocr_geo.py` | フレームに Textract を実行し、行の位置（バウンディングボックス）つきの結果を `ocr_geo.json` に保存する |
| `lines_agg.py` | OCR の結果を、行ごとの表示区間（ScreenLine）に集約する。統計だけを出す（本番の実装は `backend/src/utils/screen-line-aggregation.ts`） |
| `geo_analyze.py` | UI 部品と参加者の名前タイルの除外ルールを、位置情報で分析する。出力は数値のみ |
| `geo_cells.py` | 画面を格子に分け、文字の入れ替わりが少ないセルを UI 部品とみなすルールを試す（採用しなかった） |
| `geo_windows.py` | 「OCR のあるウィンドウの X% 以上に出る行は UI 部品」というルールを試す（採用したルールの元。分母の考え方は design.md の §6.4） |

## 環境
`brew install ffmpeg`、Python 3 の仮想環境（`boto3`、`Pillow`）。作業用のフォルダ（`/tmp/poc/…` など）は、引数で指定します。
