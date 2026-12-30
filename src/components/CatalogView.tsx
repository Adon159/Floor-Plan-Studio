import { RotateCcw, Trash2 } from 'lucide-react';
import type { CatalogItemDef, DisplayUnit } from '../types/plan.ts';
import { DEFAULT_CATALOG, DEFAULT_EXTERIOR_WALL_MM, DEFAULT_INTERIOR_WALL_MM, DEFAULT_WALKWAY_WIDTH_MM } from '../lib/catalog.ts';
import { formatArea, formatLength, getItemFootprintSqm } from '../lib/geometry.ts';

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
      <div className="flex flex-col gap-4 border-b border-[#E6DDD0] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#2B2623]">
            Catalog &amp; Architectural Defaults
          </h1>
          <p className="mt-1 text-sm text-[#6B6259]">
            Edit reference furniture sizes fed to the AI model and adjust wall thickness defaults used for Clear Interior vs. Wall Centreline area calculations.
          </p>
        </div>
        <button
          onClick={resetAll}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-[#D8CCB8] bg-white px-3.5 py-2 text-xs font-medium text-[#4E463F] hover:bg-[#FAF6F0]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Placeholders
        </button>
      </div>

      {/* Wall thickness & walkway defaults */}
      <div className="grid gap-6 border-b border-[#E6DDD0] pb-8 sm:grid-cols-3">
        <label className="space-y-1.5">
          <span className="text-xs font-medium text-[#4E463F]">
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
            className="w-full rounded-md border border-[#D8CCB8] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-[#6B6259]">
            Displayed as {formatLength(exteriorWallMm, displayUnit)}
          </span>
        </label>

        <label className="space-y-1.5">
          <span className="text-xs font-medium text-[#4E463F]">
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
            className="w-full rounded-md border border-[#D8CCB8] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-[#6B6259]">
            Displayed as {formatLength(interiorWallMm, displayUnit)}
          </span>
        </label>

        <label className="space-y-1.5">
          <span className="text-xs font-medium text-[#4E463F]">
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
            className="w-full rounded-md border border-[#D8CCB8] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
          />
          <span className="block font-mono text-[11px] text-[#6B6259]">
            Displayed as {formatLength(walkwayWidthMm, displayUnit)}
          </span>
        </label>
      </div>

      {/* Movable Furniture Catalog */}
      <div className="overflow-x-auto rounded-lg border border-[#E6DDD0] bg-white">
        <table className="w-full min-w-[920px] border-collapse text-left text-xs">
          <thead className="border-b border-[#E6DDD0] bg-[#FAF6F0] text-[#6B6259]">
            <tr>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium">Category</th>
              <th className="px-4 py-3 font-medium">Layer</th>
              <th className="px-4 py-3 font-medium text-right">Width (mm)</th>
              <th className="px-4 py-3 font-medium text-right">Depth (mm)</th>
              <th className="px-4 py-3 font-medium text-right">Height (mm)</th>
              <th className="px-4 py-3 font-medium text-right">Footprint</th>
              <th className="px-4 py-3 font-medium">Status &amp; Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E6DDD0]">
            {catalog.map((item, idx) => {
              const footprintSqm = getItemFootprintSqm(item.defaultWidthMm, item.defaultDepthMm);
              return (
                <tr key={item.type} className="hover:bg-[#FAF6F0]/50">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-[#2B2623]">{item.label}</div>
                    <div className="font-mono text-[11px] text-[#6B6259]">
                      {item.type} ·{' '}
                      {item.isCustom
                        ? 'Custom import'
                        : item.isCoreCatalog
                          ? '15 core types'
                          : 'Optional accent'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-[#6B6259]">{item.category}</td>
                  <td className="px-4 py-2.5 font-mono text-[#6B6259]">{item.defaultLayer}</td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={50}
                      max={6000}
                      step={20}
                      value={item.defaultWidthMm}
                      onChange={(e) =>
                        updateItem(idx, {
                          defaultWidthMm: Math.max(50, Number(e.target.value) || item.defaultWidthMm),
                          isPlaceholder: false,
                        })
                      }
                      className="w-20 rounded border border-[#D8CCB8] bg-white px-2 py-1 text-right font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={50}
                      max={6000}
                      step={20}
                      value={item.defaultDepthMm}
                      onChange={(e) =>
                        updateItem(idx, {
                          defaultDepthMm: Math.max(50, Number(e.target.value) || item.defaultDepthMm),
                          isPlaceholder: false,
                        })
                      }
                      className="w-20 rounded border border-[#D8CCB8] bg-white px-2 py-1 text-right font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={10}
                      max={5000}
                      step={20}
                      value={item.defaultHeightMm}
                      onChange={(e) =>
                        updateItem(idx, {
                          defaultHeightMm: Math.max(10, Number(e.target.value) || item.defaultHeightMm),
                          isPlaceholder: false,
                        })
                      }
                      className="w-20 rounded border border-[#D8CCB8] bg-white px-2 py-1 text-right font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#4E463F]">
                    {formatArea(footprintSqm, displayUnit)}
                  </td>
                  <td className="px-4 py-2.5 text-[#6B6259]">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        <span
                          className={
                            item.isCustom
                              ? 'text-[#C25E2A]'
                              : item.isPlaceholder
                                ? 'text-[#7D531A]'
                                : 'text-[#3D5C3A]'
                          }
                        >
                          {item.isCustom ? 'Custom' : item.isPlaceholder ? 'Placeholder' : 'Edited'}
                        </span>{' '}
                        · {item.notes}
                      </span>
                      {item.isCustom && (
                        <button
                          onClick={() => onChangeCatalog(catalog.filter((_, i) => i !== idx))}
                          className="shrink-0 text-slate-400 hover:text-[#8C3B31]"
                          title={`Delete ${item.label}`}
                          aria-label={`Delete ${item.label}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
