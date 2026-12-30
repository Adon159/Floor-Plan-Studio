import React, { useMemo, useState } from 'react';
import { Upload, Download, Check, AlertCircle, FileCode2, FileJson, Map as MapIcon } from 'lucide-react';
import type { CategoryMappingEntry, FlatProject, FurnitureType, LayoutRecord } from '../types/plan.ts';
import { DEFAULT_CATALOG } from '../lib/catalog.ts';
import { exportCategoryMappingPython } from '../lib/exporters.ts';
import { parseCubiCasaSvg, parseResPlanJson } from '../lib/dataset-importers.ts';

interface KeyPathStat {
  path: string;
  sampleType: string;
  count: number;
  sampleValues: string[];
}

function walkJsonSchema(
  node: unknown,
  pathPrefix: string,
  map: Map<string, { typeSet: Set<string>; count: number; samples: Set<string> }>,
  depth = 0,
) {
  if (depth > 5 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    const key = pathPrefix || '$';
    const cur = map.get(key) ?? { typeSet: new Set(), count: 0, samples: new Set() };
    cur.typeSet.add(`array[${node.length}]`);
    cur.count += 1;
    map.set(key, cur);
    for (const item of node.slice(0, 80)) {
      walkJsonSchema(item, `${pathPrefix}[]`, map, depth + 1);
    }
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const full = pathPrefix ? `${pathPrefix}.${k}` : k;
      if (v === null || v === undefined) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        const cur = map.get(full) ?? { typeSet: new Set(), count: 0, samples: new Set() };
        cur.typeSet.add(typeof v);
        cur.count += 1;
        if (typeof v === 'string' && v.trim() && cur.samples.size < 25) {
          cur.samples.add(v.trim());
        }
        map.set(full, cur);
      } else {
        walkJsonSchema(v, full, map, depth + 1);
      }
    }
  }
}

type InspectorTab = '3dfront' | 'resplan' | 'cubicasa';

interface InspectorViewProps {
  mappings: CategoryMappingEntry[];
  onChangeMappings: (next: CategoryMappingEntry[]) => void;
  onImportDataset: (flat: FlatProject, layouts: LayoutRecord[], summary: string) => void;
}

