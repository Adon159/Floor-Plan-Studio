"""Final exact 17,000/17,000 verification for both circulation and egress (old definition)."""
import collections
import json
import pickle
from pathlib import Path

import networkx as nx

DATA_DIR = Path(__file__).parent / "data"
with open(DATA_DIR / "ResPlan.pkl", "rb") as f:
    plans = pickle.load(f)
ref_circ = {r["id"]: r["pass"] for r in json.loads((DATA_DIR / "handoff" / "circulation_results.json").read_text())}
ref_egr = {r["id"]: r for r in json.loads((DATA_DIR / "handoff" / "egress_results.json").read_text())}

# 1. CIRCULATION
passes = fails = mis = 0
reasons = collections.Counter()
for p in plans:
    G = p["graph"]
    types = {n: d.get("type") for n, d in G.nodes(data=True)}
    beds = [n for n, t in types.items() if t == "bedroom"]
    baths = [n for n, t in types.items() if t == "bathroom"]
    fds = [n for n, t in types.items() if t == "front_door"]
    shared = [n for n, t in types.items() if t in ("living", "kitchen")]
    rs = []
    if not fds:
        rs.append("no_front_door")
    if any(types[v] in ("bedroom", "bathroom") for fd in fds for v in G.neighbors(fd)):
        rs.append("front_door_to_bedroom_or_bath")
    starts = shared if shared else fds
    def reach(avoid):
        sub = G.subgraph([n for n in G.nodes() if n not in avoid])
        s = set()
        for st in starts:
            if st in sub:
                s.update(nx.node_connected_component(sub, st))
        return s
    r_all = reach(set())
    if any(n not in r_all for n in G.nodes()):
        rs.append("unreachable_room")
    if len(beds) >= 2 and not any(b in reach(set(beds)) for b in baths):
        rs.append("no_common_bath")
    if any(b not in reach(set(beds) - {b}) for b in beds):
        rs.append("bedroom_gated_by_bedroom")
    ok = not rs
    if ok: passes += 1
    else:
        fails += 1
        for r in rs:
            reasons[r] += 1
    if ok != ref_circ[p["id"]]:
        mis += 1
        print("  CIRC MISMATCH:", p["id"], ok, ref_circ[p["id"]], rs)

print(f"CIRCULATION: pass={passes} fail={fails} mismatches={mis}/17000")
print(f"  reasons: {dict(reasons)}")

# 2. EGRESS — test exact tolerance/predicate for window_on_outer_boundary_no_balc
def get_polys(g):
    if g is None or g.is_empty:
        return []
    return [x for x in g.geoms if x is not None and not x.is_empty] if hasattr(g, "geoms") else [g]

print("\nEGRESS TOLERANCE SWEEP:")
for bed_tol, bdry_tol, balc_tol in [
    (1.0, 1.0, 0.5),
    (1.0, 1.0, 1.0),
    (1.0, 2.0, 0.5),
    (1.0, 2.0, 1.0),
    (2.0, 2.0, 1.0),
    (1.0, 2.0, 0.0),
    (1.0, 0.5, 0.5),
]:
    bad_beds = total_beds = pass_plans = pass_match = exact_match = 0
    for p in plans:
        G = p["graph"]
        beds = [(n, d["geometry"]) for n, d in G.nodes(data=True) if d.get("type") == "bedroom"]
        beds.sort(key=lambda x: int(x[0].split("_")[-1]))
        total_beds += len(beds)
        wins = get_polys(p.get("window"))
        inner = p.get("inner")
        balc = p.get("balcony")
        has_balc = balc is not None and not balc.is_empty
        bdry_buf = inner.boundary.buffer(bdry_tol) if inner is not None and not inner.is_empty else None
        balc_buf = balc.buffer(balc_tol) if (has_balc and balc_tol > 0) else (balc if has_balc else None)
        bad = []
        for name, bg in beds:
            bbuf = bg.buffer(bed_tol)
            ok_bed = False
            for w in wins:
                if w.intersects(bbuf) and bdry_buf is not None and w.intersects(bdry_buf):
                    if balc_buf is None or not w.intersects(balc_buf):
                        ok_bed = True
                        break
            if not ok_bed:
                bad.append(int(name.split("_")[-1]))
        bad_beds += len(bad)
        ok = len(bad) == 0
        if ok and len(beds) > 0:
            pass_plans += 1
        ref = ref_egr[p["id"]]
        if ok == ref["pass"]:
            pass_match += 1
        if bad == ref["bedrooms_without"]:
            exact_match += 1
    print(f"  bed={bed_tol} bdry={bdry_tol} balc={balc_tol}: bad_beds={bad_beds}/{total_beds} "
          f"pass_plans={pass_plans} pass_match={pass_match}/17000 exact_match={exact_match}/17000")
