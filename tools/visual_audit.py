"""Read-only frame checks. Requires Pillow and numpy. Boxes use output pixels."""
import argparse
import json
import math
from itertools import combinations
from pathlib import Path

import numpy as np
from PIL import Image


def pixels(path):
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float32) / 255


def luma(rgb):
    return .2126 * rgb[..., 0] + .7152 * rgb[..., 1] + .0722 * rgb[..., 2]


def metrics(rgb):
    y = luma(rgb)
    low, mid, high, sparkle = np.percentile(y, [5, 50, 95, 99.5])
    result = dict(shadow=low, light=mid, contrast=high-low, highlights=sparkle-high,
                  clipped=np.mean((y > .995) | (y < .005)),
                  saturation=np.mean(rgb.max(axis=2)-rgb.min(axis=2)))
    for size in (1, 4, 16):
        if min(y.shape) <= size:
            continue
        xedge = abs(y[:, size:] - y[:, :-size])
        yedge = abs(y[size:] - y[:-size])
        result['detail' + str(size)] = (xedge.mean() + yedge.mean()) / 2
        if size == 1:
            result["sharpness"] = max(np.percentile(xedge, 97), np.percentile(yedge, 97))
    if min(y.shape) > 16:
        # Mean horizontal run length of bright pixels, in output pixels.
        mask = y > .85
        starts = np.count_nonzero(mask[:, 0]) + np.count_nonzero(mask[:, 1:] & ~mask[:, :-1])
        result["highlightWidth"] = mask.sum() / max(starts, 1)
    return {k: round(float(v), 5) for k, v in result.items()}


