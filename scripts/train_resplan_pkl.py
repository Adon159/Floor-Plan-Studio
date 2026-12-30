#!/usr/bin/env python3
"""Safely unpickle ResPlan.pkl via a strict allowlist RestrictedUnpickler (pure Python stdlib,
no shapely/networkx/sklearn required) and train Model A (room-type softmax vs majority baseline)
and Model B (synthetic-corruption plausibility scorer with held-out rewired_doors AUC).

Outputs a single JSON document matching TrainedResplanBundle to stdout.
"""
from __future__ import annotations

import collections
import json
import math
import pickle
import random
import struct
import sys
from datetime import datetime, timezone
from typing import Any


# ---------------------------------------------------------------------------
# Pure-Python WKB decoder (supports Shapely 1.x & 2.x pickles with zero deps)
# ---------------------------------------------------------------------------

def _read_ring(buf: bytes, off: int, endian: str, dims: int) -> tuple[float, float, float, float, float, float, int, int]:
    """Return (signed_area, perimeter, minx, miny, maxx, maxy, n_pts, new_off)."""
    (n_pts,) = struct.unpack_from(f"{endian}I", buf, off)
    off += 4
    stride = 8 * dims
    if n_pts == 0:
        return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0, off
    xs = []
    ys = []
    minx = miny = float("inf")
    maxx = maxy = float("-inf")
    for _ in range(n_pts):
        x, y = struct.unpack_from(f"{endian}dd", buf, off)
        off += stride
        xs.append(x)
        ys.append(y)
        if x < minx:
            minx = x
        if x > maxx:
            maxx = x
        if y < miny:
            miny = y
        if y > maxy:
            maxy = y
    area2 = 0.0
    perim = 0.0
    for i in range(n_pts - 1):
        x1, y1 = xs[i], ys[i]
        x2, y2 = xs[i + 1], ys[i + 1]
        area2 += x1 * y2 - x2 * y1
        perim += math.hypot(x2 - x1, y2 - y1)
    if n_pts >= 2 and (xs[0] != xs[-1] or ys[0] != ys[-1]):
        area2 += xs[-1] * ys[0] - xs[0] * ys[-1]
        perim += math.hypot(xs[0] - xs[-1], ys[0] - ys[-1])
    return 0.5 * area2, perim, minx, miny, maxx, maxy, n_pts, off


def _parse_wkb_at(buf: bytes, off: int) -> tuple[dict[str, float], int]:
    byte_order = buf[off]
    off += 1
    endian = "<" if byte_order == 1 else ">"
    (raw_type,) = struct.unpack_from(f"{endian}I", buf, off)
    off += 4

    has_srid = bool(raw_type & 0x20000000)
    if has_srid:
        off += 4
    base_type = raw_type & 0x1FFFFFFF
    has_z = bool(raw_type & 0x80000000)
    has_m = bool(raw_type & 0x40000000)
    if base_type >= 3000:
        dims = 4
        gtype = base_type - 3000
    elif base_type >= 2000:
        dims = 3
        gtype = base_type - 2000
    elif base_type >= 1000:
        dims = 3
        gtype = base_type - 1000
    else:
        dims = 2 + int(has_z) + int(has_m)
        gtype = base_type

    if gtype == 1:  # Point
        x, y = struct.unpack_from(f"{endian}dd", buf, off)
        off += 8 * dims
        return {"area": 0.0, "perim": 0.0, "minx": x, "miny": y, "maxx": x, "maxy": y, "verts": 1}, off

    if gtype == 2:  # LineString
        (n_pts,) = struct.unpack_from(f"{endian}I", buf, off)
        off += 4
        minx = miny = float("inf")
        maxx = maxy = float("-inf")
        perim = 0.0
        px = py = None
        for _ in range(n_pts):
            x, y = struct.unpack_from(f"{endian}dd", buf, off)
            off += 8 * dims
            if x < minx: minx = x
            if x > maxx: maxx = x
            if y < miny: miny = y
            if y > maxy: maxy = y
            if px is not None:
                perim += math.hypot(x - px, y - py)
            px, py = x, y
        if n_pts == 0:
            minx = miny = maxx = maxy = 0.0
        return {"area": 0.0, "perim": perim, "minx": minx, "miny": miny, "maxx": maxx, "maxy": maxy, "verts": n_pts}, off

    if gtype == 3:  # Polygon
        (n_rings,) = struct.unpack_from(f"{endian}I", buf, off)
        off += 4
        total_area = 0.0
        total_perim = 0.0
        total_verts = 0
        minx = miny = float("inf")
        maxx = maxy = float("-inf")
        for r_idx in range(n_rings):
            s_area, perim, rminx, rminy, rmaxx, rmaxy, n_pts, off = _read_ring(buf, off, endian, dims)
            if r_idx == 0:
                total_area += abs(s_area)
                total_perim += perim
                total_verts += max(0, n_pts - 1)
                minx, miny, maxx, maxy = rminx, rminy, rmaxx, rmaxy
            else:
                total_area = max(0.0, total_area - abs(s_area))
                total_perim += perim
        if n_rings == 0:
            minx = miny = maxx = maxy = 0.0
        return {
            "area": total_area,
            "perim": total_perim,
            "minx": minx,
            "miny": miny,
            "maxx": maxx,
            "maxy": maxy,
            "verts": total_verts,
        }, off

    if gtype in (4, 5, 6, 7):  # Multi* / GeometryCollection
        (n_geoms,) = struct.unpack_from(f"{endian}I", buf, off)
        off += 4
        total_area = 0.0
        total_perim = 0.0
        total_verts = 0
        minx = miny = float("inf")
        maxx = maxy = float("-inf")
        for _ in range(n_geoms):
            sub, off = _parse_wkb_at(buf, off)
            total_area += sub["area"]
            total_perim += sub["perim"]
            total_verts += sub["verts"]
            if sub["minx"] < minx: minx = sub["minx"]
            if sub["miny"] < miny: miny = sub["miny"]
            if sub["maxx"] > maxx: maxx = sub["maxx"]
            if sub["maxy"] > maxy: maxy = sub["maxy"]
        if n_geoms == 0:
            minx = miny = maxx = maxy = 0.0
        return {
            "area": total_area,
            "perim": total_perim,
            "minx": minx,
            "miny": miny,
            "maxx": maxx,
            "maxy": maxy,
            "verts": total_verts,
        }, off

    return {"area": 0.0, "perim": 0.0, "minx": 0.0, "miny": 0.0, "maxx": 0.0, "maxy": 0.0, "verts": 0}, off


