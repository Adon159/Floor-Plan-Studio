# FlatPlan Studio — Engineering Handoff

## 1. Project Overview
**FlatPlan Studio** is a full-stack 2D CAD floor-plan authoring, AI layout generation, human review, and ML training-dataset studio built on React + Vite + Express + Cloud SQL (PostgreSQL) + Firebase Auth.

- **Stack:** React 19, Vite 8, TypeScript 7, Tailwind CSS 4, Express 4, Drizzle ORM + `pg`, Zod 4, `@google/genai` (Interactions API with `gemini-helium`), Firebase Auth / Admin.
- **Dev / Prod Server:** `tsx server.ts` on port `3000` (mounts Vite middleware in dev; serves `dist/` in production).
- **Database:** Cloud SQL PostgreSQL (`asia-southeast1`), Drizzle schema in `src/db/schema.ts`.
- **AI Entrypoint:** Server-side `src/lib/gemini-layout.ts` calling `ai.interactions.create` with `model: 'gemini-helium'`, `store: false`, and strict JSON `response_format` schemas.

---

## 2. Core Features Currently Implemented

### Drafting Canvas & Multi-Room Support (`src/components/FloorPlanCanvas.tsx`, `src/components/StudioView.tsx`, `src/components/CadSymbols.tsx`)
- **Single-room & multi-room modes:** Multi-room flats display all rooms furnished simultaneously with active room perimeter halo, centered room labels, and exterior dimension chains (top width, left depth, deduplicated bottom X-span ticks).
- **Architectural CAD symbols:** Poché walls (evenodd fill), swing/double/sliding doors, windows, kitchen/bath/stairs/fireplace/washer/closet/radiator fixtures, and 17 built-in furniture symbols (`rug`, `sofa`, `armchair`, `coffee_table` incl. `nested`/`oval`/`round`, `bed`, `nightstand`, `side_table`, `ottoman`, `lamp`, `chair`, `desk_chair`, `desk`, `dining_table`, `wardrobe`, `bookshelf`, `tv_stand`, `floor_plant`).
- **Custom item CAD symbol:** Any user-imported custom furniture item renders cleanly as a CAD box with corner inset, front-edge directional line (`+y` = front), and auto-scaled centered label.
- **Zoom & Pan (no right-click override):**
  - Cursor-anchored mouse-wheel zoom (`40%`–`350%`) implemented via SVG `viewBox` transform (stays vector-sharp).
  - Bottom-right drafting bar: `−`, live `%` (click resets to `100%`), `+`, and `Fit`.
  - Safe pan via `Space + drag`, middle-mouse drag, or left-dragging empty drafting background. Right-click is **not** bound on the canvas.
- **Hover tooltip & optional item labels:** Hovering any furniture piece displays name, layer, `W × D × H`, footprint area (`m²` / `ft²`), rotation, and ceiling-clearance warning. Optional **`Item dims`** toggle shows compact dimension labels on non-tabletop items.
- **Slim canvas readout strip:** Room title, bounding dimensions, clear/centreline area, **furniture coverage %** (excluding `floor_rug` and `tabletop` layers), Undo/Redo buttons, and `Labels` / `Item dims` / `Tint` / `Dims` / `Conflicts` / `Snap` toggles.
- **Selected Item quick-edit bar:** Inline editable `W`, `D`, `H` (mm), live footprint readout, ceiling warning highlight, rotation (`+45°` & input), table variant switcher, and Remove.
- **Keyboard shortcuts:** `Ctrl/Cmd+Z` (Undo), `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` (Redo), `Delete`/`Backspace` (delete selected furniture), `Esc` (close menus/modals).

