"""Inspect mismatches to pinpoint the exact circulation & egress definitions from Section 5."""
import collections
import json
import pickle
from pathlib import Path

import networkx as nx
from shapely.ops import unary_union

DATA_DIR = Path(__file__).parent / "data"
with open(DATA_DIR / "ResPlan.pkl", "rb") as f:
    plans = pickle.load(f)
by_id = {p["id"]: p for p in plans}
ref_circ = {r["id"]: r["pass"] for r in json.loads((DATA_DIR / "handoff" / "circulation_results.json").read_text())}
ref_egr = {r["id"]: r for r in json.loads((DATA_DIR / "handoff" / "egress_results.json").read_text())}

print("=== INSPECTING CIRCULATION MISMATCHES ===")
for pid in [2814, 6690, 5268, 13505, 12860, 6312]:
    p = by_id[pid]
    G = p["graph"]
    print(f"id={pid} ref_pass={ref_circ[pid]}")
    print("  nodes:", [(n, d.get("type")) for n, d in G.nodes(data=True)])
    print("  edges:", [(u, v, d.get("type")) for u, v, d in G.edges(data=True)])

print("\n=== TESTING CIRCULATION VARIANTS ===")
def test_circ(edge_types, start_mode, check_fd_edge_types):
    passes = fails = mis = 0
    reasons = collections.Counter()
    for p in plans:
        G = p["graph"]
        H = nx.Graph()
        for n, d in G.nodes(data=True):
            H.add_node(n, **d)
        for u, v, d in G.edges(data=True):
            if d.get("type") in edge_types:
                H.add_edge(u, v, **d)
        types = {n: d.get("type") for n, d in H.nodes(data=True)}
        beds = [n for n, t in types.items() if t == "bedroom"]
        baths = [n for n, t in types.items() if t == "bathroom"]
        fds = [n for n, t in types.items() if t == "front_door"]
        liv = [n for n, t in types.items() if t == "living"]
        kit = [n for n, t in types.items() if t == "kitchen"]
        rs = []
        # 1. front door
        for fd in fds:
            if any(
                types[v] in ("bedroom", "bathroom") and G[fd][v].get("type") in check_fd_edge_types
                for v in G.neighbors(fd)
            ):
                rs.append("fd")
                break
        if start_mode == "fd_then_liv":
            starts = fds if fds else (liv or kit)
        elif start_mode == "liv_then_fd":
            starts = liv if liv else (kit or fds)
        elif start_mode == "shared":
            starts = liv + kit
            if not starts:
                starts = fds
        elif start_mode == "all_starts":
            starts = liv + kit + fds

        def reach(avoid):
            sub = H.subgraph([n for n in H.nodes() if n not in avoid])
            s = set()
            for st in starts:
                if st in sub:
                    s.update(nx.node_connected_component(sub, st))
            return s

        if starts:
            r_all = reach(set())
            core = [n for n, t in types.items() if t in ("bedroom", "bathroom", "living", "kitchen")]
            if any(n not in r_all for n in core):
                rs.append("unreach")
            if len(beds) >= 2:
                r_nb = reach(set(beds))
                if not any(b in r_nb for b in baths):
                    rs.append("no_cbath")
            for b in beds:
                if b not in reach(set(beds) - {b}):
                    rs.append("bed_gate")
                    break
        ok = not rs
        if ok:
            passes += 1
        else:
            fails += 1
            for r in rs:
                reasons[r] += 1
        if ok != ref_circ[p["id"]]:
            mis += 1
    print(f"  edges={sorted(edge_types)} start={start_mode} fd_edges={sorted(check_fd_edge_types)}: "
          f"pass={passes} fail={fails} mis={mis} reasons={dict(reasons)}")

all4 = {"via_door", "direct", "adjacency", "via_window"}
no_win = {"via_door", "direct", "adjacency"}
for et in [all4, no_win]:
    for sm in ["fd_then_liv", "liv_then_fd", "shared"]:
        test_circ(et, sm, et)
test_circ(all4, "shared", no_win)
test_circ(no_win, "shared", all4)

print("\n=== INSPECTING EGRESS SAMPLES ===")
def get_polys(g):
    if g is None or g.is_empty:
        return []
    return [x for x in g.geoms if x is not None and not x.is_empty] if hasattr(g, "geoms") else [g]

for pid in [14433, 14926, 14877, 16969, 3796, 704238]:
    p = by_id[pid]
    ref = ref_egr[pid]
    G = p["graph"]
    inner = p.get("inner")
    balc = p.get("balcony")
    wins = get_polys(p.get("window"))
    doors = get_polys(p.get("door"))
    print(f"id={pid} ref_without={ref['bedrooms_without']} ref_pass={ref['pass']}")
    for n, d in sorted(G.nodes(data=True)):
        if d.get("type") != "bedroom":
            continue
        bg = d["geometry"]
        nbrs = [(v, G[n][v].get("type"), G.nodes[v].get("type")) for v in G.neighbors(n)]
        nw_touch = sum(1 for w in wins if w.intersects(bg.buffer(1.0)))
        nw_ext = sum(1 for w in wins if w.intersects(bg.buffer(1.0)) and inner is not None and w.intersects(inner.boundary.buffer(1.0)))
        nw_ext_strict = sum(1 for w in wins if w.intersects(bg.buffer(1.0)) and inner is not None and not inner.contains(w))
        nd_touch = sum(1 for w in doors if w.intersects(bg.buffer(1.0)))
        print(f"  {n}: nbrs={nbrs} win_touch={nw_touch} win_on_inner_bdry={nw_ext} win_not_in_inner={nw_ext_strict} door_touch={nd_touch}")
