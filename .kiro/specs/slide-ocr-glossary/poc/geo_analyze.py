"""Analyze UI-chrome / participant-name-tile exclusion rules using OCR geometry.

Prints numbers only (no OCR text).
Usage: geo_analyze.py <zoom2_dir> <zoom_dir>
"""
import json
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path

TS = re.compile(r"\d{4}[-/]\d{2}[-/]\d{2}\s*\d{2}:\d{2}:\d{2}")


def norm(s):
    return re.sub(r"\s", "", s)


def kept(line):
    return line["conf"] >= 80 and len(norm(line["text"])) >= 3 and not TS.search(line["text"])


def cx(line):
    return line["l"] + line["w"] / 2


def cy(line):
    return line["t"] + line["h"] / 2


# ---------- A. UI chrome (recording 2: PowerPoint edit window) ----------
d2 = Path(sys.argv[1])
res = json.loads((d2 / "ocr_geo.json").read_text())
duration = res[-1]["t"]
obs = defaultdict(list)  # text -> [(t, cx, cy)]
for r in res:
    for ln in r["lines"]:
        if kept(ln):
            obs[norm(ln["text"])].append((r["t"], cx(ln), cy(ln)))

# Slide pane (visually estimated from the 1100px preview): x 0.27-0.81, y 0.12-0.82
PANE = (0.27, 0.81, 0.12, 0.82)


def in_pane(x, y):
    return PANE[0] <= x <= PANE[1] and PANE[2] <= y <= PANE[3]


def stats_for(rule_name, is_chrome):
    flagged = [k for k, v in obs.items() if is_chrome(v)]
    occ_total = sum(len(v) for v in obs.values())
    occ_flagged = sum(len(obs[k]) for k in flagged)
    # fraction of flagged occurrences located inside the slide pane (= would wrongly drop slide content)
    fl_in = sum(1 for k in flagged for (_, x, y) in obs[k] if in_pane(x, y))
    # residual: unflagged occurrences outside the pane (= chrome that survives)
    resid = sum(1 for k, v in obs.items() if k not in set(flagged) for (_, x, y) in v if not in_pane(x, y))
    print(f"[{rule_name}] flagged texts={len(flagged)}/{len(obs)}  "
          f"flagged occurrences={occ_flagged}/{occ_total} ({occ_flagged/occ_total:.0%})  "
          f"flagged-but-in-slide-pane={fl_in} ({fl_in/max(occ_flagged,1):.0%})  "
          f"residual outside-pane unflagged={resid}")


print(f"== recording 2: frames={len(res)} duration={duration/60:.0f}min")
all_occ = [(x, y) for v in obs.values() for (_, x, y) in v]
out_pane = sum(1 for x, y in all_occ if not in_pane(x, y))
print(f"region only: kept occurrences={len(all_occ)}, outside slide pane={out_pane} ({out_pane/len(all_occ):.0%})")

stats_for("R-span>=50% & n>=5", lambda v: len(v) >= 5 and (v[-1][0] - v[0][0]) >= 0.5 * duration)
stats_for("R-span>=30% & n>=5", lambda v: len(v) >= 5 and (v[-1][0] - v[0][0]) >= 0.3 * duration)


def pos_stable(v, tol=0.01):
    xs = [x for _, x, _ in v]
    ys = [y for _, _, y in v]
    return (max(xs) - min(xs)) <= tol and (max(ys) - min(ys)) <= tol


stats_for("R-span>=30% & n>=5 & same position(1%)",
          lambda v: len(v) >= 5 and (v[-1][0] - v[0][0]) >= 0.3 * duration and pos_stable(v))
stats_for("R-n>=10 & same position(1%)", lambda v: len(v) >= 10 and pos_stable(v))
stats_for("R-n>=5 & same position(1%) & outside pane",
          lambda v: len(v) >= 5 and pos_stable(v) and not in_pane(v[0][1], v[0][2]))


# ---------- B. Name-tile / no-share frames ----------
def few_report(label, frames):
    rows = []
    for r in frames:
        ks = [ln for ln in r["lines"] if kept(ln)]
        if len(ks) <= 3:
            rows.append(ks)
    print(f"[{label}] frames with <=3 kept lines: {len(rows)}/{len(frames)}")
    hs = [max(ln["h"] for ln in ks) for ks in rows if ks]
    areas = [sum(ln["w"] * ln["h"] for ln in ks) for ks in rows if ks]
    empty = sum(1 for ks in rows if not ks)
    if hs:
        print(f"   empty(after filter)={empty}  max line height frac: median={statistics.median(hs):.3f} "
              f"min={min(hs):.3f} max={max(hs):.3f}")
        print(f"   total text area frac: median={statistics.median(areas):.4f} max={max(areas):.4f}")
        centered = sum(1 for ks in rows for ln in ks
                       if abs(cx(ln) - 0.5) < 0.1 and abs(cy(ln) - 0.5) < 0.15)
        print(f"   lines centered (|dx|<0.1,|dy|<0.15): {centered}/{sum(len(ks) for ks in rows)}")


print()
few_report("recording 2, from all-frame OCR", res)
d1 = Path(sys.argv[2])
few = json.loads((d1 / "ocr_geo_few.json").read_text())
few_report("recording 1, few-line frames", few)
