import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  FileSpreadsheet,
  GitBranch,
  HelpCircle,
  Trash2,
  Eye,
} from 'lucide-react';
import type { DatasetSplit, DisplayUnit, LayoutRecord, RoomType } from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import { formatArea } from '../lib/geometry.ts';
import {
  buildTokenizerPreview,
  exportDpoPairsJsonl,
  exportFilteredSftBundle,
  exportMetricsCsv,
  exportSingleRoomJson,
  exportTrainingJsonBundle,
} from '../lib/exporters.ts';
import { FloorPlanCanvas } from './FloorPlanCanvas.tsx';

interface TrainingLibraryViewProps {
  layouts: LayoutRecord[];
  displayUnit: DisplayUnit;
  exteriorWallMm: number;
  interiorWallMm: number;
  onOpenLayout: (layout: LayoutRecord) => void;
  onToggleTraining: (layout: LayoutRecord) => void;
  onChangeLayoutSplit: (layout: LayoutRecord, split: DatasetSplit) => void;
  onDeleteLayout: (layout: LayoutRecord) => void;
  onNotify?: (message: string) => void;
}

export function TrainingLibraryView({
  layouts,
  displayUnit,
  exteriorWallMm,
  interiorWallMm,
  onOpenLayout,
  onToggleTraining,
  onChangeLayoutSplit,
  onDeleteLayout,
  onNotify,
}: TrainingLibraryViewProps) {
  const [search, setSearch] = useState('');
  const [splitFilter, setSplitFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [reviewFilter, setReviewFilter] = useState<string>('all');
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [onlyTraining, setOnlyTraining] = useState(false);
  const [expandedTokenId, setExpandedTokenId] = useState<string | null>(null);
  const [showTrainGuide, setShowTrainGuide] = useState(false);

  const filtered = useMemo(() => {
    return layouts.filter((l) => {
      if (onlyTraining && !l.isTrainingExample) return false;
      if (splitFilter !== 'all' && (l.datasetSplit ?? 'train') !== splitFilter) return false;
      if (sourceFilter !== 'all' && l.source !== sourceFilter) return false;
      if (roomFilter !== 'all' && l.roomType !== roomFilter) return false;
      if (reviewFilter === 'approved' && l.review?.decision !== 'approved') return false;
      if (reviewFilter === 'rejected' && l.review?.decision !== 'rejected') return false;
      if (reviewFilter === 'unreviewed' && l.review) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${l.roomName} ${l.variationLabel} ${l.styleBrief} ${l.splitGroup} ${l.sourceDataset ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [layouts, onlyTraining, reviewFilter, roomFilter, search, sourceFilter, splitFilter]);

  const splitCounts = useMemo(() => {
    return {
      train: layouts.filter((l) => (l.datasetSplit ?? 'train') === 'train').length,
      val: layouts.filter((l) => l.datasetSplit === 'val').length,
      test: layouts.filter((l) => l.datasetSplit === 'test').length,
    };
  }, [layouts]);

  // Detect house-level data leakage if the same splitGroup appears in more than one split
  const leakingGroups = useMemo(() => {
    const map = new Map<string, Set<DatasetSplit>>();
    for (const l of layouts) {
      const s = l.datasetSplit ?? 'train';
      const set = map.get(l.splitGroup) ?? new Set<DatasetSplit>();
      set.add(s);
      map.set(l.splitGroup, set);
    }
    return Array.from(map.entries())
      .filter(([, splits]) => splits.size > 1)
      .map(([group]) => group);
  }, [layouts]);

  const trainingCount = layouts.filter((l) => l.isTrainingExample).length;
  const trainingPct = Math.min(100, Math.round((trainingCount / 50) * 100));

  const sourceSummary = useMemo(() => {
    const groups = ['ai', 'ai_refined', 'manual', 'imported'] as const;
    return groups.map((src) => {
      const subset = layouts.filter((l) => l.source === src);
      const rated = subset.filter((l) => l.review?.rating);
      const avg =
        rated.length > 0
          ? rated.reduce((s, r) => s + (r.review?.rating ?? 0), 0) / rated.length
          : null;
      const passed = subset.filter((l) => l.geometryStatus === 'passed').length;
      return {
        source: src,
        label:
          src === 'ai'
            ? 'AI Raw'
            : src === 'ai_refined'
              ? 'AI Refined'
              : src === 'manual'
                ? 'Manual'
                : 'Preset / Import',
        count: subset.length,
        avgRating: avg,
        passCount: passed,
      };
    });
  }, [layouts]);

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-6 lg:p-8">
      {/* Header row */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Training Library &amp; Metrics
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Curate approved layouts toward the 50-room fallback dataset and compare AI output against human ratings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => exportMetricsCsv(filtered)}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-40"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Export CSV Report
          </button>
          <button
            onClick={() => exportFilteredSftBundle(layouts)}
            disabled={layouts.length === 0}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-40"
            title="Export only Train-split layouts approved with rating >= 4"
          >
            <FileJson className="h-3.5 w-3.5" />
            SFT Approved JSON
          </button>
          <button
            onClick={() => {
              const count = exportDpoPairsJsonl(layouts);
              if (count === 0) {
                onNotify?.('Need at least 2 layout variations in the same room to export DPO preference pairs.');
              } else {
                onNotify?.(`Exported ${count} DPO preference pair${count === 1 ? '' : 's'}.`);
              }
            }}
            disabled={layouts.length < 2}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-40"
            title="Export chosen vs rejected layout pairs per room as JSONL"
          >
            <GitBranch className="h-3.5 w-3.5" />
            DPO Pairs JSONL
          </button>
          <button
            onClick={() =>
              exportTrainingJsonBundle(
                filtered.filter((l) => l.isTrainingExample).length > 0 && onlyTraining
                  ? filtered.filter((l) => l.isTrainingExample)
                  : filtered,
              )
            }
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#1D4ED8] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-40"
          >
            <FileJson className="h-3.5 w-3.5" />
            Export JSON Bundle
          </button>
        </div>
      </div>

      {/* Leakage warning if a house appears in more than one split */}
      {leakingGroups.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <span className="font-semibold">Split leakage detected:</span>{' '}
            {leakingGroups.join(', ')} {leakingGroups.length === 1 ? 'appears' : 'appear'} across multiple splits (Train/Val/Test). Reassign rooms from the same house to a single split so evaluation stays honest.
          </div>
        </div>
      )}

      {/* Collapsible CSV + JSON training workflow guide */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <button
          onClick={() => setShowTrainGuide((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-slate-800 hover:bg-slate-50"
        >
          <span className="inline-flex items-center gap-2">
            <HelpCircle className="h-3.5 w-3.5 text-[#1D4ED8]" />
            How to train from CSV + JSON bundle
          </span>
          {showTrainGuide ? (
            <ChevronUp className="h-4 w-4 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-400" />
          )}
        </button>
        {showTrainGuide && (
          <div className="grid gap-4 border-t border-slate-200 bg-slate-50/60 px-4 py-4 text-xs text-slate-700 md:grid-cols-4">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">1. Join on layout_id</div>
              <p className="leading-relaxed text-slate-600">
                The CSV holds human ratings, decisions, and geometry flags — not coordinates. Join it with the JSON bundle on <code className="font-mono text-slate-900">layout_id</code>.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">2. Weight &amp; Filter SFT</div>
              <p className="leading-relaxed text-slate-600">
                Use <strong>SFT Approved JSON</strong> (<code className="font-mono text-slate-900">train</code> + <code className="font-mono text-slate-900">approved</code> + rating ≥ 4) and pass <code className="font-mono text-slate-900">sample_weight = rating/5</code> to your loss.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">3. Keep Splits Isolated</div>
              <p className="leading-relaxed text-slate-600">
                Group by <code className="font-mono text-slate-900">split_group</code> so rooms from one house never leak across Train, Val, and unseen ResPlan / CubiCasa5k Test sets.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">4. Preference Tune (DPO)</div>
              <p className="leading-relaxed text-slate-600">
                Export <strong>DPO Pairs JSONL</strong> to contrast higher-rated approved layouts (<code className="font-mono text-slate-900">chosen</code>) against rejected or conflicting ones (<code className="font-mono text-slate-900">rejected</code>).
              </p>
            </div>
          </div>
        )}
      </div>

      {/* 50-room fallback target + factual source comparison */}
      <div className="grid gap-6 md:grid-cols-5">
        <div className="border-b border-slate-200 pb-4 md:col-span-2 md:border-b-0 md:border-r md:pb-0 md:pr-6">
          <div className="flex items-baseline justify-between">
            <span className="text-xs font-medium text-slate-500">Fallback Dataset Target</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {trainingCount} / 50 rooms
            </span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full bg-[#1D4ED8] transition-all duration-300"
              style={{ width: `${trainingPct}%` }}
            />
          </div>
          <div className="mt-2.5 flex items-center gap-3 font-mono text-[11px] tabular-nums text-slate-600">
            <span>Train: {splitCounts.train}</span>
            <span>Val: {splitCounts.val}</span>
            <span>Test: {splitCounts.test}</span>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Toggle the Training flag on reviewed rooms to include them in your tokenizer-ready export.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 md:col-span-3">
          {sourceSummary.map((s) => (
            <div key={s.source} className="space-y-1">
              <div className="text-xs text-slate-500">{s.label}</div>
              <div className="font-mono text-lg font-semibold tabular-nums text-slate-900">
                {s.count}
              </div>
              <div className="font-mono text-xs tabular-nums text-slate-600">
                {s.avgRating !== null ? `Avg ${s.avgRating.toFixed(1)}/5` : 'Unrated'} ·{' '}
                {s.passCount} passed
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-5">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search room, brief, or house ID..."
          className="h-9 min-w-[220px] flex-1 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none"
        />
        <select
          value={splitFilter}
          onChange={(e) => setSplitFilter(e.target.value)}
          className="h-9 rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
        >
          <option value="all">All Splits</option>
          <option value="train">Train ({splitCounts.train})</option>
          <option value="val">Val ({splitCounts.val})</option>
          <option value="test">Test ({splitCounts.test})</option>
        </select>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="h-9 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
        >
          <option value="all">All Sources</option>
          <option value="ai">AI Raw</option>
          <option value="ai_refined">AI Refined</option>
          <option value="manual">Manual</option>
          <option value="imported">Preset / Import</option>
        </select>
        <select
          value={roomFilter}
          onChange={(e) => setRoomFilter(e.target.value)}
          className="h-9 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
        >
          <option value="all">All Room Types</option>
          {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
            <option key={rt} value={rt}>
              {ROOM_TYPE_LABELS[rt]}
            </option>
          ))}
        </select>
        <select
          value={reviewFilter}
          onChange={(e) => setReviewFilter(e.target.value)}
          className="h-9 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
        >
          <option value="all">All Reviews</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="unreviewed">Unreviewed</option>
        </select>
        <button
          onClick={() => setOnlyTraining((v) => !v)}
          className={`h-9 whitespace-nowrap rounded-md border px-3 text-xs font-medium transition-colors ${
            onlyTraining
              ? 'border-[#1D4ED8] bg-[#1D4ED8]/5 text-[#1D4ED8]'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          {onlyTraining ? 'Training Set Only' : 'Show Training Only'}
        </button>
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-800">No saved layouts match these filters.</p>
          <p className="mt-1 text-xs text-slate-500">
            Generate a set of 3 AI layouts in Studio or clear your active search filters.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[820px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Room &amp; Variation</th>
                <th className="px-4 py-3">Split</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3 text-right">Clear Area</th>
                <th className="px-4 py-3">Geometry</th>
                <th className="px-4 py-3">Human Review</th>
                <th className="px-4 py-3">Training</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((layout) => {
                const isExpanded = expandedTokenId === layout.id;
                const tokens = isExpanded ? buildTokenizerPreview(layout) : [];
                return (
                  <tr key={layout.id} className="align-top transition-colors hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <button
                        onClick={() => onOpenLayout(layout)}
                        className="block h-16 w-20 overflow-hidden rounded border border-slate-200 bg-[#FAF9F6] p-1 hover:border-[#1D4ED8]"
                        title="Open in Studio"
                      >
                        <FloorPlanCanvas
                          rooms={[
                            {
                              id: layout.roomId,
                              name: layout.roomName,
                              roomType: layout.roomType,
                              originXMm: 0,
                              originYMm: 0,
                              polygon: layout.roomPolygon,
                              wallIsExterior: layout.roomPolygon.map(() => true),
                              openings: layout.openings,
                              fixtures: layout.fixtures,
                            },
                          ]}
                          activeRoomId={layout.roomId}
                          itemsByRoom={{ [layout.roomId]: layout.items }}
                          exteriorWallMm={exteriorWallMm}
                          interiorWallMm={interiorWallMm}
                          areaMode="clear"
                          displayUnit={displayUnit}
                          monochromePrint
                          className="h-full w-full"
                        />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{layout.variationLabel}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {layout.roomName} · {ROOM_TYPE_LABELS[layout.roomType]} · {layout.items.length}{' '}
                        items
                      </div>
                      <button
                        onClick={() => setExpandedTokenId(isExpanded ? null : layout.id)}
                        className="mt-1.5 inline-flex items-center gap-1 font-mono text-[11px] text-[#1D4ED8] hover:underline"
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                        Tokenizer sequence
                      </button>
                      {isExpanded && (
                        <div className="mt-2 max-w-md rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700 break-words">
                          {tokens.join(' ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={layout.datasetSplit ?? 'train'}
                        onChange={(e) =>
                          onChangeLayoutSplit(layout, e.target.value as DatasetSplit)
                        }
                        className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
                      >
                        <option value="train">train</option>
                        <option value="val">val</option>
                        <option value="test">test</option>
                      </select>
                      <div className="mt-1 font-mono text-[10px] text-slate-400">
                        {layout.sourceDataset ?? 'preset'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {layout.source === 'ai'
                        ? 'AI Raw'
                        : layout.source === 'ai_refined'
                          ? 'AI Refined'
                          : layout.source === 'manual'
                            ? 'Manual'
                            : 'Preset / Import'}
                      {layout.usedFewShotCount > 0 && (
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {layout.usedFewShotCount} few-shot
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-800">
                      {formatArea(layout.areaClearSqm, displayUnit)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={
                          layout.geometryStatus === 'passed'
                            ? 'font-medium text-[#15803D]'
                            : 'font-medium text-[#B91C1C]'
                        }
                      >
                        {layout.geometryStatus === 'passed'
                          ? 'Geometry passed'
                          : 'Geometry failed'}
                      </span>
                      {layout.geometryStatus === 'failed' && (
                        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                          {layout.overlapCount} ov · {layout.outOfBoundsCount} oob ·{' '}
                          {layout.doorBlockedCount} door
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {layout.review ? (
                        <div>
                          <span
                            className={
                              layout.review.decision === 'approved'
                                ? 'font-medium text-[#15803D]'
                                : layout.review.decision === 'rejected'
                                  ? 'font-medium text-[#B91C1C]'
                                  : 'font-medium text-[#B45309]'
                            }
                          >
                            {layout.review.decision === 'approved'
                              ? 'Approved'
                              : layout.review.decision === 'rejected'
                                ? 'Rejected'
                                : 'Needs edit'}
                          </span>
                          <span className="ml-1.5 font-mono tabular-nums text-slate-600">
                            {layout.review.rating}/5
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">Unreviewed</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => onToggleTraining(layout)}
                        className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium transition-colors ${
                          layout.isTrainingExample
                            ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                            : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {layout.isTrainingExample && <Check className="h-3 w-3" />}
                        {layout.isTrainingExample ? 'Included' : 'Add'}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => onOpenLayout(layout)}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          title="Open in Studio"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => exportSingleRoomJson(layout)}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          title="Download room JSON"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => onDeleteLayout(layout)}
                          className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-[#B91C1C]"
                          title="Delete layout"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
