"""Compare ffmpeg scene scores (scores.txt) with ground truth (truth.json)."""
import json, re, sys
from pathlib import Path
d = Path(sys.argv[1])
truth = json.loads((d / "truth.json").read_text())
scores = []
cur = None
for line in (d / "scores.txt").read_text().splitlines():
    m = re.search(r"pts_time:([0-9.]+)", line)
    if m: cur = float(m.group(1)); continue
    m = re.search(r"scene_score=([0-9.]+)", line)
    if m and cur is not None: scores.append((cur, float(m.group(1))))
bounds = [t["start"] for t in truth[1:]]
TOL = 1.5
def near(t): return [s for ts, s in scores if abs(ts - t) <= TOL]
hit = [(b, max(near(b), default=0.0)) for b in bounds]
matched_times = set()
for b in bounds:
    for ts, s in scores:
        if abs(ts - b) <= TOL: matched_times.add(ts)
noise = sorted(s for ts, s in scores if ts not in matched_times)
print(f"boundaries={len(bounds)}  frames_with_score>=0.0005={len(scores)}")
print("boundary scores (sorted):", [round(s, 4) for _, s in sorted(hit, key=lambda x: x[1])])
print("non-boundary scores (sorted desc, top 10):", [round(s, 4) for s in noise[::-1][:10]])
for th in (0.002, 0.005, 0.01, 0.02, 0.05, 0.1):
    tp = sum(1 for _, s in hit if s >= th)
    fp = sum(1 for s in noise if s >= th)
    print(f"threshold={th:<6} recall={tp}/{len(bounds)} ({tp/len(bounds):.0%})  false_positives={fp}")