def repeated_edges(rgb):
    """Report strong periodic edges over at least three cycles in a selected texture."""
    y = luma(rgb)
    found = []
    for axis, image in (("x", y), ("y", y.T)):
        # Sample up to 64 scan lines. Differentiate to remove broad lighting gradients.
        edges = np.diff(image[::max(1, math.ceil(len(image)/64))], axis=1)
        width = edges.shape[1]
        limit = min(256, width//3)
        if limit < 4 or np.mean(abs(edges)) < .01:
            continue
        freq = np.fft.rfft(edges, n=2*width, axis=1)
        corr = np.fft.irfft(np.sum(abs(freq)**2, axis=0), n=2*width)
        energy = np.r_[0., np.cumsum(np.sum(edges.astype(float)**2, axis=0))]
        for lag in range(4, limit+1):
            norm = math.sqrt(energy[width-lag] * (energy[-1]-energy[lag]))
            if norm and corr[lag]/norm > .84 and corr[lag//2]/corr[0] < .55:
                found.append(dict(axis=axis, period=lag, correlation=round(float(corr[lag]/norm), 4)))
                break
    return found


def inspect(rgb, labels=(), reference=None, material=False, expected=None, regions=()):
    scores = metrics(rgb)
    problems = []
    def flag(kind, **data):
        problems.append(dict(issue=kind, **data))
    for region in regions:
        name = region["name"]
        x, y, w, h = region["box"]
        height, width = rgb.shape[:2]
        if min(w, h) <= 0 or min(x, y) < 0 or x+w > width or y+h > height:
            flag("cropped subject", name=name)
            continue
        if region["kind"] == "texture":
            for repeat in repeated_edges(rgb[y:y+h, x:x+w]):
                flag("repeating texture", name=name, **repeat)
        elif region["kind"] == "subject":
            if min(x, y, width-x-w, height-y-h) < region.get("margin", 0):
                flag("tight framing", name=name)
            if h/height < region.get("minHeight", 0):
                flag("small subject", name=name)
        else:
            raise ValueError("Unknown region kind")
    if scores["contrast"] < .32:
        flag("flat lighting")
    if scores["saturation"] < .13:
        flag("weak colour")
    if scores["clipped"] > .1:
        flag("clipping")
    if reference is not None:
        if reference.shape != rgb.shape:
            flag("resolution")
        else:
            target = metrics(reference)
            delta = abs(rgb-reference).mean(axis=2)
            scores["meanError"] = float(delta.mean())
            if scores["meanError"] > .035:
                flag("frame changed")
            # Locate changes even when only one small region regressed.
            tiles = [(float(delta[y:y+64, x:x+64].mean()), x, y)
                     for y in range(0, len(delta), 64) for x in range(0, delta.shape[1], 64)]
            worst, x, y = max(tiles)
            scores["worstTile"] = worst
            if worst > .16:
                flag("local change", x=x, y=y)
            for key in ("contrast", "saturation", "sharpness", "detail1", "detail4", "detail16"):
                if key in scores and scores[key] < .8*target[key] - .002:
                    flag(key + " loss")
            if material:
                for key in ("shadow", "light", "highlights", "clipped"):
                    if abs(scores[key]-target[key]) > .06:
                        flag("material " + key)
                if "highlightWidth" in target and abs(scores["highlightWidth"]-target["highlightWidth"]) > max(2, .4*target["highlightWidth"]):
                    flag("material highlight width")
                def scale(m):
                    return m["detail1"] / max(m["detail16"], .001)
                if "detail16" in scores and abs(scale(scores)-scale(target)) > .12:
                    flag("texture scale")
    if expected is not None:
        actual = {label["name"] for label in labels}
        for name in sorted(set(expected) - actual):
            flag("missing label", name=name)
        for name in sorted(actual - set(expected)):
            flag("unexpected label", name=name)
    results = {}
    for label in labels:
        name = label["name"]
        x, y, w, h = label["box"]
        if name in results or min(x,y) < 0 or x+w > rgb.shape[1] or y+h > len(rgb) or min(w,h) < 10:
            flag("invalid bounds", name=name)
            continue
        crop = rgb[y+2:y+h-2, x+3:x+w-3]
        m = metrics(crop)
        linear = np.where(crop <= .04045, crop/12.92, ((crop+.055)/1.055)**2.4)
        dark, bright = np.percentile(luma(linear), [5, 95])
        m["contrastRatio"] = round(float((bright+.05)/(dark+.05)), 2)
        results[name] = m
        if "marker" in label:
            a, b = label["marker"]
            distance = math.hypot(max(x-a, a-x-w, 0), max(y-b, b-y-h, 0))
            if not (0 <= a < rgb.shape[1] and 0 <= b < len(rgb)) or distance > h:
                flag("detached marker", name=name)
        if m["sharpness"] < .26 or m["contrastRatio"] < 4.5:
            flag("unreadable", name=name)
        for other in labels:
            if "marker" in other:
                a, b = other["marker"]
                if x <= a < x+w and y <= b < y+h:
                    flag("covered marker", name=name, city=other["name"])
    for a, b in combinations(labels, 2):
        x, y, w, h = a["box"]
        u, v, i, j = b["box"]
        if x < u+i and u < x+w and y < v+j and v < y+h:
            flag("overlap", names=[a["name"], b["name"]])
    return dict(metrics=scores, labels=results, issues=problems)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("frames", type=Path, nargs="+")
    p.add_argument("--references", type=Path)
    p.add_argument("--regions", type=Path, help="Directory of subject and texture boxes by frame stem")
    p.add_argument("--labels", type=Path)
    p.add_argument("--material", action="store_true")
    p.add_argument("--out", required=True, type=Path)
    args = p.parse_args()
    rows = {}
    for path in args.frames:
        labels = []
        if args.labels:
            labels = json.loads((args.labels/(path.stem+".json")).read_text())
            if not labels:
                raise ValueError("Missing labels for " + str(path))
        reference = pixels(args.references/path.name) if args.references else None
        regions = json.loads((args.regions/(path.stem+".json")).read_text()) if args.regions else []
        if args.regions and not regions:
            raise ValueError("Missing regions for " + str(path))
        row = inspect(pixels(path), labels, reference, args.material, regions=regions)
        rows[str(path)] = row
        if row["issues"]:
            print(path.name, row["issues"][:3])
    args.out.parent.mkdir(exist_ok=True, parents=True)
    args.out.write_text(json.dumps(rows, indent=2)+"\n")
    failures = sum(bool(r["issues"]) for r in rows.values())
    print(len(rows), "frames,", failures, "flagged")
    return int(failures > 0)


if __name__ == "__main__":
    raise SystemExit(main())
