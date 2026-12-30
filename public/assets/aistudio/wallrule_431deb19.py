"""Exterior-wall rule: a wall piece is exterior if one side is EXPOSED to balcony or open space.
Pure Python. Usage: python3 -I wallrule.py plans.json blind_rule_suggestions.json"""
import json, sys, math

def inside(pt, poly):
    x, y = pt; c = False
    for i in range(len(poly)):
        (x1, y1), (x2, y2) = poly[i], poly[i-1]
        if (y1 > y) != (y2 > y) and x < (x2-x1)*(y-y1)/(y2-y1) + x1:
            c = not c
    return c

def region(pt, P, solids):
    for t, polys in P['rooms'].items():
        if any(inside(pt, q) for q in polys):
            return t
    if any(inside(pt, q) for q in solids):
        return 'wall'
    return 'empty'

def look(start, n, P, solids, step=0.5, limit=14.0):
    """March out from the centreline until we leave the wall; report what is there."""
    d = step
    while d <= limit:
        r = region((start[0]+n[0]*d, start[1]+n[1]*d), P, solids)
        if r != 'wall':
            return r
        d += step
    return 'wall'

def classify(P, seg, k=15, min_share=0.5):
    parts = [(a, b, math.hypot(b[0]-a[0], b[1]-a[1])) for a, b in zip(seg, seg[1:])]
    total = sum(p[2] for p in parts)
    if total == 0:
        return False, 0.0
    solids = P['walls'] + [o['points'] for o in P['openings']] + [P['front_door']]
    hits = {1: 0, -1: 0}
    for i in range(k):
        d = total*(0.1 + 0.8*i/(k-1))        # skip the junction ends
        for a, b, L in parts:
            if d <= L or (a, b, L) == parts[-1]:
                break
            d -= L
        if L == 0:
            continue
        f = d/L
        pt = (a[0]+(b[0]-a[0])*f, a[1]+(b[1]-a[1])*f)
        n = (-(b[1]-a[1])/L, (b[0]-a[0])/L)
        for side in (1, -1):
            if look(pt, (n[0]*side, n[1]*side), P, solids) in ('empty', 'balcony'):
                hits[side] += 1
    best = max(hits.values())/k
    return best >= min_share, best

if __name__ == '__main__':
    plans = json.load(open(sys.argv[1]))
    old = json.load(open(sys.argv[2]))
    human = {'12180': 13, '13683': 15, '13832': 23, '3784': 19, '6020': 17}  # counts from the blind scoring
    for share in (0.25, 0.5, 0.75):
        print('min_share', share)
        for pid, h in human.items():
            P = plans[pid]
            new = {i for i, s in enumerate(P['segments']) if classify(P, s, min_share=share)[0]}
            o = set(old[pid])
            print(f"  {pid}: human={h} old={len(o)} new={len(new)} new-not-old={sorted(new-o)} dropped={sorted(o-new)}")
    P20 = [k for k, v in plans.items() if not v.get('blind')]
    tally = {}
    for pid in P20:
        P = plans[pid]
        for i, s in enumerate(P['segments']):
            h = P['hints'][i]
            o = h['balcony'] or h['faces_outside']
            new = classify(P, s)[0]
            key = (bool(h['balcony']), bool(h['faces_outside']), new)
            tally[key] = tally.get(key, 0) + 1
    print('20 dev plans (touches_balcony, faces_outside, new_rule):')
    for k, v in sorted(tally.items()):
        print('  ', k, v)
