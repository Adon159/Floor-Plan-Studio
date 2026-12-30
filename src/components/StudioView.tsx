import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Grid3X3,
  Layers,
  MousePointer2,
  Move,
  Plus,
  Redo2,
  RotateCw,
  Ruler,
  SlidersHorizontal,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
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
import { DEFAULT_CEILING_HEIGHT_MM, getDefaultHeightForType, ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import {
  computeFurnitureCoverage,
  formatArea,
  formatLength,
  getClearInteriorPolygon,
  getItemFootprintSqm,
  getRoomArea,
  polygonBounds,
  polygonCentroid,
  runGeometryDiagnostics,
} from '../lib/geometry.ts';
import { exportSingleRoomJson, exportSvgElement } from '../lib/exporters.ts';
import { FloorPlanCanvas, type CanvasTool } from './FloorPlanCanvas.tsx';
import { Scan3DViewer } from './Scan3DViewer.tsx';
import { ChecksPanel } from './ChecksPanel.tsx';
import { FullHousePanel, type GeneratedHouseOptionClient } from './FullHousePanel.tsx';
import { ImportModal, type ImportedCustomItemPayload } from './ImportModal.tsx';
import { runResplanChecks } from '../lib/resplan-checks.ts';
import {
  loadTrainedBundle,
  predictRoomType,
  type TrainedResplanBundle,
} from '../lib/resplan-models.ts';
import type { ExtractedPhotoScanRoom, ParsedScanSummary, ScanOverlayData } from '../lib/scan-types.ts';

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
  allFlats?: FlatProject[];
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
  rightOpen?: boolean;
  externalSvgRef?: React.RefObject<SVGSVGElement | null>;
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
  onImportCustomItems: (items: ImportedCustomItemPayload[]) => void;
  onImportScanSummary?: (summary: ParsedScanSummary) => void;
  onImportPhotoScan?: (room: ExtractedPhotoScanRoom) => void;
  scanOverlay?: ScanOverlayData | null;
  onAddNewRoom: (name: string, roomType: RoomType, widthMm: number, depthMm: number) => void;
  onApplyGeneratedHouse?: (option: GeneratedHouseOptionClient, widthMm: number, depthMm: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

export function StudioView({
  flat,
  allFlats,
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
  rightOpen = true,
  externalSvgRef,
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
  onImportCustomItems,
  onImportScanSummary,
  onImportPhotoScan,
  scanOverlay = null,
  onAddNewRoom,
  onApplyGeneratedHouse,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: StudioViewProps) {
  const [viewportMode, setViewportMode] = useState<'2d' | '3d'>('2d');
  const [viewMode, setViewMode] = useState<'single' | 'contact_sheet'>('single');
  const [inspectorTab, setInspectorTab] = useState<'ai' | 'checks' | 'geometry' | 'review'>('ai');
  const [aiMode, setAiMode] = useState<'single_room' | 'full_house'>('single_room');
  const [showWallHighlights, setShowWallHighlights] = useState(false);
  const [zoningClearanceMm, setZoningClearanceMm] = useState(600);
  const [modelBundle, setModelBundle] = useState<TrainedResplanBundle | null>(() => loadTrainedBundle());
  const [tool, setTool] = useState<CanvasTool>('select');
  const [showDimensions, setShowDimensions] = useState(true);
  const [showItemDims, setShowItemDims] = useState(false);
  const [showConflicts, setShowConflicts] = useState(true);
  const [showRoomLabelsOverride, setShowRoomLabelsOverride] = useState<boolean | null>(null);
  const [tintFloor, setTintFloor] = useState(false);
  const [snapMm, setSnapMm] = useState(50);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedOpeningId, setSelectedOpeningId] = useState<string | null>(null);
  const [refineNote, setRefineNote] = useState('');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);

  // Quick inline add drawers
  const [addPanel, setAddPanel] = useState<'none' | 'furniture' | 'fixture' | 'opening' | 'room'>('none');
  const [newOpeningType, setNewOpeningType] = useState<OpeningType>('door_single');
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

  const localSvgRef = useRef<SVGSVGElement | null>(null);
  const svgRef = externalSvgRef ?? localSvgRef;
  const displayMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!displayMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(e.target as Node)) {
        setDisplayMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [displayMenuOpen]);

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

  const checksReport = useMemo(
    () => runResplanChecks(flat, itemsByRoom, zoningClearanceMm),
    [flat, itemsByRoom, zoningClearanceMm],
  );
  const activeRoomModelPred = useMemo(() => {
    if (!modelBundle) return null;
    try {
      return predictRoomType(modelBundle, flat, activeRoom);
    } catch {
      return null;
    }
  }, [modelBundle, flat, activeRoom]);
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

  // Match readout bounding dimensions strictly to flat.areaMode (clear interior vs wall centreline)
  const clearBounds = useMemo(
    () => polygonBounds(getClearInteriorPolygon(activeRoom, flat.exteriorWallMm, flat.interiorWallMm)),
    [activeRoom, flat.exteriorWallMm, flat.interiorWallMm],
  );
  const centreBounds = useMemo(() => polygonBounds(activeRoom.polygon), [activeRoom.polygon]);
  const displayBounds = flat.areaMode === 'clear' ? clearBounds : centreBounds;
  const bboxAreaSqm = (displayBounds.width * displayBounds.height) / 1_000_000;
  const isNonRectangular = activeArea > 0 && Math.abs(bboxAreaSqm - activeArea) / activeArea > 0.025;

  const coverage = useMemo(
    () => computeFurnitureCoverage(activeItems, areaClear),
    [activeItems, areaClear],
  );
  const roomCeilingMm = activeRoom.ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        if (addPanel === 'opening') setAddPanel('none');
        setSelectedOpeningId(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedOpeningId) {
          e.preventDefault();
          const nextRooms = flat.rooms.map((r) => ({
            ...r,
            openings: r.openings.filter((o) => o.id !== selectedOpeningId),
          }));
          onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
          setSelectedOpeningId(null);
          return;
        }
        if (selectedItemId) {
          e.preventDefault();
          onUpdateActiveItems(
            activeRoom.id,
            activeItems.filter((it) => it.id !== selectedItemId),
            true,
          );
          setSelectedItemId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItems, activeRoom.id, addPanel, flat, onChangeFlat, onUpdateActiveItems, selectedItemId, selectedOpeningId]);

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
      heightMm: def.defaultHeightMm,
      rotationDeg: 0,
      zLayer: def.defaultLayer,
      isCustom: def.isCustom,
    };
    onUpdateActiveItems(activeRoom.id, [...activeItems, nextItem], true);
    setSelectedItemId(nextItem.id);
    setAddPanel('none');
  }

  function handlePlaceOpeningOnWall(roomId: string, wallIndex: number, offsetRatio: number) {
    const op: Opening = {
      id: `op-${Date.now().toString(36)}`,
      type: newOpeningType,
      wallIndex,
      offsetRatio,
      widthMm: Math.max(500, Math.min(3500, newOpeningWidth)),
      swingInward: true,
      hingeSide: 'start',
    };
    const nextRooms = flat.rooms.map((r) =>
      r.id === roomId ? { ...r, openings: [...r.openings, op] } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
    setSelectedOpeningId(op.id);
    setSelectedItemId(null);
  }

  function handleUpdateOpeningInRoom(roomId: string, opId: string, patch: Partial<Opening>) {
    const nextRooms = flat.rooms.map((r) =>
      r.id === roomId
        ? { ...r, openings: r.openings.map((o) => (o.id === opId ? { ...o, ...patch } : o)) }
        : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
  }

  function handleDeleteOpeningInRoom(roomId: string, opId: string) {
    const nextRooms = flat.rooms.map((r) =>
      r.id === roomId ? { ...r, openings: r.openings.filter((o) => o.id !== opId) } : r,
    );
    onChangeFlat({ ...flat, rooms: nextRooms, updatedAt: new Date().toISOString() });
    if (selectedOpeningId === opId) setSelectedOpeningId(null);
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
      <div className="flex min-w-0 flex-1 flex-col bg-[#FBF8F3]">
        {/* Clean two-row warm studio toolbar matching architectural mockup */}
        <div className="border-b border-[#E6DDD0] bg-[#FAF6F0]/90 px-4 py-2">
          {/* Primary tool row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {viewMode === 'single' && (
                <>
                  <button
                    onClick={() => setTool('select')}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                      tool === 'select'
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                    }`}
                    title="Select, move, and rotate furniture"
                  >
                    <MousePointer2 className="h-3.5 w-3.5" />
                    Move
                  </button>
                  <button
                    onClick={() => setTool('vertex')}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                      tool === 'vertex'
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                    }`}
                    title="Drag room polygon corners to reshape walls"
                  >
                    <Move className="h-3.5 w-3.5" />
                    Walls
                  </button>
                  <span className="mx-1 h-4 w-px bg-[#E6DDD0]" aria-hidden="true" />
                  <button
                    onClick={() => setAddPanel(addPanel === 'furniture' ? 'none' : 'furniture')}
                    className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                      addPanel === 'furniture'
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Item
                  </button>
                  <button
                    onClick={() => setAddPanel(addPanel === 'fixture' ? 'none' : 'fixture')}
                    className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                      addPanel === 'fixture'
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Fixture
                  </button>
                  <button
                    onClick={() => setAddPanel(addPanel === 'opening' ? 'none' : 'opening')}
                    className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                      addPanel === 'opening'
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Opening
                  </button>
                </>
              )}

              <button
                onClick={() => setAddPanel(addPanel === 'room' ? 'none' : 'room')}
                className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                  addPanel === 'room'
                    ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                    : 'border-transparent text-[#4E463F] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                }`}
              >
                <Plus className="h-3.5 w-3.5" />
                Room
              </button>

              {flat.scanMode === 'multi_room' && flat.rooms.length > 1 && (
                <button
                  onClick={() => void onFurnishAllRooms()}
                  disabled={furnishingAll || generating || refining}
                  className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-md border border-[#C25E2A]/40 bg-[#C25E2A]/8 px-2.5 text-xs font-medium text-[#C25E2A] hover:bg-[#C25E2A]/15 disabled:opacity-50"
                  title="Generate AI furniture layouts for every furnishable room in this flat"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {furnishingAll ? 'Furnishing…' : 'Furnish All'}
                </button>
              )}
            </div>

            {/* Unit segmented switch */}
            <div className="inline-flex rounded-md border border-[#E6DDD0] bg-[#FFFFFF] p-0.5 font-mono text-[11px]">
              {(['mm', 'm', 'ft_in'] as DisplayUnit[]).map((u) => (
                <button
                  key={u}
                  onClick={() => onChangeFlat({ ...flat, displayUnit: u })}
                  className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition-colors ${
                    flat.displayUnit === u
                      ? 'bg-[#EFE9DF] text-[#2B2623]'
                      : 'text-[#6B6259] hover:text-[#2B2623]'
                  }`}
                >
                  {u === 'ft_in' ? 'ft' : u}
                </button>
              ))}
            </div>
          </div>

          {/* Secondary quiet view controls row */}
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6DDD0]/70 pt-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => setShowDimensions((v) => !v)}
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 font-medium transition-colors ${
                  showDimensions
                    ? 'border-[#C25E2A]/35 bg-[#C25E2A]/10 text-[#C25E2A]'
                    : 'border-transparent text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                }`}
              >
                <Ruler className="h-3 w-3" />
                Dimensions
              </button>
              <button
                onClick={() => setShowRoomLabelsOverride((v) => !(v ?? flat.scanMode === 'multi_room'))}
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 font-medium transition-colors ${
                  showRoomLabels
                    ? 'border-[#E6DDD0] bg-[#FFFFFF] text-[#2B2623]'
                    : 'border-transparent text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                }`}
              >
                <Tag className="h-3 w-3" />
                Labels
              </button>
              <button
                onClick={() => setSnapMm((s) => (s === 50 ? 100 : s === 100 ? 0 : 50))}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623]"
                title="Toggle drag snap increment"
              >
                <Grid3X3 className="h-3 w-3" />
                Grid {snapMm === 0 ? 'off' : `${snapMm}mm`}
              </button>

              <span className="mx-0.5 h-3.5 w-px bg-[#E6DDD0]" aria-hidden="true" />

              {/* Area mode toggle kept accessible because it drives dimension-line accuracy */}
              <div className="inline-flex rounded border border-[#E6DDD0] bg-[#FFFFFF] p-0.5 text-[11px]">
                {(['clear', 'centreline'] as AreaMode[]).map((mode) => (
                  <button
                    key={mode}
                    onClick={() => onChangeFlat({ ...flat, areaMode: mode })}
                    className={`whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-colors ${
                      flat.areaMode === mode
                        ? 'bg-[#EFE9DF] text-[#2B2623]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    {mode === 'clear' ? 'Clear' : 'Centre'}
                  </button>
                ))}
              </div>

              {/* Undo / Redo */}
              <div className="inline-flex items-center gap-0.5 pl-1">
                <button
                  onClick={onUndo}
                  disabled={!canUndo}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623] disabled:opacity-35"
                  title="Undo (Ctrl/Cmd+Z)"
                  aria-label="Undo"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={onRedo}
                  disabled={!canRedo}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623] disabled:opacity-35"
                  title="Redo (Ctrl/Cmd+Shift+Z)"
                  aria-label="Redo"
                >
                  <Redo2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Fold secondary toggles into Display popover */}
              <div className="relative" ref={displayMenuRef}>
                <button
                  onClick={() => setDisplayMenuOpen((o) => !o)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-2 font-medium text-[#4E463F] hover:bg-[#EFE9DF]"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  Display
                  <ChevronDown className="h-3 w-3" />
                </button>
                {displayMenuOpen && (
                  <div className="absolute right-0 top-8 z-30 w-56 space-y-2.5 rounded-lg border border-[#E6DDD0] bg-[#FFFFFF] p-3 text-xs text-[#2B2623] shadow-md">
                    <div className="space-y-1">
                      <div className="text-[10px] font-medium text-[#6B6259]">View Mode</div>
                      <div className="grid grid-cols-2 gap-1 rounded bg-[#FAF6F0] p-0.5">
                        <button
                          onClick={() => setViewMode('single')}
                          className={`inline-flex items-center justify-center gap-1 rounded py-1 text-[11px] font-medium ${
                            viewMode === 'single' ? 'bg-white text-[#2B2623] shadow-xs' : 'text-[#6B6259]'
                          }`}
                        >
                          <Square className="h-3 w-3" />
                          Plate
                        </button>
                        <button
                          onClick={() => setViewMode('contact_sheet')}
                          className={`inline-flex items-center justify-center gap-1 rounded py-1 text-[11px] font-medium ${
                            viewMode === 'contact_sheet' ? 'bg-white text-[#2B2623] shadow-xs' : 'text-[#6B6259]'
                          }`}
                        >
                          <Grid3X3 className="h-3 w-3" />
                          Sheet ({sheetItems.length})
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[10px] font-medium text-[#6B6259]">Plan Scope</div>
                      <div className="grid grid-cols-2 gap-1 rounded bg-[#FAF6F0] p-0.5">
                        {(['single_room', 'multi_room'] as ScanMode[]).map((m) => (
                          <button
                            key={m}
                            onClick={() => onChangeFlat({ ...flat, scanMode: m })}
                            className={`rounded py-1 text-[11px] font-medium ${
                              flat.scanMode === m ? 'bg-white text-[#2B2623] shadow-xs' : 'text-[#6B6259]'
                            }`}
                          >
                            {m === 'single_room' ? 'Single' : 'Multi-Room'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5 border-t border-[#E6DDD0] pt-2">
                      <label className="flex items-center justify-between">
                        <span className="text-[#4E463F]">Furniture dimensions</span>
                        <input
                          type="checkbox"
                          checked={showItemDims}
                          onChange={(e) => setShowItemDims(e.target.checked)}
                          className="accent-[#C25E2A]"
                        />
                      </label>
                      <label className="flex items-center justify-between">
                        <span className="text-[#4E463F]">Floor tint</span>
                        <input
                          type="checkbox"
                          checked={tintFloor}
                          onChange={(e) => setTintFloor(e.target.checked)}
                          className="accent-[#C25E2A]"
                        />
                      </label>
                      <label className="flex items-center justify-between">
                        <span className="text-[#4E463F]">Highlight conflicts</span>
                        <input
                          type="checkbox"
                          checked={showConflicts}
                          onChange={(e) => setShowConflicts(e.target.checked)}
                          className="accent-[#C25E2A]"
                        />
                      </label>
                    </div>

                    <label className="block space-y-1 border-t border-[#E6DDD0] pt-2">
                      <span className="text-[10px] font-medium text-[#6B6259]">Dataset Split</span>
                      <select
                        value={flat.datasetSplit ?? 'train'}
                        onChange={(e) => onChangeSplit(e.target.value as DatasetSplit)}
                        className="w-full rounded border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-mono text-[11px] text-[#2B2623]"
                      >
                        <option value="train">Train</option>
                        <option value="val">Val</option>
                        <option value="test">Test</option>
                      </select>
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
                          setDisplayMenuOpen(false);
                        }}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-2.5 py-1.5 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download SVG
                      </button>
                    )}
                  </div>
                )}
              </div>

              <button
                onClick={() => setImportModalOpen(true)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-2.5 font-medium text-[#4E463F] hover:bg-[#EFE9DF]"
                title="Import custom furniture or Room / Flat JSON"
              >
                <Upload className="h-3 w-3" />
                Import
              </button>
            </div>
          </div>
        </div>

        {/* Multi-room switcher strip when flat has >1 room */}
        {flat.rooms.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[#E6DDD0] bg-[#FAF6F0]/60 px-4 py-1.5 text-xs">
            <span className="text-[11px] text-[#6B6259]">Rooms:</span>
            {flat.rooms.map((r) => (
              <button
                key={r.id}
                onClick={() => onSelectRoom(r.id)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  r.id === activeRoom.id
                    ? 'bg-[#2B2623] text-[#FBF8F3]'
                    : 'text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623]'
                }`}
              >
                {r.name} · {formatArea(getRoomArea(r, flat.exteriorWallMm, flat.interiorWallMm, flat.areaMode), flat.displayUnit)}
              </button>
            ))}
          </div>
        )}

        {/* Contextual inline add drawers (manual creation with zero AI required) */}
        {addPanel !== 'none' && (
          <div className="border-b border-[#E6DDD0] bg-[#FFFFFF] px-4 py-3 text-xs">
            {addPanel === 'furniture' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#2B2623]">Add furniture to {activeRoom.name}</span>
                  <button onClick={() => setAddPanel('none')} className="text-[#6B6259] hover:text-[#2B2623]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {catalog.map((c) => (
                    <button
                      key={c.type}
                      onClick={() => handleAddFurniture(c)}
                      className="rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2.5 py-1 text-xs font-medium text-[#2B2623] hover:border-[#C25E2A] hover:text-[#C25E2A]"
                      title={`${c.defaultWidthMm} × ${c.defaultDepthMm} × ${c.defaultHeightMm} mm · ${formatArea(getItemFootprintSqm(c.defaultWidthMm, c.defaultDepthMm), flat.displayUnit)}`}
                    >
                      {c.label}
                      {c.isCustom ? ' · Custom' : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {addPanel === 'fixture' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#2B2623]">Add fixture to {activeRoom.name}</span>
                  <button onClick={() => setAddPanel('none')} className="text-[#6B6259] hover:text-[#2B2623]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(FIXTURE_DEFAULTS) as FixtureType[]).map((ft) => (
                    <button
                      key={ft}
                      onClick={() => handleAddFixture(ft)}
                      className="rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2.5 py-1 text-xs font-medium text-[#2B2623] hover:border-[#C25E2A] hover:text-[#C25E2A]"
                    >
                      {FIXTURE_DEFAULTS[ft].label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {addPanel === 'opening' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex rounded-md border border-[#E6DDD0] bg-[#FAF6F0] p-0.5 text-[11px]">
                    {(
                      [
                        ['door_single', 'Single Door', 860],
                        ['door_double', 'Double Door', 1500],
                        ['door_sliding', 'Sliding', 1600],
                        ['window', 'Window', 1400],
                      ] as const
                    ).map(([t, label, defW]) => (
                      <button
                        key={t}
                        onClick={() => {
                          setNewOpeningType(t);
                          setNewOpeningWidth(defW);
                          setViewportMode('2d');
                          setViewMode('single');
                        }}
                        className={`rounded px-2.5 py-1 font-medium transition-colors ${
                          newOpeningType === t
                            ? 'bg-white text-[#C25E2A] shadow-xs'
                            : 'text-[#6B6259] hover:text-[#2B2623]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-1.5 font-mono text-[11px] text-[#6B6259]">
                    <span>Width</span>
                    <input
                      type="number"
                      min={500}
                      max={3500}
                      step={50}
                      value={newOpeningWidth}
                      onChange={(e) => setNewOpeningWidth(Number(e.target.value) || 860)}
                      className="w-20 rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 text-right tabular-nums text-[#2B2623]"
                    />
                    <span>mm</span>
                  </label>
                  <span className="text-[11px] font-medium text-[#C25E2A]">
                    Click any wall on the plan to place · Esc when done
                  </span>
                </div>
                <button
                  onClick={() => setAddPanel('none')}
                  className="rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2.5 py-1 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                >
                  Done
                </button>
              </div>
            )}

            {addPanel === 'room' && (
              <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1">
                  <span className="text-[#6B6259]">Room Name</span>
                  <input
                    type="text"
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                    className="block rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 text-[#2B2623]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#6B6259]">Type</span>
                  <select
                    value={newRoomType}
                    onChange={(e) => setNewRoomType(e.target.value as RoomType)}
                    className="block rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 text-[#2B2623]"
                  >
                    {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
                      <option key={rt} value={rt}>
                        {ROOM_TYPE_LABELS[rt]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[#6B6259]">Clear Width (mm)</span>
                  <input
                    type="number"
                    min={1500}
                    max={12000}
                    step={100}
                    value={newRoomW}
                    onChange={(e) => setNewRoomW(Number(e.target.value))}
                    className="block w-24 rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-mono text-[#2B2623]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#6B6259]">Clear Depth (mm)</span>
                  <input
                    type="number"
                    min={1500}
                    max={12000}
                    step={100}
                    value={newRoomD}
                    onChange={(e) => setNewRoomD(Number(e.target.value))}
                    className="block w-24 rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-mono text-[#2B2623]"
                  />
                </label>
                <button
                  onClick={() => {
                    onAddNewRoom(newRoomName || 'New Room', newRoomType, newRoomW, newRoomD);
                    setAddPanel('none');
                  }}
                  className="rounded-md bg-[#C25E2A] px-3 py-1.5 font-medium text-white hover:bg-[#A94E20]"
                >
                  Add Room
                </button>
                <button
                  onClick={() => setAddPanel('none')}
                  className="px-2 py-1.5 text-[#6B6259] hover:text-[#2B2623]"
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
              <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[#E6DDD0] pb-3">
                <div>
                  <h2 className="text-lg font-semibold text-[#2B2623]">
                    Contact Sheet — {activeRoom.name}
                  </h2>
                  <p className="text-xs text-[#6B6259]">
                    Click any variation to open and refine it directly on the canvas.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs tabular-nums text-[#6B6259]">
                    {formatLength(displayBounds.width, flat.displayUnit)} ×{' '}
                    {formatLength(displayBounds.height, flat.displayUnit)}
                    {isNonRectangular ? ' (bbox)' : ''} ·{' '}
                    {formatArea(activeArea, flat.displayUnit)}{' '}
                    {flat.areaMode === 'clear' ? 'clear' : 'centre'}
                  </span>
                  <button
                    onClick={() => setViewMode('single')}
                    className="rounded-md border border-[#E6DDD0] bg-white px-2.5 py-1 text-xs font-medium text-[#2B2623] hover:bg-[#FAF6F0]"
                  >
                    Back to Plate
                  </button>
                </div>
              </div>

              {generating ? (
                <div className="grid gap-6 md:grid-cols-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="flex aspect-square flex-col items-center justify-center rounded-lg border border-[#E6DDD0] bg-white p-6 text-center"
                    >
                      <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#E6DDD0] border-t-[#C25E2A]" />
                      <div className="mt-3 text-xs font-medium text-[#2B2623]">
                        Drafting Option {String.fromCharCode(65 + idx)}
                      </div>
                      <div className="mt-1 text-[11px] text-[#6B6259]">Calling layout model…</div>
                    </div>
                  ))}
                </div>
              ) : sheetItems.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#D8CCB8] bg-white p-12 text-center">
                  <p className="text-sm font-medium text-[#2B2623]">No layout options yet.</p>
                  <p className="mt-1 text-xs text-[#6B6259]">
                    Add furniture directly from the toolbar or generate 3 AI options in the right panel.
                  </p>
                  <div className="mt-4 flex justify-center gap-2">
                    <button
                      onClick={() => {
                        setViewMode('single');
                        setAddPanel('furniture');
                      }}
                      className="rounded-md border border-[#E6DDD0] bg-[#FAF6F0] px-3 py-1.5 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                    >
                      + Add Item Manually
                    </button>
                    <button
                      onClick={() => void triggerGenerate()}
                      className="rounded-md bg-[#C25E2A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#A94E20]"
                    >
                      Generate 3 Options
                    </button>
                  </div>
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
                            ? 'border-[#C25E2A] ring-1 ring-[#C25E2A]'
                            : 'border-[#E6DDD0] hover:border-[#C25E2A]/60'
                        }`}
                      >
                        <div className="aspect-[4/3] w-full bg-[#FBF8F3] p-3">
                          <FloorPlanCanvas
                            rooms={[activeRoom]}
                            activeRoomId={activeRoom.id}
                            itemsByRoom={{ [activeRoom.id]: layout.items }}
                            exteriorWallMm={flat.exteriorWallMm}
                            interiorWallMm={flat.interiorWallMm}
                            areaMode={flat.areaMode}
                            displayUnit={flat.displayUnit}
                            className="h-full w-full"
                          />
                        </div>
                        <div className="flex-1 space-y-1.5 border-t border-[#E6DDD0] bg-[#FAF6F0] px-4 py-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-[#2B2623]">
                              {String.fromCharCode(65 + idx)}. {layout.variationLabel}
                            </span>
                            <span
                              className={`shrink-0 text-[11px] font-medium ${
                                diag.status === 'passed' ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'
                              }`}
                            >
                              {diag.status === 'passed' ? 'Passed' : 'Check'}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-[11px] leading-relaxed text-[#6B6259]">
                            {layout.modelRationale || 'Spatial layout composition.'}
                          </p>
                          <div className="pt-1 font-mono text-[11px] tabular-nums text-[#6B6259]">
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
        ) : viewportMode === '3d' ? (
          <div className="relative flex min-h-[420px] flex-1 flex-col overflow-hidden">
            {/* Segmented 2D Plan | 3D Scan toggle */}
            <div className="absolute right-3 top-3 z-20 inline-flex rounded-md border border-[#E6DDD0] bg-[#FAF6F0] p-0.5 text-[11px] shadow-xs">
              <button
                onClick={() => setViewportMode('2d')}
                className="rounded px-2.5 py-1 font-medium text-[#6B6259] hover:text-[#2B2623]"
              >
                2D Plan
              </button>
              <button
                onClick={() => setViewportMode('3d')}
                className="rounded bg-white px-2.5 py-1 font-medium text-[#C25E2A] shadow-xs"
              >
                3D Scan
              </button>
            </div>
            <Scan3DViewer
              flat={flat}
              activeRoomId={activeRoom.id}
              itemsByRoom={itemsByRoom}
              scanOverlay={scanOverlay}
            />
          </div>
        ) : (
          <div className="drafting-surface relative flex min-h-[420px] flex-1 flex-col items-center justify-center overflow-hidden p-4">
            {/* Quiet floating room readout badge matching architectural mockup */}
            <div className="pointer-events-none absolute left-4 top-3 z-10 flex flex-wrap items-center gap-x-2 rounded-md border border-[#E6DDD0] bg-[#FFFFFF]/92 px-3 py-1.5 text-xs shadow-xs">
              <span className="font-semibold text-[#2B2623]">
                {activeRoom.name}
                {activeLayout ? ` · ${activeLayout.variationLabel}` : ''}
              </span>
              <span aria-hidden="true" className="text-[#C9BEB0]">·</span>
              <span className="font-mono text-[11px] tabular-nums text-[#6B6259]">
                {formatLength(displayBounds.width, flat.displayUnit)} ×{' '}
                {formatLength(displayBounds.height, flat.displayUnit)}
                {isNonRectangular ? ' (bbox)' : ''}
              </span>
              <span aria-hidden="true" className="text-[#C9BEB0]">·</span>
              <span className="font-mono text-[11px] tabular-nums text-[#2B2623]">
                {formatArea(activeArea, flat.displayUnit)}{' '}
                <span className="text-[#6B6259]">
                  {flat.areaMode === 'clear' ? 'clear' : 'centre'}
                </span>
              </span>
              {activeItems.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#C9BEB0]">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#6B6259]">
                    {coverage.pct}% filled
                  </span>
                </>
              )}
            </div>

            {/* Segmented 2D Plan | 3D Scan toggle */}
            <div className="absolute right-3 top-3 z-20 inline-flex rounded-md border border-[#E6DDD0] bg-[#FAF6F0] p-0.5 text-[11px] shadow-xs">
              <button
                onClick={() => setViewportMode('2d')}
                className="rounded bg-white px-2.5 py-1 font-medium text-[#C25E2A] shadow-xs"
              >
                2D Plan
              </button>
              <button
                onClick={() => setViewportMode('3d')}
                className="rounded px-2.5 py-1 font-medium text-[#6B6259] hover:text-[#2B2623]"
              >
                3D Scan{scanOverlay ? ' •' : ''}
              </button>
            </div>

            {generating || furnishingAll ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-[#E6DDD0] bg-white px-8 py-6 text-center shadow-xs">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#E6DDD0] border-t-[#C25E2A]" />
                <p className="mt-3 text-sm font-medium text-[#2B2623]">
                  {furnishingAll ? 'Furnishing all rooms in flat…' : 'Drafting 3 architectural options…'}
                </p>
                <p className="mt-1 text-xs text-[#6B6259]">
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
                showItemDims={showItemDims}
                showConflicts={showConflicts}
                tintFloor={tintFloor}
                catalog={catalog}
                selectedItemId={selectedItemId}
                selectedOpeningId={selectedOpeningId}
                openingPlacement={
                  addPanel === 'opening'
                    ? { type: newOpeningType, widthMm: newOpeningWidth }
                    : null
                }
                wallExposureMap={
                  inspectorTab === 'checks' && showWallHighlights
                    ? checksReport.exterior.exposureMap
                    : null
                }
                flaggedRoomIds={
                  inspectorTab === 'checks' && showWallHighlights
                    ? checksReport.flaggedRoomIds
                    : null
                }
                tool={tool}
                snapMm={snapMm}
                onSelectItem={setSelectedItemId}
                onSelectOpening={setSelectedOpeningId}
                onSelectRoom={onSelectRoom}
                onUpdateItem={handleUpdateItem}
                onUpdateOpening={handleUpdateOpeningInRoom}
                onDeleteOpening={handleDeleteOpeningInRoom}
                onUpdateVertex={handleUpdateVertex}
                onWallClick={handlePlaceOpeningOnWall}
                className="h-full max-h-[760px] w-full"
              />
            )}

            {/* Quiet bottom-left pan hint when no item is selected */}
            {!selectedItem && !generating && !furnishingAll && (
              <div className="pointer-events-none absolute bottom-3 left-4 z-10 text-[11px] text-[#6B6259]/80">
                {addPanel === 'opening'
                  ? 'Click any highlighted wall to drop opening · Esc to finish'
                  : 'Right-drag to pan · Scroll to zoom · Click doors/windows to edit'}
              </div>
            )}

            {/* Selected furniture quick-edit bar with editable W, D, H & live footprint */}
            {selectedItem && (() => {
              const selHeightMm =
                selectedItem.heightMm ?? getDefaultHeightForType(selectedItem.type, catalog);
              const selAreaSqm = getItemFootprintSqm(selectedItem.widthMm, selectedItem.depthMm);
              const exceedsCeiling = selHeightMm > roomCeilingMm;
              return (
                <div className="absolute bottom-3 left-3 right-36 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[#E6DDD0] bg-[#FFFFFF]/95 px-3.5 py-2 text-xs shadow-sm sm:right-auto sm:max-w-[calc(100%-220px)]">
                  <span className="font-semibold text-[#2B2623]">{selectedItem.label}</span>
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#6B6259]">
                    W
                    <input
                      type="number"
                      min={100}
                      max={6000}
                      step={20}
                      value={Math.round(selectedItem.widthMm)}
                      onChange={(e) =>
                        handleUpdateItem(activeRoom.id, selectedItem.id, {
                          widthMm: Math.max(100, Number(e.target.value) || selectedItem.widthMm),
                        })
                      }
                      className="w-16 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-right tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#6B6259]">
                    D
                    <input
                      type="number"
                      min={100}
                      max={6000}
                      step={20}
                      value={Math.round(selectedItem.depthMm)}
                      onChange={(e) =>
                        handleUpdateItem(activeRoom.id, selectedItem.id, {
                          depthMm: Math.max(100, Number(e.target.value) || selectedItem.depthMm),
                        })
                      }
                      className="w-16 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-right tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#6B6259]">
                    H
                    <input
                      type="number"
                      min={10}
                      max={5000}
                      step={20}
                      value={Math.round(selHeightMm)}
                      onChange={(e) =>
                        handleUpdateItem(activeRoom.id, selectedItem.id, {
                          heightMm: Math.max(10, Number(e.target.value) || selHeightMm),
                        })
                      }
                      className={`w-16 rounded border bg-[#FAF6F0] px-1.5 py-0.5 text-right tabular-nums focus:outline-none ${
                        exceedsCeiling
                          ? 'border-[#8C3B31] text-[#8C3B31]'
                          : 'border-[#E6DDD0] text-[#2B2623] focus:border-[#C25E2A]'
                      }`}
                    />
                    <span className="text-[#9B8F80]">mm</span>
                  </label>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      exceedsCeiling ? 'font-medium text-[#8C3B31]' : 'text-[#6B6259]'
                    }`}
                    title={exceedsCeiling ? `Exceeds room ceiling (${roomCeilingMm} mm)` : 'Footprint area'}
                  >
                    {formatArea(selAreaSqm, flat.displayUnit)}
                    {exceedsCeiling ? ` · > ${formatLength(roomCeilingMm, flat.displayUnit)}` : ''}
                  </span>
                  <label className="flex items-center gap-1 font-mono text-[11px] text-[#6B6259]">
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
                      className="w-12 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1 py-0.5 text-right tabular-nums text-[#2B2623]"
                    />
                    °
                  </label>
                  <button
                    onClick={() =>
                      handleUpdateItem(activeRoom.id, selectedItem.id, {
                        rotationDeg: (Math.round(selectedItem.rotationDeg) + 45) % 360,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded border border-[#E6DDD0] px-2 py-0.5 text-[#2B2623] hover:bg-[#FAF6F0]"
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
                      className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-xs text-[#2B2623]"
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
                    className="inline-flex items-center gap-1 text-[#8C3B31] hover:underline"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Collapsible Right Inspector Rail (AI / Geometry / Review) */}
      {rightOpen && (
        <aside className="flex w-full shrink-0 flex-col border-t border-[#E6DDD0] bg-[#FAF6F0] lg:w-[320px] lg:border-l lg:border-t-0">
          {/* Segmented tabs */}
          <div className="grid grid-cols-4 border-b border-[#E6DDD0] text-[11px] font-medium">
            {(
              [
                ['ai', 'AI'],
                ['checks', `Checks${checksReport.counts.fail > 0 ? ` (${checksReport.counts.fail})` : ''}`],
                ['geometry', 'Geometry'],
                ['review', 'Review'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setInspectorTab(id)}
                className={`border-b-2 py-3 text-center transition-colors ${
                  inspectorTab === id
                    ? 'border-[#C25E2A] text-[#C25E2A]'
                    : 'border-transparent text-[#6B6259] hover:text-[#2B2623]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto p-4 text-xs">
            {aiError && (
              <div className="rounded-md border border-[#D8B4AE] bg-[#EFE1DE] p-3 text-[#8C3B31]">
                {aiError}
              </div>
            )}

            {/* --- CHECKS TAB (Objective Rules + Advisory ML Models) --- */}
            {inspectorTab === 'checks' && (
              <ChecksPanel
                flat={flat}
                activeRoom={activeRoom}
                allFlats={allFlats && allFlats.length > 0 ? allFlats : [flat]}
                report={checksReport}
                showWallHighlights={showWallHighlights}
                zoningClearanceMm={zoningClearanceMm}
                onToggleWallHighlights={() => setShowWallHighlights((v) => !v)}
                onChangeZoningClearance={setZoningClearanceMm}
                onBundleChange={setModelBundle}
              />
            )}

            {/* --- AI TAB --- */}
            {inspectorTab === 'ai' && (
              <div className="space-y-4">
                {/* Mode switcher: Single Room (existing) | Full House (model-guided) */}
                <div className="grid grid-cols-2 rounded-md border border-[#E6DDD0] bg-white p-0.5 text-[11px]">
                  <button
                    onClick={() => setAiMode('single_room')}
                    className={`rounded py-1.5 font-medium whitespace-nowrap transition-colors ${
                      aiMode === 'single_room'
                        ? 'bg-[#EFE9DF] text-[#2B2623]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    Single Room
                  </button>
                  <button
                    onClick={() => setAiMode('full_house')}
                    className={`rounded py-1.5 font-medium whitespace-nowrap transition-colors ${
                      aiMode === 'full_house'
                        ? 'bg-[#EFE9DF] text-[#C25E2A]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    Full House
                  </button>
                </div>

                {aiMode === 'full_house' ? (
                  <FullHousePanel
                    exteriorWallMm={flat.exteriorWallMm}
                    interiorWallMm={flat.interiorWallMm}
                    areaMode={flat.areaMode}
                    displayUnit={flat.displayUnit}
                    catalog={catalog}
                    styleBrief={styleBrief}
                    modelBundle={modelBundle}
                    onChangeStyleBrief={onChangeStyleBrief}
                    onOpenChecksTrainer={() => setInspectorTab('checks')}
                    onApplyHouse={(opt, w, d) => onApplyGeneratedHouse?.(opt, w, d)}
                  />
                ) : (
                  <>
                {modelBundle && activeRoomModelPred && (() => {
                  const top = activeRoomModelPred.probabilities[0];
                  const mismatch = top && top.roomType !== activeRoom.roomType && top.probability >= 0.55;
                  return (
                    <div
                      className={`rounded-md border p-2.5 text-[10.5px] leading-snug ${
                        mismatch
                          ? 'border-[#E9D7B8] bg-[#FCF8F0] text-[#8F5D14]'
                          : 'border-[#E6DDD0] bg-white text-[#574F47]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#2B2623]">
                          Trained Model ({modelBundle.audit ? 'ResPlan.pkl' : 'Workspace'})
                        </span>
                        <button
                          onClick={() => setInspectorTab('checks')}
                          className="text-[10px] font-medium text-[#C25E2A] hover:underline"
                        >
                          Compare
                        </button>
                      </div>
                      <div className="mt-1 font-mono text-[9.5px] tabular-nums">
                        Val F1: {modelBundle.modelA.modelValMacroF1.toFixed(3)} vs maj{' '}
                        {modelBundle.modelA.majorityValMacroF1.toFixed(3)} ·{' '}
                        {modelBundle.corpusPlanCount.toLocaleString()} plans
                      </div>
                      {top && (
                        <div className="mt-1 text-[10px]">
                          {mismatch
                            ? `Advisory: room labeled ${ROOM_TYPE_LABELS[activeRoom.roomType] ?? activeRoom.roomType}, looks like ${ROOM_TYPE_LABELS[top.roomType] ?? top.roomType} (${Math.round(top.probability * 100)}%).`
                            : `Room check agrees: ${ROOM_TYPE_LABELS[top.roomType] ?? top.roomType} (${Math.round(top.probability * 100)}%).`}
                        </div>
                      )}
                    </div>
                  );
                })()}
                <div className="space-y-1.5">
                  <label className="block font-medium text-[#2B2623]">Style &amp; Spatial Brief</label>
                  <textarea
                    rows={3}
                    value={styleBrief}
                    onChange={(e) => onChangeStyleBrief(e.target.value)}
                    placeholder="modern minimal, calm balanced flow, clear sightlines to windows"
                    className="w-full rounded-md border border-[#E6DDD0] bg-[#FFFFFF] p-2.5 text-xs leading-relaxed text-[#2B2623] placeholder:text-[#9B8F80] focus:border-[#C25E2A] focus:outline-none"
                  />
                </div>

                <label className="flex items-start gap-2.5 rounded-md border border-[#E6DDD0] bg-[#FFFFFF]/80 p-3">
                  <input
                    type="checkbox"
                    checked={useFewShot}
                    onChange={(e) => onChangeUseFewShot(e.target.checked)}
                    className="mt-0.5 rounded accent-[#6B5A49]"
                  />
                  <span className="leading-snug text-[#4E463F]">
                    <span className="font-medium text-[#2B2623]">Use approved layouts as examples</span>
                    <span className="mt-0.5 block text-[11px] text-[#6B6259]">
                      {approvedExampleCount} available
                    </span>
                  </span>
                </label>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#2B2623]">Must-Include (optional)</span>
                    <button
                      onClick={() => setImportModalOpen(true)}
                      className="text-[11px] font-medium text-[#C25E2A] hover:underline"
                    >
                      + Custom
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from(
                      new Set<string>([
                        'sofa',
                        'armchair',
                        'coffee_table',
                        'rug',
                        'bed',
                        'desk',
                        'dining_table',
                        'floor_plant',
                        ...catalog.filter((c) => c.isCustom).map((c) => c.type),
                        ...mustInclude,
                      ]),
                    ).map((t) => {
                      const active = mustInclude.includes(t);
                      const def = catalog.find((c) => c.type === t);
                      const label = def?.label ?? t.replace(/_/g, ' ');
                      return (
                        <button
                          key={t}
                          onClick={() => toggleChip(mustInclude, t, onChangeMustInclude)}
                          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? 'border-[#B9CBB6] bg-[#DCE6DA] text-[#3D5C3A]'
                              : 'border-[#E6DDD0] bg-[#FFFFFF] text-[#4E463F] hover:border-[#C9BEB0]'
                          }`}
                        >
                          {active ? '+ ' : ''}{label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="font-medium text-[#2B2623]">Exclude (optional)</div>
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from(
                      new Set<string>([
                        'tv_stand',
                        'wardrobe',
                        'desk',
                        'dining_table',
                        'bookshelf',
                        'rug',
                        ...catalog.filter((c) => c.isCustom).map((c) => c.type),
                        ...excludeTypes,
                      ]),
                    ).map((t) => {
                      const active = excludeTypes.includes(t);
                      const def = catalog.find((c) => c.type === t);
                      const label = def?.label ?? t.replace(/_/g, ' ');
                      return (
                        <button
                          key={t}
                          onClick={() => toggleChip(excludeTypes, t, onChangeExcludeTypes)}
                          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? 'border-[#DFC2BC] bg-[#EFE1DE] text-[#8C3B31]'
                              : 'border-[#E6DDD0] bg-[#FFFFFF] text-[#4E463F] hover:border-[#C9BEB0]'
                          }`}
                        >
                          {active ? '× ' : ''}{label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  onClick={triggerGenerate}
                  disabled={generating || refining}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#C25E2A] px-4 py-2.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[#A94E20] disabled:opacity-50"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  {generating ? 'Drafting 3 Options…' : 'Generate 3 Options'}
                </button>

                {/* Miniature Generated Variations preview grid matching architectural mockup */}
                {sheetItems.length > 0 && (
                  <div className="space-y-2 border-t border-[#E6DDD0] pt-4">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#2B2623]">Generated Variations</span>
                      <button
                        onClick={() => setViewMode('contact_sheet')}
                        className="text-[11px] text-[#6B6259] hover:text-[#2B2623]"
                      >
                        Sheet view
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {sheetItems.slice(0, 3).map((v, idx) => {
                        const active = activeLayout?.id === v.id;
                        return (
                          <button
                            key={v.id}
                            onClick={() => {
                              onSelectLayout(v);
                              setViewMode('single');
                            }}
                            className={`overflow-hidden rounded-md border bg-[#FFFFFF] text-left transition-colors ${
                              active
                                ? 'border-[#C25E2A] ring-1 ring-[#C25E2A]'
                                : 'border-[#E6DDD0] hover:border-[#C25E2A]/60'
                            }`}
                          >
                            <div className="aspect-square w-full bg-[#FBF8F3] p-1">
                              <FloorPlanCanvas
                                rooms={[activeRoom]}
                                activeRoomId={activeRoom.id}
                                itemsByRoom={{ [activeRoom.id]: v.items }}
                                exteriorWallMm={flat.exteriorWallMm}
                                interiorWallMm={flat.interiorWallMm}
                                areaMode={flat.areaMode}
                                displayUnit={flat.displayUnit}
                                className="h-full w-full"
                              />
                            </div>
                            <div className="flex items-center justify-between gap-1 border-t border-[#E6DDD0] px-1.5 py-1 text-[10px] font-medium text-[#2B2623]">
                              <span className="truncate">
                                {String.fromCharCode(65 + idx)}. {v.variationLabel.replace(/^Option [A-C]\.?\s*/i, '') || `Opt ${String.fromCharCode(65 + idx)}`}
                              </span>
                              <span
                                className={`shrink-0 rounded px-1 py-0.5 font-mono text-[8.5px] ${
                                  v.geometryStatus === 'passed'
                                    ? 'bg-[#DCE6DA] text-[#3D5C3A]'
                                    : 'bg-[#EFE1DE] text-[#8C3B31]'
                                }`}
                                title={`Objective geometry check: ${v.geometryStatus}`}
                              >
                                {v.geometryStatus === 'passed' ? 'OK' : '!'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* One-click AI Refine */}
                {activeLayout && (
                  <div className="space-y-2 border-t border-[#E6DDD0] pt-4">
                    <div className="font-medium text-[#2B2623]">AI Refine</div>
                    <input
                      type="text"
                      value={refineNote}
                      onChange={(e) => setRefineNote(e.target.value)}
                      placeholder="Optional note (e.g. pull sofa back 150 mm)…"
                      className="w-full rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-2.5 py-1.5 text-xs text-[#2B2623] placeholder:text-[#9B8F80] focus:border-[#C25E2A] focus:outline-none"
                    />
                    <button
                      onClick={async () => {
                        await onRefineActive(refineNote);
                        setRefineNote('');
                      }}
                      disabled={refining || generating}
                      className="w-full rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF] disabled:opacity-50"
                    >
                      {refining ? 'Refining Layout…' : 'Refine Current Plan'}
                    </button>
                  </div>
                )}
                  </>
                )}
              </div>
            )}

            {/* --- GEOMETRY DIAGNOSTICS TAB --- */}
            {inspectorTab === 'geometry' && (
              <div className="space-y-4">
                <div
                  className={`rounded-md border p-3 ${
                    diagnostics.status === 'passed'
                      ? 'border-[#B9CBB6] bg-[#DCE6DA]/55'
                      : 'border-[#DFC2BC] bg-[#EFE1DE]/70'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {diagnostics.status === 'passed' ? (
                      <CheckCircle2 className="h-4 w-4 text-[#3D5C3A]" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-[#8C3B31]" />
                    )}
                    <span
                      className={`text-sm font-semibold ${
                        diagnostics.status === 'passed' ? 'text-[#3D5C3A]' : 'text-[#8C3B31]'
                      }`}
                    >
                      {diagnostics.label}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#6B6259]">
                    Factual geometry check only, separate from design approval.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 border-b border-[#E6DDD0] pb-4">
                  <div>
                    <div className="text-[11px] text-[#6B6259]">Clear Interior Area</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#2B2623]">
                      {formatArea(areaClear, flat.displayUnit)}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-[#6B6259]">
                      {formatLength(clearBounds.width, flat.displayUnit)} × {formatLength(clearBounds.height, flat.displayUnit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#6B6259]">Wall Centreline Area</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#2B2623]">
                      {formatArea(areaCentre, flat.displayUnit)}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-[#6B6259]">
                      {formatLength(centreBounds.width, flat.displayUnit)} × {formatLength(centreBounds.height, flat.displayUnit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#6B6259]">Ext. / Int. Wall</div>
                    <div className="mt-0.5 font-mono text-xs tabular-nums text-[#2B2623]">
                      {flat.exteriorWallMm} / {flat.interiorWallMm} mm
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#6B6259]">Furniture Coverage</div>
                    <div className="mt-0.5 font-mono text-xs tabular-nums text-[#2B2623]">
                      {formatArea(coverage.footprintSqm, flat.displayUnit)} ({coverage.pct}%)
                    </div>
                  </div>
                  <label className="col-span-2 block">
                    <span className="text-[11px] text-[#6B6259]">Room Ceiling Height (mm)</span>
                    <input
                      type="number"
                      min={1800}
                      max={6000}
                      step={50}
                      value={roomCeilingMm}
                      onChange={(e) => {
                        const nextCeiling = Math.max(1800, Number(e.target.value) || DEFAULT_CEILING_HEIGHT_MM);
                        onChangeFlat({
                          ...flat,
                          rooms: flat.rooms.map((r) =>
                            r.id === activeRoom.id ? { ...r, ceilingHeightMm: nextCeiling } : r,
                          ),
                          updatedAt: new Date().toISOString(),
                        });
                      }}
                      className="mt-0.5 w-28 rounded border border-[#E6DDD0] bg-[#FFFFFF] px-2 py-1 font-mono text-xs tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                  </label>
                </div>

                <div className="space-y-2">
                  <div className="font-medium text-[#2B2623]">
                    Flagged Conflicts ({diagnostics.issues.length})
                  </div>
                  {diagnostics.issues.length === 0 ? (
                    <p className="text-xs text-[#6B6259]">
                      No out-of-bounds items, hard overlaps, doorway blocks, or ceiling clearance issues detected.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {diagnostics.issues.map((issue) => (
                        <div
                          key={issue.id}
                          className={`rounded border px-3 py-2 text-[11px] ${
                            issue.severity === 'warning'
                              ? 'border-[#E6CE9E] bg-[#FAF1DF] text-[#7D531A]'
                              : 'border-[#DFC2BC] bg-[#EFE1DE] text-[#8C3B31]'
                          }`}
                        >
                          {issue.message}
                        </div>
                      ))}
                      <button
                        onClick={() => onRefineActive('Fix all reported overlaps and doorway blocks.')}
                        disabled={refining || generating}
                        className="mt-2 w-full rounded-md bg-[#C25E2A] px-3 py-2 text-xs font-medium text-white hover:bg-[#A94E20] disabled:opacity-50"
                      >
                        {refining ? 'Refining…' : 'Ask AI to Fix Conflicts'}
                      </button>
                    </div>
                  )}
                </div>

                {diagnostics.allowedLayerInteractions.length > 0 && (
                  <div className="space-y-1.5 border-t border-[#E6DDD0] pt-4">
                    <div className="font-medium text-[#2B2623]">
                      Allowed Layering ({diagnostics.allowedLayerInteractions.length})
                    </div>
                    <ul className="space-y-1 text-[11px] text-[#6B6259]">
                      {diagnostics.allowedLayerInteractions.slice(0, 6).map((txt, idx) => (
                        <li key={idx}>· {txt}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="space-y-2 border-t border-[#E6DDD0] pt-4">
                  <span className="font-medium text-[#2B2623]">
                    Room Outline ({activeRoom.polygon.length} corners)
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={handleAddPolygonVertex}
                      className="flex-1 rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-2.5 py-1.5 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                    >
                      + Add Corner
                    </button>
                    <button
                      onClick={handleRemoveLastVertex}
                      disabled={activeRoom.polygon.length <= 3}
                      className="flex-1 rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-2.5 py-1.5 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF] disabled:opacity-40"
                    >
                      − Remove Last
                    </button>
                  </div>
                </div>

                {activeRoom.openings.length > 0 && (
                  <div className="space-y-2 border-t border-[#E6DDD0] pt-4">
                    <div className="font-medium text-[#2B2623]">Openings</div>
                    {activeRoom.openings.map((op) => (
                      <div
                        key={op.id}
                        className="space-y-1.5 rounded-md border border-[#E6DDD0] bg-[#FFFFFF] p-2.5 text-[11px]"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-medium text-[#2B2623]">
                            {op.type} · wall {op.wallIndex} · {formatLength(op.widthMm, flat.displayUnit)}
                          </span>
                          <button
                            onClick={() => handleRemoveOpening(op.id)}
                            className="text-[#6B6259] hover:text-[#8C3B31]"
                          >
                            Remove
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[#6B6259]">Pos</span>
                          <input
                            type="range"
                            min={0.1}
                            max={0.9}
                            step={0.02}
                            value={op.offsetRatio}
                            onChange={(e) =>
                              handleUpdateOpening(op.id, { offsetRatio: Number(e.target.value) })
                            }
                            className="h-1 flex-1 accent-[#C25E2A]"
                          />
                          {op.type.startsWith('door_single') && (
                            <>
                              <button
                                onClick={() => handleUpdateOpening(op.id, { swingInward: !op.swingInward })}
                                className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-[#2B2623] hover:bg-[#EFE9DF]"
                              >
                                {op.swingInward ? 'In' : 'Out'}
                              </button>
                              <button
                                onClick={() =>
                                  handleUpdateOpening(op.id, {
                                    hingeSide: op.hingeSide === 'start' ? 'end' : 'start',
                                  })
                                }
                                className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-[#2B2623] hover:bg-[#EFE9DF]"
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

                {activeRoom.fixtures.length > 0 && (
                  <div className="space-y-1.5 border-t border-[#E6DDD0] pt-4">
                    <div className="font-medium text-[#2B2623]">Fixtures</div>
                    {activeRoom.fixtures.map((fix) => (
                      <div
                        key={fix.id}
                        className="flex items-center justify-between border-b border-[#E6DDD0]/60 py-1 text-[11px]"
                      >
                        <span className="font-mono text-[#4E463F]">
                          {fix.label} · {formatLength(fix.widthMm, flat.displayUnit)} ×{' '}
                          {formatLength(fix.depthMm, flat.displayUnit)}
                        </span>
                        <button
                          onClick={() => handleRemoveFixture(fix.id)}
                          className="text-[#6B6259] hover:text-[#8C3B31]"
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
              <div className="space-y-4">
                {!activeLayout ? (
                  <p className="text-xs text-[#6B6259]">
                    Add furniture or generate a layout to record human design review.
                  </p>
                ) : (
                  <>
                    <div className="space-y-2">
                      <div className="font-medium text-[#2B2623]">Design Decision</div>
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
                                  ? 'border-[#3D5C3A] bg-[#3D5C3A] text-white'
                                  : val === 'rejected'
                                    ? 'border-[#8C3B31] bg-[#8C3B31] text-white'
                                    : 'border-[#C25E2A] bg-[#C25E2A] text-white'
                                : 'border-[#E6DDD0] bg-[#FFFFFF] text-[#4E463F] hover:bg-[#EFE9DF]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[#2B2623]">Taste Rating</span>
                        <span className="font-mono text-xs font-semibold tabular-nums text-[#2B2623]">
                          {draftRating} / 5
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            onClick={() => setDraftRating(n)}
                            className={`rounded-md border py-1.5 font-mono text-xs font-medium ${
                              draftRating === n
                                ? 'border-[#C25E2A] bg-[#C25E2A] text-white'
                                : 'border-[#E6DDD0] bg-[#FFFFFF] text-[#4E463F] hover:bg-[#EFE9DF]'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block font-medium text-[#2B2623]">Critique Notes</label>
                      <textarea
                        rows={4}
                        value={draftNotes}
                        onChange={(e) => setDraftNotes(e.target.value)}
                        placeholder="What works well or feels off in this composition?"
                        className="w-full rounded-md border border-[#E6DDD0] bg-[#FFFFFF] p-2.5 text-xs leading-relaxed text-[#2B2623] placeholder:text-[#9B8F80] focus:border-[#C25E2A] focus:outline-none"
                      />
                    </div>

                    <label className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={draftTraining}
                        onChange={(e) => setDraftTraining(e.target.checked)}
                        className="mt-0.5 rounded accent-[#C25E2A]"
                      />
                      <span className="text-[11px] leading-snug text-[#4E463F]">
                        <span className="font-medium text-[#2B2623]">Include in Training Library</span>
                        <span className="block text-[#6B6259]">
                          Marks this layout for CSV / SFT / DPO training exports.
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
                        className="w-full rounded-md bg-[#C25E2A] px-4 py-2 text-xs font-medium text-white hover:bg-[#A94E20]"
                      >
                        Save Review
                      </button>
                      <button
                        onClick={() => exportSingleRoomJson(activeLayout)}
                        className="w-full rounded-md border border-[#E6DDD0] bg-[#FFFFFF] px-4 py-2 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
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
      )}

      <ImportModal
        open={importModalOpen}
        displayUnit={flat.displayUnit}
        existingTypes={catalog.map((c) => c.type)}
        onClose={() => setImportModalOpen(false)}
        onImportPlanJson={onImportPlanJson}
        onImportCustomItems={onImportCustomItems}
        onImportScanSummary={onImportScanSummary}
        onImportPhotoScan={onImportPhotoScan}
      />
    </div>
  );
}
