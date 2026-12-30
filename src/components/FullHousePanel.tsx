import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Home, Sparkles } from 'lucide-react';
import type {
  AreaMode,
  CatalogItemDef,
  DisplayUnit,
  FlatProject,
  FurnitureItem,
  Room,
} from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import { formatArea } from '../lib/geometry.ts';
import { runResplanChecks } from '../lib/resplan-checks.ts';
import {
  MODEL_B_DISCLAIMER,
  predictRoomType,
  scoreFlatPlausibility,
  type TrainedResplanBundle,
} from '../lib/resplan-models.ts';
import { FloorPlanCanvas } from './FloorPlanCanvas.tsx';

export interface GeneratedHouseOptionClient {
  id: string;
  label: string;
  summary: string;
  rooms: Room[];
  itemsByRoom: Record<string, FurnitureItem[]>;
}

interface ScoredHouseOption {
  option: GeneratedHouseOptionClient;
  previewFlat: FlatProject;
  checksPass: number;
  checksWarn: number;
  checksFail: number;
  totalFurniture: number;
  modelAMatches: number;
  modelATotal: number;
  modelBScore: number | null;
  modelBLabel: string | null;
  modelBDisclaimer: string;
}

interface FullHousePanelProps {
  exteriorWallMm: number;
  interiorWallMm: number;
  areaMode: AreaMode;
  displayUnit: DisplayUnit;
  catalog: CatalogItemDef[];
  styleBrief: string;
  modelBundle: TrainedResplanBundle | null;
  onChangeStyleBrief: (val: string) => void;
  onOpenChecksTrainer: () => void;
  onApplyHouse: (option: GeneratedHouseOptionClient, widthMm: number, depthMm: number) => void;
}