class SafeGeom:
    """Lightweight pure-data stand-in for shapely geometries."""

    def __init__(self, metrics: dict[str, float] | None = None):
        self.metrics = metrics or {"area": 0.0, "perim": 0.0, "minx": 0.0, "miny": 0.0, "maxx": 0.0, "maxy": 0.0, "verts": 0}

    def __setstate__(self, state: Any) -> None:
        if isinstance(state, (bytes, bytearray)):
            try:
                self.metrics, _ = _parse_wkb_at(bytes(state), 0)
            except Exception:
                pass
        elif isinstance(state, tuple) and state and isinstance(state[0], (bytes, bytearray)):
            try:
                self.metrics, _ = _parse_wkb_at(bytes(state[0]), 0)
            except Exception:
                pass
        elif isinstance(state, dict):
            wkb = state.get("_geom") or state.get("wkb")
            if isinstance(wkb, (bytes, bytearray)):
                try:
                    self.metrics, _ = _parse_wkb_at(bytes(wkb), 0)
                except Exception:
                    pass


def _safe_from_wkb(data: Any, *args: Any, **kwargs: Any) -> SafeGeom:
    if isinstance(data, str):
        try:
            data = bytes.fromhex(data)
        except Exception:
            return SafeGeom()
    if isinstance(data, (bytes, bytearray)):
        try:
            metrics, _ = _parse_wkb_at(bytes(data), 0)
            return SafeGeom(metrics)
        except Exception:
            return SafeGeom()
    return SafeGeom()


def _safe_geom_ctor(*args: Any, **kwargs: Any) -> SafeGeom:
    # Handles shapely 1.x __reduce__ or direct (shell,) tuple
    if args and isinstance(args[0], (bytes, bytearray)):
        return _safe_from_wkb(args[0])
    if args and isinstance(args[0], list) and args[0]:
        pts = args[0]
        if isinstance(pts[0], (tuple, list)) and len(pts[0]) >= 2:
            xs = [float(p[0]) for p in pts]
            ys = [float(p[1]) for p in pts]
            area2 = sum(xs[i] * ys[(i + 1) % len(pts)] - xs[(i + 1) % len(pts)] * ys[i] for i in range(len(pts)))
            perim = sum(math.hypot(xs[(i + 1) % len(pts)] - xs[i], ys[(i + 1) % len(pts)] - ys[i]) for i in range(len(pts)))
            return SafeGeom({
                "area": abs(area2) * 0.5,
                "perim": perim,
                "minx": min(xs),
                "miny": min(ys),
                "maxx": max(xs),
                "maxy": max(ys),
                "verts": len(pts),
            })
    return SafeGeom()


