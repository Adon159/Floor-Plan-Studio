import { useState } from 'react';
import { Upload, X } from 'lucide-react';
import type { CatalogItemDef, DisplayUnit, ZLayer } from '../types/plan.ts';
import { slugifyFurnitureType } from '../lib/catalog.ts';
import { formatArea, formatDimsWDH, getItemFootprintSqm } from '../lib/geometry.ts';
import type { ExtractedPhotoScanRoom, ParsedScanSummary } from '../lib/scan-types.ts';
import { LidarScanTab } from './LidarScanTab.tsx';

export type AiRuleChoice = 'none' | 'include' | 'exclude';

export interface ImportedCustomItemPayload {
  def: CatalogItemDef;
  rule: AiRuleChoice;
}

interface ImportModalProps {
  open: boolean;
  displayUnit: DisplayUnit;
  existingTypes: string[];
  onClose: () => void;
  onImportPlanJson: (file: File) => void;
  onImportCustomItems: (items: ImportedCustomItemPayload[]) => void;
  onImportScanSummary?: (summary: ParsedScanSummary) => void;
  onImportPhotoScan?: (room: ExtractedPhotoScanRoom) => void;
}

export function ImportModal({
  open,
  displayUnit,
  existingTypes,
  onClose,
  onImportPlanJson,
  onImportCustomItems,
  onImportScanSummary,
  onImportPhotoScan,
}: ImportModalProps) {
  const [tab, setTab] = useState<'furniture' | 'lidar' | 'plan'>('furniture');

  // Single custom furniture form
  const [label, setLabel] = useState('');
  const [category, setCategory] = useState<CatalogItemDef['category']>('Custom');
  const [widthMm, setWidthMm] = useState(1200);
  const [depthMm, setDepthMm] = useState(700);
  const [heightMm, setHeightMm] = useState(1400);
  const [layer, setLayer] = useState<ZLayer>('base');
  const [rule, setRule] = useState<AiRuleChoice>('include');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Batch JSON preview
  const [batchItems, setBatchItems] = useState<ImportedCustomItemPayload[]>([]);

  if (!open) return null;

  const previewSqm = getItemFootprintSqm(widthMm, depthMm);

  function uniqueType(baseLabel: string, used: Set<string>): string {
    const slug = slugifyFurnitureType(baseLabel);
    if (!used.has(slug)) {
      used.add(slug);
      return slug;
    }
    let idx = 2;
    while (used.has(`${slug}_${idx}`)) idx++;
    const next = `${slug}_${idx}`;
    used.add(next);
    return next;
  }

  function handleSaveSingle() {
    const trimmed = label.trim();
    if (!trimmed) {
      setError('Enter a name for the furniture item (for example, Gaming PC).');
      return;
    }
    if (widthMm < 50 || depthMm < 50 || heightMm < 10) {
      setError('Width and depth must be at least 50 mm, and height at least 10 mm.');
      return;
    }
    setError(null);
    const used = new Set(existingTypes);
    const type = uniqueType(trimmed, used);
    const def: CatalogItemDef = {
      type,
      label: trimmed,
      category,
      defaultWidthMm: Math.round(widthMm),
      defaultDepthMm: Math.round(depthMm),
      defaultHeightMm: Math.round(heightMm),
      defaultLayer: layer,
      defaultVariant: 'rect',
      isCoreCatalog: false,
      isPlaceholder: false,
      isCustom: true,
      notes: notes.trim() || 'Custom imported furniture item',
    };
    onImportCustomItems([{ def, rule }]);
    setLabel('');
    setNotes('');
    onClose();
  }

  function handleBatchFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const list: Array<Record<string, unknown>> = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.items)
            ? parsed.items
            : [parsed];
        const used = new Set(existingTypes);
        const mapped: ImportedCustomItemPayload[] = list
          .filter((raw) => raw && typeof raw === 'object')
          .map((raw) => {
            const name = String(raw.label ?? raw.name ?? raw.type ?? 'Custom Item').trim();
            const w = Math.max(50, Math.round(Number(raw.widthMm ?? raw.width_mm ?? raw.width ?? 600)));
            const d = Math.max(50, Math.round(Number(raw.depthMm ?? raw.depth_mm ?? raw.depth ?? 600)));
            const h = Math.max(10, Math.round(Number(raw.heightMm ?? raw.height_mm ?? raw.height ?? 750)));
            const rawLayer = String(raw.layer ?? raw.zLayer ?? raw.z_layer ?? 'base');
            const zLayer: ZLayer =
              rawLayer === 'floor_rug' || rawLayer === 'tabletop' || rawLayer === 'base'
                ? rawLayer
                : 'base';
            const rawRule = String(raw.rule ?? 'none');
            const nextRule: AiRuleChoice =
              rawRule === 'include' || rawRule === 'exclude' ? rawRule : 'none';
            const cat = String(raw.category ?? 'Custom') as CatalogItemDef['category'];
            const allowedCats: CatalogItemDef['category'][] = [
              'Seating',
              'Tables',
              'Bedroom',
              'Storage',
              'Work',
              'Layering',
              'Custom',
            ];
            return {
              def: {
                type: uniqueType(name, used),
                label: name,
                category: allowedCats.includes(cat) ? cat : 'Custom',
                defaultWidthMm: w,
                defaultDepthMm: d,
                defaultHeightMm: h,
                defaultLayer: zLayer,
                defaultVariant: 'rect',
                isCoreCatalog: false,
                isPlaceholder: false,
                isCustom: true,
                notes: String(raw.notes ?? `Imported from ${file.name}`),
              },
              rule: nextRule,
            };
          });
        if (mapped.length === 0) {
          setError('No valid furniture entries found in that JSON file.');
          return;
        }
        setError(null);
        setBatchItems(mapped);
      } catch (err) {
        setError(err instanceof Error ? `Invalid JSON: ${err.message}` : 'Could not read JSON file.');
      }
    };
    reader.readAsText(file);
  }

  function updateBatchRule(index: number, nextRule: AiRuleChoice) {
    setBatchItems((prev) =>
      prev.map((entry, idx) => (idx === index ? { ...entry, rule: nextRule } : entry)),
    );
  }

  function handleSaveBatch() {
    if (batchItems.length === 0) return;
    onImportCustomItems(batchItems);
    setBatchItems([]);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-lg border border-[#E6DDD0] bg-white text-xs text-[#2B2623] shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E6DDD0] px-5 py-3.5">
          <div>
            <h2 className="font-display text-sm font-semibold text-[#2B2623]">Import</h2>
            <p className="mt-0.5 text-[11px] text-[#6B6259]">
              Add custom furniture (with AI Include / Exclude rules) or load a Room / Flat JSON.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-[#6B6259] hover:bg-slate-100 hover:text-[#2B2623]"
            aria-label="Close import modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-3 border-b border-[#E6DDD0] bg-[#FAF6F0]/70 font-medium">
          <button
            onClick={() => {
              setTab('furniture');
              setError(null);
            }}
            className={`border-b-2 py-2.5 text-center transition-colors ${
              tab === 'furniture'
                ? 'border-[#C25E2A] bg-white text-[#C25E2A]'
                : 'border-transparent text-[#6B6259] hover:text-[#2B2623]'
            }`}
          >
            Custom Furniture
          </button>
          <button
            onClick={() => {
              setTab('lidar');
              setError(null);
            }}
            className={`border-b-2 py-2.5 text-center transition-colors ${
              tab === 'lidar'
                ? 'border-[#C25E2A] bg-white text-[#C25E2A]'
                : 'border-transparent text-[#6B6259] hover:text-[#2B2623]'
            }`}
          >
            LiDAR / Photos
          </button>
          <button
            onClick={() => {
              setTab('plan');
              setError(null);
            }}
            className={`border-b-2 py-2.5 text-center transition-colors ${
              tab === 'plan'
                ? 'border-[#C25E2A] bg-white text-[#C25E2A]'
                : 'border-transparent text-[#6B6259] hover:text-[#2B2623]'
            }`}
          >
            Room / Flat JSON
          </button>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[#8C3B31]">
              {error}
            </div>
          )}

          {tab === 'furniture' ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-[#4E463F]">Item Name</span>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g., Gaming PC, Treadmill, Piano"
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-3 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#4E463F]">Category</span>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as CatalogItemDef['category'])}
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  >
                    <option value="Custom">Custom</option>
                    <option value="Work">Work</option>
                    <option value="Seating">Seating</option>
                    <option value="Tables">Tables</option>
                    <option value="Storage">Storage</option>
                    <option value="Bedroom">Bedroom</option>
                    <option value="Layering">Layering</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[#4E463F]">Placement Layer</span>
                  <select
                    value={layer}
                    onChange={(e) => setLayer(e.target.value as ZLayer)}
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  >
                    <option value="base">Base (floor-standing)</option>
                    <option value="tabletop">Tabletop (on desk/table)</option>
                    <option value="floor_rug">Floor rug (underneath)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-[#4E463F]">Width (mm)</span>
                  <input
                    type="number"
                    min={50}
                    max={6000}
                    step={10}
                    value={widthMm}
                    onChange={(e) => setWidthMm(Number(e.target.value) || 0)}
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[#4E463F]">Depth (mm)</span>
                  <input
                    type="number"
                    min={50}
                    max={6000}
                    step={10}
                    value={depthMm}
                    onChange={(e) => setDepthMm(Number(e.target.value) || 0)}
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[#4E463F]">Height (mm)</span>
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    step={10}
                    value={heightMm}
                    onChange={(e) => setHeightMm(Number(e.target.value) || 0)}
                    className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                  />
                </label>
              </div>

              <div className="rounded-md border border-[#E6DDD0] bg-[#FBF8F3] px-3 py-2 font-mono text-[11px] tabular-nums text-[#6B6259]">
                {formatDimsWDH(widthMm, depthMm, heightMm, displayUnit)} · Footprint{' '}
                <span className="font-semibold text-[#2B2623]">
                  {formatArea(previewSqm, displayUnit)}
                </span>
              </div>

              {/* Clickable AI rule options at import time */}
              <div className="space-y-1.5">
                <span className="block font-medium text-[#4E463F]">
                  AI Prompt Option (apply during import)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['include', 'Must-Include', 'border-[#C25E2A] bg-[#C25E2A] text-white'],
                      ['exclude', 'Exclude', 'border-[#8C3B31] bg-[#8C3B31] text-white'],
                      ['none', 'Catalog Only', 'border-slate-900 bg-[#2B2623] text-white'],
                    ] as const
                  ).map(([val, text, activeClass]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setRule(val)}
                      className={`rounded-md border px-2.5 py-2 font-medium transition-colors ${
                        rule === val
                          ? activeClass
                          : 'border-[#D8CCB8] bg-white text-[#4E463F] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-[#4E463F]">Notes (optional)</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Dual-monitor desk tower setup"
                  className="w-full rounded-md border border-[#D8CCB8] bg-white px-3 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>

              <div className="flex items-center justify-between border-t border-[#E6DDD0] pt-3">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[#6B6259] hover:text-[#2B2623]">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Load batch furniture JSON…</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleBatchFile(file);
                      e.target.value = '';
                    }}
                  />
                </label>

                <button
                  type="button"
                  onClick={handleSaveSingle}
                  className="rounded-md bg-[#C25E2A] px-4 py-2 font-medium text-white hover:bg-[#A94E20]"
                >
                  Add Custom Item
                </button>
              </div>

              {/* Batch JSON staged list with inline Must-Include / Exclude toggles */}
              {batchItems.length > 0 && (
                <div className="space-y-2 border-t border-[#E6DDD0] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#2B2623]">
                      Staged JSON Items ({batchItems.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setBatchItems([])}
                      className="text-[#6B6259] hover:text-[#2B2623]"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="max-h-44 space-y-1.5 overflow-y-auto">
                    {batchItems.map((entry, idx) => (
                      <div
                        key={entry.def.type}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#E6DDD0] bg-[#FAF6F0]/70 px-3 py-2"
                      >
                        <div>
                          <div className="font-medium text-[#2B2623]">{entry.def.label}</div>
                          <div className="font-mono text-[10px] tabular-nums text-[#6B6259]">
                            {formatDimsWDH(
                              entry.def.defaultWidthMm,
                              entry.def.defaultDepthMm,
                              entry.def.defaultHeightMm,
                              displayUnit,
                            )}{' '}
                            · {formatArea(getItemFootprintSqm(entry.def.defaultWidthMm, entry.def.defaultDepthMm), displayUnit)}
                          </div>
                        </div>
                        <div className="inline-flex rounded border border-[#E6DDD0] bg-white text-[10px]">
                          {(
                            [
                              ['include', 'Include'],
                              ['exclude', 'Exclude'],
                              ['none', 'None'],
                            ] as const
                          ).map(([val, txt]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => updateBatchRule(idx, val)}
                              className={`px-2 py-1 font-medium ${
                                entry.rule === val
                                  ? val === 'include'
                                    ? 'bg-[#C25E2A] text-white'
                                    : val === 'exclude'
                                      ? 'bg-[#8C3B31] text-white'
                                      : 'bg-slate-800 text-white'
                                  : 'text-[#6B6259] hover:bg-[#FAF6F0]'
                              }`}
                            >
                              {txt}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveBatch}
                    className="w-full rounded-md bg-[#2B2623] px-4 py-2 font-medium text-white hover:bg-[#3A342F]"
                  >
                    Import All {batchItems.length} Staged Items
                  </button>
                </div>
              )}
            </>
          ) : tab === 'lidar' ? (
            <LidarScanTab
              displayUnit={displayUnit}
              onConfirmScanSummary={(summary) => {
                onImportScanSummary?.(summary);
                onClose();
              }}
              onConfirmPhotoExtraction={(room) => {
                onImportPhotoScan?.(room);
                onClose();
              }}
            />
          ) : (
            <div className="space-y-4">
              <p className="leading-relaxed text-[#6B6259]">
                Load a single-room or multi-room FlatPlan JSON bundle (including exported training bundles). Multi-room files switch automatically to Multi-Room view.
              </p>
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[#D8CCB8] bg-[#FBF8F3] px-6 py-10 text-center hover:border-[#C25E2A]">
                <Upload className="h-5 w-5 text-[#6B6259]" />
                <span className="mt-2 font-medium text-[#2B2623]">Choose Room / Flat JSON file</span>
                <span className="mt-1 text-[11px] text-[#6B6259]">
                  Accepts .json files generated by FlatPlan Studio
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onImportPlanJson(file);
                      onClose();
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
