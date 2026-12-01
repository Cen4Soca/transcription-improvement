"""Infer UI-chrome regions from per-cell text churn (no OCR text printed).

A grid cell is "static UI" when text is observed there in many frames but the set of
distinct texts is small (low diversity). Slide content cells show many distinct texts.
Usage: geo_cells.py <dir> [cols rows min_frames max_diversity]
"""
import json, re, sys
from collections import defaultdict
from pathlib import Path

d = Path(sys.argv[1])
COLS = int(sys.argv[2]) if len(sys.argv) > 2 else 24
ROWS = int(sys.argv[3]) if len(sys.argv) > 3 else 16
MIN_FRAMES = int(sys.argv[4]) if len(sys.argv) > 4 else 10
MAX_DIV = float(sys.argv[5]) if len(sys.argv) > 5 else 0.25
TS = re.compile(r"\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}")
norm = lambda s: re.sub(r"\s", "", s)
res = json.loads((d / "ocr_geo.json").read_text())
PANE = (0.27, 0.81, 0.12, 0.82)  # visually estimated slide pane (recording 2 only)
in_pane = lambda x, y: PANE[0] <= x <= PANE[1] and PANE[2] <= y <= PANE[3]

def cell(ln):
    x = ln["l"] + ln["w"] / 2; y = ln["t"] + ln["h"] / 2
    return min(int(x * COLS), COLS - 1), min(int(y * ROWS), ROWS - 1), x, y

texts = defaultdict(set); frames = defaultdict(set)
for i, r in enumerate(res):
    for ln in r["lines"]:
        if ln["conf"] >= 80 and len(norm(ln["text"])) >= 3 and not TS.search(ln["text"]):
            cx, cy, _, _ = cell(ln)
            texts[(cx, cy)].add(norm(ln["text"])); frames[(cx, cy)].add(i)
static = {c for c in texts if len(frames[c]) >= MIN_FRAMES and len(texts[c]) / len(frames[c]) <= MAX_DIV}

occ = flagged = fl_in = resid = 0
for r in res:
    for ln in r["lines"]:
        if ln["conf"] >= 80 and len(norm(ln["text"])) >= 3 and not TS.search(ln["text"]):
            cx, cy, x, y = cell(ln); occ += 1
            if (cx, cy) in static:
                flagged += 1; fl_in += in_pane(x, y)
            elif not in_pane(x, y):
                resid += 1
print(f"grid={COLS}x{ROWS} min_frames={MIN_FRAMES} max_diversity={MAX_DIV}")
print(f"static cells={len(static)}/{len(texts)} occupied cells")
print(f"occurrences={occ}  flagged={flagged} ({flagged/occ:.0%})  flagged-in-slide-pane={fl_in} ({fl_in/max(flagged,1):.0%})  residual outside-pane unflagged={resid}")