class SafeGraph:
    """Lightweight pure-data stand-in for networkx Graph/DiGraph."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self._node: dict[Any, dict[str, Any]] = {}
        self._adj: dict[Any, dict[Any, dict[str, Any]]] = {}
        self.graph: dict[str, Any] = {}

    def __setstate__(self, state: Any) -> None:
        if isinstance(state, dict):
            self._node = state.get("_node") or state.get("node") or {}
            self._adj = state.get("_adj") or state.get("adj") or {}
            self.graph = state.get("graph") or {}
        elif isinstance(state, tuple) and len(state) >= 1 and isinstance(state[0], dict):
            self.__setstate__(state[0])

    def _unwrap(self, obj: Any) -> Any:
        seen = 0
        cur = obj
        while isinstance(cur, _SafeNxView) and seen < 5:
            seen += 1
            if isinstance(cur.data, dict):
                for key in ("_nodes", "_adjdict", "_atlas", "d"):
                    if key in cur.data:
                        cur = cur.data[key]
                        break
                else:
                    cur = cur.data
            elif cur.args:
                cur = cur.args[0]
            else:
                break
        return cur

    def nodes_dict(self) -> dict[Any, dict[str, Any]]:
        raw = self._unwrap(self._node)
        return raw if isinstance(raw, dict) else {}

    def edges_list(self) -> list[tuple[Any, Any, dict[str, Any]]]:
        out: list[tuple[Any, Any, dict[str, Any]]] = []
        seen: set[tuple[str, str]] = set()
        adj = self._unwrap(self._adj)
        if not isinstance(adj, dict):
            return out
        for u, nbrs in adj.items():
            nbrs_d = self._unwrap(nbrs)
            if not isinstance(nbrs_d, dict):
                continue
            for v, attrs in nbrs_d.items():
                key = tuple(sorted((str(u), str(v))))
                if key in seen:
                    continue
                seen.add(key)
                attrs_d = self._unwrap(attrs)
                out.append((u, v, attrs_d if isinstance(attrs_d, dict) else {}))
        return out


class _SafeNxView:
    """Lightweight pure-data stand-in for NetworkX view objects (NodeView, EdgeView, AtlasView, etc.)."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self.args = args
        self.kwargs = kwargs
        self.data: Any = None

    def __setstate__(self, state: Any) -> None:
        self.data = state


class _SafeNpPlaceholder:
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self.args = args
        self.state: Any = None

    def __setstate__(self, state: Any) -> None:
        self.state = state


def _safe_np_reconstruct(subtype: Any, shape: Any, dtype: Any) -> _SafeNpPlaceholder:
    return _SafeNpPlaceholder(subtype, shape, dtype)


def _safe_np_scalar(dtype: Any, raw: Any) -> Any:
    if isinstance(raw, (int, float, bool, str)):
        return raw
    if isinstance(raw, (bytes, bytearray)):
        if len(raw) == 8:
            try:
                return struct.unpack("<d", raw)[0]
            except Exception:
                return 0
        if len(raw) == 4:
            try:
                return struct.unpack("<i", raw)[0]
            except Exception:
                return 0
    return 0


def _safe_codec_encode(obj: Any, encoding: str = "latin1") -> bytes:
    if isinstance(obj, (bytes, bytearray)):
        return bytes(obj)
    if isinstance(obj, str) and encoding in ("latin1", "latin-1", "ascii", "utf-8", "utf8"):
        return obj.encode(encoding)
    return b""


