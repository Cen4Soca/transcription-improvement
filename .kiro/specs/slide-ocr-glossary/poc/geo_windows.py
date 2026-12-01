"""Window-coverage rule: a text is UI chrome when it appears in >= X% of the time windows
that contain any OCR frame. Prints numbers only.
Usage: geo_windows.py <dir> [window_seconds]
"""
import json, re, sys
from collections import defaultdict
from pathlib import Path

d = Path(sys.argv[1]); W = float(sys.argv[2]) if len(sys.argv) > 2 else 120
TS = re.compile(r"\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}")
norm = lambda s: re.sub(r"\s", "", s)
res = json.loads((d / "ocr_geo.json").read_text())
PANE = (0.27, 0.81, 0.12, 0.82)
in_pane = lambda x, y: PANE[0] <= x <= PANE[1] and PANE[2] <= y <= PANE[3]
wins_all = {int(r["t"] // W) for r in res}
wins = defaultdict(set); occ = defaultdict(list)
for r in res:
    w = int(r["t"] // W)
    for ln in r["lines"]:
        if ln["conf"] >= 80 and len(norm(ln["text"])) >= 3 and not TS.search(ln["text"]):
            k = norm(ln["text"]); wins[k].add(w)
            occ[k].append((ln["l"] + ln["w"] / 2, ln["t"] + ln["h"] / 2))
total = sum(len(v) for v in occ.values())
print(f"window={W:.0f}s windows_with_frames={len(wins_all)} unique texts={len(occ)} occurrences={total}")
for th in (0.9, 0.7, 0.5, 0.3):
    fl = [k for k, v in wins.items() if len(v) / len(wins_all) >= th]
    fo = sum(len(occ[k]) for k in fl)
    fin = sum(1 for k in fl for (x, y) in occ[k] if in_pane(x, y))
    fl_set = set(fl)
    resid = sum(1 for k, v in occ.items() if k not in fl_set for (x, y) in v if not in_pane(x, y))
    print(f"coverage>={th:.0%}: flagged texts={len(fl)} occurrences={fo} ({fo/total:.0%}) "
          f"in-slide-pane={fin} ({fin/max(fo,1):.0%}) residual outside-pane unflagged={resid}")
