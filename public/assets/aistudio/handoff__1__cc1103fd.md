# Handoff: Flat Scan to Interior Design

Last updated: 2026-12-28

Read this first. It says what exists, what has been verified, what has not, and what to do next.

---

## 1. Project goal

Scan a flat with an iPhone (LiDAR), turn the scan into a measured plan, and generate a furnished layout that looks like a designer's. The proof of concept covers one style (modern minimal), research and portfolio use only.

The core idea is that a model learns furniture placement from designer-made furnished rooms, rather than following hand-written rules.

## 2. Current status at a glance

| Part | Status |
|---|---|
| Architecture | Done. See `architecture-v2.md`. |
| Geometry pipeline (ingest, area, validation, plan contract) | Built. Tested on synthetic fixtures only. |
| Rules-based furniture engine | Built. A baseline only. It checks that items fit; it does not judge how good a layout looks. |
| SVG renderer, review UI, feedback store | Built. The UI runs headlessly. Not checked in a real browser. |
| Manual move checks | Built. Uses the same rules as placement. |
| 3D-FRONT converter (`tools/extract_3dfront.py`) | Written. Not run on real data. Field names are assumptions. |
| Training pipeline (`tools/train/`) | Written. Runs on synthetic data. Not run on real data or on Colab. |
| Trained model | **Does not exist yet.** |
| Designer-ranked or hand-drawn training data | **Not started.** The training data is 3D-FRONT (see section 5). |
| iPhone capture app | **Not built.** Needs a Mac or a tested cloud build. |
| Scan test (one room, Polycam or Magicplan, tape measure) | **Not done.** |
| iPhone model (LiDAR check) | **Unknown.** Needed. |

The "Geometry checks passed" label on the review screen means the geometry is valid. It does not mean the design is approved.

## 3. What is in the project

The project is `flat-design-reviewed.zip`. Its main folders:

- `src/flatdesign/`: the core package (schema, ingest, geometry, validate, catalog, engine, render, feedback, app).
- `tests/`: 28 tests, all passing. They cover geometry, validation, the rules engine, the renderer (golden file), the feedback store, and the manual-move checks.
- `tools/extract_3dfront.py`: converts 3D-FRONT scene JSON into one JSON file per room, split by house.
- `tools/train/`: the training pipeline. Files: `config.py`, `tokenizer.py`, `dataset.py`, `model.py`, `train.py`, `evaluate.py`, `make_synthetic_data.py`, and a `README.md` with Colab steps.
- `capture_ios/`: a stub only. See the separate handover.
- `GLOSSARY.md`, `README.md`: project terms and run instructions.

Other handover files in the outputs folder:
- `architecture-v2.md`: current architecture (supersedes `architecture.md`).
- `antigravity-handover.md`: the spec the project was built from.

## 4. How the training pipeline works

1. **Input:** designer-made rooms, converted to our JSON by `extract_3dfront.py`.
2. **Tokenizer** (`tokenizer.py`): each room becomes a sequence: room type, room size, then each furniture item (type, x, y, rotation) in designer order (largest footprint first), then an end token.
3. **Model** (`model.py`): a small causal transformer that predicts the next token.
4. **Training** (`train.py`): splits train and validation by house, saves a checkpoint each epoch to `latest.pt`, and keeps `best.pt`. Resumes from `latest.pt` after a disconnect.
5. **Evaluation** (`evaluate.py`): generates layouts for unseen test houses and scores them for furniture outside the room, overlaps, and type match against the designer's own layouts.

The model sees only room type and size. It does not see doors or windows.

## 5. Data source and license

- **Dataset:** 3D-FRONT, from the official Alibaba Tianchi page: https://tianchi.aliyun.com/specials/promotion/alibaba-3d-scene-dataset
- **License:** research and portfolio use only. No redistribution. Commercial use requires a separate agreement.
- **Do not use the Hugging Face mirror** (`huanngzh/3D-Front`) as the source. It redistributes the data, which the 3D-FRONT terms don't allow.
- **Keep the data out of the repository and out of shared folders.** `data/` is gitignored.
- **Do not publish trained checkpoints** if they could reproduce the dataset.
- **For commercial use later:** a written data agreement with a design studio, or a different source. No public furnished dataset found so far is both professionally designed and licensed for commercial use.