class SafeResplanUnpickler(pickle.Unpickler):
    """Strict allowlist unpickler blocking arbitrary code execution."""

    ALLOWED_BUILTINS = {
        "dict": dict,
        "list": list,
        "tuple": tuple,
        "set": set,
        "frozenset": frozenset,
        "bytes": bytes,
        "bytearray": bytearray,
        "str": str,
        "int": int,
        "float": float,
        "bool": bool,
        "complex": complex,
        "object": object,
        "slice": slice,
        "range": range,
    }

    ALLOWED_COLLECTIONS = {
        "OrderedDict": collections.OrderedDict,
        "defaultdict": collections.defaultdict,
        "Counter": collections.Counter,
        "deque": collections.deque,
    }

    ALLOWED_NX_GRAPHS = {
        "Graph",
        "DiGraph",
        "MultiGraph",
        "MultiDiGraph",
        "OrderedGraph",
        "OrderedDiGraph",
        "OrderedMultiGraph",
        "OrderedMultiDiGraph",
    }

    ALLOWED_NX_VIEWS = {
        "NodeView",
        "EdgeView",
        "OutEdgeView",
        "InEdgeView",
        "MultiEdgeView",
        "OutMultiEdgeView",
        "InMultiEdgeView",
        "DegreeView",
        "DiDegreeView",
        "InDegreeView",
        "OutDegreeView",
        "MultiDegreeView",
        "DiMultiDegreeView",
        "InMultiDegreeView",
        "OutMultiDegreeView",
        "NodeDataView",
        "EdgeDataView",
        "OutEdgeDataView",
        "InEdgeDataView",
        "MultiEdgeDataView",
        "AdjacencyView",
        "AtlasView",
        "MultiAdjacencyView",
        "UnionAtlas",
        "UnionAdjacency",
        "UnionMultiAdjacency",
        "FilterAtlas",
        "FilterAdjacency",
        "FilterMultiAdjacency",
        "SubGraph",
        "SubDiGraph",
        "SubMultiGraph",
        "SubMultiDiGraph",
    }

    def __init__(self, file_obj: Any) -> None:
        super().__init__(file_obj)
        self.globals_seen: set[str] = set()

    def find_class(self, module: str, name: str) -> Any:
        fq = f"{module}.{name}"
        self.globals_seen.add(fq)

        if module == "builtins" and name in self.ALLOWED_BUILTINS:
            return self.ALLOWED_BUILTINS[name]
        if module == "collections" and name in self.ALLOWED_COLLECTIONS:
            return self.ALLOWED_COLLECTIONS[name]
        if module == "_codecs" and name == "encode":
            return _safe_codec_encode
        if module == "copyreg" and name == "_reconstructor":
            return lambda cls, base, state: cls() if callable(cls) else object()
        if module == "shapely" or module.startswith("shapely."):
            if name in ("from_wkb", "loads"):
                return _safe_from_wkb
            if name in (
                "Polygon",
                "MultiPolygon",
                "LineString",
                "LinearRing",
                "Point",
                "MultiPoint",
                "MultiLineString",
                "GeometryCollection",
                "BaseGeometry",
            ):
                return _safe_geom_ctor
            if name == "empty":
                return SafeGeom
            return _safe_geom_ctor
        if module == "networkx" or module.startswith("networkx."):
            if name in self.ALLOWED_NX_GRAPHS:
                return SafeGraph
            if name in self.ALLOWED_NX_VIEWS:
                return _SafeNxView
            if name.endswith("DictFactory") or name == "dict":
                return dict
        if module == "numpy" or module.startswith("numpy."):
            if name in ("_reconstruct", "_frombuffer", "frombuffer"):
                return _safe_np_reconstruct
            if name in ("ndarray", "dtype", "recarray"):
                return _SafeNpPlaceholder
            if name == "scalar":
                return _safe_np_scalar

        raise pickle.UnpicklingError(f"Blocked disallowed pickle global: {fq}")


# ---------------------------------------------------------------------------
# Feature Extraction & Pure-Python Model A / Model B Training
# ---------------------------------------------------------------------------

ROOM_TYPE_MAP = {
    "living": "living_room",
    "living_room": "living_room",
    "bedroom": "bedroom",
    "bathroom": "bathroom",
    "kitchen": "kitchen",
    "balcony": "balcony",
    "dining": "dining_room",
    "dining_room": "dining_room",
    "storage": "laundry",
    "stair": "corridor",
}

MODEL_A_FEATURE_NAMES = [
    "area_sqm",
    "perimeter_m",
    "compactness",
    "aspect_ratio",
    "vertex_count",
    "ext_open_len_share",
    "balc_len_share",
    "door_count",
    "window_count",
    "via_door_degree",
    "flat_room_count",
]

MODEL_B_FEATURE_NAMES = [
    "room_count",
    "mean_room_area_sqm",
    "area_std_sqm",
    "bedroom_area_mean",
    "bath_area_mean",
    "bath_has_smaller_area_than_bed",
    "living_is_largest_ratio",
    "total_doors",
    "total_windows",
    "passable_edge_ratio",
]


def _geom_metrics(geom: Any) -> dict[str, float]:
    if isinstance(geom, SafeGeom):
        return geom.metrics
    return {"area": 0.0, "perim": 0.0, "minx": 0.0, "miny": 0.0, "maxx": 0.0, "maxy": 0.0, "verts": 0}


def _sigmoid(z: float) -> float:
    if z >= 0:
        e = math.exp(-min(z, 40.0))
        return 1.0 / (1.0 + e)
    e = math.exp(max(z, -40.0))
    return e / (1.0 + e)


def _softmax(logits: list[float]) -> list[float]:
    m = max(logits)
    exps = [math.exp(max(-40.0, v - m)) for v in logits]
    s = sum(exps) or 1.0
    return [e / s for e in exps]


