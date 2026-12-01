"""OCR frames WITH geometry (Textract line bounding boxes) and cache the result.

Usage: ocr_geo.py <dir> [all|few]
  all  -> every frame in <dir>/frames
  few  -> only frames whose cached OCR (ocr_cache.json) has <=3 kept lines
          (kept = conf>=80, >=3 chars, no timestamp)
Output: <dir>/ocr_geo.json  (list of {frame, t, lines:[{text, conf, l, t, w, h}]})
Credentials come from the environment (aws configure export-credentials).
"""
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import boto3
from botocore.config import Config

d = Path(sys.argv[1])
mode = sys.argv[2] if len(sys.argv) > 2 else "all"
frames = sorted((d / "frames").glob("f_*.jpg"))
times = [float(x) for x in (d / "frame_times.txt").read_text().split()]
TS = re.compile(r"\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}")


def kept_count(lines):
    return sum(
        1 for text, conf in lines
        if conf >= 80 and len(re.sub(r"\s", "", text)) >= 3 and not TS.search(text)
    )


targets = list(zip(frames, times))
if mode == "few":
    base = json.loads((d / "ocr_cache.json").read_text())
    targets = [(f, t) for (f, t), r in zip(targets, base) if kept_count(r["lines"]) <= 3]

client = boto3.client(
    "textract", region_name="ap-northeast-1",
    config=Config(retries={"max_attempts": 8, "mode": "adaptive"}, max_pool_connections=16),
)


def run(item):
    f, t = item
    r = client.detect_document_text(Document={"Bytes": f.read_bytes()})
    lines = []
    for b in r["Blocks"]:
        if b["BlockType"] != "LINE":
            continue
        bb = b["Geometry"]["BoundingBox"]
        lines.append({"text": b["Text"], "conf": b["Confidence"],
                      "l": bb["Left"], "t": bb["Top"], "w": bb["Width"], "h": bb["Height"]})
    return {"frame": f.name, "t": t, "lines": lines}


with ThreadPoolExecutor(max_workers=6) as ex:
    out = list(ex.map(run, targets))
(d / ("ocr_geo.json" if mode == "all" else "ocr_geo_few.json")).write_text(
    json.dumps(out, ensure_ascii=False), encoding="utf-8")
print(f"{mode}: OCR'd {len(out)} frames")
