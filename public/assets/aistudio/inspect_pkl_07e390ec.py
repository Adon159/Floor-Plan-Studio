"""Safely inspect ResPlan.pkl globals before unpickling, then print schema & split summary."""
import collections
import json
import pickle
import pickletools
from pathlib import Path

DATA_DIR = Path(__file__).parent / "data"
PKL_PATH = DATA_DIR / "ResPlan.pkl"
SPLIT_PATH = DATA_DIR / "split.json"

def audit_pickle_globals(path: Path, max_bytes: int = 5_000_000):
    """Scan initial chunk for GLOBAL/STACK_GLOBAL instructions (heuristic safety check)."""
    globals_seen = set()
    with open(path, "rb") as f:
        data = f.read(max_bytes)
    try:
        for opcode, arg, pos in pickletools.genops(data):
            if opcode.name in ("GLOBAL", "INST"):
                globals_seen.add(arg)
    except ValueError:
        pass  # truncated buffer
    return sorted(globals_seen)

if __name__ == "__main__":
    print("Auditing pickle globals (first 5 MB)...")
    globs = audit_pickle_globals(PKL_PATH)
    for g in globs:
        print(" ", g)

    splits = json.loads(SPLIT_PATH.read_text(encoding="utf-8"))
    print("\nsplit.json keys & counts:")
    for k, v in splits.items():
        print(f"  {k}: {len(v)}")

    print("\nLoading ResPlan.pkl...")
    with open(PKL_PATH, "rb") as f:
        plans = pickle.load(f)

    print(f"Loaded {len(plans)} plans (type={type(plans).__name__})")
    p0 = plans[0]
    print("Sample plan[0] keys:", sorted(p0.keys()))
    print("Sample plan[0] id:", p0.get("id"))
    G0 = p0.get("graph")
    if G0 is not None:
        print(f"Sample graph: {type(G0).__name__}, nodes={G0.number_of_nodes()}, edges={G0.number_of_edges()}")
        print("  sample node attrs:", list(G0.nodes(data=True))[:4])
        print("  sample edge attrs:", list(G0.edges(data=True))[:4])

    edge_types = collections.Counter()
    node_types = collections.Counter()
    total_nodes = 0
    total_edges = 0
    ids_in_pkl = set()
    for p in plans:
        ids_in_pkl.add(p.get("id"))
        G = p.get("graph")
        if G is None:
            continue
        total_nodes += G.number_of_nodes()
        total_edges += G.number_of_edges()
        for _, attrs in G.nodes(data=True):
            node_types[attrs.get("type", "<none>")] += 1
        for _, _, attrs in G.edges(data=True):
            edge_types[attrs.get("type", "<none>")] += 1

    print(f"\nAcross all {len(plans)} plans:")
    print(f"  avg nodes/plan: {total_nodes/len(plans):.2f}")
    print(f"  avg edges/plan: {total_edges/len(plans):.2f}")
    print("  node types:", dict(node_types.most_common()))
    print("  edge types:", dict(edge_types.most_common()))
    print("  plans with fallback edge:", sum(
        1 for p in plans if p.get("graph") is not None and any(
            d.get("type") == "fallback" for _, _, d in p["graph"].edges(data=True)
        )
    ))
    print("  unique ids in pkl:", len(ids_in_pkl))
    all_split_ids = set().union(*[set(v) for v in splits.values()])
    print("  ids in pkl - split.json:", len(ids_in_pkl - all_split_ids))
    print("  ids in split.json - pkl:", len(all_split_ids - ids_in_pkl))
