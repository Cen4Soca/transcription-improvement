"""Aggregate OCR frames into ScreenLine intervals (Requirement 3) and print stats only.

Usage: lines_agg.py <dir> [gap_seconds]
Reads <dir>/ocr_cache.json produced by ocr_nogt.py. No OCR text is printed.
"""
import json
import re
import sys
from pathlib import Path

d = Path(sys.argv[1])
GAP = float(sys.argv[2]) if len(sys.argv) > 2 else 90.0  # 1.5x the 60s safety interval
MIN_CONF = 80.0
MIN_CHARS = 3
TS = re.compile(r"\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}")

res = json.loads((d / "ocr_cache.json").read_text())


def norm(s: str) -> str:
    return re.sub(r"\s", "", s)


open_lines = {}   # normalized text -> [first_seen, last_seen]
closed = []
frames_few = 0
kept_total = 0
dropped = {"low_conf": 0, "short": 0, "timestamp": 0}
new_per_frame = []

for r in res:
    t = r["t"]
    kept_here = 0
    new_here = 0
    for text, conf in r["lines"]:
        k = norm(text)
        if TS.search(text):
            dropped["timestamp"] += 1
            continue
        if conf < MIN_CONF:
            dropped["low_conf"] += 1
            continue
        if len(k) < MIN_CHARS:
            dropped["short"] += 1
            continue
        kept_here += 1
        kept_total += 1
        cur = open_lines.get(k)
        if cur and t - cur[1] <= GAP:
            cur[1] = t
        else:
            if cur:
                closed.append((k, cur[0], cur[1]))
            open_lines[k] = [t, t]
            new_here += 1
    new_per_frame.append(new_here)
    if kept_here <= 3:
        frames_few += 1

closed += [(k, v[0], v[1]) for k, v in open_lines.items()]
uniq = len({k for k, _, _ in closed})
total_chars = sum(len(k) for k, _, _ in closed)
spans = sorted(b - a for _, a, b in closed)
print(f"frames={len(res)}  duration~{res[-1]['t']/60:.0f}min")
print(f"lines dropped: {dropped}")
print(f"lines kept={kept_total}  -> ScreenLine records={len(closed)} (unique texts={uniq})")
print(f"compression: {len(closed)/max(kept_total,1):.0%} of kept lines; stored chars={total_chars}")
print(f"median interval length={spans[len(spans)//2]:.0f}s  (single-observation intervals={sum(1 for x in spans if x == 0)})")
print(f"frames with <=3 kept lines (name tiles / blank / no share): {frames_few}/{len(res)}")
print(f"frames adding <5 new lines: {sum(1 for x in new_per_frame if x < 5)}/{len(res)}")