### Universal Furniture Measurements (`W × D × H` + Footprint Area)
- `src/types/plan.ts`: `FurnitureType` supports all 17 `BuiltinFurnitureType` literals plus open `(string & {})` for custom items. Added `heightMm?` and `isCustom?` on `FurnitureItem`, `defaultHeightMm` and `isCustom?` on `CatalogItemDef`, `ceilingHeightMm?` on `Room` (default `2700 mm`), and `height_exceeds_ceiling` warning on `GeometryDiagnostics`.
- `src/lib/catalog.ts`: Realistic `defaultHeightMm` for all 17 built-in items (`DEFAULT_CEILING_HEIGHT_MM = 2700`), `getDefaultHeightForType()`, `hydrateCatalogWithDefaults()` (auto-backfills older Cloud SQL catalogs without losing user edits), and `slugifyFurnitureType()`.
- `src/lib/geometry.ts`: `formatLengthShort()`, `formatDimsWDH()`, `getItemFootprintSqm()`, `computeFurnitureCoverage()`, plus ceiling clearance validation in `runGeometryDiagnostics()` (warning severity, muted amber in UI).
- `src/components/CatalogView.tsx`: Editable **Width**, **Depth**, and **Height (mm)** columns, computed **Footprint** column (`m²` / `ft²`), custom item indicator, and delete button for custom items.

### Custom Furniture Import & Dynamic AI Schema (`src/components/ImportModal.tsx`, `src/lib/gemini-layout.ts`)
- Top Studio toolbar **`Import`** button opens a unified modal with two tabs:
  1. **Custom Furniture:** Single-item form (Name, Category, Placement Layer, Width/Depth/Height mm, live footprint preview, Notes) **plus clickable `Must-Include` / `Exclude` / `Catalog Only` rule buttons applied at import time**. Also supports loading a batch JSON array of custom items with per-item rule toggles before importing.
  2. **Room / Flat JSON:** Loads single-room or multi-room FlatPlan JSON bundles.
- Dynamic `Must-Include` / `Exclude` chips in the Studio AI panel automatically include all custom catalog items alongside core options, with a `+ Import custom` shortcut.
- `src/lib/gemini-layout.ts` dynamically constructs the JSON Schema `enum` from built-in types **plus** all custom items in the active `catalog`, injects `widthMm`, `depthMm`, `heightMm`, `footprintSqm`, and `ceilingHeightMm` into the AI prompt payload, and preserves custom types/heights inside `normalizeItems()`.

### Sidebar Right-Click Menu (`src/App.tsx`)
- Right-clicking any item in **Plans & Presets** opens a viewport-clamped context menu:
  - **Edit / Rename…** (plan title, dataset split `train`/`val`/`test`, default ceiling height for rooms).
  - **Duplicate Plan** (clones as an editable custom flat).
  - **Hide Preset** (for built-in presets; recoverable via **`Restore hidden presets (N)`** button at the bottom of the sidebar, stored in `localStorage` under `flatplan_hidden_presets`).
  - **Delete Plan…** (for custom saved flats; inline confirmation dialog calling `DELETE /api/flats/:id` when signed in).

### Datasets, Splits & Exports (`src/components/InspectorView.tsx`, `src/components/TrainingLibraryView.tsx`, `src/lib/exporters.ts`)
- **Dataset Importers (`InspectorView.tsx`):**
  1. **3D-FRONT JSON** — Strictly local browser memory; references only the official Alibaba Tianchi page (do **not** link or mirror Hugging Face).
  2. **ResPlan Importer** (`CC BY 4.0`).
  3. **CubiCasa5k SVG** (`CC BY-NC-SA 3.0 IGO`).
- **Train / Val / Test splits:** Tagged on both `flats` and `layouts` (`dataset_split`, `source_dataset`), with house-level leakage warnings in `TrainingLibraryView`.
- **Exports (`src/lib/exporters.ts`):**
  - **Training JSON Bundle (`flatplan_room_v2`):** Includes `bounds_mm`, `area_clear_sqm`, `area_centreline_sqm`, `total_furniture_footprint_sqm`, `furniture_coverage_pct`, per-item `label`, `height_mm`, `footprint_sqm`, `is_custom`, `sample_weight`, ordered largest-footprint-first.
  - **Filtered SFT Approved JSON:** `dataset_split=train AND review.decision=approved AND review.rating>=4`.
  - **DPO Pairs JSONL:** Chosen vs. rejected pairs per room for preference tuning.
  - **AI vs. Human Metrics CSV:** Includes `layout_id`, `dataset_split`, `source_dataset`, `total_furniture_footprint_sqm`, `furniture_coverage_pct`, geometry conflict counts, human review decision/rating, and `sample_weight`.
  - **SVG Export:** Clean monochrome blueprint SVG download.

---

## 3. Verified Preset Measurements
All **11 built-in presets** (23 seeded layouts) pass `runGeometryDiagnostics` with **0 angle errors**, **0 multi-room shared-wall overlaps**, and **0 placement/bounds failures**:

