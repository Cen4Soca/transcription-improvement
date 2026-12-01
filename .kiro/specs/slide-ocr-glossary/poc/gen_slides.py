"""Generate a synthetic 1-hour "PowerPoint screen share" test video.

Outputs (under OUT_DIR):
  slides/s_XXX.png   rendered 1920x1080 slides (animation steps are separate frames)
  segments.txt       ffmpeg concat list (image + duration)
  truth.json         ground truth: start time, text lines per displayed state
"""
import json
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/poc/synth")
TOTAL_SECONDS = 3600
W, H = 1920, 1080
FONT_W3 = "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc"
FONT_W6 = "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc"

random.seed(42)

TITLES = [
    "2027年度 事業計画の概要", "市場動向と競合分析", "Amazon Transcribe 導入効果", "校閲ワークフローの見直し",
    "Consensus 集約ロジック", "KPI とダッシュボード", "セキュリティ対策 (WAF / KMS)", "データレジデンシー方針",
    "コスト試算と削減施策", "リリーススケジュール", "リスクと対応策", "体制と役割分担",
    "顧客事例: 株式会社サンプル商事", "技術ロードマップ", "API 仕様の変更点", "品質評価の指標",
]
BULLET_POOL = [
    "売上目標は前年比 118% の 42億円", "CloudFront 署名付き URL の有効期限は 15 分",
    "WER (単語誤り率) を 12.4% から 8.1% へ改善", "Bedrock Claude Haiku 4.5 による修正候補",
    "ap-northeast-1 リージョンで完結", "監査ログは 90 日間保持", "TeamLeader がメンバーを管理",
    "Reviewer 3 名以上で多数決", "DynamoDB オンデマンド課金", "EventBridge 経由で非同期実行",
    "担当: 山田 太郎 / 鈴木 花子", "第 3 四半期にβ版を公開", "月間アクティブユーザー 2,350 名",
    "株式会社ミライテック と協業", "SLA 99.95% を維持", "コンプライアンス: ISO/IEC 27001",
    "カスタム言語モデル (CLM) の再学習", "NarrowBand と WideBand の使い分け",
    "ご質問は #proj-review まで", "詳細は https://example.com/docs/v2 を参照",
]


def font(path, size):
    return ImageFont.truetype(path, size, index=0)


def render(title, bullets, number, dark, small):
    bg = (24, 28, 38) if dark else (255, 255, 255)
    fg = (240, 240, 240) if dark else (30, 30, 30)
    accent = (80, 160, 255) if dark else (0, 90, 180)
    img = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 14], fill=accent)
    d.text((100, 80), title, font=font(FONT_W6, 72), fill=accent)
    size = 30 if small else 48
    y = 260
    for b in bullets:
        d.text((130, y), "・" + b, font=font(FONT_W3, size), fill=fg)
        y += int(size * 1.9)
    d.text((W - 160, H - 70), str(number), font=font(FONT_W3, 28), fill=(140, 140, 140))
    return img


def main():
    (OUT_DIR / "slides").mkdir(parents=True, exist_ok=True)
    n_slides = 40
    # Random durations summing to TOTAL_SECONDS (30-150s each).
    weights = [random.uniform(0.5, 1.5) for _ in range(n_slides)]
    scale = TOTAL_SECONDS / sum(weights)
    durations = [round(w * scale, 2) for w in weights]
    durations[-1] = round(TOTAL_SECONDS - sum(durations[:-1]), 2)

    states = []  # (title, bullets, dark, small, duration)
    for i in range(n_slides):
        title = f"{i + 1}. {random.choice(TITLES)}"
        bullets = random.sample(BULLET_POOL, random.randint(3, 6))
        dark = i % 7 == 3
        small = i % 5 == 4
        animated = i % 5 == 1  # bullets appear one by one
        if animated:
            # reveal in 3 steps; the first two steps are short (4s each)
            step_counts = [max(1, len(bullets) // 3), max(2, 2 * len(bullets) // 3), len(bullets)]
            for k, cnt in enumerate(step_counts):
                dur = 4.0 if k < 2 else durations[i] - 8.0
                states.append((title, bullets[:cnt], dark, small, dur, i + 1))
        else:
            states.append((title, bullets, dark, small, durations[i], i + 1))

    t = 0.0
    truth = []
    concat = []
    for idx, (title, bullets, dark, small, dur, num) in enumerate(states):
        name = f"s_{idx:03d}.png"
        render(title, bullets, num, dark, small).save(OUT_DIR / "slides" / name)
        truth.append({
            "start": round(t, 2), "end": round(t + dur, 2), "image": name,
            "lines": [title] + ["・" + b for b in bullets], "slide": num,
        })
        concat.append(f"file 'slides/{name}'\nduration {dur}")
        t += dur
    concat.append(f"file 'slides/{states[-1] and f's_{len(states)-1:03d}.png'}'")
    (OUT_DIR / "segments.txt").write_text("\n".join(concat) + "\n", encoding="utf-8")
    (OUT_DIR / "truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"states={len(states)} total={t:.1f}s")


if __name__ == "__main__":
    main()