export function FullHousePanel({
  exteriorWallMm,
  interiorWallMm,
  areaMode,
  displayUnit,
  catalog,
  styleBrief,
  modelBundle,
  onChangeStyleBrief,
  onOpenChecksTrainer,
  onApplyHouse,
}: FullHousePanelProps) {
  const [widthMm, setWidthMm] = useState(11000);
  const [depthMm, setDepthMm] = useState(8500);
  const [ceilingHeightMm, setCeilingHeightMm] = useState(2700);
  const [bedrooms, setBedrooms] = useState(2);
  const [bathrooms, setBathrooms] = useState(2);
  const [includeDining, setIncludeDining] = useState(true);
  const [includeBalcony, setIncludeBalcony] = useState(true);
  const [includeStudy, setIncludeStudy] = useState(false);
  const [useModelGuidance, setUseModelGuidance] = useState<boolean>(Boolean(modelBundle));
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ScoredHouseOption[]>([]);

  const totalSqm = (Math.max(0, widthMm) * Math.max(0, depthMm)) / 1_000_000;

  function scoreOption(opt: GeneratedHouseOptionClient): ScoredHouseOption {
    const previewFlat: FlatProject = {
      id: opt.id,
      title: opt.label,
      scanMode: 'multi_room',
      sourceType: 'drawn',
      sourceDataset: 'ai',
      datasetSplit: 'train',
      exteriorWallMm,
      interiorWallMm,
      areaMode,
      displayUnit,
      splitGroup: opt.id,
      rooms: opt.rooms,
      updatedAt: new Date().toISOString(),
    };
    const checks = runResplanChecks(previewFlat, opt.itemsByRoom, 600);
    const totalFurniture = Object.values(opt.itemsByRoom).reduce((s, arr) => s + arr.length, 0);

    let modelAMatches = 0;
    let modelATotal = 0;
    let modelBScore: number | null = null;
    let modelBLabel: string | null = null;

    if (modelBundle && useModelGuidance) {
      for (const room of opt.rooms) {
        try {
          const pred = predictRoomType(modelBundle, previewFlat, room);
          modelATotal += 1;
          if (pred.predicted === room.roomType) modelAMatches += 1;
        } catch {
          // Skip room if feature extraction fails
        }
      }
      try {
        const bPred = scoreFlatPlausibility(modelBundle, previewFlat);
        if (bPred) {
          modelBScore = bPred.score;
          modelBLabel = bPred.label === 'looks_typical' ? 'Typical pattern' : 'Unusual pattern';
        }
      } catch {
        // Ignore model scoring error
      }
    }

    return {
      option: opt,
      previewFlat,
      checksPass: checks.counts.pass,
      checksWarn: checks.counts.warning,
      checksFail: checks.counts.fail,
      totalFurniture,
      modelAMatches,
      modelATotal,
      modelBScore,
      modelBLabel,
      modelBDisclaimer: modelBundle?.modelB?.disclaimer ?? MODEL_B_DISCLAIMER,
    };
  }

  async function handleGenerate() {
    const clampedW = Math.max(3000, Math.min(30000, Math.round(widthMm)));
    const clampedD = Math.max(3000, Math.min(30000, Math.round(depthMm)));
    const clampedH = Math.max(2000, Math.min(6000, Math.round(ceilingHeightMm)));

    setGenerating(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/generate-house', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          widthMm: clampedW,
          depthMm: clampedD,
          ceilingHeightMm: clampedH,
          bedrooms,
          bathrooms,
          includeDining,
          includeBalcony,
          includeStudy,
          styleBrief,
          exteriorWallMm,
          interiorWallMm,
          useModelGuidance: Boolean(useModelGuidance && modelBundle),
          modelSummary:
            modelBundle && useModelGuidance
              ? {
                  sourceLabel: modelBundle.audit ? 'ResPlan.pkl' : 'Workspace',
                  planCount: modelBundle.corpusPlanCount,
                  modelValMacroF1: modelBundle.modelA.modelValMacroF1,
                  classes: modelBundle.modelA.classes,
                }
              : undefined,
          catalog,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not generate full-house layouts.');
      }
      const rawOptions = Array.isArray(data.options)
        ? (data.options as GeneratedHouseOptionClient[])
        : [];
      if (rawOptions.length === 0) {
        throw new Error('No layout options were returned. Please try again.');
      }
      setResults(rawOptions.map(scoreOption));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Full-house generation failed.');
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Model guidance selector */}
      <div className="space-y-2 border-b border-[#E6DDD0] pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-[#2B2623]">Evaluation &amp; Guidance</span>
          {!modelBundle && (
            <button
              onClick={onOpenChecksTrainer}
              className="text-[10.5px] font-medium text-[#C25E2A] hover:underline whitespace-nowrap"
            >
              Train model
            </button>
          )}
        </div>
        <select
          value={useModelGuidance && modelBundle ? 'trained' : 'standard'}
          onChange={(e) => setUseModelGuidance(e.target.value === 'trained')}
          disabled={!modelBundle}
          className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#2B2623] focus:border-[#C25E2A] focus:outline-none disabled:opacity-60"
        >
          <option value="standard">Standard layout generator only</option>
          <option value="trained">
            {modelBundle
              ? `Guided + scored by ${modelBundle.audit ? 'ResPlan.pkl' : 'Workspace'} model (${modelBundle.corpusPlanCount.toLocaleString()} plans)`
              : 'Trained model (none trained yet)'}
          </option>
        </select>
        <p className="text-[10.5px] leading-snug text-[#6B6259]">
          Generates complete rooms, walls, doors, windows, and furniture inside your exact footprint. When enabled, your trained classifiers score and compare options alongside deterministic rule checks.
        </p>
      </div>

      {/* House Footprint Dimensions */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-[#2B2623]">House Dimensions</span>
          <span className="font-mono text-[11px] tabular-nums text-[#6B6259]">
            {formatArea(totalSqm, displayUnit)}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label className="space-y-1">
            <span className="block text-[10px] text-[#6B6259]">Width (mm)</span>
            <input
              type="number"
              min={3000}
              max={30000}
              step={250}
              value={widthMm}
              onChange={(e) => setWidthMm(Number(e.target.value) || 3000)}
              className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[10px] text-[#6B6259]">Depth (mm)</span>
            <input
              type="number"
              min={3000}
              max={30000}
              step={250}
              value={depthMm}
              onChange={(e) => setDepthMm(Number(e.target.value) || 3000)}
              className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[10px] text-[#6B6259]">Ceiling (mm)</span>
            <input
              type="number"
              min={2000}
              max={6000}
              step={50}
              value={ceilingHeightMm}
              onChange={(e) => setCeilingHeightMm(Number(e.target.value) || 2700)}
              className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1.5 font-mono text-[11px] tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
            />
          </label>
        </div>
      </div>

      {/* Room Program */}
      <div className="space-y-2.5">
        <span className="block font-medium text-[#2B2623]">Room Program</span>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex items-center justify-between rounded border border-[#E6DDD0] bg-white px-2.5 py-1.5">
            <span className="text-[11px] text-[#4E463F]">Bedrooms</span>
            <select
              value={bedrooms}
              onChange={(e) => setBedrooms(Number(e.target.value))}
              className="bg-transparent font-mono text-[11px] font-medium tabular-nums text-[#2B2623] focus:outline-none"
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center justify-between rounded border border-[#E6DDD0] bg-white px-2.5 py-1.5">
            <span className="text-[11px] text-[#4E463F]">Bathrooms</span>
            <select
              value={bathrooms}
              onChange={(e) => setBathrooms(Number(e.target.value))}
              className="bg-transparent font-mono text-[11px] font-medium tabular-nums text-[#2B2623] focus:outline-none"
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
          {(
            [
              ['Dining', includeDining, setIncludeDining],
              ['Balcony', includeBalcony, setIncludeBalcony],
              ['Study', includeStudy, setIncludeStudy],
            ] as const
          ).map(([label, checked, setter]) => (
            <button
              key={label}
              type="button"
              onClick={() => setter(!checked)}
              className={`rounded border py-1 font-medium transition-colors whitespace-nowrap ${
                checked
                  ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                  : 'border-[#E6DDD0] bg-white text-[#6B6259] hover:text-[#2B2623]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Style brief */}
      <label className="block space-y-1.5">
        <span className="font-medium text-[#2B2623]">Interior Style Brief</span>
        <textarea
          rows={2}
          value={styleBrief}
          onChange={(e) => onChangeStyleBrief(e.target.value)}
          placeholder="Warm minimalist, oak dining zone, airy living space"
          className="w-full rounded-md border border-[#E6DDD0] bg-white p-2 text-xs leading-relaxed text-[#2B2623] placeholder:text-[#9B8F80] focus:border-[#C25E2A] focus:outline-none"
        />
      </label>

      {error && (
        <div className="rounded-md border border-[#D8B4AE] bg-[#EFE1DE] px-3 py-2 text-[11px] text-[#8C3B31]">
          {error}
        </div>
      )}

      <button
        onClick={() => void handleGenerate()}
        disabled={generating}
        className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#C25E2A] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#A94E20] disabled:opacity-55"
      >
        <Sparkles className="h-3.5 w-3.5" />
        {generating ? 'Designing Full House…' : 'Generate Full House'}
      </button>

      {/* Loading skeleton cards matching result height */}
      {generating && (
        <div className="space-y-3 border-t border-[#E6DDD0] pt-3">
          {[0, 1].map((idx) => (
            <div key={idx} className="overflow-hidden rounded-md border border-[#E6DDD0] bg-white">
              <div className="h-36 animate-pulse bg-[#EFE9DF]/70" />
              <div className="space-y-1.5 border-t border-[#E6DDD0] p-3">
                <div className="h-3 w-1/2 animate-pulse rounded bg-[#EFE9DF]" />
                <div className="h-2.5 w-5/6 animate-pulse rounded bg-[#EFE9DF]/80" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Results with strict separation: Deterministic Checks vs Advisory ML Scores */}
      {!generating && results.length > 0 && (
        <div className="space-y-3 border-t border-[#E6DDD0] pt-3.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[#2B2623]">Generated House Options ({results.length})</span>
            <span className="font-mono text-[10px] tabular-nums text-[#6B6259]">
              {Math.round(widthMm)}×{Math.round(depthMm)} mm
            </span>
          </div>

          {results.map((scored, idx) => (
            <div key={scored.option.id} className="overflow-hidden rounded-md border border-[#E6DDD0] bg-white">
              <div className="h-40 w-full bg-[#FBF8F3] p-2">
                <FloorPlanCanvas
                  rooms={scored.option.rooms}
                  activeRoomId={scored.option.rooms[0]?.id ?? ''}
                  itemsByRoom={scored.option.itemsByRoom}
                  exteriorWallMm={exteriorWallMm}
                  interiorWallMm={interiorWallMm}
                  areaMode={areaMode}
                  displayUnit={displayUnit}
                  showRoomLabels
                  showConflicts={false}
                  className="h-full w-full"
                />
              </div>

              <div className="space-y-2.5 border-t border-[#E6DDD0] p-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-[#2B2623]">
                      {String.fromCharCode(65 + idx)}. {scored.option.label}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#6B6259]">
                      {scored.option.rooms.length} rms · {scored.totalFurniture} pcs
                    </span>
                  </div>
                  {scored.option.summary && (
                    <p className="mt-1 text-[10.5px] leading-snug text-[#6B6259]">
                      {scored.option.summary}
                    </p>
                  )}
                  <div className="mt-1.5 text-[10px] text-[#6B6259]">
                    {scored.option.rooms
                      .map((r) => ROOM_TYPE_LABELS[r.roomType] ?? r.roomType)
                      .slice(0, 6)
                      .join(' · ')}
                    {scored.option.rooms.length > 6 ? ` +${scored.option.rooms.length - 6}` : ''}
                  </div>
                </div>

                {/* Deterministic Objective Rule Checks */}
                <div className="flex items-center justify-between border-t border-[#E6DDD0]/80 pt-2 text-[10.5px]">
                  <span className="flex items-center gap-1 font-medium text-[#2B2623]">
                    {scored.checksFail === 0 ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#3D5C3A]" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-[#8C3B31]" />
                    )}
                    Rule Checks
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[#4E463F]">
                    <span className="text-[#3D5C3A]">{scored.checksPass} pass</span>
                    {' · '}
                    <span className="text-[#7D531A]">{scored.checksWarn} warn</span>
                    {' · '}
                    <span className={scored.checksFail > 0 ? 'text-[#8C3B31]' : 'text-[#6B6259]'}>
                      {scored.checksFail} fail
                    </span>
                  </span>
                </div>

                {/* Advisory ML Model Scores (visibly separate, never overriding rules) */}
                {modelBundle && useModelGuidance && (
                  <div className="space-y-1 border-t border-dashed border-[#E6DDD0] pt-2 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#6B6259]">Advisory Model Score</span>
                      <span className="font-mono tabular-nums text-[#2B2623]">
                        Match {scored.modelAMatches}/{scored.modelATotal}
                        {scored.modelBScore !== null ? ` · P=${scored.modelBScore.toFixed(2)}` : ''}
                      </span>
                    </div>
                    <div className="text-[9.5px] leading-tight text-[#8A7F73]">
                      {scored.modelBLabel ? `${scored.modelBLabel}. ` : ''}
                      {scored.modelBDisclaimer}
                    </div>
                  </div>
                )}

                <button
                  onClick={() => onApplyHouse(scored.option, widthMm, depthMm)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-3 py-1.5 text-[11px] font-medium text-[#2B2623] transition-colors hover:border-[#C25E2A] hover:text-[#C25E2A]"
                >
                  <Home className="h-3.5 w-3.5" />
                  Apply House to Canvas
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
