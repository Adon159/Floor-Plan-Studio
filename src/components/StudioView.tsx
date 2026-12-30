import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Grid3X3,
  Layers,
  MousePointer2,
  Move,
  Plus,
  RotateCw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  AreaMode,
  CatalogItemDef,
  DatasetSplit,
  DisplayUnit,
  Fixture,
  FixtureType,
  FlatProject,
  FurnitureItem,
  FurnitureType,
  FurnitureVariant,
  LayoutRecord,
  LayoutReview,
  Opening,
  OpeningType,
  Point,
  ReviewDecision,
  Room,
  RoomType,
  ScanMode,
} from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import {
  formatArea,
  formatLength,
  getRoomArea,
  polygonBounds,
  polygonCentroid,
  runGeometryDiagnostics,
} from '../lib/geometry.ts';
import { exportSingleRoomJson, exportSvgElement } from '../lib/exporters.ts';
import { FloorPlanCanvas, type CanvasTool } from './FloorPlanCanvas.tsx';

const FIXTURE_DEFAULTS: Record<FixtureType, { label: string; widthMm: number; depthMm: number }> = {
  kitchen_island: { label: 'Kitchen Island', widthMm: 2100, depthMm: 900 },
  kitchen_counter: { label: 'Kitchen Counter', widthMm: 2400, depthMm: 620 },
  stove: { label: 'Stove / Hob', widthMm: 760, depthMm: 600 },
  fridge: { label: 'Refrigerator', widthMm: 800, depthMm: 720 },
  sink: { label: 'Sink', widthMm: 780, depthMm: 540 },
  bathtub: { label: 'Bathtub', widthMm: 1650, depthMm: 750 },
  toilet: { label: 'Toilet', widthMm: 420, depthMm: 680 },
  vanity: { label: 'Vanity', widthMm: 1000, depthMm: 520 },
  shower: { label: 'Shower', widthMm: 950, depthMm: 950 },
  fireplace: { label: 'Fireplace', widthMm: 1200, depthMm: 420 },
  stairs: { label: 'Staircase', widthMm: 2600, depthMm: 980 },
  washer: { label: 'Washer / Dryer', widthMm: 650, depthMm: 650 },
  closet: { label: 'Built-in Closet', widthMm: 1600, depthMm: 600 },
  radiator: { label: 'Radiator', widthMm: 1100, depthMm: 160 },
};

interface StudioViewProps {
  flat: FlatProject;
  activeRoomId: string;
  activeLayout: LayoutRecord | null;
  allLayouts: LayoutRecord[];
  variationGroupLayouts: LayoutRecord[];
  catalog: CatalogItemDef[];
  approvedExampleCount: number;
  generating: boolean;
  furnishingAll: boolean;
  refining: boolean;
  aiError: string | null;
  styleBrief: string;
  mustInclude: string[];
  excludeTypes: string[];
  useFewShot: boolean;
  onChangeStyleBrief: (val: string) => void;
  onChangeMustInclude: (val: string[]) => void;
  onChangeExcludeTypes: (val: string[]) => void;
  onChangeUseFewShot: (val: boolean) => void;
  onChangeFlat: (next: FlatProject) => void;
  onChangeSplit: (split: DatasetSplit) => void;
  onSelectRoom: (roomId: string) => void;
  onSelectLayout: (layout: LayoutRecord) => void;
  onUpdateActiveItems: (roomId: string, items: FurnitureItem[], markManual?: boolean) => void;
  onGenerateVariations: (opts: {
    styleBrief: string;
    mustInclude: string[];
    excludeTypes: string[];
    useFewShot: boolean;
  }) => Promise<void>;
  onFurnishAllRooms: () => Promise<void>;
  onRefineActive: (userNote: string) => Promise<void>;
  onSaveReview: (layout: LayoutRecord, review: LayoutReview, isTrainingExample: boolean) => void;
  onImportPlanJson: (file: File) => void;
  onAddNewRoom: (name: string, roomType: RoomType, widthMm: number, depthMm: number) => void;
}

