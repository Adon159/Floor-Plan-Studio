"""Reproduce Section 5 circulation and egress counts and diff plan-by-plan against handoff JSONs."""
from __future__ import annotations

import collections
import json
import pickle
from pathlib import Path

import networkx as nx
from shapely.ops import unary_union

DATA_DIR = Path(__file__).parent / "data"
HANDOFF_DIR = DATA_DIR / "handoff"
PKL_PATH = DATA_DIR / "ResPlan.pkl"


def get_polys(geom):
    if geom is None or geom.is_empty:
        return []
    if hasattr(geom, "geoms"):
        return [g for g in geom.geoms if g is not None and not g.is_empty]
    return [geom]


def check_circulation(plan: dict, passable_types: set[str], treat_front_door_as_start: bool = True) -> tuple[bool, list[str]]:
    G = plan.get("graph")
    if G is None:
        return False, ["no_graph"]

    # Subgraph of real passable edges (never fallback)
    H = nx.Graph()
    for n, d in G.nodes(data=True):
        H.add_node(n, **d)
    for u, v, d in G.edges(data=True):
        t = d.get("type")
        if t in passable_types and t != "fallback":
            H.add_edge(u, v, **d)

    types = {n: d.get("type") for n, d in H.nodes(data=True)}
    bedrooms = [n for n, t in types.items() if t == "bedroom"]
    bathrooms = [n for n, t in types.items() if t == "bathroom"]
    front_doors = [n for n, t in types.items() if t == "front_door"]
    living = [n for n, t in types.items() if t == "living"]
    kitchen = [n for n, t in types.items() if t == "kitchen"]
    shared = living + kitchen

    reasons = []

    # 1. Front door opens to bedroom or bathroom
    for fd in front_doors:
        nbrs = list(H.neighbors(fd))
        if any(types[nbr] in ("bedroom", "bathroom") for nbr in nbrs):
            reasons.append("front_door_to_private")
            break

    # Starts for reachability
    if treat_front_door_as_start and front_doors:
        starts = front_doors
    else:
        starts = living or shared or front_doors

    # 4. Unreachable room (exclude balcony? test both in caller if needed)
    if starts:
        reachable_all = set()
        for s in starts:
            reachable_all.update(nx.node_connected_component(H, s))
        core_rooms = [n for n, t in types.items() if t in ("bedroom", "bathroom", "living", "kitchen")]
        if any(n not in reachable_all for n in core_rooms):
            reasons.append("unreachable_room")

    # Helper: reachable without entering other bedrooms (or any bedroom)
    def reachable_avoiding(avoid_nodes: set[str]) -> set[str]:
        valid = [n for n in H.nodes() if n not in avoid_nodes]
        sub = H.subgraph(valid)
        seen = set()
        for s in starts:
            if s in sub:
                seen.update(nx.node_connected_component(sub, s))
        return seen

    # 2. 2+ bedrooms and no common bath reachable without entering a bedroom
    if len(bedrooms) >= 2 and starts:
        r_no_bed = reachable_avoiding(set(bedrooms))
        if not any(b in r_no_bed for b in bathrooms):
            reasons.append("no_common_bath")

    # 3. Bedroom reached only through another bedroom
    if starts and bedrooms:
        for b in bedrooms:
            other_beds = set(bedrooms) - {b}
            r_no_other = reachable_avoiding(other_beds)
            if b not in r_no_other:
                reasons.append("bedroom_gated_by_bedroom")
                break

    return len(reasons) == 0, reasons


def run_circulation_audit(plans: list[dict], ref_circ: list[dict]):
    ref_map = {r["id"]: r["pass"] for r in ref_circ}
    print("=== CIRCULATION ===")
    for label, edge_types in [
        ("via_door+direct", {"via_door", "direct"}),
        ("via_door+direct+adjacency", {"via_door", "direct", "adjacency"}),
    ]:
        passes = 0
        fails = 0
        mismatches = []
        reason_counts = collections.Counter()
        for p in plans:
            ok, reasons = check_circulation(p, edge_types)
            if ok:
                passes += 1
            else:
                fails += 1
                for r in reasons:
                    reason_counts[r] += 1
            if ok != ref_map[p["id"]]:
                mismatches.append((p["id"], ok, ref_map[p["id"]], reasons))
        print(f"[{label}] pass={passes} fail={fails} mismatches_vs_ref={len(mismatches)}")
        print(f"  reasons: {dict(reason_counts)}")
        if mismatches:
            print(f"  sample mismatches: {mismatches[:5]}")


