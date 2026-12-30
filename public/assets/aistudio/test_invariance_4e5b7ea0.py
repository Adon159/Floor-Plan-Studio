"""Flags must not change under rotation or mirroring. Usage: python3 -I test_invariance.py plans.json"""
import json, sys, os
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import wallrule as w
T = {'rot90': lambda p: [-p[1], p[0]], 'rot180': lambda p: [-p[0], -p[1]],
     'rot270': lambda p: [p[1], -p[0]], 'mirror': lambda p: [-p[0], p[1]]}
def move(P, f):
    m = lambda poly: [f(p) for p in poly]
    return {'rooms': {t: [m(q) for q in v] for t, v in P['rooms'].items()},
            'walls': [m(q) for q in P['walls']], 'front_door': m(P['front_door']),
            'openings': [{'points': m(o['points'])} for o in P['openings']],
            'segments': [m(s) for s in P['segments']]}
plans = json.load(open(sys.argv[1]))
base = {k: [w.classify(P, s)[0] for s in P['segments']] for k, P in plans.items()}
n = sum(map(len, base.values()))
for name, f in T.items():
    diff = sum(a != w.classify(Q, s)[0] for k, P in plans.items()
               for Q in [move(P, f)] for a, s in zip(base[k], Q['segments']))
    print(f'{name}: {diff} of {n} pieces changed')