export function StudioView({
  flat,
  activeRoomId,
  activeLayout,
  allLayouts,
  variationGroupLayouts,
  catalog,
  approvedExampleCount,
  generating,
  furnishingAll,
  refining,
  aiError,
  styleBrief,
  mustInclude,
  excludeTypes,
  useFewShot,
  onChangeStyleBrief,
  onChangeMustInclude,
  onChangeExcludeTypes,
  onChangeUseFewShot,
  onChangeFlat,
  onChangeSplit,
  onSelectRoom,
  onSelectLayout,
  onUpdateActiveItems,
  onGenerateVariations,
  onFurnishAllRooms,
  onRefineActive,
  onSaveReview,
  onImportPlanJson,
  onAddNewRoom,
}: StudioViewProps) {
  const [viewMode, setViewMode] = useState<'single' | 'contact_sheet'>('single');
  const [inspectorTab, setInspectorTab] = useState<'ai' | 'geometry' | 'review'>('ai');
  const [tool, setTool] = useState<CanvasTool>('select');
  const [showDimensions, setShowDimensions] = useState(true);
  const [showConflicts, setShowConflicts] = useState(true);
  const [showRoomLabelsOverride, setShowRoomLabelsOverride] = useState<boolean | null>(null);
  const [tintFloor, setTintFloor] = useState(false);
  const [snapMm, setSnapMm] = useState(50);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [refineNote, setRefineNote] = useState('');

  // Quick add panels
  const [addPanel, setAddPanel] = useState<'none' | 'furniture' | 'fixture' | 'opening' | 'room'>('none');
  const [newOpeningType, setNewOpeningType] = useState<OpeningType>('door_single');
  const [newOpeningWall, setNewOpeningWall] = useState(0);
  const [newOpeningWidth, setNewOpeningWidth] = useState(860);
  const [newRoomName, setNewRoomName] = useState('Bedroom 2');
  const [newRoomType, setNewRoomType] = useState<RoomType>('bedroom');
  const [newRoomW, setNewRoomW] = useState(3600);
  const [newRoomD, setNewRoomD] = useState(3200);

  // Review tab state synchronized with active layout
  const [draftDecision, setDraftDecision] = useState<ReviewDecision>(
    activeLayout?.review?.decision ?? 'needs_edit',
  );
  const [draftRating, setDraftRating] = useState<number>(activeLayout?.review?.rating ?? 4);
  const [draftNotes, setDraftNotes] = useState<string>(activeLayout?.review?.notes ?? '');
  const [draftTraining, setDraftTraining] = useState<boolean>(
    activeLayout?.isTrainingExample ?? false,
  );
  const [lastSyncedLayoutId, setLastSyncedLayoutId] = useState<string | null>(
    activeLayout?.id ?? null,
  );

  if ((activeLayout?.id ?? null) !== lastSyncedLayoutId) {
    setLastSyncedLayoutId(activeLayout?.id ?? null);
    setDraftDecision(activeLayout?.review?.decision ?? 'needs_edit');
    setDraftRating(activeLayout?.review?.rating ?? 4);
    setDraftNotes(activeLayout?.review?.notes ?? '');
    setDraftTraining(activeLayout?.isTrainingExample ?? false);
    setSelectedItemId(null);
  }

  const svgRef = useRef<SVGSVGElement | null>(null);
  const activeRoom: Room =
    flat.rooms.find((r) => r.id === activeRoomId) ?? flat.rooms[0];

  const activeItems = useMemo(() => {
    if (activeLayout && activeLayout.roomId === activeRoom.id) {
      return activeLayout.items;
    }
    return [];
  }, [activeLayout, activeRoom.id]);

  const displayedRooms = flat.scanMode === 'multi_room' ? flat.rooms : [activeRoom];
  const showRoomLabels = showRoomLabelsOverride ?? flat.scanMode === 'multi_room';

  // Populate EVERY displayed room with its active or latest saved layout so multi-room plans never render blank
  const itemsByRoom = useMemo(() => {
    const map: Record<string, FurnitureItem[]> = {};
    for (const r of displayedRooms) {
      if (r.id === activeRoom.id && activeLayout && activeLayout.roomId === r.id) {
        map[r.id] = activeLayout.items;
      } else {
        const roomLayout = allLayouts.find((l) => l.roomId === r.id);
        map[r.id] = roomLayout ? roomLayout.items : [];
      }
    }
    return map;
  }, [activeLayout, activeRoom.id, allLayouts, displayedRooms]);

  const diagnostics = useMemo(
    () =>
      runGeometryDiagnostics(
        activeRoom,
        activeItems,
        flat.exteriorWallMm,
        flat.interiorWallMm,
      ),
    [activeItems, activeRoom, flat.exteriorWallMm, flat.interiorWallMm],
  );

  const selectedItem = activeItems.find((it) => it.id === selectedItemId) ?? null;

  const areaClear = getRoomArea(
    activeRoom,
    flat.exteriorWallMm,
    flat.interiorWallMm,
    'clear',
  );
  const areaCentre = getRoomArea(
    activeRoom,
    flat.exteriorWallMm,
    flat.interiorWallMm,
    'centreline',
  );
  const activeArea = flat.areaMode === 'clear' ? areaClear : areaCentre;
  const bounds = polygonBounds(activeRoom.polygon);

  function handleUpdateItem(roomId: string, itemId: string, patch: Partial<FurnitureItem>) {
    if (roomId !== activeRoom.id) return;
    const next = activeItems.map((it) => (it.id === itemId ? { ...it, ...patch } : it));
    onUpdateActiveItems(roomId, next, true);
  }

  function handleUpdateVertex(roomId: string, index: number, pt: Point) {
    const nextRooms = flat.rooms.map((r) => {
      if (r.id !== roomId) return r;
      const nextPoly = r.polygon.map((p, i) => (i === index ? pt : p));
      return { ...r, polygon: nextPoly };
    });
    onChangeFlat({ ...flat, rooms: nextRooms, sourceType: 'drawn', updatedAt: new Date().toISOString() });
  }

  function handleAddFurniture(def: CatalogItemDef) {
    const c = polygonCentroid(activeRoom.polygon);
    const nextItem: FurnitureItem = {
      id: `item-${Date.now().toString(36)}`,
      type: def.type,
      label: def.label,
      variant: def.defaultVariant,
      xMm: Math.round(c.x),
      yMm: Math.round(c.y),
      widthMm: def.defaultWidthMm,
      depthMm: def.defaultDepthMm,
      rotationDeg: 0,
      zLayer: def.defaultLayer,
    };
    onUpdateActiveItems(activeRoom.id, [...activeItems, nextItem], true);
    setSelectedItemId(nextItem.id);
    setAddPanel('none');
  }

  function handleAddOpening() {
    const safeWall = Math.max(0, Math.min(activeRoom.polygon.length - 1, newOpeningWall));
    const op = {
      id: `op-${Date.now().toString(36)}`,
      type: newOpeningType,
      wallIndex: safeWall,
      offsetRatio: 0.5,
      widthMm: Math.max(500, newOpeningWidth),
      swingInward: true,
      hingeSide: 'start' as const,
    };
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id ? { ...r, openings: [...r.openings, op] } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
    setAddPanel('none');
  }

  function handleAddFixture(fixType: FixtureType) {
    const def = FIXTURE_DEFAULTS[fixType];
    const c = polygonCentroid(activeRoom.polygon);
    const fix: Fixture = {
      id: `fix-${Date.now().toString(36)}`,
      type: fixType,
      label: def.label,
      xMm: Math.round(c.x),
      yMm: Math.round(c.y),
      widthMm: def.widthMm,
      depthMm: def.depthMm,
      rotationDeg: 0,
    };
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id ? { ...r, fixtures: [...r.fixtures, fix] } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
    setAddPanel('none');
  }

  function handleRemoveFixture(fixId: string) {
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id ? { ...r, fixtures: r.fixtures.filter((f) => f.id !== fixId) } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
  }

  function handleUpdateOpening(opId: string, patch: Partial<Opening>) {
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id
        ? { ...r, openings: r.openings.map((o) => (o.id === opId ? { ...o, ...patch } : o)) }
        : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
  }

  function handleRemoveOpening(opId: string) {
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id ? { ...r, openings: r.openings.filter((o) => o.id !== opId) } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
  }

  function handleAddPolygonVertex() {
    const poly = activeRoom.polygon;
    if (poly.length < 3) return;
    // Insert midpoint of the longest edge
    let maxLen = -1;
    let maxIdx = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len > maxLen) {
        maxLen = len;
        maxIdx = i;
      }
    }
    const a = poly[maxIdx];
    const b = poly[(maxIdx + 1) % poly.length];
    const mid: Point = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
    const nextPoly = [...poly.slice(0, maxIdx + 1), mid, ...poly.slice(maxIdx + 1)];
    const nextExt = [
      ...activeRoom.wallIsExterior.slice(0, maxIdx + 1),
      activeRoom.wallIsExterior[maxIdx] ?? true,
      ...activeRoom.wallIsExterior.slice(maxIdx + 1),
    ];
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id ? { ...r, polygon: nextPoly, wallIsExterior: nextExt } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, sourceType: 'drawn', updatedAt: new Date().toISOString() });
    setTool('vertex');
  }

  function handleRemoveLastVertex() {
    if (activeRoom.polygon.length <= 3) return;
    const nextPoly = activeRoom.polygon.slice(0, -1);
    const nextExt = activeRoom.wallIsExterior.slice(0, nextPoly.length);
    const nextOpenings = activeRoom.openings.map((o) => ({
      ...o,
      wallIndex: Math.min(o.wallIndex, nextPoly.length - 1),
    }));
    const nextRooms = flat.rooms.map((r) =>
      r.id === activeRoom.id
        ? { ...r, polygon: nextPoly, wallIsExterior: nextExt, openings: nextOpenings }
        : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, sourceType: 'drawn', updatedAt: new Date().toISOString() });
  }

  function toggleChip(list: string[], value: string, setter: (next: string[]) => void) {
    if (list.includes(value)) {
      setter(list.filter((v) => v !== value));
    } else {
      setter([...list, value]);
    }
  }

  async function triggerGenerate() {
    setInspectorTab('ai');
    await onGenerateVariations({
      styleBrief,
      mustInclude,
      excludeTypes,
      useFewShot,
    });
    setViewMode('contact_sheet');
  }

  const sheetItems =
    variationGroupLayouts.length > 0
      ? variationGroupLayouts
      : activeLayout
        ? [activeLayout]
        : [];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col lg:flex-row">
      {/* Main drafting viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Compact architectural toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Scan Mode toggle */}
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-xs">
              {(['single_room', 'multi_room'] as ScanMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => onChangeFlat({ ...flat, scanMode: m })}
                  className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                    flat.scanMode === m
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m === 'single_room' ? 'Single Room' : 'Multi-Room'}
                </button>
              ))}
            </div>

            {/* Plate vs Contact Sheet toggle */}
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-xs">
              <button
                onClick={() => setViewMode('single')}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'single'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Square className="h-3 w-3" />
                Plate
              </button>
              <button
                onClick={() => setViewMode('contact_sheet')}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'contact_sheet'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Grid3X3 className="h-3 w-3" />
                Sheet ({sheetItems.length})
              </button>
            </div>

            {/* Unit toggle */}
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 font-mono text-[11px]">
              {(['mm', 'm', 'ft_in'] as DisplayUnit[]).map((u) => (
                <button
                  key={u}
                  onClick={() => onChangeFlat({ ...flat, displayUnit: u })}
                  className={`whitespace-nowrap rounded px-2 py-1 font-medium transition-colors ${
                    flat.displayUnit === u
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {u === 'ft_in' ? 'ft/in' : u}
                </button>
              ))}
            </div>

            {/* Area Mode toggle */}
            <div className="inline-flex rounded-md bg-slate-100 p-0.5 text-xs">
              {(['clear', 'centreline'] as AreaMode[]).map((mode) => (
                <button
                  key={mode}
                  onClick={() => onChangeFlat({ ...flat, areaMode: mode })}
                  className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                    flat.areaMode === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode === 'clear' ? 'Clear Area' : 'Centreline'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {viewMode === 'single' && (
              <>
                <button
                  onClick={() => setTool('select')}
                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs font-medium ${
                    tool === 'select'
                      ? 'border-[#1D4ED8] bg-[#1D4ED8]/5 text-[#1D4ED8]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                  title="Select, move, and rotate furniture"
                >
                  <MousePointer2 className="h-3.5 w-3.5" />
                  Move
                </button>
                <button
                  onClick={() => setTool('vertex')}
                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs font-medium ${
                    tool === 'vertex'
                      ? 'border-[#1D4ED8] bg-[#1D4ED8]/5 text-[#1D4ED8]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                  title="Drag room polygon corners"
                >
                  <Move className="h-3.5 w-3.5" />
                  Walls
                </button>
                <button
                  onClick={() => setAddPanel(addPanel === 'furniture' ? 'none' : 'furniture')}
                  className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Item
                </button>
                <button
                  onClick={() => setAddPanel(addPanel === 'fixture' ? 'none' : 'fixture')}
                  className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Fixture
                </button>
                <button
                  onClick={() => setAddPanel(addPanel === 'opening' ? 'none' : 'opening')}
                  className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Layers className="h-3.5 w-3.5" />
                  Opening
                </button>
              </>
            )}

            {flat.scanMode === 'multi_room' && flat.rooms.length > 1 && (
              <button
                onClick={() => void onFurnishAllRooms()}
                disabled={furnishingAll || generating || refining}
                className="inline-flex h-8 items-center gap-1.5 rounded border border-[#1D4ED8] bg-[#1D4ED8]/5 px-2.5 text-xs font-medium text-[#1D4ED8] hover:bg-[#1D4ED8]/10 disabled:opacity-50"
                title="Generate AI furniture layouts for every furnishable room in this flat simultaneously"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {furnishingAll ? 'Furnishing…' : 'Furnish All'}
              </button>
            )}

            <button
              onClick={() => setAddPanel(addPanel === 'room' ? 'none' : 'room')}
              className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Room
            </button>

            <select
              value={flat.datasetSplit ?? 'train'}
              onChange={(e) => onChangeSplit(e.target.value as DatasetSplit)}
              className="h-8 rounded border border-slate-200 bg-white px-2 font-mono text-[11px] font-medium text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
              title="Dataset split tag for this flat"
            >
              <option value="train">Split: Train</option>
              <option value="val">Split: Val</option>
              <option value="test">Split: Test</option>
            </select>

            <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
              <Upload className="h-3.5 w-3.5" />
              Import
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportPlanJson(file);
                  e.target.value = '';
                }}
              />
            </label>

            {viewMode === 'single' && (
              <button
                onClick={() => {
                  if (svgRef.current) {
                    exportSvgElement(
                      svgRef.current,
                      `${activeRoom.name.toLowerCase().replace(/\s+/g, '-')}-plan.svg`,
                    );
                  }
                }}
                className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                title="Download monochrome SVG plan"
              >
                <Download className="h-3.5 w-3.5" />
                SVG
              </button>
            )}
          </div>
        </div>

        {/* Multi-room switcher strip when flat has >1 room */}
        {flat.rooms.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs">
            <span className="text-slate-500">Rooms:</span>
            {flat.rooms.map((r) => (
              <button
                key={r.id}
                onClick={() => onSelectRoom(r.id)}
                className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                  r.id === activeRoom.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                {r.name} · {formatArea(getRoomArea(r, flat.exteriorWallMm, flat.interiorWallMm, flat.areaMode), flat.displayUnit)}
              </button>
            ))}
          </div>
        )}

        {/* Contextual inline add drawers (zero modal clutter) */}
        {addPanel !== 'none' && (
          <div className="border-b border-slate-200 bg-white px-4 py-3 text-xs">
            {addPanel === 'furniture' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-900">Add movable furniture to {activeRoom.name}</span>
                  <button onClick={() => setAddPanel('none')} className="text-slate-500 hover:text-slate-900">
                    Close
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {catalog.map((c) => (
                    <button
                      key={c.type}
                      onClick={() => handleAddFurniture(c)}
                      className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-[#1D4ED8] hover:text-[#1D4ED8]"
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {addPanel === 'fixture' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-900">Add architectural fixture to {activeRoom.name}</span>
                  <button onClick={() => setAddPanel('none')} className="text-slate-500 hover:text-slate-900">
                    Close
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(FIXTURE_DEFAULTS) as FixtureType[]).map((ft) => (
                    <button
                      key={ft}
                      onClick={() => handleAddFixture(ft)}
                      className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-[#1D4ED8] hover:text-[#1D4ED8]"
                    >
                      {FIXTURE_DEFAULTS[ft].label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {addPanel === 'opening' && (
              <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1">
                  <span className="text-slate-600">Type</span>
                  <select
                    value={newOpeningType}
                    onChange={(e) => setNewOpeningType(e.target.value as OpeningType)}
                    className="block rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  >
                    <option value="door_single">Single Door</option>
                    <option value="door_double">Double French Door</option>
                    <option value="door_sliding">Sliding Door</option>
                    <option value="window">Window</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600">Wall Edge (0–{activeRoom.polygon.length - 1})</span>
                  <input
                    type="number"
                    min={0}
                    max={activeRoom.polygon.length - 1}
                    value={newOpeningWall}
                    onChange={(e) => setNewOpeningWall(Number(e.target.value))}
                    className="block w-20 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600">Width (mm)</span>
                  <input
                    type="number"
                    min={500}
                    max={3000}
                    step={50}
                    value={newOpeningWidth}
                    onChange={(e) => setNewOpeningWidth(Number(e.target.value))}
                    className="block w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                </label>
                <button
                  onClick={handleAddOpening}
                  className="rounded bg-[#1D4ED8] px-3 py-1.5 font-medium text-white hover:bg-[#1E40AF]"
                >
                  Place Opening
                </button>
                <button
                  onClick={() => setAddPanel('none')}
                  className="px-2 py-1.5 text-slate-500 hover:text-slate-900"
                >
                  Cancel
                </button>
              </div>
            )}

            {addPanel === 'room' && (
              <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1">
                  <span className="text-slate-600">Room Name</span>
                  <input
                    type="text"
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                    className="block rounded border border-slate-300 bg-white px-2 py-1"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600">Type</span>
                  <select
                    value={newRoomType}
                    onChange={(e) => setNewRoomType(e.target.value as RoomType)}
                    className="block rounded border border-slate-300 bg-white px-2 py-1"
                  >
                    {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
                      <option key={rt} value={rt}>
                        {ROOM_TYPE_LABELS[rt]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600">Width (mm)</span>
                  <input
                    type="number"
                    min={1500}
                    max={12000}
                    step={100}
                    value={newRoomW}
                    onChange={(e) => setNewRoomW(Number(e.target.value))}
                    className="block w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600">Depth (mm)</span>
                  <input
                    type="number"
                    min={1500}
                    max={12000}
                    step={100}
                    value={newRoomD}
                    onChange={(e) => setNewRoomD(Number(e.target.value))}
                    className="block w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                </label>
                <button
                  onClick={() => {
                    onAddNewRoom(newRoomName || 'New Room', newRoomType, newRoomW, newRoomD);
                    setAddPanel('none');
                  }}
                  className="rounded bg-[#1D4ED8] px-3 py-1.5 font-medium text-white hover:bg-[#1E40AF]"
                >
                  Add Room
                </button>
                <button
                  onClick={() => setAddPanel('none')}
                  className="px-2 py-1.5 text-slate-500 hover:text-slate-900"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {/* Main Canvas or 3-Up Monochrome Architectural Contact Sheet */}
        {viewMode === 'contact_sheet' ? (
          <div className="drafting-surface flex-1 overflow-auto p-6">
            <div className="mx-auto max-w-5xl space-y-4">
              <div className="flex items-end justify-between border-b border-slate-200 pb-3">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    Contact Sheet — {activeRoom.name}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Pure monochrome CAD plans matching your drafting reference. Click any plate to open in the interactive editor.
                  </p>
                </div>
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {formatLength(bounds.width, flat.displayUnit)} ×{' '}
                  {formatLength(bounds.height, flat.displayUnit)} ·{' '}
                  {formatArea(activeArea, flat.displayUnit)}
                </span>
              </div>

              {generating ? (
                <div className="grid gap-6 md:grid-cols-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="flex aspect-square flex-col items-center justify-center rounded-lg border border-slate-200 bg-white p-6 text-center"
                    >
                      <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-[#1D4ED8]" />
                      <div className="mt-3 text-xs font-medium text-slate-700">
                        Drafting Option {String.fromCharCode(65 + idx)}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400">
                        Calling layout model…
                      </div>
                    </div>
                  ))}
                </div>
              ) : sheetItems.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center">
                  <p className="text-sm font-medium text-slate-800">No layout options yet.</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Click “Generate 3 Options” in the top bar or AI panel to draft raw monochrome plans.
                  </p>
                </div>
              ) : (
                <div className="grid gap-6 md:grid-cols-3">
                  {sheetItems.map((layout, idx) => {
                    const isCurrent = activeLayout?.id === layout.id;
                    const diag = runGeometryDiagnostics(
                      activeRoom,
                      layout.items,
                      flat.exteriorWallMm,
                      flat.interiorWallMm,
                    );
                    return (
                      <button
                        key={layout.id}
                        onClick={() => {
                          onSelectLayout(layout);
                          setViewMode('single');
                        }}
                        className={`group flex flex-col overflow-hidden rounded-lg border bg-white text-left transition-colors ${
                          isCurrent
                            ? 'border-[#1D4ED8] ring-1 ring-[#1D4ED8]'
                            : 'border-slate-200 hover:border-slate-400'
                        }`}
                      >
                        <div className="aspect-[4/3] w-full bg-white p-3">
                          <FloorPlanCanvas
                            rooms={[activeRoom]}
                            activeRoomId={activeRoom.id}
                            itemsByRoom={{ [activeRoom.id]: layout.items }}
                            exteriorWallMm={flat.exteriorWallMm}
                            interiorWallMm={flat.interiorWallMm}
                            areaMode={flat.areaMode}
                            displayUnit={flat.displayUnit}
                            monochromePrint
                            className="h-full w-full"
                          />
                        </div>
                        <div className="flex-1 space-y-1.5 border-t border-slate-200 bg-[#FAF9F6] px-4 py-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-slate-900">
                              {String.fromCharCode(65 + idx)}. {layout.variationLabel}
                            </span>
                            <span
                              className={`shrink-0 text-[11px] font-medium ${
                                diag.status === 'passed' ? 'text-[#15803D]' : 'text-[#B91C1C]'
                              }`}
                            >
                              {diag.status === 'passed' ? 'Passed' : 'Failed'}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-[11px] leading-relaxed text-slate-600">
                            {layout.modelRationale || 'Raw AI spatial composition.'}
                          </p>
                          <div className="pt-1 font-mono text-[11px] tabular-nums text-slate-500">
                            {layout.items.length} items ·{' '}
                            {layout.source === 'ai'
                              ? 'AI Raw'
                              : layout.source === 'ai_refined'
                                ? 'AI Refined'
                                : layout.source === 'manual'
                                  ? 'Manual'
                                  : 'Preset'}
                            {layout.review ? ` · ${layout.review.rating}/5` : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-[420px] flex-1 flex-col overflow-hidden">
            {/* Slim non-overlapping canvas readout & display toggles strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-[#FAF9F6] px-4 py-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="font-semibold text-slate-900">
                  {activeRoom.name}
                  {activeLayout ? ` · ${activeLayout.variationLabel}` : ''}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-slate-500">
                  {formatLength(bounds.width, flat.displayUnit)} ×{' '}
                  {formatLength(bounds.height, flat.displayUnit)} ·{' '}
                  {formatArea(activeArea, flat.displayUnit)}{' '}
                  {flat.areaMode === 'clear' ? 'clear interior' : 'wall centreline'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={() => setShowRoomLabelsOverride((v) => !(v ?? flat.scanMode === 'multi_room'))}
                  className="text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
                >
                  {showRoomLabels ? 'Hide labels' : 'Labels'}
                </button>
                <button
                  onClick={() => setTintFloor((v) => !v)}
                  className={`underline-offset-2 hover:underline ${
                    tintFloor ? 'font-medium text-[#1D4ED8]' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tintFloor ? 'Tint: On' : 'Tint'}
                </button>
                <button
                  onClick={() => setShowDimensions((v) => !v)}
                  className="text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
                >
                  {showDimensions ? 'Hide dims' : 'Dims'}
                </button>
                <button
                  onClick={() => setShowConflicts((v) => !v)}
                  className="text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
                >
                  {showConflicts ? 'Hide conflicts' : 'Conflicts'}
                </button>
                <button
                  onClick={() => setSnapMm((s) => (s === 50 ? 100 : s === 100 ? 0 : 50))}
                  className="font-mono text-slate-600 hover:text-slate-900"
                >
                  Snap {snapMm === 0 ? 'off' : `${snapMm}mm`}
                </button>
              </div>
            </div>

            <div className="drafting-surface relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden p-4">
              {generating || furnishingAll ? (
                <div className="flex flex-col items-center justify-center rounded-lg border border-slate-200 bg-white px-8 py-6 text-center">
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-[#1D4ED8]" />
                  <p className="mt-3 text-sm font-medium text-slate-900">
                    {furnishingAll ? 'Furnishing all rooms in flat…' : 'Drafting 3 architectural options…'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Sending room geometry, openings, and brief to the AI model.
                  </p>
                </div>
              ) : (
                <FloorPlanCanvas
                  svgRef={svgRef}
                  rooms={displayedRooms}
                  activeRoomId={activeRoom.id}
                  itemsByRoom={itemsByRoom}
                  exteriorWallMm={flat.exteriorWallMm}
                  interiorWallMm={flat.interiorWallMm}
                  areaMode={flat.areaMode}
                  displayUnit={flat.displayUnit}
                  diagnostics={diagnostics}
                  interactive
                  showDimensions={showDimensions}
                  showRoomLabels={showRoomLabels}
                  showConflicts={showConflicts}
                  tintFloor={tintFloor}
                  selectedItemId={selectedItemId}
                  tool={tool}
                  snapMm={snapMm}
                  onSelectItem={setSelectedItemId}
                  onSelectRoom={onSelectRoom}
                  onUpdateItem={handleUpdateItem}
                  onUpdateVertex={handleUpdateVertex}
                  className="h-full max-h-[700px] w-full max-w-[1040px]"
                />
              )}

            {/* Selected furniture quick-edit bar */}
            {selectedItem && (
              <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs shadow-sm">
                <span className="font-semibold text-slate-900">{selectedItem.label}</span>
                <label className="flex items-center gap-1.5 font-mono text-slate-600">
                  Rot
                  <input
                    type="number"
                    min={0}
                    max={359}
                    value={Math.round(selectedItem.rotationDeg)}
                    onChange={(e) =>
                      handleUpdateItem(activeRoom.id, selectedItem.id, {
                        rotationDeg: ((Number(e.target.value) || 0) % 360 + 360) % 360,
                      })
                    }
                    className="w-14 rounded border border-slate-300 px-1.5 py-0.5 text-right tabular-nums text-slate-900"
                  />
                  °
                </label>
                <button
                  onClick={() =>
                    handleUpdateItem(activeRoom.id, selectedItem.id, {
                      rotationDeg: (Math.round(selectedItem.rotationDeg) + 45) % 360,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-slate-700 hover:bg-slate-50"
                >
                  <RotateCw className="h-3 w-3" />
                  +45°
                </button>
                {(selectedItem.type === 'coffee_table' || selectedItem.type === 'side_table') && (
                  <select
                    value={selectedItem.variant ?? 'rect'}
                    onChange={(e) =>
                      handleUpdateItem(activeRoom.id, selectedItem.id, {
                        variant: e.target.value as FurnitureVariant,
                      })
                    }
                    className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-800"
                  >
                    <option value="rect">Rect</option>
                    <option value="oval">Oval</option>
                    <option value="round">Round</option>
                    <option value="nested">Nested Round</option>
                  </select>
                )}
                <button
                  onClick={() => {
                    onUpdateActiveItems(
                      activeRoom.id,
                      activeItems.filter((it) => it.id !== selectedItem.id),
                      true,
                    );
                    setSelectedItemId(null);
                  }}
                  className="inline-flex items-center gap-1 text-[#B91C1C] hover:underline"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              </div>
            )}
            </div>
          </div>
        )}
      </div>

      {/* Right Inspector Rail (AI / Geometry / Review) */}
      <aside className="flex w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:w-[340px] lg:border-l lg:border-t-0">
        {/* Segmented tabs */}
        <div className="grid grid-cols-3 border-b border-slate-200 text-xs font-medium">
          {(
            [
              ['ai', 'AI Generate'],
              ['geometry', 'Geometry'],
              ['review', 'Review'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setInspectorTab(id)}
              className={`border-b-2 py-3 text-center transition-colors ${
                inspectorTab === id
                  ? 'border-[#1D4ED8] text-[#1D4ED8]'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4 text-xs">
          {aiError && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-[#B91C1C]">
              {aiError}
            </div>
          )}

          {/* --- AI TAB --- */}
          {inspectorTab === 'ai' && (
            <div className="space-y-5">
              <div className="space-y-1.5">
                <label className="block font-medium text-slate-800">Style &amp; Spatial Brief</label>
                <textarea
                  rows={3}
                  value={styleBrief}
                  onChange={(e) => onChangeStyleBrief(e.target.value)}
                  placeholder="Describe modern minimal goals, seating count, focal wall…"
                  className="w-full rounded-md border border-slate-300 bg-white p-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-md border border-slate-200 bg-slate-50/70 p-3">
                <input
                  type="checkbox"
                  checked={useFewShot}
                  onChange={(e) => onChangeUseFewShot(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 accent-[#1D4ED8]"
                />
                <span className="leading-snug text-slate-700">
                  <span className="font-medium text-slate-900">Use approved layouts as examples</span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    {approvedExampleCount} approved layout{approvedExampleCount === 1 ? '' : 's'}{' '}
                    available for few-shot prompt guidance.
                  </span>
                </span>
              </label>

              <div className="space-y-2">
                <div className="font-medium text-slate-800">Must-Include (optional)</div>
                <div className="flex flex-wrap gap-1.5">
                  {(['sofa', 'armchair', 'coffee_table', 'rug', 'bed', 'desk', 'dining_table', 'floor_plant'] as FurnitureType[]).map((t) => {
                    const active = mustInclude.includes(t);
                    return (
                      <button
                        key={t}
                        onClick={() => toggleChip(mustInclude, t, onChangeMustInclude)}
                        className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                        }`}
                      >
                        {t.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-medium text-slate-800">Exclude (optional)</div>
                <div className="flex flex-wrap gap-1.5">
                  {(['tv_stand', 'wardrobe', 'desk', 'dining_table', 'bookshelf', 'rug'] as FurnitureType[]).map((t) => {
                    const active = excludeTypes.includes(t);
                    return (
                      <button
                        key={t}
                        onClick={() => toggleChip(excludeTypes, t, onChangeExcludeTypes)}
                        className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? 'border-[#B91C1C] bg-[#B91C1C] text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                        }`}
                      >
                        {t.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                onClick={triggerGenerate}
                disabled={generating || refining}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#1D4ED8] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {generating ? 'Drafting 3 Options…' : 'Generate 3 Options'}
              </button>

              {/* Variation switcher */}
              {sheetItems.length > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-4">
                  <div className="font-medium text-slate-800">Active Variation Group</div>
                  <div className="space-y-2">
                    {sheetItems.map((v, idx) => {
                      const active = activeLayout?.id === v.id;
                      return (
                        <button
                          key={v.id}
                          onClick={() => onSelectLayout(v)}
                          className={`block w-full rounded-md border p-2.5 text-left transition-colors ${
                            active
                              ? 'border-[#1D4ED8] bg-[#1D4ED8]/5'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium text-slate-900">
                              {String.fromCharCode(65 + idx)}. {v.variationLabel}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-slate-500">
                              {v.items.length} pcs
                            </span>
                          </div>
                          {v.modelRationale && (
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-600">
                              {v.modelRationale}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* One-click AI Refine */}
              {activeLayout && (
                <div className="space-y-2 border-t border-slate-200 pt-4">
                  <div className="font-medium text-slate-800">One-Click AI Refine</div>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Sends current coordinates and any flagged conflicts back to the model so the AI refines its own layout without hardline rules.
                  </p>
                  <input
                    type="text"
                    value={refineNote}
                    onChange={(e) => setRefineNote(e.target.value)}
                    placeholder="Optional note (e.g. pull sofa back 150 mm)…"
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-[#1D4ED8] focus:outline-none"
                  />
                  <button
                    onClick={async () => {
                      await onRefineActive(refineNote);
                      setRefineNote('');
                    }}
                    disabled={refining || generating}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {refining ? 'Refining Layout…' : 'AI Refine Current Plan'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* --- GEOMETRY DIAGNOSTICS TAB --- */}
          {inspectorTab === 'geometry' && (
            <div className="space-y-5">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center gap-2">
                  {diagnostics.status === 'passed' ? (
                    <CheckCircle2 className="h-4 w-4 text-[#15803D]" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-[#B91C1C]" />
                  )}
                  <span
                    className={`text-sm font-semibold ${
                      diagnostics.status === 'passed' ? 'text-[#15803D]' : 'text-[#B91C1C]'
                    }`}
                  >
                    {diagnostics.label}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Factual geometry diagnostics only. This does not mean the design is approved.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 border-b border-slate-200 pb-4">
                <div>
                  <div className="text-[11px] text-slate-500">Clear Interior Area</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {formatArea(areaClear, flat.displayUnit)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Wall Centreline Area</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {formatArea(areaCentre, flat.displayUnit)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Exterior / Interior Wall</div>
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-700">
                    {flat.exteriorWallMm} / {flat.interiorWallMm} mm
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Bounding Dimensions</div>
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-700">
                    {formatLength(bounds.width, flat.displayUnit)} ×{' '}
                    {formatLength(bounds.height, flat.displayUnit)}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-medium text-slate-800">
                  Flagged Conflicts ({diagnostics.issues.length})
                </div>
                {diagnostics.issues.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No out-of-bounds items, hard overlaps, or doorway swing blocks detected.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {diagnostics.issues.map((issue) => (
                      <div
                        key={issue.id}
                        className="rounded border border-red-100 bg-red-50/70 px-3 py-2 text-[11px] text-[#991B1B]"
                      >
                        {issue.message}
                      </div>
                    ))}
                    <button
                      onClick={() => onRefineActive('Fix all reported overlaps and doorway blocks.')}
                      disabled={refining || generating}
                      className="mt-2 w-full rounded-md bg-[#1D4ED8] px-3 py-2 text-xs font-medium text-white hover:bg-[#1E40AF] disabled:opacity-50"
                    >
                      {refining ? 'Refining…' : 'Ask AI to Fix Conflicts'}
                    </button>
                  </div>
                )}
              </div>

              {diagnostics.allowedLayerInteractions.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-200 pt-4">
                  <div className="font-medium text-slate-800">
                    Allowed Architectural Layering ({diagnostics.allowedLayerInteractions.length})
                  </div>
                  <ul className="space-y-1 text-[11px] text-slate-500">
                    {diagnostics.allowedLayerInteractions.slice(0, 6).map((txt, idx) => (
                      <li key={idx}>· {txt}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Polygon vertex editing */}
              <div className="space-y-2 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-800">Room Outline ({activeRoom.polygon.length} corners)</span>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={handleAddPolygonVertex}
                    className="flex-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    + Add Corner
                  </button>
                  <button
                    onClick={handleRemoveLastVertex}
                    disabled={activeRoom.polygon.length <= 3}
                    className="flex-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    − Remove Last
                  </button>
                </div>
              </div>

              {/* Editable openings */}
              {activeRoom.openings.length > 0 && (
                <div className="space-y-2.5 border-t border-slate-200 pt-4">
                  <div className="font-medium text-slate-800">Openings on {activeRoom.name}</div>
                  {activeRoom.openings.map((op) => (
                    <div
                      key={op.id}
                      className="space-y-1.5 rounded border border-slate-200 bg-slate-50/60 p-2.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-medium text-slate-800">
                          {op.type} · wall {op.wallIndex} · {formatLength(op.widthMm, flat.displayUnit)}
                        </span>
                        <button
                          onClick={() => handleRemoveOpening(op.id)}
                          className="text-slate-400 hover:text-[#B91C1C]"
                        >
                          Remove
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-slate-500">Pos</span>
                        <input
                          type="range"
                          min={0.1}
                          max={0.9}
                          step={0.02}
                          value={op.offsetRatio}
                          onChange={(e) =>
                            handleUpdateOpening(op.id, { offsetRatio: Number(e.target.value) })
                          }
                          className="h-1 flex-1 accent-[#1D4ED8]"
                        />
                        {op.type.startsWith('door_single') && (
                          <>
                            <button
                              onClick={() => handleUpdateOpening(op.id, { swingInward: !op.swingInward })}
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-slate-600 hover:bg-slate-100"
                              title="Flip swing in/out"
                            >
                              {op.swingInward ? 'In' : 'Out'}
                            </button>
                            <button
                              onClick={() =>
                                handleUpdateOpening(op.id, {
                                  hingeSide: op.hingeSide === 'start' ? 'end' : 'start',
                                })
                              }
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-slate-600 hover:bg-slate-100"
                              title="Flip hinge side"
                            >
                              Hinge
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Fixed fixtures list */}
              {activeRoom.fixtures.length > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-4">
                  <div className="font-medium text-slate-800">Fixtures on {activeRoom.name}</div>
                  {activeRoom.fixtures.map((fix) => (
                    <div
                      key={fix.id}
                      className="flex items-center justify-between border-b border-slate-100 py-1 text-[11px]"
                    >
                      <span className="font-mono text-slate-700">
                        {fix.label} · {formatLength(fix.widthMm, flat.displayUnit)}×
                        {formatLength(fix.depthMm, flat.displayUnit)}
                      </span>
                      <button
                        onClick={() => handleRemoveFixture(fix.id)}
                        className="text-slate-400 hover:text-[#B91C1C]"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* --- HUMAN REVIEW TAB --- */}
          {inspectorTab === 'review' && (
            <div className="space-y-5">
              {!activeLayout ? (
                <p className="text-xs text-slate-500">
                  Select or generate a layout first to record human design review.
                </p>
              ) : (
                <>
                  <div className="space-y-2">
                    <div className="font-medium text-slate-800">Design Decision</div>
                    <p className="text-[11px] text-slate-500">
                      Human judgment is stored separately from geometry checks.
                    </p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          ['approved', 'Approve'],
                          ['needs_edit', 'Needs Edit'],
                          ['rejected', 'Reject'],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          onClick={() => setDraftDecision(val)}
                          className={`rounded-md border px-2 py-2 text-xs font-medium transition-colors ${
                            draftDecision === val
                              ? val === 'approved'
                                ? 'border-[#15803D] bg-[#15803D] text-white'
                                : val === 'rejected'
                                  ? 'border-[#B91C1C] bg-[#B91C1C] text-white'
                                  : 'border-[#B45309] bg-[#B45309] text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-800">Taste Rating</span>
                      <span className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                        {draftRating} / 5
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          onClick={() => setDraftRating(n)}
                          className={`rounded border py-1.5 font-mono text-xs font-medium ${
                            draftRating === n
                              ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block font-medium text-slate-800">Critique Notes</label>
                    <textarea
                      rows={4}
                      value={draftNotes}
                      onChange={(e) => setDraftNotes(e.target.value)}
                      placeholder="What works well or feels off in this composition?"
                      className="w-full rounded-md border border-slate-300 bg-white p-2.5 text-xs leading-relaxed text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
                    />
                  </div>

                  <label className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={draftTraining}
                      onChange={(e) => setDraftTraining(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 accent-[#1D4ED8]"
                    />
                    <span className="text-[11px] leading-snug text-slate-700">
                      <span className="font-medium text-slate-900">Include in Training Library</span>
                      <span className="block text-slate-500">
                        Counts toward the 50-room fallback dataset and JSON bundle export.
                      </span>
                    </span>
                  </label>

                  <div className="flex flex-col gap-2">
                    <button
                      onClick={() =>
                        onSaveReview(
                          activeLayout,
                          {
                            decision: draftDecision,
                            rating: draftRating,
                            notes: draftNotes,
                            reviewedAt: new Date().toISOString(),
                          },
                          draftTraining,
                        )
                      }
                      className="w-full rounded-md bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
                    >
                      Save Review
                    </button>
                    <button
                      onClick={() => exportSingleRoomJson(activeLayout)}
                      className="w-full rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Download Room JSON
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