def _fit_std(X: list[list[float]]) -> tuple[list[float], list[float]]:
    n = len(X) or 1
    d = len(X[0]) if X else 0
    means = [sum(row[j] for row in X) / n for j in range(d)]
    stds = []
    for j in range(d):
        v = sum((row[j] - means[j]) ** 2 for row in X) / n
        stds.append(math.sqrt(v) or 1.0)
    return means, stds


def _apply_std(X: list[list[float]], means: list[float], stds: list[float]) -> list[list[float]]:
    return [[(row[j] - means[j]) / stds[j] for j in range(len(means))] for row in X]


def _macro_f1_recall(y_true: list[int], y_pred: list[int], classes: list[str]) -> tuple[float, float, dict[str, float]]:
    correct = sum(1 for a, b in zip(y_true, y_pred) if a == b)
    acc = correct / len(y_true) if y_true else 0.0
    f1_sum = 0.0
    active = 0
    recalls: dict[str, float] = {}
    for c in range(len(classes)):
        tp = fp = fn = 0
        for yt, yp in zip(y_true, y_pred):
            if yt == c and yp == c:
                tp += 1
            elif yt != c and yp == c:
                fp += 1
            elif yt == c and yp != c:
                fn += 1
        sup = tp + fn
        if sup == 0:
            continue
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / sup
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        f1_sum += f1
        active += 1
        recalls[classes[c]] = round(rec, 3)
    return (round(f1_sum / active, 3) if active else 0.0), round(acc, 3), recalls


def _roc_auc(y_true: list[int], y_score: list[float]) -> float:
    pairs = sorted(zip(y_score, y_true), key=lambda p: p[0])
    n_pos = sum(1 for _, y in pairs if y == 1)
    n_neg = len(pairs) - n_pos
    if n_pos == 0 or n_neg == 0:
        return 0.5
    rank_sum = 0.0
    i = 0
    while i < len(pairs):
        j = i
        while j < len(pairs) and pairs[j][0] == pairs[i][0]:
            j += 1
        avg_rank = 0.5 * (i + 1 + j)
        pos_in_tie = sum(1 for k in range(i, j) if pairs[k][1] == 1)
        rank_sum += avg_rank * pos_in_tie
        i = j
    auc = (rank_sum - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)
    return round(float(auc), 3)


def _train_softmax(
    X: list[list[float]],
    y: list[int],
    num_classes: int,
    seed: int,
    epochs: int = 80,
    lr: float = 0.25,
    l2: float = 0.01,
    batch_size: int = 512,
) -> tuple[list[list[float]], list[float]]:
    rng = random.Random(seed)
    n = len(X)
    d = len(X[0]) if X else 0
    counts = [0] * num_classes
    for c in y:
        counts[c] += 1
    c_weights = [(n / (num_classes * cnt)) if cnt > 0 else 1.0 for cnt in counts]

    weights = [[(rng.random() - 0.5) * 0.04 for _ in range(d)] for _ in range(num_classes)]
    biases = [0.0] * num_classes
    idxs = list(range(n))

    for ep in range(epochs):
        rng.shuffle(idxs)
        step_lr = lr / (1.0 + ep * 0.03)
        for start in range(0, n, batch_size):
            batch = idxs[start : start + batch_size]
            gw = [[0.0] * d for _ in range(num_classes)]
            gb = [0.0] * num_classes
            tw = 0.0
            for i in batch:
                xi = X[i]
                yi = y[i]
                sw = c_weights[yi]
                tw += sw
                logits = [biases[c] + sum(weights[c][j] * xi[j] for j in range(d)) for c in range(num_classes)]
                probs = _softmax(logits)
                for c in range(num_classes):
                    diff = (probs[c] - (1.0 if c == yi else 0.0)) * sw
                    gb[c] += diff
                    gwc = gw[c]
                    for j in range(d):
                        gwc[j] += diff * xi[j]
            denom = tw or 1.0
            for c in range(num_classes):
                biases[c] -= step_lr * (gb[c] / denom)
                wc = weights[c]
                gwc = gw[c]
                for j in range(d):
                    wc[j] -= step_lr * (gwc[j] / denom + l2 * wc[j])

    return weights, biases


