# Handoff: `resplan-checks`

Date: 2026-12-31. Read all of this before writing code.

## 1. Goal & Fixed Rules
Take a vector floor plan, run objective checks, then a learned model for what checks cannot judge, and report `issue, rooms, evidence, fix`. Checks and model output stay visibly separate; the model never overrides a check.

- **No more hand labelling.** Do not plan any step that needs it.
- **Dataset hygiene:** Keep `ResPlan.pkl` (~300 MB) and all dataset files in `data/` (gitignored). Never commit or redistribute datasets; attribute ResPlan per `LICENSE` and respect `TAKEDOWN.md`.
- **Exterior wall definition:** A wall exposed to a balcony or to empty/open space. Touching a balcony at one end is not exposure.
- **Orientation invariance:** Never define anything as top, left, etc.
- **Splits:** Use `split.json` (`train: 13,053`, `val: 1,632`, `test: 1,632`). Exclude the `683` `augmented` plans (no mapping to originals). Note README mentions `154` of `1,632` test plans have a near-duplicate in train.
- **Graph edges:** Exclude `fallback` edges (never real connections).
- **Unmeasured quantities:** Report `unmeasured`, never guess (e.g., opening size and sill height in 2D data).
- **Code citations:** Leave **BNBC 2020 Section 2.5.3.2** and **500 × 600 mm** out of all outputs until verified against the official code text.
- **Blind plans (`3784`, `13832`, `13683`, `6020`, `12180`):** Diagnostic only (already seen), never a clean test. Do not tune on them and call them a test.

## 2. Project Contents (in this zip)
- `.gitignore` — excludes `data/`, `.venv/`, `__pycache__/`, `*.pyc`, `*.pkl`, `*.zip`, `.ipynb_checkpoints/`.
- `wallrule.py` — pure-Python exterior-wall exposure classifier (15 samples, march out past solids).
- `test_invariance.py` — verifies rotation (`rot90`/`rot180`/`rot270`) and `mirror` invariance.
- `inspect_pkl.py` — pickle global opcode audit + schema/node/edge/split summary for `ResPlan.pkl`.
- `reproduce_checks.py` — initial reproduction script for Section 5 circulation & egress counts.
- `diagnose_rules.py` — diagnostic script comparing circulation edge/start variants and egress samples.
- `verify_exact_repro.py` — exact `17,000 / 17,000` circulation verification + egress tolerance sweep.
- `handoff.md` — this file.

Excluded from the zip (place locally inside `data/` before running scripts):
- `data/` (`ResPlan.pkl`, `split.json`, `resplan_utils.py`, `README.md`, `LICENSE`, `TAKEDOWN.md`, `croissant.json`, `requirements.txt`, `ResPlan_demo.ipynb`)
- `data/handoff/` (`plans.json`, `blind_rule_suggestions.json`, `circulation_results.json`, `egress_results.json`, `plan_ids.json`)
- `.venv/`

## 3. Environment Setup
`C:\Python314\python.exe` was a stale `py -0p` entry on the machine. The working environment was built with `uv` on Python 3.11.17:
```powershell
uv venv "d:\ML\Practice\resplan-checks\.venv" --python 3.11
uv pip install --python "d:\ML\Practice\resplan-checks\.venv\Scripts\python.exe" shapely numpy networkx
```
Installed versions used for verification: `shapely==2.2.0`, `numpy==2.4.6`, `networkx==3.6.1`.
Later for Model A: install `scikit-learn`, `torch`, `torch_geometric` (or train GNN on Colab GPU).

## 4. Verified Baseline Results

### ResPlan Release (`data/ResPlan.pkl`)
- Corrected **2026-07-28** build: **17,000** plans (`list` of dicts).
- Avg nodes/plan: **9.20**; avg edges/plan: **12.88**.
- Edge types: `via_door` **118,719**, `adjacency` **77,018**, `direct` **16,730**, `via_window` **6,554**.
- Plans with `fallback` edges: **0**.
- Node types: `bedroom` **40,756**, `bathroom` **40,413**, `balcony` **21,751**, `living` **16,999**, `front_door` **16,995**, `kitchen` **16,945**, `storage` **1,797**, `stair` **757**.
- `split.json` matches all 17,000 unique IDs (`0` missing in either direction).

