import { RotateCcw } from 'lucide-react';
import type { CatalogItemDef, DisplayUnit } from '../types/plan.ts';
import { DEFAULT_CATALOG, DEFAULT_EXTERIOR_WALL_MM, DEFAULT_INTERIOR_WALL_MM, DEFAULT_WALKWAY_WIDTH_MM } from '../lib/catalog.ts';
import { formatLength } from '../lib/geometry.ts';

interface CatalogViewProps {
  catalog: CatalogItemDef[];
  exteriorWallMm: number;
  interiorWallMm: number;
  walkwayWidthMm: number;
  displayUnit: DisplayUnit;
  onChangeCatalog: (next: CatalogItemDef[]) => void;
  onChangeDefaults: (patch: {
    exteriorWallMm?: number;
    interiorWallMm?: number;
    walkwayWidthMm?: number;
  }) => void;
}

export function CatalogView({
  catalog,
  exteriorWallMm,
  interiorWallMm,
  walkwayWidthMm,
  displayUnit,
  onChangeCatalog,
  onChangeDefaults,
}: CatalogViewProps) {
  function updateItem(idx: number, patch: Partial<CatalogItemDef>) {
    onChangeCatalog(catalog.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  }

  function resetAll() {
    onChangeCatalog(DEFAULT_CATALOG);
    onChangeDefaults({
      exteriorWallMm: DEFAULT_EXTERIOR_WALL_MM,
      interiorWallMm: DEFAULT_INTERIOR_WALL_MM,
      walkwayWidthMm: DEFAULT_WALKWAY_WIDTH_MM,
    });
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-6 lg:p-8">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Catalog &amp; Architectural Defaults
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Edit reference furniture sizes fed to the AI model and adjust wall thickness defaults used for Clear Interior vs. Wall Centreline area calculations.
          </p>
        </div>
        <button
          onClick={resetAll}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Placeholders
        </button>
      </div>

      {/* Wall thickness & walkway defaults */}
      <div className="grid gap-6 border-b border-slate-200 pb-8 sm:grid-cols-3">
        <label className="space-y-1.5">
          <span className="text-xs font-medium text-slate-700">
            Exterior Wall Thickness (placeholder)
          </span>
          <input
            type="number"
            min={60}
            max={600}
            step={10}
            value={exteriorWallMm}
            onChange={(e) =>
              onChangeDefaults({ exteriorWallMm: Math.max(60, Number(e.target.value) || 200) })
            }
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-slate-500">
            Displayed as {formatLength(exteriorWallMm, displayUnit)}
          </span>
        </label>

        <label className="space-y-1.5">
          <span className="text-xs font-medium text-slate-700">
            Interior Partition Thickness (placeholder)
          </span>
          <input
            type="number"
            min={40}
            max={400}
            step={10}
            value={interiorWallMm}
            onChange={(e) =>
              onChangeDefaults({ interiorWallMm: Math.max(40, Number(e.target.value) || 100) })
            }
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-slate-500">
            Displayed as {formatLength(interiorWallMm, displayUnit)}
          </span>
        </label>

        <label className="space-y-1.5">
          <span className="text-xs font-medium text-slate-700">
            Reference Walkway Width (placeholder)
          </span>
          <input
            type="number"
            min={400}
            max={1600}
            step={50}
            value={walkwayWidthMm}
            onChange={(e) =>
              onChangeDefaults({ walkwayWidthMm: Math.max(400, Number(e.target.value) || 900) })
            }
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-slate-500">
            Displayed as {formatLength(walkwayWidthMm, displayUnit)}
          </span>
        </label>
      </div>

      {/* Movable Furniture Catalog */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full min-w-[740px] border-collapse text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium">Category</th>
              <th className="px-4 py-3 font-medium">Layer</th>
              <th className="px-4 py-3 font-medium text-right">Width (mm)</th>
              <th className="px-4 py-3 font-medium text-right">Depth (mm)</th>
              <th className="px-4 py-3 font-medium">Status &amp; Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {catalog.map((item, idx) => (
              <tr key={item.type} className="hover:bg-slate-50/50">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{item.label}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {item.type} · {item.isCoreCatalog ? '15 core types' : 'Optional accent'}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-slate-600">{item.category}</td>
                <td className="px-4 py-2.5 font-mono text-slate-600">{item.defaultLayer}</td>
                <td className="px-4 py-2.5 text-right">
                  <input
                    type="number"
                    min={150}
                    max={5000}
                    step={20}
                    value={item.defaultWidthMm}
                    onChange={(e) =>
                      updateItem(idx, {
                        defaultWidthMm: Math.max(150, Number(e.target.value) || item.defaultWidthMm),
                        isPlaceholder: false,
                      })
                    }
                    className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono tabular-nums text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
                  />
                </td>
                <td className="px-4 py-2.5 text-right">
                  <input
                    type="number"
                    min={150}
                    max={5000}
                    step={20}
                    value={item.defaultDepthMm}
                    onChange={(e) =>
                      updateItem(idx, {
                        defaultDepthMm: Math.max(150, Number(e.target.value) || item.defaultDepthMm),
                        isPlaceholder: false,
                      })
                    }
                    className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono tabular-nums text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
                  />
                </td>
                <td className="px-4 py-2.5 text-slate-500">
                  <span className={item.isPlaceholder ? 'text-[#B45309]' : 'text-[#15803D]'}>
                    {item.isPlaceholder ? 'Placeholder' : 'Edited'}
                  </span>{' '}
                  · {item.notes}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
