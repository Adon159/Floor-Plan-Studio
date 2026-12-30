import { useState } from 'react';
import { Camera, ScanLine, Upload, AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import type { DisplayUnit, RoomType } from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import { formatArea, formatLength } from '../lib/geometry.ts';
import {
  buildSummaryFromRawMesh,
  isRoomPlanJson,
  parseObjBuffer,
  parsePlyBuffer,
  parseRoomPlanJson,
} from '../lib/scan-parsers.ts';
import type {
  ExtractedPhotoScanRoom,
  ParsedScanSummary,
  RawMeshData,
  ScanUnit,
  ScanUpAxis,
} from '../lib/scan-types.ts';

interface LidarScanTabProps {
  displayUnit: DisplayUnit;
  onConfirmScanSummary: (summary: ParsedScanSummary) => void;
  onConfirmPhotoExtraction: (room: ExtractedPhotoScanRoom) => void;
}

interface ResizedPhoto {
  id: string;
  name: string;
  previewUrl: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string; // base64 without data: prefix
}

function resizeImageFile(file: File, maxDim = 1280): Promise<ResizedPhoto> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const img = new Image();
      img.onerror = () => reject(new Error(`Unsupported image file: ${file.name}.`));
      img.onload = () => {
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for image preparation.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const outMime: 'image/jpeg' = 'image/jpeg';
        const outUrl = canvas.toDataURL(outMime, 0.84);
        const base64 = outUrl.split(',')[1] ?? '';
        resolve({
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          previewUrl: outUrl,
          mimeType: outMime,
          data: base64,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function LidarScanTab({
  displayUnit,
  onConfirmScanSummary,
  onConfirmPhotoExtraction,
}: LidarScanTabProps) {
  const [mode, setMode] = useState<'file' | 'photo'>('file');
  const [error, setError] = useState<string | null>(null);

  // Scan file import state
  const [rawMesh, setRawMesh] = useState<RawMeshData | null>(null);
  const [unit, setUnit] = useState<ScanUnit>('m');
  const [upAxis, setUpAxis] = useState<ScanUpAxis>('y');
  const [summary, setSummary] = useState<ParsedScanSummary | null>(null);
  const [customTitle, setCustomTitle] = useState('');

  // Photo / Sketch AI extraction state
  const [photos, setPhotos] = useState<ResizedPhoto[]>([]);
  const [knownWallMm, setKnownWallMm] = useState('');
  const [ceilingMm, setCeilingMm] = useState('2700');
  const [roomHint, setRoomHint] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [extracted, setExtracted] = useState<ExtractedPhotoScanRoom | null>(null);

  function recomputeRawMesh(mesh: RawMeshData, nextUnit: ScanUnit, nextAxis: ScanUpAxis) {
    try {
      const next = buildSummaryFromRawMesh(mesh, nextUnit, nextAxis);
      setSummary(next);
      if (!customTitle) setCustomTitle(next.title);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse scan geometry.');
      setSummary(null);
    }
  }

  async function handleScanFile(file: File) {
    setError(null);
    setSummary(null);
    setRawMesh(null);
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.json')) {
        const text = await file.text();
        if (!isRoomPlanJson(text)) {
          throw new Error(
            'This JSON file does not match Apple RoomPlan format (expected a "walls" array with transforms). Use the "Room / Flat JSON" tab for FlatPlan exports.',
          );
        }
        const parsed = parseRoomPlanJson(text, file.name);
        setSummary(parsed);
        setCustomTitle(parsed.title);
        setUnit('m');
        setUpAxis('y');
      } else if (lower.endsWith('.obj')) {
        const text = await file.text();
        const mesh = parseObjBuffer(text, file.name);
        setRawMesh(mesh);
        setCustomTitle(`${file.name.replace(/\.obj$/i, '')} (Scan)`);
        recomputeRawMesh(mesh, unit, upAxis);
      } else if (lower.endsWith('.ply')) {
        const buf = await file.arrayBuffer();
        const mesh = parsePlyBuffer(buf, file.name);
        setRawMesh(mesh);
        setCustomTitle(`${file.name.replace(/\.ply$/i, '')} (Scan)`);
        recomputeRawMesh(mesh, unit, upAxis);
      } else {
        throw new Error('Supported formats: Apple RoomPlan (.json), Wavefront (.obj), or Polygon (.ply).');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read scan file.');
    }
  }

  async function handleAddPhotos(fileList: FileList) {
    setError(null);
    const remaining = Math.max(0, 4 - photos.length);
    const files = Array.from(fileList).slice(0, remaining);
    if (files.length === 0) {
      setError('You can upload up to 4 room photos or sketches at once.');
      return;
    }
    try {
      const prepared = await Promise.all(files.map((f) => resizeImageFile(f)));
      setPhotos((prev) => [...prev, ...prepared].slice(0, 4));
      setExtracted(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process image.');
    }
  }

  async function handleAnalyzePhotos() {
    if (photos.length === 0) {
      setError('Upload at least one room photo or floor plan sketch first.');
      return;
    }
    setAnalyzing(true);
    setError(null);
    try {
      const wallVal = Number(knownWallMm);
      const ceilVal = Number(ceilingMm);
      const res = await fetch('/api/scan/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          images: photos.map((p) => ({ mimeType: p.mimeType, data: p.data })),
          knownWallMm: Number.isFinite(wallVal) && wallVal >= 800 ? wallVal : undefined,
          ceilingHeightMm: Number.isFinite(ceilVal) && ceilVal >= 1800 ? ceilVal : undefined,
          roomHint: roomHint.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not extract room geometry from image(s).');
      }
      setExtracted(data.room as ExtractedPhotoScanRoom);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo extraction failed.');
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Mode switcher */}
      <div className="grid grid-cols-2 gap-1.5 rounded-md border border-[#E6DDD0] bg-[#FAF6F0] p-1">
        <button
          type="button"
          onClick={() => {
            setMode('file');
            setError(null);
          }}
          className={`inline-flex items-center justify-center gap-1.5 rounded py-1.5 text-[11px] font-medium transition-colors ${
            mode === 'file' ? 'bg-white text-[#C25E2A] shadow-xs' : 'text-[#6B6259] hover:text-[#2B2623]'
          }`}
        >
          <ScanLine className="h-3.5 w-3.5" />
          Scan File (.json / .obj / .ply)
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('photo');
            setError(null);
          }}
          className={`inline-flex items-center justify-center gap-1.5 rounded py-1.5 text-[11px] font-medium transition-colors ${
            mode === 'photo' ? 'bg-white text-[#C25E2A] shadow-xs' : 'text-[#6B6259] hover:text-[#2B2623]'
          }`}
        >
          <Camera className="h-3.5 w-3.5" />
          Photos / Sketch (AI)
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-[#DFC2BC] bg-[#EFE1DE] px-3 py-2 text-[11px] text-[#8C3B31]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {mode === 'file' ? (
        <div className="space-y-3">
          <p className="leading-relaxed text-[#6B6259]">
            Import an Apple RoomPlan <span className="font-mono">.json</span>, Polycam/scanner{' '}
            <span className="font-mono">.obj</span>, or point cloud{' '}
            <span className="font-mono">.ply</span>. Files are parsed locally in your browser and
            open with a toggleable 3D scan overlay.
          </p>

          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[#D8CCB8] bg-[#FBF8F3] px-5 py-7 text-center transition-colors hover:border-[#C25E2A]">
            <Upload className="h-5 w-5 text-[#6B6259]" />
            <span className="mt-2 font-medium text-[#2B2623]">Choose LiDAR scan file</span>
            <span className="mt-1 text-[11px] text-[#6B6259]">
              RoomPlan .json · Wavefront .obj · ASCII or binary .ply
            </span>
            <input
              type="file"
              accept=".json,.obj,.ply"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleScanFile(file);
                e.target.value = '';
              }}
            />
          </label>

          {/* Scale / axis confirmation controls for raw OBJ/PLY scans */}
          {rawMesh && (
            <div className="grid grid-cols-2 gap-3 rounded-md border border-[#E6DDD0] bg-[#FAF6F0]/70 p-3">
              <label className="space-y-1">
                <span className="font-medium text-[#4E463F]">Source Unit</span>
                <select
                  value={unit}
                  onChange={(e) => {
                    const nextU = e.target.value as ScanUnit;
                    setUnit(nextU);
                    recomputeRawMesh(rawMesh, nextU, upAxis);
                  }}
                  className="w-full rounded border border-[#D8CCB8] bg-white px-2 py-1 font-mono text-[11px] text-[#2B2623]"
                >
                  <option value="m">Metres (m)</option>
                  <option value="cm">Centimetres (cm)</option>
                  <option value="mm">Millimetres (mm)</option>
                  <option value="ft">Feet (ft)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-[#4E463F]">Vertical Up Axis</span>
                <select
                  value={upAxis}
                  onChange={(e) => {
                    const nextAxis = e.target.value as ScanUpAxis;
                    setUpAxis(nextAxis);
                    recomputeRawMesh(rawMesh, unit, nextAxis);
                  }}
                  className="w-full rounded border border-[#D8CCB8] bg-white px-2 py-1 font-mono text-[11px] text-[#2B2623]"
                >
                  <option value="y">Y-Up (RoomPlan / ARKit)</option>
                  <option value="z">Z-Up (Blender / CAD / LiDAR)</option>
                </select>
              </label>
            </div>
          )}

          {/* Parsed summary preview */}
          {summary && (
            <div className="space-y-3 rounded-md border border-[#DCE6DA] bg-[#F5F8F4] p-3.5">
              <div className="flex items-center gap-2 text-[#3D5C3A]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="font-semibold">
                  Scan ready · {summary.format.replace('_', ' ')}
                </span>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#4E463F]">Plan Name</span>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  className="w-full rounded border border-[#D8CCB8] bg-white px-2.5 py-1.5 text-xs text-[#2B2623]"
                />
              </label>

              <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                <div className="rounded border border-[#E6DDD0] bg-white px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#6B6259]">Footprint</div>
                  <div className="font-semibold text-[#2B2623]">
                    {formatLength(summary.widthMm, displayUnit)} ×{' '}
                    {formatLength(summary.depthMm, displayUnit)}
                  </div>
                </div>
                <div className="rounded border border-[#E6DDD0] bg-white px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#6B6259]">Area / Ceiling</div>
                  <div className="font-semibold text-[#2B2623]">
                    {formatArea(summary.areaSqm, displayUnit)} ·{' '}
                    {formatLength(summary.ceilingHeightMm, displayUnit)}
                  </div>
                </div>
                <div className="rounded border border-[#E6DDD0] bg-white px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#6B6259]">Detected</div>
                  <div className="font-semibold text-[#2B2623]">
                    {summary.polygon.length} walls · {summary.openings.length} openings
                  </div>
                </div>
              </div>

              {summary.warnings.map((w, i) => (
                <p key={i} className="text-[11px] text-[#6B6259]">
                  · {w}
                </p>
              ))}

              <button
                type="button"
                onClick={() =>
                  onConfirmScanSummary({
                    ...summary,
                    title: customTitle.trim() || summary.title,
                  })
                }
                className="w-full rounded-md bg-[#C25E2A] px-4 py-2 font-medium text-white hover:bg-[#A94E20]"
              >
                Create Plan from Scan
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="leading-relaxed text-[#6B6259]">
            Upload 1–4 wide-angle room photos or a hand-drawn floor plan sketch. Providing one
            known wall length improves metric accuracy.
          </p>

          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[#D8CCB8] bg-[#FBF8F3] px-5 py-5 text-center transition-colors hover:border-[#C25E2A]">
            <Camera className="h-5 w-5 text-[#6B6259]" />
            <span className="mt-1.5 font-medium text-[#2B2623]">
              Add room photos or floor sketch ({photos.length}/4)
            </span>
            <span className="mt-0.5 text-[11px] text-[#6B6259]">
              PNG, JPEG, or WebP · automatically resized for fast upload
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleAddPhotos(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          {photos.length > 0 && (
            <div className="grid grid-cols-4 gap-2">
              {photos.map((p) => (
                <div
                  key={p.id}
                  className="group relative aspect-square overflow-hidden rounded border border-[#E6DDD0] bg-[#FAF6F0]"
                >
                  <img src={p.previewUrl} alt={p.name} className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setPhotos((prev) => prev.filter((item) => item.id !== p.id))}
                    className="absolute right-1 top-1 rounded bg-black/60 p-1 text-white opacity-90 hover:bg-black"
                    aria-label={`Remove ${p.name}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#4E463F]">
                Known Wall Length (mm, optional)
              </span>
              <input
                type="number"
                min={800}
                max={20000}
                step={50}
                placeholder="e.g., 4200"
                value={knownWallMm}
                onChange={(e) => setKnownWallMm(e.target.value)}
                className="w-full rounded border border-[#D8CCB8] bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#2B2623]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#4E463F]">
                Ceiling Height (mm)
              </span>
              <input
                type="number"
                min={1800}
                max={6000}
                step={50}
                value={ceilingMm}
                onChange={(e) => setCeilingMm(e.target.value)}
                className="w-full rounded border border-[#D8CCB8] bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#2B2623]"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[#4E463F]">
              Room Context (optional)
            </span>
            <input
              type="text"
              placeholder="e.g., Small bedroom with window on left wall and closet on right"
              value={roomHint}
              onChange={(e) => setRoomHint(e.target.value)}
              className="w-full rounded border border-[#D8CCB8] bg-white px-2.5 py-1.5 text-xs text-[#2B2623]"
            />
          </label>

          {!extracted ? (
            <button
              type="button"
              disabled={analyzing || photos.length === 0}
              onClick={() => void handleAnalyzePhotos()}
              className="w-full rounded-md bg-[#C25E2A] px-4 py-2 font-medium text-white hover:bg-[#A94E20] disabled:opacity-50"
            >
              {analyzing ? 'Analyzing room geometry…' : 'Analyze Room'}
            </button>
          ) : (
            <div className="space-y-3 rounded-md border border-[#DCE6DA] bg-[#F5F8F4] p-3.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#3D5C3A]">
                  <CheckCircle2 className="h-4 w-4" />
                  Room extracted — confirm details
                </span>
                <button
                  type="button"
                  onClick={() => setExtracted(null)}
                  className="text-[11px] text-[#6B6259] hover:text-[#2B2623]"
                >
                  Re-analyze
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-[#4E463F]">Room Name</span>
                  <input
                    type="text"
                    value={extracted.roomName}
                    onChange={(e) =>
                      setExtracted({ ...extracted, roomName: e.target.value })
                    }
                    className="w-full rounded border border-[#D8CCB8] bg-white px-2 py-1 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-[#4E463F]">Room Type</span>
                  <select
                    value={extracted.roomType}
                    onChange={(e) =>
                      setExtracted({ ...extracted, roomType: e.target.value as RoomType })
                    }
                    className="w-full rounded border border-[#D8CCB8] bg-white px-2 py-1 text-xs"
                  >
                    {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
                      <option key={rt} value={rt}>
                        {ROOM_TYPE_LABELS[rt]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                <div className="rounded border border-[#E6DDD0] bg-white px-2 py-1">
                  <div className="font-sans text-[10px] text-[#6B6259]">Size</div>
                  <div className="font-semibold">
                    {formatLength(extracted.widthMm, displayUnit)} ×{' '}
                    {formatLength(extracted.depthMm, displayUnit)}
                  </div>
                </div>
                <div className="rounded border border-[#E6DDD0] bg-white px-2 py-1">
                  <div className="font-sans text-[10px] text-[#6B6259]">Ceiling</div>
                  <div className="font-semibold">
                    {formatLength(extracted.ceilingHeightMm, displayUnit)}
                  </div>
                </div>
                <div className="rounded border border-[#E6DDD0] bg-white px-2 py-1">
                  <div className="font-sans text-[10px] text-[#6B6259]">Found</div>
                  <div className="font-semibold">
                    {extracted.openings.length} op · {extracted.furniture.length} items
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-snug text-[#4E463F]">
                {extracted.confidenceNote}
              </p>

              <button
                type="button"
                onClick={() => onConfirmPhotoExtraction(extracted)}
                className="w-full rounded-md bg-[#C25E2A] px-4 py-2 font-medium text-white hover:bg-[#A94E20]"
              >
                Create Plan from Photos
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
