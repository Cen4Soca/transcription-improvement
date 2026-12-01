"""OCR extracted frames of a real recording (no ground truth) and report dedupe stats.

Usage: ocr_nogt.py <dir>   (expects <dir>/frames/f_*.jpg and <dir>/frame_times.txt)
Credentials come from the environment (aws configure export-credentials).
Only aggregate statistics are printed; OCR text is cached in <dir>/ocr_cache.json.
"""
import difflib
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import boto3
from botocore.config import Config

d = Path(sys.argv[1])
frames = sorted((d / "frames").glob("f_*.jpg"))
times = [float(x) for x in (d / "frame_times.txt").read_text().split()]
assert len(frames) == len(times)
cache = d / "ocr_cache.json"

client = boto3.client(
    "textract", region_name="ap-northeast-1",
    config=Config(retries={"max_attempts": 8, "mode": "adaptive"}, max_pool_connections=16),
)


def ocr(item):
    f, t = item
    t0 = time.time()
    r = client.detect_document_text(Document={"Bytes": f.read_bytes()})
    lines = [(b["Text"], b["Confidence"]) for b in r["Blocks"] if b["BlockType"] == "LINE"]
    return {"frame": f.name, "t": t, "lines": lines, "latency": time.time() - t0}


if cache.exists():
    results = json.loads(cache.read_text())
else:
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=6) as ex:
        results = list(ex.map(ocr, zip(frames, times)))
    print(f"OCR wall time with 6 workers: {time.time() - t0:.1f}s")
    cache.write_text(json.dumps(results, ensure_ascii=False), encoding="utf-8")


def norm(lines):
    return re.sub(r"\s", "", "".join(t for t, _ in lines))


keys = [norm(r["lines"]) for r in results]
empty = sum(1 for k in keys if not k)
print(f"frames={len(results)} empty_ocr={empty} avg_latency={sum(r['latency'] for r in results)/len(results):.2f}s")
chars = [len(k) for k in keys]
print(f"chars/frame: median={sorted(chars)[len(chars)//2]} max={max(chars)}")
confs = [c for r in results for _, c in r["lines"]]
if confs:
    low = sum(1 for c in confs if c < 80)
    print(f"lines={len(confs)} low_conf(<80)={low} ({low/len(confs):.0%})")

for th in (0.99, 0.97, 0.9, 0.8, 0.7):
    merged = []
    for k, r in zip(keys, results):
        if not k:
            continue
        if merged and difflib.SequenceMatcher(None, merged[-1], k).ratio() >= th:
            continue
        merged.append(k)
    print(f"dedupe sim>={th}: ScreenText entries (consecutive) = {len(merged)}")
