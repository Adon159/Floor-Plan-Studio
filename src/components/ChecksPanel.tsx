import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  RotateCw,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import type { FlatProject, Room } from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import {
  verifyChecksInvariance,
  type CheckSeverity,
  type InvarianceCheckResult,
  type ResplanCheckReport,
} from '../lib/resplan-checks.ts';
import {
  clearTrainingHistory,
  loadTrainedBundle,
  loadTrainingHistory,
  MODEL_B_DISCLAIMER,
  predictRoomType,
  saveTrainedBundle,
  scoreFlatPlausibility,
  trainResplanModels,
  type TrainedResplanBundle,
  type TrainingHistoryEntry,
} from '../lib/resplan-models.ts';

interface ChecksPanelProps {
  flat: FlatProject;
  activeRoom: Room;
  allFlats: FlatProject[];
  report: ResplanCheckReport;
  showWallHighlights: boolean;
  zoningClearanceMm: number;
  onToggleWallHighlights: () => void;
  onChangeZoningClearance: (mm: number) => void;
  onBundleChange?: (bundle: TrainedResplanBundle | null) => void;
}

export function ChecksPanel({
  flat,
  activeRoom,
  allFlats,
  report,
  showWallHighlights,
  zoningClearanceMm,
  onToggleWallHighlights,
  onChangeZoningClearance,
  onBundleChange,
}: ChecksPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | CheckSeverity>('all');
  const [invariance, setInvariance] = useState<InvarianceCheckResult[] | null>(null);
  const [bundle, setBundle] = useState<TrainedResplanBundle | null>(() => loadTrainedBundle());
  const [history, setHistory] = useState<TrainingHistoryEntry[]>(() => loadTrainingHistory());
  const [trainError, setTrainError] = useState<string | null>(null);
  const [training, setTraining] = useState(false);
  const [pklStatus, setPklStatus] = useState<string | null>(null);
  const [pklProgress, setPklProgress] = useState<number | null>(null);
  const [maxPlansCap, setMaxPlansCap] = useState<number>(0);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const filteredFindings = useMemo(() => {
    if (severityFilter === 'all') return report.findings;
    return report.findings.filter((f) => f.severity === severityFilter);
  }, [report.findings, severityFilter]);

  const modelAPred = useMemo(() => {
    if (!bundle) return null;
    try {
      return predictRoomType(bundle, flat, activeRoom);
    } catch {
      return null;
    }
  }, [bundle, flat, activeRoom]);

  const modelBPred = useMemo(() => {
    if (!bundle) return null;
    try {
      return scoreFlatPlausibility(bundle, flat);
    } catch {
      return null;
    }
  }, [bundle, flat]);

  const roomAuditRows = useMemo(() => {
    if (!bundle) return [];
    return flat.rooms.map((room) => {
      try {
        const pred = predictRoomType(bundle, flat, room);
        return {
          roomId: room.id,
          roomName: room.name,
          labeled: room.roomType,
          predicted: pred.predicted,
          confidence: pred.probabilities[0]?.probability ?? 0,
          matched: pred.predicted === room.roomType,
        };
      } catch {
        return null;
      }
    }).filter((r): r is NonNullable<typeof r> => r !== null);
  }, [bundle, flat]);

  const prevRun = history.length >= 2 ? history[1] : null;
  const f1DeltaVsPrev =
    bundle && prevRun ? Number((bundle.modelA.modelValMacroF1 - prevRun.modelValMacroF1).toFixed(3)) : null;
  const f1DeltaVsMaj = bundle
    ? Number((bundle.modelA.modelValMacroF1 - bundle.modelA.majorityValMacroF1).toFixed(3))
    : null;
  const holdDeltaVsPrev =
    bundle?.modelB && prevRun && prevRun.heldOutAuc !== null
      ? Number((bundle.modelB.heldOutAuc - prevRun.heldOutAuc).toFixed(3))
      : null;

  const openPct =
    report.exterior.totalLengthMm > 0
      ? Math.round((report.exterior.openSpaceLengthMm / report.exterior.totalLengthMm) * 100)
      : 0;
  const balcPct =
    report.exterior.totalLengthMm > 0
      ? Math.round((report.exterior.balconyLengthMm / report.exterior.totalLengthMm) * 100)
      : 0;

  const handleRunInvariance = () => {
    setInvariance(verifyChecksInvariance(flat));
  };

  const handleTrain = () => {
    setTrainError(null);
    setPklStatus(null);
    setTraining(true);
    try {
      const next = trainResplanModels(allFlats);
      setBundle(next);
      setHistory(loadTrainingHistory());
      onBundleChange?.(next);
    } catch (err) {
      setTrainError(err instanceof Error ? err.message : 'Model training failed.');
    } finally {
      setTraining(false);
    }
  };

  const handleUploadPkl = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pkl')) {
      setTrainError('Please select a .pkl file (for example, ResPlan.pkl).');
      return;
    }
    setTrainError(null);
    setTraining(true);
    setPklProgress(0);
    setPklStatus(`Preparing ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)} MB)…`);

    let uploadId: string | null = null;
    try {
      const initRes = await fetch('/api/resplan/upload-init', { method: 'POST' });
      const initData = (await initRes.json().catch(() => ({}))) as {
        uploadId?: string;
        chunkSizeBytes?: number;
        error?: string;
      };
      if (!initRes.ok || !initData.uploadId) {
        throw new Error(initData.error ?? `Failed to start upload (HTTP ${initRes.status}).`);
      }

      uploadId = initData.uploadId;
      const chunkSize = initData.chunkSizeBytes ?? 8 * 1024 * 1024;
      const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const blob = file.slice(start, end);
        const pct = Math.round((end / file.size) * 100);
        setPklStatus(`Uploading part ${i + 1} / ${totalChunks} (${(end / (1024 * 1024)).toFixed(1)} / ${(file.size / (1024 * 1024)).toFixed(1)} MB)…`);

        let chunkOk = false;
        let lastErr = '';
        for (let attempt = 0; attempt < 2 && !chunkOk; attempt++) {
          const chunkRes = await fetch(
            `/api/resplan/upload-chunk?uploadId=${encodeURIComponent(uploadId)}&index=${i}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: blob,
            },
          );
          if (chunkRes.ok) {
            chunkOk = true;
          } else {
            const cd = (await chunkRes.json().catch(() => ({}))) as { error?: string };
            lastErr = cd.error ?? `Chunk ${i + 1} failed (HTTP ${chunkRes.status}).`;
          }
        }
        if (!chunkOk) {
          throw new Error(lastErr);
        }
        setPklProgress(pct);
      }

      setPklStatus('Safely parsing ResPlan.pkl & training Model A + B…');
      const qs = maxPlansCap > 0 ? `&maxPlans=${maxPlansCap}` : '';
      const finishRes = await fetch(
        `/api/resplan/upload-finish?uploadId=${encodeURIComponent(uploadId)}${qs}`,
        { method: 'POST' },
      );
      uploadId = null; // server takes ownership and cleans up in finish
      const payload = (await finishRes.json().catch(() => ({}))) as {
        bundle?: TrainedResplanBundle;
        error?: string;
      };
      if (!finishRes.ok || !payload.bundle) {
        throw new Error(payload.error ?? `Training failed (HTTP ${finishRes.status}).`);
      }
      saveTrainedBundle(payload.bundle);
      setBundle(payload.bundle);
      setHistory(loadTrainingHistory());
      onBundleChange?.(payload.bundle);
    } catch (err) {
      if (uploadId) {
        void fetch(`/api/resplan/upload-abort?uploadId=${encodeURIComponent(uploadId)}`, {
          method: 'POST',
        }).catch(() => {});
      }
      setTrainError(err instanceof Error ? err.message : 'Failed to upload ResPlan.pkl.');
    } finally {
      setTraining(false);
      setPklProgress(null);
      setPklStatus(null);
    }
  };

  const handleExportReport = () => {
    const payload = {
      schema: 'resplan-checks-report/v1',
      ruleReport: report,
      learnedModels: bundle
        ? {
            trainedAt: bundle.trainedAt,
            corpusPlanCount: bundle.corpusPlanCount,
            corpusRoomCount: bundle.corpusRoomCount,
            modelAMetrics: {
              majorityValMacroF1: bundle.modelA.majorityValMacroF1,
              modelValMacroF1: bundle.modelA.modelValMacroF1,
              modelValAccuracy: bundle.modelA.modelValAccuracy,
              perClassRecall: bundle.modelA.perClassRecall,
            },
            modelAPredictionForActiveRoom: modelAPred,
            modelBScore: modelBPred,
            modelBDisclaimer: MODEL_B_DISCLAIMER,
          }
        : null,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${flat.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-checks.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* ================= SECTION 1: OBJECTIVE RULE CHECKS ================= */}
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#2B2623]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#3D5C3A]" />
              Objective Checks
            </div>
            <p className="mt-0.5 text-[10px] text-[#6B6259]">
              Deterministic rules · never overridden by ML
            </p>
          </div>
          <button
            onClick={handleExportReport}
            className="inline-flex items-center gap-1 rounded border border-[#E6DDD0] bg-white px-2 py-1 text-[10px] font-medium text-[#2B2623] hover:bg-[#F3ECE2]"
            title="Export structured JSON report"
          >
            <Download className="h-3 w-3" />
            JSON
          </button>
        </div>

        {/* Wall Highlight Toggle + Legend */}
        <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5">
          <div className="flex items-center justify-between">
            <button
              onClick={onToggleWallHighlights}
              className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                showWallHighlights
                  ? 'bg-[#FCEEE7] text-[#C25E2A]'
                  : 'bg-[#FAF6F0] text-[#6B6259] hover:text-[#2B2623]'
              }`}
            >
              {showWallHighlights ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              Wall Highlights {showWallHighlights ? 'On' : 'Off'}
            </button>
            <button
              onClick={handleRunInvariance}
              className="inline-flex items-center gap-1 rounded border border-[#E6DDD0] px-2 py-1 text-[10px] font-medium text-[#6B6259] hover:bg-[#FAF6F0] hover:text-[#2B2623]"
            >
              <RotateCw className="h-3 w-3" />
              Test Invariance
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#6B6259]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#C25E2A]" />
              Open space ({report.exterior.openSpacePieces} · {openPct}%)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#B7791F]" />
              Balcony ({report.exterior.balconyPieces} · {balcPct}%)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#7B736A]" />
              Interior ({report.exterior.interiorPieces})
            </span>
          </div>
          {invariance && (
            <div className="mt-2 border-t border-[#EFE8DC] pt-2 text-[10px]">
              <div className="font-medium text-[#2B2623]">
                Invariance:{' '}
                {invariance.every((r) => r.passed) ? (
                  <span className="text-[#3D5C3A]">0 pieces changed across all transforms</span>
                ) : (
                  <span className="text-[#8C3B31]">Changes detected</span>
                )}
              </div>
              <div className="mt-1 grid grid-cols-3 gap-1 font-mono text-[9.5px] text-[#6B6259]">
                {invariance.map((r) => (
                  <span key={r.transform} className={r.passed ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'}>
                    {r.transform}: {r.changedPieces}/{r.totalPieces}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <div className="rounded-md border border-[#DCE6DA] bg-[#F2F6F1] px-2 py-1.5">
            <div className="font-mono text-sm font-semibold tabular-nums text-[#3D5C3A]">
              {report.counts.pass}
            </div>
            <div className="text-[10px] text-[#4E694B]">Pass</div>
          </div>
          <div className="rounded-md border border-[#E9D7B8] bg-[#FAF3E6] px-2 py-1.5">
            <div className="font-mono text-sm font-semibold tabular-nums text-[#8F5D14]">
              {report.counts.warning}
            </div>
            <div className="text-[10px] text-[#8F5D14]">Warn</div>
          </div>
          <div className="rounded-md border border-[#D8B4AE] bg-[#EFE1DE] px-2 py-1.5">
            <div className="font-mono text-sm font-semibold tabular-nums text-[#8C3B31]">
              {report.counts.fail}
            </div>
            <div className="text-[10px] text-[#8C3B31]">Fail</div>
          </div>
        </div>

        {/* Dual Egress Breakdown + Zoning Clearance */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-md border border-[#E6DDD0] bg-white p-2 text-[10px]">
            <div className="font-semibold text-[#2B2623]">Bedroom Egress</div>
            <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[#6B6259]">
              <div className="flex justify-between">
                <span>Open space</span>
                <span className="text-[#3D5C3A]">{report.egress.openSpaceCount}</span>
              </div>
              <div className="flex justify-between">
                <span>Balcony only</span>
                <span className="text-[#8F5D14]">{report.egress.balconyOnlyCount}</span>
              </div>
              <div className="flex justify-between">
                <span>None</span>
                <span className={report.egress.noOpeningCount > 0 ? 'text-[#8C3B31]' : ''}>
                  {report.egress.noOpeningCount}
                </span>
              </div>
            </div>
          </div>
          <div className="rounded-md border border-[#E6DDD0] bg-white p-2 text-[10px]">
            <div className="font-semibold text-[#2B2623]">Zoning Clearance</div>
            <div className="mt-1.5 flex gap-1">
              {[450, 600, 750].map((mm) => (
                <button
                  key={mm}
                  onClick={() => onChangeZoningClearance(mm)}
                  className={`flex-1 rounded px-1 py-0.5 font-mono text-[10px] ${
                    zoningClearanceMm === mm
                      ? 'bg-[#C25E2A] text-white'
                      : 'bg-[#FAF6F0] text-[#6B6259] hover:text-[#2B2623]'
                  }`}
                >
                  {mm}
                </button>
              ))}
            </div>
            <div className="mt-1 text-[9.5px] text-[#6B6259]">
              mm bedside vs door swing
            </div>
          </div>
        </div>

        {/* Severity Filter */}
        <div className="flex gap-1 rounded-md border border-[#E6DDD0] bg-[#FAF6F0] p-0.5 text-[10px]">
          {(['all', 'fail', 'warning', 'pass'] as const).map((sev) => (
            <button
              key={sev}
              onClick={() => setSeverityFilter(sev)}
              className={`flex-1 rounded py-1 font-medium capitalize transition-colors ${
                severityFilter === sev
                  ? 'bg-white text-[#2B2623] shadow-xs'
                  : 'text-[#6B6259] hover:text-[#2B2623]'
              }`}
            >
              {sev}
            </button>
          ))}
        </div>

        {/* Structured Findings List: issue, rooms, evidence, fix */}
        <div className="space-y-2">
          {filteredFindings.length === 0 ? (
            <div className="rounded-md border border-[#E6DDD0] bg-white p-3 text-center text-[11px] text-[#6B6259]">
              No {severityFilter} findings.
            </div>
          ) : (
            filteredFindings.map((f) => {
              const Icon =
                f.severity === 'pass'
                  ? CheckCircle2
                  : f.severity === 'warning'
                    ? AlertTriangle
                    : XCircle;
              const tone =
                f.severity === 'pass'
                  ? 'border-[#DCE6DA] bg-white'
                  : f.severity === 'warning'
                    ? 'border-[#E9D7B8] bg-[#FCF8F0]'
                    : 'border-[#D8B4AE] bg-[#FBF2F0]';
              const iconColor =
                f.severity === 'pass'
                  ? 'text-[#3D5C3A]'
                  : f.severity === 'warning'
                    ? 'text-[#8F5D14]'
                    : 'text-[#8C3B31]';
              return (
                <div key={f.id} className={`rounded-md border p-2.5 text-[10.5px] ${tone}`}>
                  <div className="flex items-start gap-1.5 font-semibold text-[#2B2623]">
                    <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconColor}`} />
                    <span>{f.issue}</span>
                  </div>
                  <dl className="mt-1.5 space-y-0.5 pl-5 text-[10px] leading-relaxed text-[#574F47]">
                    <div>
                      <dt className="inline font-semibold text-[#2B2623]">Rooms: </dt>
                      <dd className="inline">{f.rooms.join(', ')}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-[#2B2623]">Evidence: </dt>
                      <dd className="inline">{f.evidence}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-[#2B2623]">Fix: </dt>
                      <dd className="inline">{f.fix}</dd>
                    </div>
                  </dl>
                </div>
              );
            })
          )}
        </div>

        {/* Unmeasured quantities notice (no unverified code citations) */}
        <div className="rounded-md border border-[#E6DDD0] bg-[#F5EFE6] p-2.5 text-[10px] text-[#5C534A]">
          <div className="font-semibold text-[#2B2623]">Unmeasured in 2D data</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {report.unmeasured.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* Divider separating deterministic rules from ML output */}
      <div className="border-t-2 border-dashed border-[#E6DDD0]" />

      {/* ================= SECTION 2: LEARNED MODELS (SEPARATE) ================= */}
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#2B2623]">
              <Brain className="h-3.5 w-3.5 text-[#C25E2A]" />
              Learned Models
            </div>
            <p className="mt-0.5 text-[10px] text-[#6B6259]">
              Advisory ML · never overrides rule checks
            </p>
          </div>
          <button
            onClick={handleTrain}
            disabled={training}
            className="rounded bg-[#C25E2A] px-2.5 py-1 text-[10px] font-medium text-white hover:bg-[#A94E20] disabled:opacity-60"
          >
            {training ? 'Training…' : bundle ? 'Retrain' : 'Train Models'}
          </button>
        </div>

        {/* Upload ResPlan.pkl card */}
        <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5 text-[10px]">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pkl"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleUploadPkl(f);
              e.target.value = '';
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <div className="font-semibold text-[#2B2623]">Train on ResPlan.pkl</div>
            <select
              value={maxPlansCap}
              onChange={(e) => setMaxPlansCap(Number(e.target.value))}
              disabled={training}
              className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-[9.5px] text-[#2B2623]"
              aria-label="Max plans to train"
            >
              <option value={0}>All plans</option>
              <option value={5000}>First 5,000</option>
              <option value={2000}>First 2,000</option>
            </select>
          </div>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={training}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded border border-[#C25E2A]/40 bg-[#FCEEE7] px-2.5 py-1.5 text-[10.5px] font-medium text-[#C25E2A] hover:bg-[#F7DFD2] disabled:opacity-60"
          >
            <Upload className="h-3.5 w-3.5" />
            {training && pklStatus ? 'Processing…' : 'Upload ResPlan.pkl & Train'}
          </button>
          <p className="mt-1.5 text-[9.5px] text-[#8A8076]">
            Parsed with a strict allowlist unpickler (no code execution). Temp file is deleted immediately after training.
          </p>
          {pklStatus && (
            <div className="mt-2 space-y-1">
              <div className="text-[10px] font-medium text-[#2B2623]">{pklStatus}</div>
              {pklProgress !== null && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFE8DC]">
                  <div
                    className="h-full bg-[#C25E2A] transition-all"
                    style={{ width: `${pklProgress}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {trainError && (
          <div className="rounded-md border border-[#D8B4AE] bg-[#EFE1DE] p-2 text-[10px] text-[#8C3B31]">
            {trainError}
          </div>
        )}

        {!bundle ? (
          <div className="rounded-md border border-[#E6DDD0] bg-white p-3 text-[10.5px] leading-relaxed text-[#6B6259]">
            No model trained yet. Upload <span className="font-mono text-[#2B2623]">ResPlan.pkl</span> above, or click{' '}
            <span className="font-semibold text-[#2B2623]">Train Models</span> to fit on your {allFlats.length} loaded workspace plans.
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5 text-[10px] text-[#6B6259]">
              <div>{bundle.corpusNote}</div>
              {bundle.audit && (
                <div className="mt-1 border-t border-[#EFE8DC] pt-1 font-mono text-[9.5px] text-[#8A8076]">
                  Audited {bundle.audit.globalsAllowedCount} safe globals ·{' '}
                  {Object.entries(bundle.audit.edgeCounts)
                    .map(([k, v]) => `${k}:${v}`)
                    .join(' ')}
                </div>
              )}
            </div>

            {/* Model A: Room-type prediction */}
            <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5 text-[10.5px]">
              <div className="flex items-center justify-between font-semibold text-[#2B2623]">
                <span>Model A · Room Type</span>
                <span className="font-mono text-[10px] text-[#6B6259]">
                  {bundle.modelA.seedsAveraged}-seed val
                </span>
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-2 font-mono text-[10px] tabular-nums">
                <div className="rounded bg-[#FAF6F0] px-2 py-1">
                  <div className="text-[#6B6259]">Majority F1</div>
                  <div className="font-semibold text-[#2B2623]">
                    {bundle.modelA.majorityValMacroF1.toFixed(3)}
                  </div>
                </div>
                <div className="rounded bg-[#FCEEE7] px-2 py-1">
                  <div className="text-[#C25E2A]">Softmax F1</div>
                  <div className="flex items-baseline gap-1.5 font-semibold text-[#C25E2A]">
                    <span>{bundle.modelA.modelValMacroF1.toFixed(3)}</span>
                    {f1DeltaVsMaj !== null && (
                      <span
                        className={`text-[9px] font-medium ${
                          f1DeltaVsMaj >= 0 ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'
                        }`}
                      >
                        {f1DeltaVsMaj >= 0 ? '+' : ''}
                        {f1DeltaVsMaj.toFixed(3)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              {f1DeltaVsPrev !== null && (
                <div
                  className={`mt-1.5 rounded px-2 py-0.5 text-[9.5px] font-medium ${
                    f1DeltaVsPrev > 0
                      ? 'bg-[#F2F6F1] text-[#3D5C3A]'
                      : f1DeltaVsPrev < 0
                        ? 'bg-[#FBF2F0] text-[#8C3B31]'
                        : 'bg-[#FAF6F0] text-[#6B6259]'
                  }`}
                >
                  vs previous run ({prevRun?.sourceLabel}, {prevRun?.planCount.toLocaleString()} plans):{' '}
                  {f1DeltaVsPrev >= 0 ? '+' : ''}
                  {f1DeltaVsPrev.toFixed(3)} macro-F1
                </div>
              )}
              {modelAPred && (
                <div className="mt-2 border-t border-[#EFE8DC] pt-2">
                  <div className="text-[10px] text-[#6B6259]">
                    Active room ({activeRoom.name}) top guesses:
                  </div>
                  <div className="mt-1 space-y-1">
                    {modelAPred.probabilities.map((p) => (
                      <div key={p.roomType} className="flex items-center gap-2 text-[10px]">
                        <span className="w-24 truncate text-[#2B2623]">
                          {ROOM_TYPE_LABELS[p.roomType] ?? p.roomType}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EFE8DC]">
                          <div
                            className="h-full bg-[#C25E2A]"
                            style={{ width: `${Math.round(p.probability * 100)}%` }}
                          />
                        </div>
                        <span className="w-9 text-right font-mono tabular-nums text-[#6B6259]">
                          {Math.round(p.probability * 100)}%
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[9.5px] text-[#8A8076]">{modelAPred.note}</p>
                </div>
              )}
              {roomAuditRows.length > 1 && (
                <div className="mt-2 border-t border-[#EFE8DC] pt-2">
                  <div className="flex items-center justify-between text-[10px] text-[#6B6259]">
                    <span>Room audit on this flat</span>
                    <span className="font-mono tabular-nums text-[#2B2623]">
                      {roomAuditRows.filter((r) => r.matched).length}/{roomAuditRows.length} match
                    </span>
                  </div>
                  <div className="mt-1 space-y-0.5 text-[9.5px]">
                    {roomAuditRows.map((r) => (
                      <div
                        key={r.roomId}
                        className="flex items-center justify-between gap-1 rounded bg-[#FAF6F0] px-1.5 py-0.5"
                      >
                        <span className="truncate font-medium text-[#2B2623]">{r.roomName}</span>
                        <span className="shrink-0 font-mono text-[#6B6259]">
                          {ROOM_TYPE_LABELS[r.predicted] ?? r.predicted} ({Math.round(r.confidence * 100)}%)
                          {' '}
                          <span className={r.matched ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'}>
                            {r.matched ? '✓' : '≠'}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Model B: Plausibility scorer */}
            {bundle.modelB && (
              <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5 text-[10.5px]">
                <div className="flex items-center justify-between font-semibold text-[#2B2623]">
                  <span>Model B · Plausibility</span>
                  {modelBPred && (
                    <span className="font-mono text-[10px] tabular-nums text-[#C25E2A]">
                      {Math.round(modelBPred.score * 100)}%
                    </span>
                  )}
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-2 font-mono text-[10px] tabular-nums">
                  <div className="rounded bg-[#FAF6F0] px-2 py-1">
                    <div className="text-[#6B6259]">Swap AUC</div>
                    <div className="font-semibold text-[#2B2623]">
                      {bundle.modelB.inFamilyAuc.toFixed(3)}
                    </div>
                  </div>
                  <div className="rounded bg-[#FAF6F0] px-2 py-1">
                    <div className="text-[#6B6259]">Held-out Rewire</div>
                    <div className="flex items-baseline gap-1 font-semibold text-[#2B2623]">
                      <span>{bundle.modelB.heldOutAuc.toFixed(3)}</span>
                      {holdDeltaVsPrev !== null && (
                        <span
                          className={`text-[9px] font-medium ${
                            holdDeltaVsPrev >= 0 ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'
                          }`}
                        >
                          {holdDeltaVsPrev >= 0 ? '+' : ''}
                          {holdDeltaVsPrev.toFixed(3)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <p className="mt-2 rounded bg-[#FAF3E6] px-2 py-1 text-[9.5px] font-medium text-[#8F5D14]">
                  {MODEL_B_DISCLAIMER}
                </p>
              </div>
            )}

            {/* Training History: Before vs After comparison */}
            {history.length > 0 && (
              <div className="rounded-md border border-[#E6DDD0] bg-white p-2.5 text-[10px]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#2B2623]">Run Comparison (History)</span>
                  {history.length > 1 && (
                    <button
                      onClick={() => {
                        clearTrainingHistory();
                        setHistory([]);
                      }}
                      className="text-[9.5px] text-[#8A8076] hover:text-[#2B2623]"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="mt-1.5 overflow-x-auto">
                  <table className="w-full text-left font-mono text-[9.5px] tabular-nums">
                    <thead>
                      <tr className="border-b border-[#EFE8DC] text-[#8A8076]">
                        <th className="py-1 pr-1 font-medium">Source</th>
                        <th className="py-1 pr-1 font-medium">Plans</th>
                        <th className="py-1 pr-1 font-medium">Maj</th>
                        <th className="py-1 pr-1 font-medium">F1</th>
                        <th className="py-1 font-medium">Rewire</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.slice(0, 5).map((h, i) => (
                        <tr
                          key={h.trainedAt}
                          className={`border-b border-[#F5EFE6] last:border-0 ${
                            i === 0 ? 'font-semibold text-[#2B2623]' : 'text-[#6B6259]'
                          }`}
                        >
                          <td className="py-1 pr-1">{h.sourceLabel}</td>
                          <td className="py-1 pr-1">{h.planCount.toLocaleString()}</td>
                          <td className="py-1 pr-1">{h.majorityValMacroF1.toFixed(2)}</td>
                          <td className="py-1 pr-1 text-[#C25E2A]">{h.modelValMacroF1.toFixed(3)}</td>
                          <td className="py-1">
                            {h.heldOutAuc !== null ? h.heldOutAuc.toFixed(2) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