def check_egress_old(plan: dict, include_balcony_in_inside: bool, tol: float = 1.0, min_open_area: float = 0.0) -> tuple[int, list[int]]:
    """Old egress heuristic: a bedroom passes if a window or door on its boundary opens outside `inner`."""
    G = plan.get("graph")
    if G is None:
        return 0, []

    beds = [(n, d.get("geometry")) for n, d in G.nodes(data=True) if d.get("type") == "bedroom"]
    # Sort bedrooms by numeric suffix to match index order in egress_results.json
    def bed_idx(name: str) -> int:
        try:
            return int(name.split("_")[-1])
        except ValueError:
            return 0
    beds.sort(key=lambda x: bed_idx(x[0]))

    openings = get_polys(plan.get("window")) + get_polys(plan.get("door"))
    inner = plan.get("inner")
    if include_balcony_in_inside:
        balc = plan.get("balcony")
        if balc is not None and not balc.is_empty:
            inside_geom = unary_union([inner, balc]) if inner is not None and not inner.is_empty else balc
        else:
            inside_geom = inner
    else:
        inside_geom = inner

    wall = plan.get("wall")
    bad = []
    for name, bgeom in beds:
        if bgeom is None or bgeom.is_empty:
            bad.append(bed_idx(name))
            continue
        bbuf = bgeom.buffer(tol)
        has_ext = False
        for op in openings:
            if op.area < min_open_area:
                continue
            if not op.intersects(bbuf):
                continue
            # Check if opening touches outside of inside_geom (beyond wall)
            if inside_geom is not None and not inside_geom.is_empty:
                # Does any point near opening fall outside inside_geom and wall?
                outside_zone = op.buffer(tol)
                diff = outside_zone.difference(inside_geom)
                if wall is not None and not wall.is_empty:
                    diff = diff.difference(wall)
                if not diff.is_empty and diff.area > 0.1:
                    has_ext = True
                    break
        if not has_ext:
            bad.append(bed_idx(name))
    return len(beds), bad


def run_egress_audit(plans: list[dict], ref_egr: list[dict]):
    ref_map = {r["id"]: r for r in ref_egr}
    print("\n=== EGRESS (OLD DEFINITION) ===")
    for inc_balc in (True, False):
        for tol in (2.0, 5.0, 10.0, 14.0):
            total_beds = 0
            bad_beds = 0
            pass_plans = 0
            exact_matches = 0
            pass_matches = 0
            for p in plans:
                nb, bad = check_egress_old(p, include_balcony_in_inside=inc_balc, tol=tol)
                total_beds += nb
                bad_beds += len(bad)
                ok = len(bad) == 0
                if ok and nb > 0:
                    pass_plans += 1
                ref = ref_map[p["id"]]
                if ok == ref["pass"]:
                    pass_matches += 1
                if bad == ref["bedrooms_without"]:
                    exact_matches += 1
            print(
                f"[balc_inside={inc_balc} tol={tol}] "
                f"bad_beds={bad_beds}/{total_beds} ({100*bad_beds/total_beds:.1f}%) "
                f"pass_plans={pass_plans} "
                f"pass_match={pass_matches}/17000 exact_match={exact_matches}/17000"
            )


if __name__ == "__main__":
    print("Loading ResPlan.pkl and handoff JSONs...")
    with open(PKL_PATH, "rb") as f:
        plans = pickle.load(f)
    ref_circ = json.loads((HANDOFF_DIR / "circulation_results.json").read_text(encoding="utf-8"))
    ref_egr = json.loads((HANDOFF_DIR / "egress_results.json").read_text(encoding="utf-8"))

    run_circulation_audit(plans, ref_circ)
    run_egress_audit(plans, ref_egr)
