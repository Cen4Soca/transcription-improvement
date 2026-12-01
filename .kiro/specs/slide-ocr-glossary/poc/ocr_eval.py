"""Run Textract DetectDocumentText on extracted frames and score against ground truth.

Usage: ocr_eval.py <synth_dir> [frames_dir]
Credentials come from the environment (export via `aws configure export-credentials`).
"""
import difflib
import json
import re
import sys
import time
from pathlib import Path

import boto3

d = Path(sys.argv[1])
frames_dir = d / (sys.argv[2] if len(sys.argv) > 2 else "frames")
truth = json.loads((d / "truth.json").read_text())
times = [float(x) for x in (d / "frame_times.txt").read_text().split()]
frames = sorted(frames_dir.glob("f_*.jpg"))
assert len(frames) == len(times), (len(frames), len(times))

client = boto3.client("textract", region_name="ap-northeast-1")


def norm(s: str) -> str:
    return re.sub(r"[\s・]", "", s)


# The video is re-timed to 15fps, so a boundary frame can land up to ~1 frame
# before the rounded truth start. Allow a small look-ahead tolerance.
BOUNDARY_TOLERANCE = 0.15


def state_at(t: float):
    for s in truth:
        if s["start"] <= t + BOUNDARY_TOLERANCE < s["end"]:
            return s
    return truth[-1]


cache = d / f"ocr_cache_{frames_dir.name}.json"
if cache.exists():
    results = json.loads(cache.read_text())
    latencies = [r["latency"] for r in results]
else:
    results = []
    latencies = []
    for f, t in zip(frames, times):
        t0 = time.time()
        r = client.detect_document_text(Document={"Bytes": f.read_bytes()})
        latency = time.time() - t0
        latencies.append(latency)
        lines = [b["Text"] for b in r["Blocks"] if b["BlockType"] == "LINE"]
        confs = [b["Confidence"] for b in r["Blocks"] if b["BlockType"] == "LINE"]
        results.append({"frame": f.name, "t": t, "lines": lines,
                        "min_conf": min(confs, default=0), "latency": latency})
    cache.write_text(json.dumps(results, ensure_ascii=False), encoding="utf-8")

line_hits = line_total = 0
sims = []
misses = []
for res in results:
    st = state_at(res["t"])
    ocr = norm("".join(res["lines"]))
    res["state_start"] = st["start"]
    for ln in st["lines"]:
        line_total += 1
        if norm(ln) in ocr:
            line_hits += 1
        else:
            misses.append((res["frame"], ln))
    truth_text = norm("".join(st["lines"]))
    sims.append(difflib.SequenceMatcher(None, truth_text, ocr).ratio())

# De-duplicate consecutive frames whose OCR text is (almost) identical.
merged = []
for res in results:
    key = norm("".join(res["lines"]))
    if merged and difflib.SequenceMatcher(None, merged[-1][0], key).ratio() >= 0.97:
        continue
    merged.append((key, res))

print(f"frames={len(results)}  avg_latency={sum(latencies)/len(latencies):.2f}s")
print(f"line recall (exact, normalized) = {line_hits}/{line_total} = {line_hits/line_total:.1%}")
print(f"char similarity: mean={sum(sims)/len(sims):.3f} min={min(sims):.3f}")
print(f"ScreenText entries after dedupe(sim>=0.97) = {len(merged)}  (truth states = {len(truth)})")
print(f"min line confidence overall = {min(r['min_conf'] for r in results):.1f}")
print("missed lines (first 15):")
for fr, ln in misses[:15]:
    print("  ", fr, ln)
(d / "ocr_results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