### Section 4 — Exterior Walls (`wallrule.py`, `test_invariance.py`)
Verified at `min_share=0.5`:
- `12180`: human=13, old=18, new=17 (dropped `[22]`)
- `13683`: human=15, old=15, new=15
- `13832`: human=23, old=23, new=23
- `3784`: human=19, old=25, new=22 (dropped `[7, 10, 25]`)
- `6020`: human=17, old=19, new=17 (dropped `[11, 26]`)
- 20 dev plans: **37** dropped (`touches_balcony=True, faces_outside=False, new=False`), **360** kept (`232 + 71 + 57`).
- Invariance: **0 of 755** pieces changed across `rot90`, `rot180`, `rot270`, and `mirror`.
- Still needed: `exterior_labels*.json` exports to confirm piece-by-piece (not only counts).

### Section 5 — Circulation (`verify_exact_repro.py`)
- **Exact `17,000 / 17,000` match** (`0` mismatches vs `circulation_results.json`).
- **16,361 pass (96.2%) / 639 fail**.
- Overlapping failure reasons:
  - `front_door_to_bedroom_or_bath`: **321**
  - `no_common_bath`: **282** (281 + 1 on a plan missing `front_door`)
  - `bedroom_gated_by_bedroom`: **45** (44 + 1 on a plan missing `front_door`)
  - `no_front_door`: **5** (4 had no other failure reason; explains 16,365 → 16,361)
  - `unreachable_room`: **2** (includes `balcony_0` on plan `686`)
- **Important finding:** Reproducing the original run requires treating **all four** edge types (`via_door`, `direct`, `adjacency`, `via_window`) as passable. Excluding `via_window` caused 43 mismatches; excluding `adjacency` caused 5,425 mismatches. Decide explicitly whether the real circulation check should restrict passable edges to `{via_door, direct}` (or inspect the affected plans first).

### Section 5 — Egress, old definition (`verify_exact_repro.py`)
Reference (`egress_results.json`): **12,529 / 40,756** bedrooms without opening (31%), **8,996** passing plans.
- Reproduced with **window-only** on `inner.boundary` excluding balcony:
  - `balc_tol=0.0`: **12,432** bad / **9,056** pass (`pass_match=16,445/17,000`, `exact_match=16,007/17,000`).
  - `balc_tol=0.5`: **12,960** bad / **8,808** pass (`pass_match=16,673/17,000` = **98.1%**, `exact_match=16,428/17,000` = **96.6%**).
- Confirmed: the old run treated balconies as **inside** and ignored doors to balconies (e.g., plans `14433` and `14926`).

## 5. Next Steps (in order)
1. **Confirm exterior wall rule piece-by-piece** once `exterior_labels*.json` exports are provided.
2. **Fix wall splitting** (merge stubs/slivers into neighbouring walls — do not delete short pieces). Report results by **wall length** as well as piece count.
3. **Rerun egress** with the exterior-wall rule and report **two figures**:
   - opening onto open space
   - opening onto balcony only
   (Opening size and sill height stay `unmeasured`; no BNBC citation / 500×600 mm figure.)
4. **Tests (Section 6):**
   - Hand-written synthetic plans with known answers (ensuite+common bath, bedroom chain, interior bedroom, balcony-only bedroom, notched walls, shafts, stubs).
   - Invariance tests (rotation, mirror, scale, room order).
   - Geometry-vs-graph consistency tests (e.g. every `via_door` has a door on the shared wall).
   - Log inspection of ~20 random passes and failures per check (debugging, not labelling).
5. **Program & zoning checks:**
   - Program: room-type frequencies per bedroom count on `train` only; fail only missing kitchen/bath/bedroom.
   - Zoning: bed + clearance outside door swings (warning only; clearances in one config, reported at 2–3 values).
6. **Model A (room-type prediction, ResPlan Task 1):**
   - Hide target room types and any feature that encodes them (IDs like `bedroom_0`, fixture layers).
   - Ladder: majority class → gradient boosting on node features → GraphSAGE/GAT. **Keep the GNN only if it beats gradient boosting on val.**
   - Report macro-F1 and per-class recall (3 seeds). Tune and set class weights on `val` only; open `test` once at the end.
   - Compare with ResPlan README baselines after confirming setups match.
7. **Model B (plausibility scorer, after A):**
   - Real plans vs corrupted copies the rules cannot catch (swapped room types, rewired doors that still pass circulation), rotation-invariant, no editing artefacts.
   - Hold out one corruption family from training and report its AUC separately.
   - **State in every report:** this detects synthetic damage, **not** design quality.
8. **Report generator:** `issue, rooms, evidence, fix`, keeping checks and model output visibly separate. Ship it even if the models underperform.