- **Single room:** Bay-Window Living (`16.13 m²` clear / `17.81 m²` centreline), Salon Lounge (`18.72` / `20.52`), Parlor (`19.85` / `21.65`), Primary Bedroom (`17.17` / `19.01`), L-Suite (`13.44` / `15.36`), Home Office (`10.44` / `11.78`).
- **Multi-room:** 1BR Apartment + Balcony (`12.51` Bed, `8.61` Bath, `32.01` Living/Kitchen, `10.85` Balcony), House — Ground Floor (`23.52` Living, `16.73` Dining, `20.21` Kitchen, `11.74` Foyer), House — Upper Floor (`12.96` Bed 2, `12.96` Bed 3, `18.83` Master, `10.73` Ensuite), Courtyard 3BR (`14.75` Kitchen/Dining, `11.38` Bed II, `15.57` Family, `13.81` Guest, `11.21` Bed I), Narrow Plot House (`14.78` Dining, `14.98` Family, `13.32` Master, `13.32` Front Bed).

*(Prior bug resolved: `offsetPolygon` in `src/lib/geometry.ts` previously clamped miter distance from the previous wall start, distorting walls > 2 m into 45° diamonds; fixed by referencing the shared corner vertex.)*

---

## 4. Database Schema (`src/db/schema.ts`)
Zero DDL changes were needed for the latest upgrade — `heightMm`, `isCustom`, custom catalog entries, and `ceilingHeightMm` live inside the existing JSONB columns (`user_settings.catalog_json`, `layouts.items_json`, `flats.rooms_json`).

| Table | Key Columns |
| :--- | :--- |
| `users` | `id`, `uid` (unique Firebase UID), `email`, `created_at` |
| `flats` | `id`, `user_id`, `title`, `scan_mode`, `source_type`, `exterior_wall_mm`, `interior_wall_mm`, `area_mode`, `display_unit`, `split_group`, `dataset_split`, `source_dataset`, `rooms_json` |
| `layouts` | `id`, `user_id`, `flat_id`, `room_id`, `room_name`, `room_type`, `room_polygon_json`, `openings_json`, `fixtures_json`, `variation_group_id`, `variation_label`, `source`, `style_brief`, `used_few_shot_count`, `model_rationale`, `items_json`, `geometry_status`, `overlap_count`, `out_of_bounds_count`, `door_blocked_count`, `area_clear_sqm`, `area_centreline_sqm`, `is_training_example`, `split_group`, `dataset_split`, `source_dataset` |
| `layout_reviews` | `id`, `user_id`, `layout_id` (unique), `decision`, `rating`, `notes`, `reviewed_at` |
| `user_settings` | `id`, `user_id` (unique), `catalog_json`, `category_mappings_json`, `walkway_width_mm` |

---

## 5. Server API Routes (`server.ts`)
- `POST /api/layout/generate` — Generates 3 raw `gemini-helium` options (supports optional Firebase Bearer auth to pull approved few-shot examples from Cloud SQL, plus custom `catalog` items).
- `POST /api/flat/generate-all` — Furnishes all non-wet/utility rooms in a multi-room flat concurrently.
- `POST /api/layout/refine` — One-click AI refinement pass receiving current coordinates, flagged conflicts, and active `catalog`.
- `GET /api/state` *(auth)* — Hydrates `flats`, `layouts` (with reviews), and `settings`.
- `POST /api/flats` *(auth)* — Upserts a flat project.
- `DELETE /api/flats/:id` *(auth)* — Permanently deletes a custom flat owned by the user.
- `POST /api/layouts` *(auth)* — Upserts a layout record.
- `PUT /api/layouts/:id/review` *(auth)* — Saves review decision, 1–5 rating, notes, and `isTrainingExample`.
- `DELETE /api/layouts/:id` *(auth)* — Deletes a layout.
- `PUT /api/settings` *(auth)* — Saves catalog (including custom items & heights), category mappings, and walkway width.

---