export function InspectorView({
  mappings,
  onChangeMappings,
  onImportDataset,
}: InspectorViewProps) {
  const [tab, setTab] = useState<InspectorTab>('3dfront');
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [keyStats, setKeyStats] = useState<KeyPathStat[]>([]);
  const [selectedCategoryPath, setSelectedCategoryPath] = useState<string>('');
  const [rawStringsByPath, setRawStringsByPath] = useState<Record<string, string[]>>({});
  const [newSourceName, setNewSourceName] = useState('');

  function handleResPlanUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setImportStatus(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const result = parseResPlanJson(String(reader.result), file.name);
        setImportStatus(result.summary);
        onImportDataset(result.flat, result.layouts, result.summary);
      } catch (err) {
        setError(
          err instanceof Error
            ? `ResPlan import failed: ${err.message}`
            : 'Could not parse ResPlan file.',
        );
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleCubiCasaUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setImportStatus(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const result = parseCubiCasaSvg(String(reader.result), file.name);
        setImportStatus(result.summary);
        onImportDataset(result.flat, result.layouts, result.summary);
      } catch (err) {
        setError(
          err instanceof Error
            ? `CubiCasa5k import failed: ${err.message}`
            : 'Could not parse CubiCasa5k SVG.',
        );
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function collectStringsForPath(root: unknown, targetPath: string): string[] {
    const segments = targetPath.replace(/\[\]/g, '.[].').split('.').filter(Boolean);
    const out = new Set<string>();
    function recurse(node: unknown, idx: number) {
      if (node === null || node === undefined) return;
      if (idx >= segments.length) {
        if (typeof node === 'string' && node.trim()) out.add(node.trim());
        return;
      }
      const seg = segments[idx];
      if (seg === '[]' && Array.isArray(node)) {
        for (const el of node) recurse(el, idx + 1);
      } else if (typeof node === 'object' && !Array.isArray(node)) {
        recurse((node as Record<string, unknown>)[seg], idx + 1);
      }
    }
    recurse(root, 0);
    return Array.from(out).sort();
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const map = new Map<string, { typeSet: Set<string>; count: number; samples: Set<string> }>();
        walkJsonSchema(parsed, '', map);
        const stats: KeyPathStat[] = Array.from(map.entries())
          .map(([path, info]) => ({
            path,
            sampleType: Array.from(info.typeSet).slice(0, 2).join(', '),
            count: info.count,
            sampleValues: Array.from(info.samples).slice(0, 6),
          }))
          .sort((a, b) => a.path.localeCompare(b.path));

        const extracted: Record<string, string[]> = {};
        let suggested = '';
        for (const s of stats) {
          if (s.sampleType.includes('string')) {
            extracted[s.path] = collectStringsForPath(parsed, s.path);
            if (!suggested && /category|type|super|title|class/i.test(s.path)) {
              suggested = s.path;
            }
          }
        }
        setFileName(file.name);
        setKeyStats(stats);
        setRawStringsByPath(extracted);
        setSelectedCategoryPath(suggested || Object.keys(extracted)[0] || '');
      } catch (err) {
        setError(
          err instanceof Error
            ? `Could not parse JSON file: ${err.message}`
            : 'Invalid JSON file.',
        );
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const discoveredCategories = useMemo(
    () => (selectedCategoryPath ? rawStringsByPath[selectedCategoryPath] ?? [] : []),
    [rawStringsByPath, selectedCategoryPath],
  );

  function addDiscoveredToMapping(cat: string) {
    if (mappings.some((m) => m.sourceCategory.toLowerCase() === cat.toLowerCase())) return;
    onChangeMappings([
      ...mappings,
      { sourceCategory: cat, targetType: 'ignore', verified: false },
    ]);
  }

  function updateEntry(idx: number, patch: Partial<CategoryMappingEntry>) {
    onChangeMappings(mappings.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  }

  function addManualEntry() {
    const trimmed = newSourceName.trim();
    if (!trimmed) return;
    addDiscoveredToMapping(trimmed);
    setNewSourceName('');
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-6 lg:p-8">
      <div className="flex flex-col gap-4 border-b border-[#E6DDD0] pb-6 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#2B2623]">
            Dataset Inspector &amp; Importers
          </h1>
          <p className="mt-1 text-sm text-[#6B6259]">
            Inspect 3D-FRONT schemas locally or import unseen ResPlan and CubiCasa5k floor plans straight into the held-out Test Split.
          </p>
        </div>
        {tab === '3dfront' && (
          <div className="flex items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-md border border-[#D8CCB8] bg-white px-3.5 py-2 text-xs font-medium text-[#2B2623] hover:bg-[#FAF6F0]">
              <Upload className="h-3.5 w-3.5" />
              Inspect Local JSON
              <input type="file" accept=".json,application/json" className="hidden" onChange={handleFileChange} />
            </label>
            <button
              onClick={() => exportCategoryMappingPython(mappings)}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#C25E2A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#A94E20]"
            >
              <Download className="h-3.5 w-3.5" />
              Export CATEGORY_KEYWORDS
            </button>
          </div>
        )}
      </div>

      {/* 3-Tab Switcher */}
      <div className="flex flex-wrap gap-2 border-b border-[#E6DDD0] text-xs font-medium">
        {(
          [
            ['3dfront', '3D-FRONT JSON', FileJson],
            ['resplan', 'ResPlan Importer', MapIcon],
            ['cubicasa', 'CubiCasa5k SVG', FileCode2],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => {
              setTab(id);
              setError(null);
              setImportStatus(null);
            }}
            className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 transition-colors ${
              tab === id
                ? 'border-[#C25E2A] text-[#C25E2A]'
                : 'border-transparent text-[#6B6259] hover:text-[#2B2623]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-[#8C3B31]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {importStatus && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-[#3D5C3A]">
          <Check className="h-4 w-4 shrink-0" />
          {importStatus}
        </div>
      )}

      {/* --- RESPLAN TAB --- */}
      {tab === 'resplan' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-[#E6DDD0] bg-white p-6 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#2B2623]">
                  Import ResPlan Vector Floor Plan (CC BY 4.0)
                </h2>
                <p className="max-w-2xl text-xs leading-relaxed text-[#6B6259]">
                  ResPlan provides ~17,000 residential vector floor plans (room polygons, doors, windows) licensed under <strong>CC BY 4.0</strong> (commercial-friendly). Because it contains bare floor plans without furniture, it is ideal for testing how well your model generalizes to unseen room layouts.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-md bg-[#C25E2A] px-4 py-2 text-xs font-medium text-white hover:bg-[#A94E20]">
                <Upload className="h-3.5 w-3.5" />
                Upload ResPlan JSON / GeoJSON
                <input
                  type="file"
                  accept=".json,.geojson,application/json"
                  className="hidden"
                  onChange={handleResPlanUpload}
                />
              </label>
            </div>
            <div className="border-t border-slate-100 pt-3 text-xs text-[#6B6259]">
              Source:{' '}
              <a
                href="https://github.com/m-agour/ResPlan"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[#C25E2A] underline underline-offset-2"
              >
                github.com/m-agour/ResPlan
              </a>{' '}
              · Coordinates in metres, cm, or mm are automatically scaled to millimetres and tagged as <code className="font-mono text-[#2B2623]">dataset_split = test</code>.
            </div>
          </div>

          <div className="rounded-lg border border-dashed border-[#D8CCB8] bg-white px-6 py-8 text-xs text-[#6B6259] space-y-2">
            <div className="font-medium text-[#2B2623]">Accepted formats (parsed strictly in browser memory)</div>
            <ul className="list-disc pl-5 space-y-1 text-[#6B6259]">
              <li>GeoJSON <code className="font-mono text-[#2B2623]">FeatureCollection</code> with Polygon / MultiPolygon room features tagged with <code className="font-mono text-[#2B2623]">room_type</code> or <code className="font-mono text-[#2B2623]">type</code>.</li>
              <li>ResPlan dictionary JSON with keys like <code className="font-mono text-[#2B2623]">living</code>, <code className="font-mono text-[#2B2623]">bedroom</code>, <code className="font-mono text-[#2B2623]">kitchen</code>, <code className="font-mono text-[#2B2623]">bathroom</code>, and <code className="font-mono text-[#2B2623]">balcony</code>.</li>
            </ul>
          </div>
        </div>
      )}

      {/* --- CUBICASA5K TAB --- */}
      {tab === 'cubicasa' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-[#E6DDD0] bg-white p-6 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#2B2623]">
                  Import CubiCasa5k SVG Floor Plan (CC BY-NC-SA 3.0 IGO)
                </h2>
                <p className="max-w-2xl text-xs leading-relaxed text-[#6B6259]">
                  CubiCasa5k contains 5,000 real Finnish residential <code className="font-mono text-[#2B2623]">model.svg</code> plans across 80+ structural and fixture categories. Licensed strictly for <strong>non-commercial research</strong> — use it to stress-test multi-room geometry and fixed kitchen/bath fixtures.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-md bg-[#C25E2A] px-4 py-2 text-xs font-medium text-white hover:bg-[#A94E20]">
                <Upload className="h-3.5 w-3.5" />
                Upload CubiCasa5k model.svg
                <input
                  type="file"
                  accept=".svg,image/svg+xml"
                  className="hidden"
                  onChange={handleCubiCasaUpload}
                />
              </label>
            </div>
            <div className="border-t border-slate-100 pt-3 text-xs text-[#6B6259]">
              Extracts <code className="font-mono text-[#2B2623]">&lt;g class=&quot;Space ...&quot;&gt;</code> room polygons and <code className="font-mono text-[#2B2623]">&lt;g class=&quot;FixedFurniture ...&quot;&gt;</code> fixtures locally in your browser. Imported flats open directly in Studio tagged as <code className="font-mono text-[#2B2623]">dataset_split = test</code>.
            </div>
          </div>
        </div>
      )}

      {/* --- 3D-FRONT TAB --- */}
      {tab === '3dfront' && (
        <>
          <div className="rounded-lg border border-[#E6DDD0] bg-white px-4 py-3 text-xs text-[#6B6259]">
            Obtain official 3D-FRONT scene files directly from the{' '}
            <a
              href="https://tianchi.aliyun.com/specials/promotion/alibaba-3d-scene-dataset"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[#C25E2A] underline underline-offset-2"
            >
              Alibaba Tianchi dataset page
            </a>
            . No field names are assumed here — every key path shown below comes directly from the file you drop in. Raw files stay in browser memory.
          </div>

          {/* Discovered schema tree */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#2B2623]">
            Discovered Key Paths {fileName ? `— ${fileName}` : ''}
          </h2>
          {keyStats.length > 0 && (
            <span className="font-mono text-xs tabular-nums text-[#6B6259]">
              {keyStats.length} paths discovered
            </span>
          )}
        </div>

        {keyStats.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#D8CCB8] bg-white px-6 py-10 text-center">
            <p className="text-sm font-medium text-[#2B2623]">No JSON file loaded yet.</p>
            <p className="mt-1 text-xs text-[#6B6259]">
              Click “Inspect Local JSON” above to examine a real 3D-FRONT house file or exported room JSON.
            </p>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-5">
            <div className="max-h-[420px] overflow-auto rounded-lg border border-[#E6DDD0] bg-white lg:col-span-3">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 border-b border-[#E6DDD0] bg-[#FAF6F0] text-[#6B6259]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Key Path</th>
                    <th className="px-3 py-2 font-medium">Type</th>
                    <th className="px-3 py-2 font-medium">Sample Values</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {keyStats.map((stat) => (
                    <tr
                      key={stat.path}
                      onClick={() => {
                        if (rawStringsByPath[stat.path]) setSelectedCategoryPath(stat.path);
                      }}
                      className={`cursor-pointer hover:bg-[#FAF6F0] ${
                        selectedCategoryPath === stat.path ? 'bg-[#C25E2A]/5' : ''
                      }`}
                    >
                      <td className="px-3 py-2 font-mono text-[#2B2623]">{stat.path}</td>
                      <td className="px-3 py-2 font-mono text-[#6B6259]">{stat.sampleType}</td>
                      <td className="px-3 py-2 text-[#6B6259] truncate max-w-[200px]">
                        {stat.sampleValues.join(', ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 rounded-lg border border-[#E6DDD0] bg-white p-4 lg:col-span-2">
              <div className="text-sm font-semibold text-[#2B2623]">Distinct Strings</div>
              <select
                value={selectedCategoryPath}
                onChange={(e) => setSelectedCategoryPath(e.target.value)}
                className="w-full rounded-md border border-[#D8CCB8] bg-white px-2.5 py-1.5 font-mono text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
              >
                {Object.keys(rawStringsByPath).map((p) => (
                  <option key={p} value={p}>
                    {p} ({rawStringsByPath[p].length})
                  </option>
                ))}
              </select>
              <div className="max-h-[300px] space-y-1.5 overflow-auto pr-1">
                {discoveredCategories.map((val) => {
                  const mapped = mappings.some(
                    (m) => m.sourceCategory.toLowerCase() === val.toLowerCase(),
                  );
                  return (
                    <div
                      key={val}
                      className="flex items-center justify-between border-b border-slate-100 py-1.5 text-xs"
                    >
                      <span className="font-mono text-[#2B2623] truncate pr-2">{val}</span>
                      <button
                        onClick={() => addDiscoveredToMapping(val)}
                        disabled={mapped}
                        className="whitespace-nowrap rounded border border-[#D8CCB8] px-2 py-0.5 text-[11px] font-medium text-[#4E463F] hover:bg-[#FAF6F0] disabled:border-transparent disabled:text-[#3D5C3A]"
                      >
                        {mapped ? 'Mapped' : 'Add to map'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Category mapping editor */}
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#2B2623]">
              Category Mapping Table (Unverified Seed vs. Checked)
            </h2>
            <p className="text-xs text-[#6B6259]">
              Verify each real category name against your catalog types before exporting for training.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newSourceName}
              onChange={(e) => setNewSourceName(e.target.value)}
              placeholder="Add category string..."
              className="h-8 rounded-md border border-[#D8CCB8] bg-white px-2.5 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
            />
            <button
              onClick={addManualEntry}
              className="h-8 whitespace-nowrap rounded-md border border-[#D8CCB8] bg-white px-3 text-xs font-medium text-[#4E463F] hover:bg-[#FAF6F0]"
            >
              Add
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#E6DDD0] bg-white">
          <table className="w-full min-w-[600px] border-collapse text-left text-xs">
            <thead className="border-b border-[#E6DDD0] bg-[#FAF6F0] text-[#6B6259]">
              <tr>
                <th className="px-4 py-2.5 font-medium">3D-FRONT Category String</th>
                <th className="px-4 py-2.5 font-medium">Mapped Catalog Type</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6DDD0]">
              {mappings.map((entry, idx) => (
                <tr key={`${entry.sourceCategory}-${idx}`}>
                  <td className="px-4 py-2.5 font-mono text-[#2B2623]">{entry.sourceCategory}</td>
                  <td className="px-4 py-2.5">
                    <select
                      value={entry.targetType}
                      onChange={(e) =>
                        updateEntry(idx, {
                          targetType: e.target.value as FurnitureType | 'fixture' | 'ignore',
                        })
                      }
                      className="rounded border border-[#D8CCB8] bg-white px-2 py-1 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    >
                      <option value="ignore">Ignore</option>
                      <option value="fixture">Fixed Fixture (Input Only)</option>
                      {DEFAULT_CATALOG.map((c) => (
                        <option key={c.type} value={c.type}>
                          {c.label} ({c.type})
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5">
                    <button
                      onClick={() => updateEntry(idx, { verified: !entry.verified })}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-medium ${
                        entry.verified
                          ? 'border-emerald-200 bg-emerald-50 text-[#3D5C3A]'
                          : 'border-[#D8CCB8] bg-white text-[#6B6259]'
                      }`}
                    >
                      {entry.verified && <Check className="h-3 w-3" />}
                      {entry.verified ? 'Verified' : 'Unverified'}
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => onChangeMappings(mappings.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-[#8C3B31]"
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