def _train_binary_logistic(
    X: list[list[float]],
    y: list[int],
    seed: int,
    epochs: int = 80,
    lr: float = 0.25,
    l2: float = 0.01,
    batch_size: int = 512,
) -> tuple[list[float], float]:
    rng = random.Random(seed)
    n = len(X)
    d = len(X[0]) if X else 0
    weights = [(rng.random() - 0.5) * 0.04 for _ in range(d)]
    bias = 0.0
    idxs = list(range(n))

    for ep in range(epochs):
        rng.shuffle(idxs)
        step_lr = lr / (1.0 + ep * 0.03)
        for start in range(0, n, batch_size):
            batch = idxs[start : start + batch_size]
            gw = [0.0] * d
            gb = 0.0
            for i in batch:
                xi = X[i]
                z = bias + sum(weights[j] * xi[j] for j in range(d))
                diff = _sigmoid(z) - y[i]
                gb += diff
                for j in range(d):
                    gw[j] += diff * xi[j]
            denom = len(batch) or 1
            bias -= step_lr * (gb / denom)
            for j in range(d):
                weights[j] -= step_lr * (gw[j] / denom + l2 * weights[j])

    return weights, bias


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("Usage: train_resplan_pkl.py <path-to-ResPlan.pkl> [max_plans]")
    pkl_path = sys.argv[1]
    max_plans = int(sys.argv[2]) if len(sys.argv) >= 3 and sys.argv[2].isdigit() else 0

    with open(pkl_path, "rb") as f:
        unpickler = SafeResplanUnpickler(f)
        raw_plans = unpickler.load()

    if not isinstance(raw_plans, list) or len(raw_plans) == 0:
        raise ValueError("Uploaded pickle did not contain a non-empty list of plans.")

    total_in_file = len(raw_plans)
    plans = raw_plans[:max_plans] if (max_plans > 0 and max_plans < total_in_file) else raw_plans

    # Audit & extract rotation-invariant features (hiding room names, IDs, fixture layers)
    room_records: list[tuple[str, str, list[float]]] = []
    flat_real: list[list[float]] = []
    flat_swap: list[list[float]] = []
    flat_rewired: list[list[float]] = []
    edge_counts: collections.Counter[str] = collections.Counter()
    rng_b = random.Random(2026)

    for idx, p in enumerate(plans):
        if not isinstance(p, dict):
            continue
        G = p.get("graph")
        if not isinstance(G, SafeGraph):
            continue
        nodes = G.nodes_dict()
        edges = G.edges_list()
        pid = str(p.get("id", idx))

        # Per-node edge counts excluding `fallback`
        door_deg: collections.Counter[Any] = collections.Counter()
        win_deg: collections.Counter[Any] = collections.Counter()
        direct_deg: collections.Counter[Any] = collections.Counter()
        passable_edge_total = 0
        for u, v, attrs in edges:
            et = attrs.get("type", "")
            if et == "fallback":
                continue
            edge_counts[str(et)] += 1
            if et == "via_door":
                door_deg[u] += 1
                door_deg[v] += 1
                passable_edge_total += 1
            elif et == "direct":
                direct_deg[u] += 1
                direct_deg[v] += 1
                passable_edge_total += 1
            elif et == "via_window":
                win_deg[u] += 1
                win_deg[v] += 1

        # Build room records (exclude front_door nodes; map to canonical room types)
        plan_rooms: list[tuple[str, float]] = []
        for nid, attrs in nodes.items():
            raw_t = str(attrs.get("type", "")).lower()
            if raw_t == "front_door" or raw_t not in ROOM_TYPE_MAP:
                continue
            mapped_t = ROOM_TYPE_MAP[raw_t]
            gm = _geom_metrics(attrs.get("geometry"))
            area_px = max(0.0, gm["area"])
            perim_px = max(0.0, gm["perim"])
            # Approximate metric display scale (~12 px per metre in typical ResPlan raster coords)
            # Note: features are standardized on train split, so uniform scale does not affect weights.
            area_sqm = max(0.2, area_px / 144.0) if area_px > 200 else max(0.2, area_px)
            perim_m = max(0.5, perim_px / 12.0) if perim_px > 20 else max(0.5, perim_px)
            compactness = min(1.0, (4.0 * math.pi * area_sqm) / (perim_m * perim_m)) if perim_m > 0 else 0.0
            bw = max(0.1, gm["maxx"] - gm["minx"])
            bh = max(0.1, gm["maxy"] - gm["miny"])
            aspect = min(6.0, max(bw, bh) / min(bw, bh))
            verts = float(gm["verts"])
            d_cnt = float(door_deg[nid])
            w_cnt = float(win_deg[nid])
            v_deg = float(door_deg[nid] + direct_deg[nid])
            # Pure geometric / edge ratios (no room-type or fixture leakage)
            win_share = min(1.0, w_cnt / max(1.0, d_cnt + w_cnt))
            balc_share = 0.0
            plan_rooms.append((mapped_t, area_sqm))

            feat = [
                area_sqm,
                perim_m,
                compactness,
                aspect,
                verts,
                win_share,
                balc_share,
                d_cnt,
                w_cnt,
                v_deg,
                0.0,  # filled with flat_room_count below
            ]
            room_records.append((pid, mapped_t, feat))

        if not plan_rooms:
            continue
        room_count = float(len(plan_rooms))
        for k in range(len(room_records) - len(plan_rooms), len(room_records)):
            room_records[k][2][10] = room_count

        if len(plan_rooms) >= 2:
            areas = [a for _, a in plan_rooms]
            mean_a = sum(areas) / len(areas)
            std_a = math.sqrt(sum((a - mean_a) ** 2 for a in areas) / len(areas))
            max_a = max(areas) or 0.1

            def _make_b_feat(rlist: list[tuple[str, float]], edge_tot: int) -> list[float]:
                beds = [a for t, a in rlist if t == "bedroom"]
                baths = [a for t, a in rlist if t == "bathroom"]
                liv_max = max([a for t, a in rlist if t == "living_room"], default=0.0)
                bed_m = sum(beds) / len(beds) if beds else mean_a
                bath_m = sum(baths) / len(baths) if baths else mean_a * 0.4
                t_doors = sum(door_deg.values()) / 2.0
                t_wins = sum(win_deg.values()) / 2.0
                return [
                    float(len(rlist)),
                    mean_a,
                    std_a,
                    bed_m,
                    bath_m,
                    1.0 if bath_m < bed_m else 0.0,
                    liv_max / max_a,
                    t_doors,
                    t_wins,
                    edge_tot / float(len(rlist)),
                ]

            flat_real.append(_make_b_feat(plan_rooms, passable_edge_total))
            sorted_idx = sorted(range(len(plan_rooms)), key=lambda i: plan_rooms[i][1])
            swapped = list(plan_rooms)
            lo, hi = sorted_idx[0], sorted_idx[-1]
            swapped[lo] = (plan_rooms[hi][0], plan_rooms[lo][1])
            swapped[hi] = (plan_rooms[lo][0], plan_rooms[hi][1])
            flat_swap.append(_make_b_feat(swapped, passable_edge_total))
            perturbed = max(0, int(round(len(plan_rooms) * (2.4 if rng_b.random() > 0.5 else 0.2))))
            flat_rewired.append(_make_b_feat(plan_rooms, perturbed))

    if len(room_records) < 20:
        raise ValueError(f"Only {len(room_records)} valid rooms extracted from pickle; expected ResPlan format.")

    # Filter classes with >= 2 samples
    t_counts = collections.Counter(t for _, t, _ in room_records)
    classes = sorted([t for t, cnt in t_counts.items() if cnt >= 2])
    c_idx = {c: i for i, c in enumerate(classes)}
    filtered = [(pid, c_idx[t], feat) for pid, t, feat in room_records if t in c_idx]
    flat_ids = list({pid for pid, _, _ in filtered})

    # 3-seed flat-grouped validation split (never leaking rooms of same plan across train/val)
    seeds = [17, 42, 99]
    macro_sum = 0.0
    maj_macro_sum = 0.0
    acc_sum = 0.0
    recall_acc: dict[str, list[float]] = collections.defaultdict(list)
    meta = {}

    for s_idx, seed in enumerate(seeds):
        rng = random.Random(seed)
        perm = list(flat_ids)
        rng.shuffle(perm)
        val_sz = max(1, int(round(len(perm) * 0.15)))
        val_set = set(perm[:val_sz])
        tr = [r for r in filtered if r[0] not in val_set]
        va = [r for r in filtered if r[0] in val_set]
        if not tr or not va:
            continue

        # Cap per-seed training rows to keep CPU time snappy (~5-15s even on 17k plans)
        tr_sub = tr if len(tr) <= 40000 else rng.sample(tr, 40000)
        va_sub = va if len(va) <= 15000 else rng.sample(va, 15000)

        means, stds = _fit_std([r[2] for r in tr_sub])
        Xtr = _apply_std([r[2] for r in tr_sub], means, stds)
        ytr = [r[1] for r in tr_sub]
        Xva = _apply_std([r[2] for r in va_sub], means, stds)
        yva = [r[1] for r in va_sub]

        weights, biases = _train_softmax(Xtr, ytr, len(classes), seed)
        ypred = []
        for xi in Xva:
            logits = [biases[c] + sum(weights[c][j] * xi[j] for j in range(len(xi))) for c in range(len(classes))]
            ypred.append(max(range(len(classes)), key=lambda c: logits[c]))

        tr_cnt = collections.Counter(ytr)
        maj_idx = tr_cnt.most_common(1)[0][0]
        maj_f1, _, _ = _macro_f1_recall(yva, [maj_idx] * len(yva), classes)
        m_f1, m_acc, recalls = _macro_f1_recall(yva, ypred, classes)
        macro_sum += m_f1
        maj_macro_sum += maj_f1
        acc_sum += m_acc
        for cls_name, rv in recalls.items():
            recall_acc[cls_name].append(rv)
        if s_idx == 0:
            meta = {
                "trainPlanCount": len(perm) - len(val_set),
                "valPlanCount": len(val_set),
                "trainRoomCount": len(tr),
                "valRoomCount": len(va),
                "majorityClass": classes[maj_idx],
            }

    # Final Model A on full (capped at 60k rooms if huge)
    rng_f = random.Random(42)
    all_sub = filtered if len(filtered) <= 60000 else rng_f.sample(filtered, 60000)
    full_means, full_stds = _fit_std([r[2] for r in all_sub])
    full_w, full_b = _train_softmax(
        _apply_std([r[2] for r in all_sub], full_means, full_stds),
        [r[1] for r in all_sub],
        len(classes),
        42,
    )

    per_class_recall = {k: round(sum(v) / len(v), 3) for k, v in recall_acc.items()}

    # Model B: real vs swapped room types; holds out `rewired_doors` family for AUC
    model_b = None
    if len(flat_real) >= 10:
        cap_b = min(len(flat_real), 6000)
        rng_mb = random.Random(101)
        sel = list(range(len(flat_real)))
        if len(sel) > cap_b:
            sel = rng_mb.sample(sel, cap_b)
        xb_tr_raw = [flat_real[i] for i in sel] + [flat_swap[i] for i in sel]
        yb_tr = [1] * len(sel) + [0] * len(sel)
        mb_means, mb_stds = _fit_std(xb_tr_raw)
        xb_tr = _apply_std(xb_tr_raw, mb_means, mb_stds)
        wb, bb = _train_binary_logistic(xb_tr, yb_tr, 101)

        p_in = [_sigmoid(bb + sum(wb[j] * xi[j] for j in range(len(xi)))) for xi in xb_tr]
        xb_hold_raw = [flat_real[i] for i in sel] + [flat_rewired[i] for i in sel]
        yb_hold = [1] * len(sel) + [0] * len(sel)
        xb_hold = _apply_std(xb_hold_raw, mb_means, mb_stds)
        p_hold = [_sigmoid(bb + sum(wb[j] * xi[j] for j in range(len(xi)))) for xi in xb_hold]

        model_b = {
            "featureNames": MODEL_B_FEATURE_NAMES,
            "means": [round(v, 5) for v in mb_means],
            "stds": [round(v, 5) for v in mb_stds],
            "weights": [round(v, 5) for v in wb],
            "bias": round(bb, 5),
            "trainSamples": len(xb_tr_raw),
            "valRealCount": len(sel),
            "heldOutFamily": "rewired_doors",
            "inFamilyAuc": _roc_auc(yb_tr, p_in),
            "heldOutAuc": _roc_auc(yb_hold, p_hold),
            "disclaimer": "Detects synthetic damage, not design quality.",
        }

    bundle = {
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "corpusPlanCount": len(plans),
        "corpusRoomCount": len(room_records),
        "corpusNote": f"Trained on uploaded ResPlan.pkl: {len(plans):,} of {total_in_file:,} plans ({len(room_records):,} rooms). File deleted after training.",
        "audit": {
            "totalPlansInFile": total_in_file,
            "plansUsed": len(plans),
            "totalRooms": len(room_records),
            "edgeCounts": dict(edge_counts),
            "globalsAllowedCount": len(unpickler.globals_seen),
        },
        "modelA": {
            "classes": classes,
            "featureNames": MODEL_A_FEATURE_NAMES,
            "means": [round(v, 5) for v in full_means],
            "stds": [round(v, 5) for v in full_stds],
            "weights": [[round(v, 5) for v in row] for row in full_w],
            "biases": [round(v, 5) for v in full_b],
            "trainPlanCount": meta.get("trainPlanCount", len(plans)),
            "valPlanCount": meta.get("valPlanCount", 0),
            "trainRoomCount": meta.get("trainRoomCount", len(filtered)),
            "valRoomCount": meta.get("valRoomCount", 0),
            "majorityClass": meta.get("majorityClass", classes[0]),
            "majorityValMacroF1": round(maj_macro_sum / len(seeds), 3),
            "modelValMacroF1": round(macro_sum / len(seeds), 3),
            "modelValAccuracy": round(acc_sum / len(seeds), 3),
            "perClassRecall": per_class_recall,
            "seedsAveraged": len(seeds),
        },
        "modelB": model_b,
    }

    sys.stdout.write(json.dumps(bundle))


if __name__ == "__main__":
    main()