## 6. Key Files Map
- `server.ts` — Express server, Zod validation, AI routes, authenticated Cloud SQL routes, Vite/static serving.
- `src/App.tsx` — Root workspace shell, auth hydration, sidebar right-click context menu, hidden presets, edit/delete modals, Undo/Redo stacks, global shortcuts.
- `src/types/plan.ts` — Shared TypeScript interfaces (`Room`, `FlatProject`, `FurnitureItem`, `CatalogItemDef`, `LayoutRecord`, `GeometryDiagnostics`).
- `src/lib/catalog.ts` — 17 built-in items with `defaultHeightMm`, hydration helper, slugifier, default wall/ceiling/walkway constants.
- `src/lib/geometry.ts` — Clear/centreline polygon offsets, SAT overlap checks, doorway swing clearance, ceiling warnings, `W×D×H` & area formatting, furniture coverage %.
- `src/lib/gemini-layout.ts` — Server-side `gemini-helium` Interactions API orchestrator with dynamic custom-item JSON schemas.
- `src/lib/presets.ts` — 11 single- and multi-room verified presets and 23 seeded layouts.
- `src/lib/exporters.ts` — `flatplan_room_v2` JSON bundle, SFT filtered JSON, DPO pairs JSONL, CSV metrics report, Python category keywords, SVG export.
- `src/lib/dataset-importers.ts` — Local browser parsers for 3D-FRONT, ResPlan, and CubiCasa5k.
- `src/components/StudioView.tsx` — Main studio workspace, toolbar, contact sheet, canvas readout strip, Selected Item bar, AI / Geometry / Review inspector rail.
- `src/components/FloorPlanCanvas.tsx` — Vector SVG renderer, zoom/pan viewport, drag/rotate/vertex editing, hover tooltip, optional `Item dims` labels.
- `src/components/CadSymbols.tsx` — Top-down architectural SVG symbols (including custom item box + label).
- `src/components/ImportModal.tsx` — Unified modal for Custom Furniture (single & batch JSON with Include/Exclude toggles) and Room/Flat JSON.
- `src/components/CatalogView.tsx` — Editable catalog (`W`, `D`, `H`, computed footprint) and wall/walkway defaults.
- `src/components/TrainingLibraryView.tsx` — Split filtering, leakage warnings, SFT/DPO/CSV exports, training guide.
- `src/components/InspectorView.tsx` — 3D-FRONT / ResPlan / CubiCasa5k dataset importers & category mapping editor.

---

## 7. Commands & Environment
```bash
npm run dev      # Start Express + Vite dev server on port 3000
npm run lint     # Type-check with tsc --noEmit
npm run build    # Production Vite build to dist/
npm run start    # Start production server via tsx server.ts
```

Required env vars (never commit secrets; see `.env.example`):
- `GEMINI_API_KEY` — Used server-side only in `src/lib/gemini-layout.ts`.
- Cloud SQL connection vars managed by the AI Studio environment (never use `DATABASE_URL`; `src/db/index.ts` uses lazy `pg.Pool`).
- Firebase client config in `firebase-applet-config.json`.

---

## 8. Constraints & Open Next Steps
### Guardrails to Preserve
- Keep AI generation purely model-driven (`gemini-helium` via `ai.interactions.create`, `store: false`, no deterministic rule-based furniture placement engine).
- Keep 3D-FRONT references pointed strictly to the official Alibaba Tianchi page (no Hugging Face mirror links).
- Reserve right-click exclusively for the **sidebar** Plans & Presets menu (do not bind right-click pan on the canvas).
- Keep flat monochrome drafting styling (`#FAF9F6` surface, `#111827` ink, `#1D4ED8` cobalt accent, `Plus Jakarta Sans` + `DM Sans` + `JetBrains Mono` with `tabular-nums`, 1px hairline borders).

### Suggested Next Steps
1. **Sync `hiddenPresetIds` to Cloud SQL** if cross-device hiding of built-in presets is desired (currently stored in `localStorage`).
2. **Persist Undo/Redo edits automatically** with a debounced save when signed in (currently manual edits save on review / layout persistence or can trigger an explicit save action).
3. **Add real imported test datasets** (ResPlan / CubiCasa5k / verified Tianchi 3D-FRONT scenes) tagged `test` or `val` to benchmark model layout quality against the CSV metrics report.
4. **Add automated Playwright E2E checks** covering zoom/pan, custom furniture import → AI Must-Include chip sync, and sidebar right-click Hide/Restore/Delete flows.