Alternatives checked:
- ResPlan: open license (CC BY 4.0), but floor plans only, no furniture.
- RPLAN: no furniture, and redistribution restricted.
- Structured3D: non-commercial, gated. Furniture annotations not confirmed.
- Objaverse and ABO: commercially usable 3D furniture models, but no room arrangements.

## 6. Known problems and open issues

1. **The converter is unverified.** Field names and the floor-outline format are assumptions. `inspect` must run on a real scene file before `extract` runs.
2. **The category mapping is unverified.** `CATEGORY_KEYWORDS` in `tokenizer.py` maps 3D-FRONT category names to our 15 catalog types. Check it against the real category names.
3. **Floor area is measured to the wall centrelines**, so it overstates usable floor area. Decision pending: centreline area or clear floor area.
4. **Placeholder values.** Catalog sizes, walkway width (900 mm), and wall thicknesses (100 mm interior, 200 mm exterior) are placeholders and must be verified before the rules engine is used for anything real.
5. **No baseline yet.** The rules engine has not been scored with the same metrics as the model.
6. **No door or window conditioning.** The model can place furniture across a doorway until this is added.
7. **Browser check.** The plan display (`st.html`) hasn't been checked in a real browser.
8. **Scan accuracy is unknown.** Published tests suggest ±1 to 5 cm per wall, with errors accumulating across rooms. Not tested here.
9. **Wall sizes, consent, and privacy** for scanning homes are not yet designed.

## 7. Decisions made

- Proof of concept first. One style: modern minimal.
- Generative 2D layout (furniture placement), not image redesign or retrieval.
- Furniture catalog: 15 movable types. Fixtures (toilets, sinks, kitchen counters) are part of the input plan, not generated.
- Input format: room outline plus room types and counts. Doors and windows come later.
- Training data: 3D-FRONT for research. Fallback: 50 hand-drawn examples. Not started.
- Capture: iPhone LiDAR. Existing apps (Polycam, Magicplan) for a comparison test. A native iOS app later if needed.
- Training runs on Google Colab with a GPU. Local PC has no space for the data.
- Validation label: "Geometry checks passed" / "Geometry checks failed".

## 8. Next steps, in order

1. **Get the official 3D-FRONT data** from the Tianchi page. Accept its license yourself. Download the house scene JSON files (skip the rendered images).
2. **Run the inspect step** on one house file:
   ```bash
   python tools/extract_3dfront.py inspect "<path to one house .json>"
   ```
   Send the output. Fix the converter's assumptions based on it.
3. **Check the category mapping** against the real category names in the data.
4. **Run the converter** on the full set. Check a few converted rooms by eye against their render images.
5. **Train on Colab** following `tools/train/README.md`. Use a GPU runtime. Checkpoints go to Google Drive.
6. **Evaluate** on test houses. Compare with the designer reference row in the report.
7. **Score the rules engine** with the same metrics, as a baseline.
8. **Add door and window conditioning** to the model.
9. **Scan test:** one room with Polycam or Magicplan, compared against a tape measure. Confirm the iPhone model supports LiDAR.
10. **Decide the capture build route** (borrowed or university Mac, or a tested cloud build).

## 9. How to run what exists

Local geometry pipeline and tests (from the project folder):
```bash
pip install -e . pytest
python -m pytest -q
streamlit run src/flatdesign/app.py
```

Training pipeline on synthetic data (smoke test only, not training data):
```bash
python -m tools.train.make_synthetic_data /tmp/synth_rooms
PYTHONPATH=. python -m tools.train.train --data_dir /tmp/synth_rooms --ckpt_dir /tmp/synth_ckpt --epochs 2
PYTHONPATH=. python -m tools.train.evaluate --data_dir /tmp/synth_rooms --ckpt /tmp/synth_ckpt/best.pt
```

Real data (after step 2 above): follow `tools/train/README.md`.

## 10. Do not

- Do not use the Hugging Face mirror of 3D-FRONT.
- Do not report results from the synthetic smoke test. Its layouts are random.
- Do not describe the rules engine as a learned model.
- Do not treat "Geometry checks passed" as design approval.
- Do not invent RoomPlan or 3D-FRONT field names. Verify against real files.
- Do not commit scans, personal data, or raw dataset files to the repository.
