import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Database,
  Download,
  FileSearch,
  LayoutGrid,
  LogIn,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Ruler,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  CatalogItemDef,
  CategoryMappingEntry,
  DatasetSplit,
  FlatProject,
  FurnitureItem,
  LayoutRecord,
  LayoutReview,
  Point,
  Room,
  RoomType,
} from './types/plan.ts';
import {
  DEFAULT_CATALOG,
  DEFAULT_CATEGORY_MAPPINGS,
  DEFAULT_CEILING_HEIGHT_MM,
  DEFAULT_EXTERIOR_WALL_MM,
  DEFAULT_INTERIOR_WALL_MM,
  DEFAULT_WALKWAY_WIDTH_MM,
  hydrateCatalogWithDefaults,
  ROOM_TYPE_LABELS,
} from './lib/catalog.ts';
import { ALL_PRESETS, INITIAL_SEED_LAYOUTS, PRESET_BAY_LIVING } from './lib/presets.ts';
import { runGeometryDiagnostics } from './lib/geometry.ts';
import { exportSingleRoomJson, exportSvgElement } from './lib/exporters.ts';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import { FloorPlanCanvas } from './components/FloorPlanCanvas.tsx';
import { StudioView } from './components/StudioView.tsx';
import { AdvancedCadView } from './components/AdvancedCadView.tsx';
import type { GeneratedHouseOptionClient } from './components/FullHousePanel.tsx';
import { TrainingLibraryView } from './components/TrainingLibraryView.tsx';
import { InspectorView } from './components/InspectorView.tsx';
import { CatalogView } from './components/CatalogView.tsx';
import type { ImportedCustomItemPayload } from './components/ImportModal.tsx';
import type { ExtractedPhotoScanRoom, ParsedScanSummary, ScanOverlayData } from './lib/scan-types.ts';
import {
  deleteScanOverlay,
  loadScanOverlay,
  migrateScanOverlayKey,
  saveScanOverlay,
} from './lib/scan-storage.ts';

type NavSection = 'studio' | 'library' | 'inspector' | 'catalog';

export default function App() {
  const [nav, setNav] = useState<NavSection>('studio');
  const [studioMode, setStudioMode] = useState<'simple' | 'advanced'>(() => {
    try {
      return localStorage.getItem('flatplan_studio_mode') === 'advanced' ? 'advanced' : 'simple';
    } catch {
      return 'simple';
    }
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Desktop collapsible left sidebar & right inspector panel (persisted)
  const [leftOpen, setLeftOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('flatplan_left_open') !== 'false';
    } catch {
      return true;
    }
  });
  const [rightOpen, setRightOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('flatplan_right_open') !== 'false';
    } catch {
      return true;
    }
  });
  const [exportOpen, setExportOpen] = useState(false);
  const studioSvgRef = useRef<SVGSVGElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  // Blank manual plan creation modal
  const [newPlanOpen, setNewPlanOpen] = useState(false);
  const [newPlanTitle, setNewPlanTitle] = useState('My Blank Room');
  const [newPlanRoomType, setNewPlanRoomType] = useState<RoomType>('living_room');
  const [newPlanClearW, setNewPlanClearW] = useState(4000);
  const [newPlanClearD, setNewPlanClearD] = useState(3500);
  const [newPlanExtWall, setNewPlanExtWall] = useState(DEFAULT_EXTERIOR_WALL_MM);
  const [newPlanIntWall, setNewPlanIntWall] = useState(DEFAULT_INTERIOR_WALL_MM);
  const [newPlanCeiling, setNewPlanCeiling] = useState(DEFAULT_CEILING_HEIGHT_MM);

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // App state
  const [flats, setFlats] = useState<FlatProject[]>(ALL_PRESETS);
  const [activeFlatId, setActiveFlatId] = useState<string>(PRESET_BAY_LIVING.id);
  const [activeRoomId, setActiveRoomId] = useState<string>(PRESET_BAY_LIVING.rooms[0].id);

  const [layouts, setLayouts] = useState<LayoutRecord[]>(INITIAL_SEED_LAYOUTS);
  const [activeLayoutId, setActiveLayoutId] = useState<string | null>(INITIAL_SEED_LAYOUTS[0].id);

  const [catalog, setCatalog] = useState<CatalogItemDef[]>(DEFAULT_CATALOG);
  const [categoryMappings, setCategoryMappings] = useState<CategoryMappingEntry[]>(
    DEFAULT_CATEGORY_MAPPINGS,
  );
  const [walkwayWidthMm, setWalkwayWidthMm] = useState<number>(DEFAULT_WALKWAY_WIDTH_MM);

  // Lifted AI panel settings so top-bar Generate 3 Options honors every user setting
  const [styleBrief, setStyleBrief] = useState(
    'modern minimal, calm balanced flow, clear sightlines to windows',
  );
  const [mustInclude, setMustInclude] = useState<string[]>([]);
  const [excludeTypes, setExcludeTypes] = useState<string[]>([]);
  const [useFewShot, setUseFewShot] = useState(true);

  // Hidden built-in preset IDs (persisted locally for instant paint; never deletes preset definitions)
  const [hiddenPresetIds, setHiddenPresetIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('flatplan_hidden_presets');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  // Sidebar right-click context menu & Edit / Delete modals
  const [planMenu, setPlanMenu] = useState<{
    flat: FlatProject;
    x: number;
    y: number;
  } | null>(null);
  const [editingFlat, setEditingFlat] = useState<FlatProject | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editSplit, setEditSplit] = useState<DatasetSplit>('train');
  const [editCeilingMm, setEditCeilingMm] = useState(DEFAULT_CEILING_HEIGHT_MM);
  const [confirmDeleteFlat, setConfirmDeleteFlat] = useState<FlatProject | null>(null);

  // Lightweight Undo / Redo stacks for active layout furniture edits
  const [undoStack, setUndoStack] = useState<Array<{ layoutId: string; items: FurnitureItem[] }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ layoutId: string; items: FurnitureItem[] }>>([]);

  // Async & feedback states
  const [generating, setGenerating] = useState(false);
  const [furnishingAll, setFurnishingAll] = useState(false);
  const [refining, setRefining] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [activeScanOverlay, setActiveScanOverlay] = useState<ScanOverlayData | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  const visibleFlats = useMemo(
    () => flats.filter((f) => !(f.sourceType === 'preset' && !f.dbId && hiddenPresetIds.includes(f.id))),
    [flats, hiddenPresetIds],
  );

  const activeFlat = useMemo(
    () =>
      flats.find((f) => f.id === activeFlatId) ??
      visibleFlats[0] ??
      flats[0],
    [activeFlatId, flats, visibleFlats],
  );

  const activeRoom = useMemo(
    () => activeFlat.rooms.find((r) => r.id === activeRoomId) ?? activeFlat.rooms[0],
    [activeFlat.rooms, activeRoomId],
  );

  const activeLayout = useMemo(
    () => layouts.find((l) => l.id === activeLayoutId) ?? null,
    [activeLayoutId, layouts],
  );

  const variationGroupLayouts = useMemo(() => {
    if (!activeLayout) {
      return layouts.filter((l) => l.roomId === activeRoom.id).slice(0, 3);
    }
    const group = layouts.filter((l) => l.variationGroupId === activeLayout.variationGroupId);
    return group.length > 0 ? group : [activeLayout];
  }, [activeLayout, activeRoom.id, layouts]);

  const approvedExampleCount = useMemo(
    () => layouts.filter((l) => l.review?.decision === 'approved').length,
    [layouts],
  );

  const activeFlatItemsByRoom = useMemo(() => {
    const map: Record<string, FurnitureItem[]> = {};
    for (const r of activeFlat.rooms) {
      if (activeLayout && activeLayout.roomId === r.id) {
        map[r.id] = activeLayout.items;
      } else {
        const match = layouts.find((l) => l.roomId === r.id);
        map[r.id] = match ? match.items : [];
      }
    }
    return map;
  }, [activeFlat.rooms, activeLayout, layouts]);

  // Hydrate raw 3D LiDAR overlay from IndexedDB when switching flats
  useEffect(() => {
    let cancelled = false;
    void loadScanOverlay(activeFlat.id).then((ov) => {
      if (!cancelled) setActiveScanOverlay(ov);
    });
    return () => {
      cancelled = true;
    };
  }, [activeFlat.id]);

  // Listen to Firebase Auth & hydrate saved workspace from Cloud SQL PostgreSQL
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) return;
      try {
        const res = await authFetch('/api/state');
        if (!res.ok) return;
        const data = (await res.json()) as {
          flats: FlatProject[];
          layouts: LayoutRecord[];
          settings?: {
            catalog: CatalogItemDef[];
            categoryMappings: CategoryMappingEntry[];
            walkwayWidthMm: number;
          };
        };
        if (data.flats.length > 0) {
          setFlats((prev) => {
            const presetIds = new Set(prev.filter((p) => !p.dbId).map((p) => p.id));
            const merged = [...data.flats, ...prev.filter((p) => presetIds.has(p.id))];
            return merged;
          });
        }
        if (data.layouts.length > 0) {
          setLayouts((prev) => {
            const seedOnly = prev.filter((l) => !l.dbId);
            return [...data.layouts, ...seedOnly];
          });
        }
        if (data.settings) {
          setCatalog(hydrateCatalogWithDefaults(data.settings.catalog));
          setCategoryMappings(data.settings.categoryMappings);
          setWalkwayWidthMm(data.settings.walkwayWidthMm);
        }
      } catch (err) {
        console.error('Failed to sync saved studio data:', err);
      }
    });
    return unsub;
  }, []);

  async function persistFlat(next: FlatProject): Promise<FlatProject> {
    setFlats((prev) => {
      const idx = prev.findIndex((f) => f.id === next.id);
      if (idx === -1) return [next, ...prev];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
    if (!user) return next;
    try {
      const res = await authFetch('/api/flats', {
        method: 'POST',
        body: JSON.stringify(next),
      });
      if (!res.ok) return next;
      const { flat: saved } = (await res.json()) as { flat: FlatProject };
      setFlats((prev) => prev.map((f) => (f.id === next.id ? saved : f)));
      if (activeFlatId === next.id) setActiveFlatId(saved.id);
      return saved;
    } catch {
      return next;
    }
  }

  async function persistLayout(next: LayoutRecord): Promise<LayoutRecord> {
    setLayouts((prev) => {
      const idx = prev.findIndex((l) => l.id === next.id);
      if (idx === -1) return [next, ...prev];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
    if (!user) return next;
    try {
      const res = await authFetch('/api/layouts', {
        method: 'POST',
        body: JSON.stringify(next),
      });
      if (!res.ok) return next;
      const { layout: saved } = (await res.json()) as { layout: LayoutRecord };
      setLayouts((prev) => prev.map((l) => (l.id === next.id ? saved : l)));
      if (activeLayoutId === next.id) setActiveLayoutId(saved.id);
      return saved;
    } catch {
      return next;
    }
  }

  async function persistSettings(
    nextCatalog: CatalogItemDef[],
    nextMappings: CategoryMappingEntry[],
    nextWalkway: number,
  ) {
    if (!user) return;
    try {
      await authFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          catalog: nextCatalog,
          categoryMappings: nextMappings,
          walkwayWidthMm: nextWalkway,
        }),
      });
    } catch {
      // Keep local state responsive
    }
  }

  function handleSelectFlat(flat: FlatProject) {
    setActiveFlatId(flat.id);
    const firstRoom = flat.rooms[0];
    setActiveRoomId(firstRoom.id);
    const match = layouts.find((l) => l.roomId === firstRoom.id);
    setActiveLayoutId(match?.id ?? null);
    setNav('studio');
    setSidebarOpen(false);
  }

  function handleSelectRoom(roomId: string) {
    setActiveRoomId(roomId);
    const match = layouts.find((l) => l.roomId === roomId);
    setActiveLayoutId(match?.id ?? null);
  }

  function handleUpdateActiveItems(
    roomId: string,
    items: FurnitureItem[],
    markManual = false,
  ) {
    const targetRoom = activeFlat.rooms.find((r) => r.id === roomId) ?? activeRoom;
    const diag = runGeometryDiagnostics(
      targetRoom,
      items,
      activeFlat.exteriorWallMm,
      activeFlat.interiorWallMm,
    );

    if (activeLayout && activeLayout.roomId === roomId) {
      if (markManual) {
        setUndoStack((prev) => [...prev.slice(-29), { layoutId: activeLayout.id, items: activeLayout.items }]);
        setRedoStack([]);
      }
      const updated: LayoutRecord = {
        ...activeLayout,
        items,
        source: markManual && activeLayout.source === 'imported' ? 'manual' : activeLayout.source,
        geometryStatus: diag.status,
        overlapCount: diag.overlapCount,
        outOfBoundsCount: diag.outOfBoundsCount,
        doorBlockedCount: diag.doorBlockedCount,
        areaClearSqm: diag.areaClearSqm,
        areaCentrelineSqm: diag.areaCentrelineSqm,
      };
      setLayouts((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      return;
    }

    const created: LayoutRecord = {
      id: `manual-${Date.now().toString(36)}`,
      flatId: activeFlat.id,
      flatDbId: activeFlat.dbId,
      roomId: targetRoom.id,
      roomName: targetRoom.name,
      roomType: targetRoom.roomType,
      roomPolygon: targetRoom.polygon,
      openings: targetRoom.openings,
      fixtures: targetRoom.fixtures,
      variationGroupId: `grp-${Date.now().toString(36)}`,
      variationLabel: `${targetRoom.name} Manual Draft`,
      source: 'manual',
      styleBrief: 'manual arrangement',
      usedFewShotCount: 0,
      modelRationale: '',
      items,
      geometryStatus: diag.status,
      overlapCount: diag.overlapCount,
      outOfBoundsCount: diag.outOfBoundsCount,
      doorBlockedCount: diag.doorBlockedCount,
      areaClearSqm: diag.areaClearSqm,
      areaCentrelineSqm: diag.areaCentrelineSqm,
      isTrainingExample: false,
      splitGroup: activeFlat.splitGroup,
      createdAt: new Date().toISOString(),
    };
    setLayouts((prev) => [created, ...prev]);
    setActiveLayoutId(created.id);
  }

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      const current = layouts.find((l) => l.id === last.layoutId);
      if (current) {
        setRedoStack((r) => [...r.slice(-29), { layoutId: current.id, items: current.items }]);
        setLayouts((ls) =>
          ls.map((l) => (l.id === last.layoutId ? { ...l, items: last.items } : l)),
        );
      }
      return prev.slice(0, -1);
    });
  }, [layouts]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      const current = layouts.find((l) => l.id === last.layoutId);
      if (current) {
        setUndoStack((u) => [...u.slice(-29), { layoutId: current.id, items: current.items }]);
        setLayouts((ls) =>
          ls.map((l) => (l.id === last.layoutId ? { ...l, items: last.items } : l)),
        );
      }
      return prev.slice(0, -1);
    });
  }, [layouts]);

  // Global keyboard shortcuts: Undo/Redo and Esc to close menus/modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlanMenu(null);
        setEditingFlat(null);
        setConfirmDeleteFlat(null);
        setNewPlanOpen(false);
        setExportOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo]);

  // Close sidebar context menu on outside click
  useEffect(() => {
    if (!planMenu) return;
    const close = () => setPlanMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [planMenu]);

  // Close header export popover on outside click
  useEffect(() => {
    if (!exportOpen) return;
    const close = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [exportOpen]);

  function toggleLeftPanel() {
    setLeftOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('flatplan_left_open', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  function toggleRightPanel() {
    setRightOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('flatplan_right_open', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  async function handleCreateBlankPlan() {
    const trimmed = newPlanTitle.trim() || 'New Blank Room';
    const clearW = Math.max(1200, Math.min(20000, Math.round(newPlanClearW)));
    const clearD = Math.max(1200, Math.min(20000, Math.round(newPlanClearD)));
    const ext = Math.max(60, Math.min(600, Math.round(newPlanExtWall)));
    const intWall = Math.max(40, Math.min(400, Math.round(newPlanIntWall)));
    const ceil = Math.max(1800, Math.min(6000, Math.round(newPlanCeiling)));
    const stamp = Date.now().toString(36);
    // Offset centreline outward by ext so clear interior is EXACTLY clearW x clearD mm
    const centreW = clearW + ext;
    const centreD = clearD + ext;

    const room: Room = {
      id: `room-${stamp}`,
      name: trimmed,
      roomType: newPlanRoomType,
      originXMm: 0,
      originYMm: 0,
      ceilingHeightMm: ceil,
      polygon: [
        { x: 0, y: 0 },
        { x: centreW, y: 0 },
        { x: centreW, y: centreD },
        { x: 0, y: centreD },
      ],
      wallIsExterior: [true, true, true, true],
      openings: [
        {
          id: `op-door-${stamp}`,
          type: 'door_single',
          wallIndex: 3,
          offsetRatio: 0.72,
          widthMm: 860,
          swingInward: true,
          hingeSide: 'start',
        },
        {
          id: `op-win-${stamp}`,
          type: 'window',
          wallIndex: 0,
          offsetRatio: 0.5,
          widthMm: Math.min(1800, Math.round(clearW * 0.45)),
          swingInward: true,
          hingeSide: 'start',
        },
      ],
      fixtures: [],
    };

    const nextFlat: FlatProject = {
      id: `flat-${stamp}`,
      title: trimmed,
      scanMode: 'single_room',
      sourceType: 'drawn',
      sourceDataset: 'manual',
      datasetSplit: 'train',
      exteriorWallMm: ext,
      interiorWallMm: intWall,
      areaMode: 'clear',
      displayUnit: activeFlat.displayUnit,
      splitGroup: `manual_${stamp}`,
      rooms: [room],
      updatedAt: new Date().toISOString(),
    };

    const saved = await persistFlat(nextFlat);
    setActiveFlatId(saved.id);
    setActiveRoomId(room.id);
    setActiveLayoutId(null);
    setNewPlanOpen(false);
    setNav('studio');
    showToast(`Created "${trimmed}" (${clearW.toLocaleString('en-US')} × ${clearD.toLocaleString('en-US')} mm clear).`);
  }

  function saveHiddenPresets(nextIds: string[]) {
    setHiddenPresetIds(nextIds);
    try {
      localStorage.setItem('flatplan_hidden_presets', JSON.stringify(nextIds));
    } catch {
      // Ignore storage quota errors
    }
  }

  function handleHidePreset(flat: FlatProject) {
    const next = Array.from(new Set([...hiddenPresetIds, flat.id]));
    saveHiddenPresets(next);
    if (activeFlatId === flat.id) {
      const fallback = flats.find((f) => f.id !== flat.id && !next.includes(f.id));
      if (fallback) {
        setActiveFlatId(fallback.id);
        setActiveRoomId(fallback.rooms[0].id);
        const match = layouts.find((l) => l.roomId === fallback.rooms[0].id);
        setActiveLayoutId(match?.id ?? null);
      }
    }
    setPlanMenu(null);
    showToast(`Hidden preset "${flat.title}". Restore anytime below Plans & Presets.`);
  }

  function handleRestoreAllPresets() {
    saveHiddenPresets([]);
    showToast('Restored all hidden built-in presets.');
  }

  function openEditFlat(flat: FlatProject) {
    setEditingFlat(flat);
    setEditTitle(flat.title);
    setEditSplit(flat.datasetSplit ?? 'train');
    setEditCeilingMm(flat.rooms[0]?.ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM);
    setPlanMenu(null);
  }

  async function handleSaveEditedFlat() {
    if (!editingFlat) return;
    const trimmed = editTitle.trim();
    if (!trimmed) return;
    const nextCeiling = Math.max(1800, Math.min(6000, Math.round(editCeilingMm)));
    const updated: FlatProject = {
      ...editingFlat,
      title: trimmed,
      datasetSplit: editSplit,
      rooms: editingFlat.rooms.map((r) => ({ ...r, ceilingHeightMm: nextCeiling })),
      updatedAt: new Date().toISOString(),
    };
    if (updated.sourceType === 'preset' && !updated.dbId) {
      // Update in local state (without forcing preset into custom DB copy)
      setFlats((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    } else {
      await persistFlat(updated);
    }
    setEditingFlat(null);
    showToast(`Updated "${trimmed}".`);
  }

  async function handleDuplicateFlat(source: FlatProject) {
    const stamp = Date.now().toString(36);
    const copy: FlatProject = {
      ...source,
      id: `copy-${stamp}`,
      dbId: undefined,
      title: `${source.title} (Copy)`,
      sourceType: 'drawn',
      sourceDataset: 'manual',
      splitGroup: `copy_${stamp}`,
      rooms: source.rooms.map((r, i) => ({
        ...r,
        id: `copy-r-${stamp}-${i}`,
      })),
      updatedAt: new Date().toISOString(),
    };
    const saved = await persistFlat(copy);
    handleSelectFlat(saved);
    setPlanMenu(null);
    showToast(`Duplicated "${source.title}".`);
  }

  async function handleConfirmDeleteFlat() {
    if (!confirmDeleteFlat) return;
    const target = confirmDeleteFlat;
    setConfirmDeleteFlat(null);
    if (user && target.dbId) {
      try {
        await authFetch(`/api/flats/${target.dbId}`, { method: 'DELETE' });
      } catch (err) {
        console.error('Delete flat failed:', err);
      }
    }
    const remaining = flats.filter((f) => f.id !== target.id);
    setFlats(remaining);
    void deleteScanOverlay(target.id);
    if (activeFlatId === target.id && remaining.length > 0) {
      const next = remaining.find((f) => !hiddenPresetIds.includes(f.id)) ?? remaining[0];
      setActiveFlatId(next.id);
      setActiveRoomId(next.rooms[0].id);
      const match = layouts.find((l) => l.roomId === next.rooms[0].id);
      setActiveLayoutId(match?.id ?? null);
    }
    showToast(`Deleted "${target.title}".`);
  }

  function handleImportCustomItems(entries: ImportedCustomItemPayload[]) {
    if (entries.length === 0) return;
    const nextCatalog = [...catalog, ...entries.map((e) => e.def)];
    setCatalog(nextCatalog);

    const includeAdded = entries.filter((e) => e.rule === 'include').map((e) => e.def.type);
    const excludeAdded = entries.filter((e) => e.rule === 'exclude').map((e) => e.def.type);
    if (includeAdded.length > 0) {
      setMustInclude((prev) => Array.from(new Set([...prev, ...includeAdded])));
      setExcludeTypes((prev) => prev.filter((t) => !includeAdded.includes(t)));
    }
    if (excludeAdded.length > 0) {
      setExcludeTypes((prev) => Array.from(new Set([...prev, ...excludeAdded])));
      setMustInclude((prev) => prev.filter((t) => !excludeAdded.includes(t)));
    }

    void persistSettings(nextCatalog, categoryMappings, walkwayWidthMm);

    const names = entries.map((e) => e.def.label).join(', ');
    showToast(
      `Imported ${names}${
        includeAdded.length > 0
          ? ' (added to Must-Include)'
          : excludeAdded.length > 0
            ? ' (added to Exclude)'
            : ''
      }.`,
    );
  }

  async function handleGenerateVariations(opts: {
    styleBrief: string;
    mustInclude: string[];
    excludeTypes: string[];
    useFewShot: boolean;
  }) {
    setGenerating(true);
    setAiError(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (user) {
        const token = await user.getIdToken();
        headers.Authorization = `Bearer ${token}`;
      }
      const approvedLocal = layouts.filter((l) => l.review?.decision === 'approved').slice(0, 3);
      const res = await fetch('/api/layout/generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          room: activeRoom,
          exteriorWallMm: activeFlat.exteriorWallMm,
          interiorWallMm: activeFlat.interiorWallMm,
          styleBrief: opts.styleBrief,
          mustInclude: opts.mustInclude,
          excludeTypes: opts.excludeTypes,
          useFewShot: opts.useFewShot,
          catalog,
          clientApprovedExamples: opts.useFewShot ? approvedLocal : [],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI layout generation failed.');
      }

      const groupId = `gen-${Date.now().toString(36)}`;
      const newRecords: LayoutRecord[] = (
        data.variations as Array<{
          variationLabel: string;
          rationale: string;
          items: FurnitureItem[];
        }>
      ).map((v, idx) => {
        const diag = runGeometryDiagnostics(
          activeRoom,
          v.items,
          activeFlat.exteriorWallMm,
          activeFlat.interiorWallMm,
        );
        return {
          id: `${groupId}-${idx}`,
          flatId: activeFlat.id,
          flatDbId: activeFlat.dbId,
          roomId: activeRoom.id,
          roomName: activeRoom.name,
          roomType: activeRoom.roomType,
          roomPolygon: activeRoom.polygon,
          openings: activeRoom.openings,
          fixtures: activeRoom.fixtures,
          variationGroupId: groupId,
          variationLabel: v.variationLabel,
          source: 'ai',
          styleBrief: opts.styleBrief,
          usedFewShotCount: data.usedFewShotCount ?? 0,
          modelRationale: v.rationale,
          items: v.items,
          geometryStatus: diag.status,
          overlapCount: diag.overlapCount,
          outOfBoundsCount: diag.outOfBoundsCount,
          doorBlockedCount: diag.doorBlockedCount,
          areaClearSqm: diag.areaClearSqm,
          areaCentrelineSqm: diag.areaCentrelineSqm,
          isTrainingExample: false,
          splitGroup: activeFlat.splitGroup,
          datasetSplit: activeFlat.datasetSplit ?? 'train',
          sourceDataset:
            activeFlat.sourceDataset ??
            (activeFlat.sourceType === 'imported'
              ? 'json_import'
              : activeFlat.sourceType === 'drawn'
                ? 'manual'
                : 'preset'),
          createdAt: new Date().toISOString(),
        };
      });

      setLayouts((prev) => [...newRecords, ...prev]);
      setActiveLayoutId(newRecords[0]?.id ?? null);

      if (user) {
        await Promise.all(newRecords.map((rec) => persistLayout(rec)));
      }
      showToast(`Drafted ${newRecords.length} raw AI layout options.`);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Could not generate layouts.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleFurnishAllRooms() {
    if (activeFlat.rooms.length === 0) return;
    setFurnishingAll(true);
    setAiError(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (user) {
        const token = await user.getIdToken();
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch('/api/flat/generate-all', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          rooms: activeFlat.rooms,
          exteriorWallMm: activeFlat.exteriorWallMm,
          interiorWallMm: activeFlat.interiorWallMm,
          styleBrief,
          catalog,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Multi-room furnishing failed.');
      }

      const results = (data.results ?? []) as Array<{
        roomId: string;
        variationLabel: string;
        rationale: string;
        items: FurnitureItem[];
      }>;
      const stamp = Date.now().toString(36);
      const newRecords: LayoutRecord[] = [];
      for (const item of results) {
        const room = activeFlat.rooms.find((r) => r.id === item.roomId);
        if (!room) continue;
        const diag = runGeometryDiagnostics(
          room,
          item.items,
          activeFlat.exteriorWallMm,
          activeFlat.interiorWallMm,
        );
        newRecords.push({
          id: `all-${stamp}-${room.id}`,
          flatId: activeFlat.id,
          flatDbId: activeFlat.dbId,
          roomId: room.id,
          roomName: room.name,
          roomType: room.roomType,
          roomPolygon: room.polygon,
          openings: room.openings,
          fixtures: room.fixtures,
          variationGroupId: `all-grp-${stamp}`,
          variationLabel: item.variationLabel || `${room.name} AI Plan`,
          source: 'ai',
          styleBrief,
          usedFewShotCount: 0,
          modelRationale: item.rationale ?? '',
          items: item.items,
          geometryStatus: diag.status,
          overlapCount: diag.overlapCount,
          outOfBoundsCount: diag.outOfBoundsCount,
          doorBlockedCount: diag.doorBlockedCount,
          areaClearSqm: diag.areaClearSqm,
          areaCentrelineSqm: diag.areaCentrelineSqm,
          isTrainingExample: false,
          splitGroup: activeFlat.splitGroup,
          datasetSplit: activeFlat.datasetSplit ?? 'train',
          sourceDataset:
            activeFlat.sourceDataset ??
            (activeFlat.sourceType === 'imported'
              ? 'json_import'
              : activeFlat.sourceType === 'drawn'
                ? 'manual'
                : 'preset'),
          createdAt: new Date().toISOString(),
        });
      }

      if (newRecords.length > 0) {
        setLayouts((prev) => [...newRecords, ...prev]);
        const matchForActive = newRecords.find((r) => r.roomId === activeRoom.id);
        setActiveLayoutId((matchForActive ?? newRecords[0]).id);
        if (user) {
          await Promise.all(newRecords.map((rec) => persistLayout(rec)));
        }
        showToast(
          `Furnished ${newRecords.length} room${newRecords.length === 1 ? '' : 's'} across ${activeFlat.title}.`,
        );
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Could not furnish all rooms.');
    } finally {
      setFurnishingAll(false);
    }
  }

  async function handleRefineActive(userNote: string) {
    if (!activeLayout) return;
    setRefining(true);
    setAiError(null);
    try {
      const diag = runGeometryDiagnostics(
        activeRoom,
        activeLayout.items,
        activeFlat.exteriorWallMm,
        activeFlat.interiorWallMm,
      );
      const res = await fetch('/api/layout/refine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: activeRoom,
          exteriorWallMm: activeFlat.exteriorWallMm,
          interiorWallMm: activeFlat.interiorWallMm,
          currentItems: activeLayout.items,
          issues: diag.issues,
          styleBrief: activeLayout.styleBrief,
          userNote,
          catalog,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI refinement failed.');
      }

      const refined = data.refined as {
        variationLabel: string;
        rationale: string;
        items: FurnitureItem[];
      };
      const nextDiag = runGeometryDiagnostics(
        activeRoom,
        refined.items,
        activeFlat.exteriorWallMm,
        activeFlat.interiorWallMm,
      );
      const nextRecord: LayoutRecord = {
        ...activeLayout,
        id: `ref-${Date.now().toString(36)}`,
        dbId: undefined,
        variationLabel: refined.variationLabel.includes('Refined')
          ? refined.variationLabel
          : `${refined.variationLabel} (Refined)`,
        source: 'ai_refined',
        modelRationale: refined.rationale,
        items: refined.items,
        geometryStatus: nextDiag.status,
        overlapCount: nextDiag.overlapCount,
        outOfBoundsCount: nextDiag.outOfBoundsCount,
        doorBlockedCount: nextDiag.doorBlockedCount,
        areaClearSqm: nextDiag.areaClearSqm,
        areaCentrelineSqm: nextDiag.areaCentrelineSqm,
        review: undefined,
        createdAt: new Date().toISOString(),
      };
      await persistLayout(nextRecord);
      setActiveLayoutId(nextRecord.id);
      showToast('AI refinement applied as a new variation.');
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Could not refine layout.');
    } finally {
      setRefining(false);
    }
  }

  async function handleSaveReview(
    layout: LayoutRecord,
    review: LayoutReview,
    isTrainingExample: boolean,
  ) {
    const updated: LayoutRecord = { ...layout, review, isTrainingExample };
    setLayouts((prev) => prev.map((l) => (l.id === layout.id ? updated : l)));
    if (user) {
      if (layout.dbId) {
        try {
          await authFetch(`/api/layouts/${layout.dbId}/review`, {
            method: 'PUT',
            body: JSON.stringify({
              decision: review.decision,
              rating: review.rating,
              notes: review.notes,
              isTrainingExample,
            }),
          });
        } catch (err) {
          console.error('Review save error:', err);
        }
      } else {
        await persistLayout(updated);
      }
      showToast('Review saved to Cloud SQL.');
    } else {
      showToast('Review saved locally. Sign in to sync to Cloud SQL.');
    }
  }

  async function handleToggleTraining(layout: LayoutRecord) {
    const updated: LayoutRecord = {
      ...layout,
      isTrainingExample: !layout.isTrainingExample,
    };
    await persistLayout(updated);
  }

  async function handleChangeFlatSplit(split: DatasetSplit) {
    const nextFlat: FlatProject = {
      ...activeFlat,
      datasetSplit: split,
      updatedAt: new Date().toISOString(),
    };
    await persistFlat(nextFlat);
    // Keep all layouts sharing this flat's splitGroup aligned to prevent split leakage
    const related = layouts.filter((l) => l.splitGroup === activeFlat.splitGroup);
    if (related.length > 0) {
      setLayouts((prev) =>
        prev.map((l) =>
          l.splitGroup === activeFlat.splitGroup ? { ...l, datasetSplit: split } : l,
        ),
      );
      if (user) {
        await Promise.all(related.map((l) => persistLayout({ ...l, datasetSplit: split })));
      }
    }
    showToast(`Tagged ${activeFlat.title} and ${related.length} layout${related.length === 1 ? '' : 's'} as ${split}.`);
  }

  async function handleChangeLayoutSplit(layout: LayoutRecord, split: DatasetSplit) {
    const updated: LayoutRecord = { ...layout, datasetSplit: split };
    await persistLayout(updated);
  }

  async function handleImportDataset(
    flat: FlatProject,
    importedLayouts: LayoutRecord[],
    summary: string,
  ) {
    const savedFlat = await persistFlat(flat);
    setActiveFlatId(savedFlat.id);
    setActiveRoomId(savedFlat.rooms[0].id);
    if (importedLayouts.length > 0) {
      const bound = importedLayouts.map((l) => ({
        ...l,
        flatId: savedFlat.id,
        flatDbId: savedFlat.dbId,
      }));
      setLayouts((prev) => [...bound, ...prev]);
      setActiveLayoutId(bound[0].id);
      if (user) {
        await Promise.all(bound.map((l) => persistLayout(l)));
      }
    } else {
      setActiveLayoutId(null);
    }
    setNav('studio');
    showToast(summary);
  }

  async function handleDeleteLayout(layout: LayoutRecord) {
    setLayouts((prev) => prev.filter((l) => l.id !== layout.id));
    if (activeLayoutId === layout.id) setActiveLayoutId(null);
    if (user && layout.dbId) {
      try {
        await authFetch(`/api/layouts/${layout.dbId}`, { method: 'DELETE' });
      } catch (err) {
        console.error('Delete layout error:', err);
      }
    }
  }

  function handleImportPlanJson(file: File) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Record<string, unknown>;
        const importedRooms: Room[] = [];
        const importedLayouts: LayoutRecord[] = [];
        const stamp = Date.now().toString(36);

        const rawRooms = Array.isArray(parsed.rooms)
          ? (parsed.rooms as Record<string, unknown>[])
          : [parsed];

        rawRooms.forEach((raw, idx) => {
          const polyRaw = Array.isArray(raw.outline_polygon_mm)
            ? raw.outline_polygon_mm
            : Array.isArray(raw.polygon)
              ? raw.polygon
              : [
                  [0, 0],
                  [4500, 0],
                  [4500, 3800],
                  [0, 3800],
                ];
          const polygon: Point[] = polyRaw.map((pt) => {
            if (Array.isArray(pt)) return { x: Number(pt[0]), y: Number(pt[1]) };
            const obj = pt as Record<string, number>;
            return { x: Number(obj.x ?? 0), y: Number(obj.y ?? 0) };
          });
          const room: Room = {
            id: `imp-room-${stamp}-${idx}`,
            name: String(raw.room_name ?? raw.name ?? `Imported Room ${idx + 1}`),
            roomType: (String(raw.room_type ?? 'living_room') as RoomType) || 'living_room',
            originXMm: idx * 5200,
            originYMm: 0,
            polygon,
            wallIsExterior: polygon.map(() => true),
            openings: Array.isArray(raw.openings) ? (raw.openings as Room['openings']) : [],
            fixtures: Array.isArray(raw.fixtures) ? (raw.fixtures as Room['fixtures']) : [],
          };
          importedRooms.push(room);

          if (Array.isArray(raw.furniture)) {
            const items: FurnitureItem[] = (raw.furniture as Record<string, unknown>[]).map(
              (f, fi) => ({
                id: `imp-item-${stamp}-${idx}-${fi}`,
                type: (String(f.type ?? 'side_table') as FurnitureItem['type']),
                label: String(f.label ?? f.type ?? 'Item'),
                variant: (f.variant as FurnitureItem['variant']) ?? 'standard',
                xMm: Number(f.x_mm ?? f.xMm ?? 1000),
                yMm: Number(f.y_mm ?? f.yMm ?? 1000),
                widthMm: Number(f.width_mm ?? f.widthMm ?? 600),
                depthMm: Number(f.depth_mm ?? f.depthMm ?? 600),
                rotationDeg: Number(f.rotation_deg ?? f.rotationDeg ?? 0),
                zLayer: (f.z_layer as FurnitureItem['zLayer']) ?? 'base',
              }),
            );
            const diag = runGeometryDiagnostics(room, items, 200, 100);
            importedLayouts.push({
              id: `imp-layout-${stamp}-${idx}`,
              roomId: room.id,
              roomName: room.name,
              roomType: room.roomType,
              roomPolygon: room.polygon,
              openings: room.openings,
              fixtures: room.fixtures,
              variationGroupId: `imp-grp-${stamp}`,
              variationLabel: `${room.name} (Imported)`,
              source: 'imported',
              styleBrief: String(raw.style_brief ?? 'imported room JSON'),
              usedFewShotCount: 0,
              modelRationale: 'Loaded from local JSON file.',
              items,
              geometryStatus: diag.status,
              overlapCount: diag.overlapCount,
              outOfBoundsCount: diag.outOfBoundsCount,
              doorBlockedCount: diag.doorBlockedCount,
              areaClearSqm: diag.areaClearSqm,
              areaCentrelineSqm: diag.areaCentrelineSqm,
              isTrainingExample: false,
              splitGroup: String(raw.split_group ?? `imported_${stamp}`),
              createdAt: new Date().toISOString(),
            });
          }
        });

        const newFlat: FlatProject = {
          id: `imp-flat-${stamp}`,
          title: file.name.replace(/\.json$/i, ''),
          scanMode: importedRooms.length > 1 ? 'multi_room' : 'single_room',
          sourceType: 'imported',
          exteriorWallMm: 200,
          interiorWallMm: 100,
          areaMode: 'clear',
          displayUnit: activeFlat.displayUnit,
          splitGroup: `imported_${stamp}`,
          rooms: importedRooms,
          updatedAt: new Date().toISOString(),
        };

        await persistFlat(newFlat);
        setActiveFlatId(newFlat.id);
        setActiveRoomId(importedRooms[0].id);
        if (importedLayouts.length > 0) {
          setLayouts((prev) => [...importedLayouts, ...prev]);
          setActiveLayoutId(importedLayouts[0].id);
        } else {
          setActiveLayoutId(null);
        }
        showToast(
          `Imported ${importedRooms.length} room${importedRooms.length === 1 ? '' : 's'} (${newFlat.scanMode === 'multi_room' ? 'Multi-Room' : 'Single Room'} detected).`,
        );
      } catch (err) {
        setAiError(err instanceof Error ? `Invalid JSON: ${err.message}` : 'Could not import JSON.');
      }
    };
    reader.readAsText(file);
  }

  async function handleImportScanSummary(summary: ParsedScanSummary) {
    const stamp = Date.now().toString(36);
    const room: Room = {
      id: `scan-r-${stamp}`,
      name: summary.title,
      roomType: summary.roomType,
      originXMm: 0,
      originYMm: 0,
      ceilingHeightMm: summary.ceilingHeightMm,
      polygon: summary.polygon,
      wallIsExterior: summary.wallIsExterior,
      openings: summary.openings,
      fixtures: summary.fixtures,
    };
    const nextFlat: FlatProject = {
      id: `scan-flat-${stamp}`,
      title: summary.title,
      scanMode: 'single_room',
      sourceType: 'imported',
      sourceDataset: 'lidar_scan',
      datasetSplit: 'train',
      exteriorWallMm: activeFlat.exteriorWallMm,
      interiorWallMm: activeFlat.interiorWallMm,
      areaMode: 'clear',
      displayUnit: activeFlat.displayUnit,
      splitGroup: `scan_${stamp}`,
      rooms: [room],
      updatedAt: new Date().toISOString(),
    };
    const overlayRecord: ScanOverlayData = {
      ...summary.overlay,
      flatId: nextFlat.id,
    };
    await saveScanOverlay(overlayRecord);
    const saved = await persistFlat(nextFlat);
    if (saved.id !== nextFlat.id) {
      await migrateScanOverlayKey(nextFlat.id, saved.id);
      setActiveScanOverlay({ ...overlayRecord, flatId: saved.id });
    } else {
      setActiveScanOverlay(overlayRecord);
    }

    if (summary.furniture.length > 0) {
      const diag = runGeometryDiagnostics(
        room,
        summary.furniture,
        saved.exteriorWallMm,
        saved.interiorWallMm,
      );
      const layout: LayoutRecord = {
        id: `scan-layout-${stamp}`,
        flatId: saved.id,
        flatDbId: saved.dbId,
        roomId: room.id,
        roomName: room.name,
        roomType: room.roomType,
        roomPolygon: room.polygon,
        openings: room.openings,
        fixtures: room.fixtures,
        variationGroupId: `scan-grp-${stamp}`,
        variationLabel: 'Scanned Layout',
        source: 'imported',
        styleBrief: 'LiDAR scan import',
        usedFewShotCount: 0,
        modelRationale: 'Imported directly from LiDAR scan geometry.',
        items: summary.furniture,
        geometryStatus: diag.status,
        overlapCount: diag.overlapCount,
        outOfBoundsCount: diag.outOfBoundsCount,
        doorBlockedCount: diag.doorBlockedCount,
        areaClearSqm: diag.areaClearSqm,
        areaCentrelineSqm: diag.areaCentrelineSqm,
        isTrainingExample: false,
        splitGroup: saved.splitGroup,
        datasetSplit: 'train',
        sourceDataset: 'lidar_scan',
        createdAt: new Date().toISOString(),
      };
      await persistLayout(layout);
      setActiveLayoutId(layout.id);
    } else {
      setActiveLayoutId(null);
    }

    setActiveFlatId(saved.id);
    setActiveRoomId(room.id);
    setNav('studio');
    showToast(`Imported LiDAR scan "${saved.title}". Toggle 3D Scan to inspect point cloud.`);
  }

  async function handleImportPhotoScan(extracted: ExtractedPhotoScanRoom) {
    const stamp = Date.now().toString(36);
    const room: Room = {
      id: `photo-r-${stamp}`,
      name: extracted.roomName,
      roomType: extracted.roomType,
      originXMm: 0,
      originYMm: 0,
      ceilingHeightMm: extracted.ceilingHeightMm,
      polygon: extracted.polygon,
      wallIsExterior: extracted.polygon.map(() => true),
      openings: extracted.openings,
      fixtures: extracted.fixtures,
    };
    const nextFlat: FlatProject = {
      id: `photo-flat-${stamp}`,
      title: `${extracted.roomName} (Photo Scan)`,
      scanMode: 'single_room',
      sourceType: 'imported',
      sourceDataset: 'lidar_scan',
      datasetSplit: 'train',
      exteriorWallMm: activeFlat.exteriorWallMm,
      interiorWallMm: activeFlat.interiorWallMm,
      areaMode: 'clear',
      displayUnit: activeFlat.displayUnit,
      splitGroup: `photo_${stamp}`,
      rooms: [room],
      updatedAt: new Date().toISOString(),
    };
    const saved = await persistFlat(nextFlat);
    setActiveScanOverlay(null);

    if (extracted.furniture.length > 0) {
      const diag = runGeometryDiagnostics(
        room,
        extracted.furniture,
        saved.exteriorWallMm,
        saved.interiorWallMm,
      );
      const layout: LayoutRecord = {
        id: `photo-layout-${stamp}`,
        flatId: saved.id,
        flatDbId: saved.dbId,
        roomId: room.id,
        roomName: room.name,
        roomType: room.roomType,
        roomPolygon: room.polygon,
        openings: room.openings,
        fixtures: room.fixtures,
        variationGroupId: `photo-grp-${stamp}`,
        variationLabel: 'Photo Estimate',
        source: 'imported',
        styleBrief: 'Extracted from room photos',
        usedFewShotCount: 0,
        modelRationale: extracted.confidenceNote,
        items: extracted.furniture,
        geometryStatus: diag.status,
        overlapCount: diag.overlapCount,
        outOfBoundsCount: diag.outOfBoundsCount,
        doorBlockedCount: diag.doorBlockedCount,
        areaClearSqm: diag.areaClearSqm,
        areaCentrelineSqm: diag.areaCentrelineSqm,
        isTrainingExample: false,
        splitGroup: saved.splitGroup,
        datasetSplit: 'train',
        sourceDataset: 'lidar_scan',
        createdAt: new Date().toISOString(),
      };
      await persistLayout(layout);
      setActiveLayoutId(layout.id);
    } else {
      setActiveLayoutId(null);
    }

    setActiveFlatId(saved.id);
    setActiveRoomId(room.id);
    setNav('studio');
    showToast(`Created "${saved.title}" from uploaded photos.`);
  }

  function handleAddNewRoom(name: string, roomType: RoomType, widthMm: number, depthMm: number) {
    const ext = activeFlat.exteriorWallMm;
    const centreW = widthMm + ext;
    const centreD = depthMm + ext;
    const offset = activeFlat.rooms.reduce((max, r) => {
      const rMaxX = Math.max(...r.polygon.map((p) => p.x)) + r.originXMm;
      return Math.max(max, rMaxX + 900);
    }, 0);
    const room: Room = {
      id: `room-${Date.now().toString(36)}`,
      name,
      roomType,
      originXMm: offset,
      originYMm: 0,
      ceilingHeightMm: DEFAULT_CEILING_HEIGHT_MM,
      polygon: [
        { x: 0, y: 0 },
        { x: centreW, y: 0 },
        { x: centreW, y: centreD },
        { x: 0, y: centreD },
      ],
      wallIsExterior: [true, true, true, true],
      openings: [
        {
          id: `op-${Date.now().toString(36)}`,
          type: 'door_single',
          wallIndex: 3,
          offsetRatio: 0.78,
          widthMm: 860,
          swingInward: true,
          hingeSide: 'start',
        },
      ],
      fixtures: [],
    };
    const nextFlat: FlatProject = {
      ...activeFlat,
      scanMode: 'multi_room',
      rooms: [...activeFlat.rooms, room],
      updatedAt: new Date().toISOString(),
    };
    void persistFlat(nextFlat);
    setActiveRoomId(room.id);
    setActiveLayoutId(null);
    showToast(`Added ${name} (${widthMm.toLocaleString('en-US')} × ${depthMm.toLocaleString('en-US')} mm clear).`);
  }

  function setAndPersistStudioMode(mode: 'simple' | 'advanced') {
    setStudioMode(mode);
    try {
      localStorage.setItem('flatplan_studio_mode', mode);
    } catch {
      // ignore storage errors
    }
  }

  async function handleApplyGeneratedHouse(
    option: GeneratedHouseOptionClient,
    widthMm: number,
    depthMm: number,
  ) {
    if (option.rooms.length === 0) return;
    const stamp = Date.now().toString(36);
    const nextFlat: FlatProject = {
      id: `house-${stamp}`,
      title: `${option.label} (${Math.round(widthMm / 100) / 10}×${Math.round(depthMm / 100) / 10}m)`,
      scanMode: 'multi_room',
      sourceType: 'drawn',
      sourceDataset: 'ai',
      datasetSplit: 'train',
      exteriorWallMm: activeFlat.exteriorWallMm,
      interiorWallMm: activeFlat.interiorWallMm,
      areaMode: 'clear',
      displayUnit: activeFlat.displayUnit,
      splitGroup: `house_${stamp}`,
      rooms: option.rooms,
      updatedAt: new Date().toISOString(),
    };

    const savedFlat = await persistFlat(nextFlat);
    const newRecords: LayoutRecord[] = option.rooms.map((room) => {
      const items = option.itemsByRoom[room.id] ?? [];
      const diag = runGeometryDiagnostics(
        room,
        items,
        savedFlat.exteriorWallMm,
        savedFlat.interiorWallMm,
      );
      return {
        id: `house-lay-${stamp}-${room.id}`,
        flatId: savedFlat.id,
        flatDbId: savedFlat.dbId,
        roomId: room.id,
        roomName: room.name,
        roomType: room.roomType,
        roomPolygon: room.polygon,
        openings: room.openings,
        fixtures: room.fixtures,
        variationGroupId: `house-grp-${stamp}`,
        variationLabel: option.label,
        source: 'ai',
        styleBrief,
        usedFewShotCount: 0,
        modelRationale: option.summary,
        items,
        geometryStatus: diag.status,
        overlapCount: diag.overlapCount,
        outOfBoundsCount: diag.outOfBoundsCount,
        doorBlockedCount: diag.doorBlockedCount,
        areaClearSqm: diag.areaClearSqm,
        areaCentrelineSqm: diag.areaCentrelineSqm,
        isTrainingExample: false,
        splitGroup: savedFlat.splitGroup,
        datasetSplit: 'train',
        sourceDataset: 'ai',
        createdAt: new Date().toISOString(),
      };
    });

    setLayouts((prev) => [...newRecords, ...prev]);
    setActiveFlatId(savedFlat.id);
    setActiveRoomId(option.rooms[0].id);
    setActiveLayoutId(newRecords[0]?.id ?? null);
    setAndPersistStudioMode('simple');
    if (user) {
      void Promise.all(newRecords.map((rec) => persistLayout(rec)));
    }
    showToast(`Applied "${option.label}" (${option.rooms.length} rooms with furniture).`);
  }

  function handleAddRoomFromCad(room: Room) {
    const nextFlat: FlatProject = {
      ...activeFlat,
      scanMode: activeFlat.rooms.length >= 1 ? 'multi_room' : 'single_room',
      sourceType: 'drawn',
      rooms: [...activeFlat.rooms, room],
      updatedAt: new Date().toISOString(),
    };
    void persistFlat(nextFlat);
    setActiveRoomId(room.id);
    showToast(`Added "${room.name}" from Advanced CAD to Simple Studio.`);
  }

  async function handleSignIn() {
    try {
      await signInWithGoogle();
      showToast('Signed in. Projects and reviews now sync to Cloud SQL.');
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Sign-in was cancelled.');
    }
  }

  const navItems: Array<{ id: NavSection; label: string; icon: typeof LayoutGrid }> = [
    { id: 'studio', label: 'Layout Studio', icon: LayoutGrid },
    { id: 'library', label: 'Training Library', icon: Database },
    { id: 'inspector', label: 'Datasets & Importers', icon: FileSearch },
    { id: 'catalog', label: 'Catalog & Defaults', icon: SlidersHorizontal },
  ];

  const sectionLabel = navItems.find((n) => n.id === nav)?.label ?? 'Layout Studio';

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#FBF8F3] text-[#2B2623]">
      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/25 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Collapsible Left Sidebar (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[256px] shrink-0 flex-col border-r border-[#E6DDD0] bg-[#FAF6F0] transition-transform duration-150 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } ${leftOpen ? 'lg:static lg:translate-x-0' : 'lg:hidden'}`}
      >
        <div className="flex h-14 items-center justify-between border-b border-[#E6DDD0] px-4">
          <span className="flex items-center gap-2 font-display text-base font-semibold tracking-tight text-[#2B2623] whitespace-nowrap">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded border border-[#2B2623]/25 bg-white">
              <LayoutGrid className="h-3.5 w-3.5 text-[#2B2623]" />
            </span>
            FlatPlan Studio
          </span>
          <button
            onClick={() => setSidebarOpen(false)}
            className="rounded p-1 text-[#6B6259] hover:bg-[#EFE9DF] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-0.5 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setNav(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#EFE9DF] text-[#2B2623]'
                    : 'text-[#6B6259] hover:bg-[#EFE9DF]/60 hover:text-[#2B2623]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Flats & Presets switcher with mini SVG thumbnails + New Plan + right-click context menu */}
        <div className="mt-1 flex-1 overflow-y-auto border-t border-[#E6DDD0] px-3 py-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#6B6259]">
              <Ruler className="h-3.5 w-3.5" />
              Plans &amp; Presets
            </span>
            <button
              onClick={() => setNewPlanOpen(true)}
              className="inline-flex items-center gap-0.5 rounded-md border border-[#E6DDD0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#2B2623] hover:border-[#C25E2A] hover:text-[#C25E2A]"
              title="Create a blank room plan to draw and edit manually"
            >
              <Plus className="h-3 w-3" />
              New
            </button>
          </div>
          <div className="space-y-1">
            {visibleFlats.map((f) => {
              const active = f.id === activeFlat.id && nav === 'studio';
              const thumbItemsByRoom: Record<string, FurnitureItem[]> = {};
              for (const r of f.rooms) {
                const match = layouts.find((l) => l.roomId === r.id);
                thumbItemsByRoom[r.id] = match ? match.items : [];
              }
              return (
                <button
                  key={f.id}
                  onClick={() => handleSelectFlat(f)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.min(e.clientX, window.innerWidth - 200);
                    const y = Math.min(e.clientY, window.innerHeight - 170);
                    setPlanMenu({ flat: f, x: Math.max(8, x), y: Math.max(8, y) });
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                    active
                      ? 'bg-[#EFE9DF] text-[#2B2623]'
                      : 'text-[#4E463F] hover:bg-[#EFE9DF]/60'
                  }`}
                >
                  <div className="h-9 w-9 shrink-0 overflow-hidden rounded border border-[#E6DDD0] bg-white p-0.5">
                    <FloorPlanCanvas
                      rooms={f.scanMode === 'multi_room' ? f.rooms : [f.rooms[0]]}
                      activeRoomId={f.rooms[0].id}
                      itemsByRoom={thumbItemsByRoom}
                      exteriorWallMm={f.exteriorWallMm}
                      interiorWallMm={f.interiorWallMm}
                      areaMode={f.areaMode}
                      displayUnit={f.displayUnit}
                      showConflicts={false}
                      className="h-full w-full"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[#2B2623]">{f.title}</div>
                    <div className="mt-0.5 truncate text-[11px] text-[#6B6259]">
                      {f.rooms.length} room{f.rooms.length === 1 ? '' : 's'} ·{' '}
                      {f.sourceDataset && f.sourceDataset !== 'preset'
                        ? f.sourceDataset
                        : f.sourceType === 'preset'
                          ? 'Preset'
                          : f.sourceType === 'imported'
                            ? 'Imported'
                            : 'Manual'}
                      {f.datasetSplit && f.datasetSplit !== 'train'
                        ? ` · ${f.datasetSplit}`
                        : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          {hiddenPresetIds.length > 0 && (
            <button
              onClick={handleRestoreAllPresets}
              className="mt-3 w-full rounded-md border border-dashed border-[#D8CCB8] px-2.5 py-1.5 text-[11px] font-medium text-[#6B6259] hover:border-[#C25E2A] hover:text-[#2B2623]"
            >
              Restore hidden presets ({hiddenPresetIds.length})
            </button>
          )}
        </div>

        {/* Account footer */}
        <div className="border-t border-[#E6DDD0] p-3">
          {!authReady ? (
            <div className="px-2 py-1 text-xs text-[#9B8F80]">Checking account…</div>
          ) : user ? (
            <div className="space-y-2">
              <div className="truncate px-2 text-xs text-[#6B6259]">{user.email}</div>
              <button
                onClick={() => void logOut()}
                className="flex w-full items-center gap-2 rounded-md border border-[#E6DDD0] bg-white px-3 py-1.5 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <button
              onClick={() => void handleSignIn()}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-[#E6DDD0] bg-white px-3 py-2 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In to Sync
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Clean single-row warm header with panel toggles + Export menu */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#E6DDD0] bg-[#FAF6F0] px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              onClick={() => setSidebarOpen(true)}
              className="rounded-md p-1.5 text-[#6B6259] hover:bg-[#EFE9DF] lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              onClick={toggleLeftPanel}
              className="hidden rounded-md p-1.5 text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623] lg:inline-flex"
              title={leftOpen ? 'Hide left panel' : 'Show left panel'}
              aria-label={leftOpen ? 'Hide left panel' : 'Show left panel'}
            >
              {leftOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="whitespace-nowrap text-[#6B6259]">{sectionLabel}</span>
              {nav === 'studio' && (
                <>
                  <span className="text-[#C9BEB0]">/</span>
                  <span className="truncate font-semibold text-[#2B2623]">{activeFlat.title}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {nav === 'studio' ? (
              <>
                <div className="inline-flex rounded-md border border-[#E6DDD0] bg-white p-0.5 text-[11px]">
                  <button
                    onClick={() => setAndPersistStudioMode('simple')}
                    className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                      studioMode === 'simple'
                        ? 'bg-[#EFE9DF] text-[#2B2623]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    Simple
                  </button>
                  <button
                    onClick={() => setAndPersistStudioMode('advanced')}
                    className={`whitespace-nowrap rounded px-2.5 py-1 font-medium transition-colors ${
                      studioMode === 'advanced'
                        ? 'bg-[#2B2623] text-[#FBF8F3]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    Advanced CAD
                  </button>
                </div>
                <div className="relative" ref={exportMenuRef}>
                  <button
                    onClick={() => setExportOpen((o) => !o)}
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#E6DDD0] bg-white px-3 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export
                  </button>
                  {exportOpen && (
                    <div className="absolute right-0 top-9 z-40 w-44 overflow-hidden rounded-md border border-[#E6DDD0] bg-white py-1 text-xs text-[#2B2623] shadow-md">
                      <button
                        onClick={() => {
                          if (studioSvgRef.current) {
                            exportSvgElement(
                              studioSvgRef.current,
                              `${activeRoom.name.toLowerCase().replace(/\s+/g, '-')}-plan.svg`,
                            );
                          }
                          setExportOpen(false);
                        }}
                        className="block w-full px-3 py-2 text-left hover:bg-[#FAF6F0]"
                      >
                        Download SVG Plan
                      </button>
                      <button
                        disabled={!activeLayout}
                        onClick={() => {
                          if (activeLayout) exportSingleRoomJson(activeLayout);
                          setExportOpen(false);
                        }}
                        className="block w-full px-3 py-2 text-left hover:bg-[#FAF6F0] disabled:opacity-40"
                      >
                        Export Room JSON
                      </button>
                    </div>
                  )}
                </div>

                <button
                  onClick={toggleRightPanel}
                  className="hidden h-8 w-8 items-center justify-center rounded-md border border-[#E6DDD0] bg-white text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623] lg:inline-flex"
                  title={rightOpen ? 'Hide inspector panel' : 'Show inspector panel'}
                  aria-label={rightOpen ? 'Hide inspector panel' : 'Show inspector panel'}
                >
                  {rightOpen ? (
                    <PanelRightClose className="h-4 w-4" />
                  ) : (
                    <PanelRightOpen className="h-4 w-4" />
                  )}
                </button>
              </>
            ) : (
              <button
                onClick={() => setNav('studio')}
                className="whitespace-nowrap rounded-md border border-[#E6DDD0] bg-white px-4 py-1.5 text-xs font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                Back to Studio
              </button>
            )}
          </div>
        </header>

        {/* Active workspace */}
        <main className="min-h-0 flex-1 overflow-auto">
          {nav === 'studio' && studioMode === 'advanced' && (
            <AdvancedCadView
              flat={activeFlat}
              itemsByRoom={activeFlatItemsByRoom}
              leftOpen={leftOpen}
              rightOpen={rightOpen}
              onAddRoomFromCad={handleAddRoomFromCad}
              onNotify={showToast}
            />
          )}

          {nav === 'studio' && studioMode === 'simple' && (
            <StudioView
              flat={activeFlat}
              allFlats={flats}
              activeRoomId={activeRoom.id}
              activeLayout={activeLayout}
              allLayouts={layouts}
              variationGroupLayouts={variationGroupLayouts}
              catalog={catalog}
              approvedExampleCount={approvedExampleCount}
              generating={generating}
              furnishingAll={furnishingAll}
              refining={refining}
              aiError={aiError}
              styleBrief={styleBrief}
              mustInclude={mustInclude}
              excludeTypes={excludeTypes}
              useFewShot={useFewShot}
              rightOpen={rightOpen}
              externalSvgRef={studioSvgRef}
              onChangeStyleBrief={setStyleBrief}
              onChangeMustInclude={setMustInclude}
              onChangeExcludeTypes={setExcludeTypes}
              onChangeUseFewShot={setUseFewShot}
              onChangeFlat={(next) => void persistFlat(next)}
              onChangeSplit={(split) => void handleChangeFlatSplit(split)}
              onSelectRoom={handleSelectRoom}
              onSelectLayout={(layout) => setActiveLayoutId(layout.id)}
              onUpdateActiveItems={handleUpdateActiveItems}
              onGenerateVariations={handleGenerateVariations}
              onFurnishAllRooms={handleFurnishAllRooms}
              onRefineActive={handleRefineActive}
              onSaveReview={(layout, review, isTraining) =>
                void handleSaveReview(layout, review, isTraining)
              }
              onImportPlanJson={handleImportPlanJson}
              onImportCustomItems={handleImportCustomItems}
              onImportScanSummary={(summary) => void handleImportScanSummary(summary)}
              onImportPhotoScan={(room) => void handleImportPhotoScan(room)}
              scanOverlay={activeScanOverlay}
              onAddNewRoom={handleAddNewRoom}
              onApplyGeneratedHouse={(opt, w, d) => void handleApplyGeneratedHouse(opt, w, d)}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
            />
          )}

          {nav === 'library' && (
            <TrainingLibraryView
              layouts={layouts}
              displayUnit={activeFlat.displayUnit}
              exteriorWallMm={activeFlat.exteriorWallMm}
              interiorWallMm={activeFlat.interiorWallMm}
              onOpenLayout={(layout) => {
                const flatMatch = flats.find((f) => f.id === layout.flatId);
                if (flatMatch) setActiveFlatId(flatMatch.id);
                setActiveRoomId(layout.roomId);
                setActiveLayoutId(layout.id);
                setNav('studio');
              }}
              onToggleTraining={(layout) => void handleToggleTraining(layout)}
              onChangeLayoutSplit={(layout, split) => void handleChangeLayoutSplit(layout, split)}
              onDeleteLayout={(layout) => void handleDeleteLayout(layout)}
              onNotify={showToast}
            />
          )}

          {nav === 'inspector' && (
            <InspectorView
              mappings={categoryMappings}
              onChangeMappings={(next) => {
                setCategoryMappings(next);
                void persistSettings(catalog, next, walkwayWidthMm);
              }}
              onImportDataset={(flat, importedLayouts, summary) =>
                void handleImportDataset(flat, importedLayouts, summary)
              }
            />
          )}

          {nav === 'catalog' && (
            <CatalogView
              catalog={catalog}
              exteriorWallMm={activeFlat.exteriorWallMm}
              interiorWallMm={activeFlat.interiorWallMm}
              walkwayWidthMm={walkwayWidthMm}
              displayUnit={activeFlat.displayUnit}
              onChangeCatalog={(next) => {
                setCatalog(next);
                void persistSettings(next, categoryMappings, walkwayWidthMm);
              }}
              onChangeDefaults={(patch) => {
                const nextExt = patch.exteriorWallMm ?? activeFlat.exteriorWallMm;
                const nextInt = patch.interiorWallMm ?? activeFlat.interiorWallMm;
                const nextWalk = patch.walkwayWidthMm ?? walkwayWidthMm;
                setWalkwayWidthMm(nextWalk);
                void persistFlat({
                  ...activeFlat,
                  exteriorWallMm: nextExt,
                  interiorWallMm: nextInt,
                });
                void persistSettings(catalog, categoryMappings, nextWalk);
              }}
            />
          )}
        </main>
      </div>

      {/* Sidebar Right-Click Context Menu */}
      {planMenu && (
        <div
          className="fixed z-50 w-44 overflow-hidden rounded-md border border-[#E6DDD0] bg-white py-1 text-xs text-[#2B2623] shadow-md"
          style={{ left: planMenu.x, top: planMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="truncate border-b border-[#E6DDD0] px-3 py-1.5 text-[11px] font-medium text-[#6B6259]">
            {planMenu.flat.title}
          </div>
          <button
            onClick={() => openEditFlat(planMenu.flat)}
            className="block w-full px-3 py-2 text-left hover:bg-[#FAF6F0]"
          >
            Edit / Rename…
          </button>
          <button
            onClick={() => void handleDuplicateFlat(planMenu.flat)}
            className="block w-full px-3 py-2 text-left hover:bg-[#FAF6F0]"
          >
            Duplicate Plan
          </button>
          <div className="my-1 border-t border-[#E6DDD0]" />
          {planMenu.flat.sourceType === 'preset' && !planMenu.flat.dbId ? (
            <button
              onClick={() => handleHidePreset(planMenu.flat)}
              className="block w-full px-3 py-2 text-left text-[#7D531A] hover:bg-[#FAF1DF]"
            >
              Hide Preset
            </button>
          ) : (
            <button
              onClick={() => {
                setConfirmDeleteFlat(planMenu.flat);
                setPlanMenu(null);
              }}
              className="block w-full px-3 py-2 text-left text-[#8C3B31] hover:bg-[#EFE1DE]"
            >
              Delete Plan…
            </button>
          )}
        </div>
      )}

      {/* New Blank Plan Modal (zero AI required, exact clear-interior math) */}
      {newPlanOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setNewPlanOpen(false)}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-lg border border-[#E6DDD0] bg-[#FAF6F0] p-5 text-xs shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E6DDD0] pb-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#2B2623]">
                  New Blank Plan
                </h3>
                <p className="mt-0.5 text-[11px] text-[#6B6259]">
                  Dimensions set exact clear interior wall-to-wall space.
                </p>
              </div>
              <button
                onClick={() => setNewPlanOpen(false)}
                className="rounded p-1 text-[#6B6259] hover:bg-[#EFE9DF]"
                aria-label="Close new plan modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="font-medium text-[#2B2623]">Plan Name</span>
              <input
                type="text"
                value={newPlanTitle}
                onChange={(e) => setNewPlanTitle(e.target.value)}
                className="w-full rounded-md border border-[#E6DDD0] bg-white px-3 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-[#2B2623]">Room Type</span>
              <select
                value={newPlanRoomType}
                onChange={(e) => setNewPlanRoomType(e.target.value as RoomType)}
                className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
              >
                {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
                  <option key={rt} value={rt}>
                    {ROOM_TYPE_LABELS[rt]}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Clear Width (mm)</span>
                <input
                  type="number"
                  min={1200}
                  max={20000}
                  step={100}
                  value={newPlanClearW}
                  onChange={(e) => setNewPlanClearW(Number(e.target.value) || 4000)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Clear Depth (mm)</span>
                <input
                  type="number"
                  min={1200}
                  max={20000}
                  step={100}
                  value={newPlanClearD}
                  onChange={(e) => setNewPlanClearD(Number(e.target.value) || 3500)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Ext. Wall (mm)</span>
                <input
                  type="number"
                  min={60}
                  max={600}
                  step={10}
                  value={newPlanExtWall}
                  onChange={(e) => setNewPlanExtWall(Number(e.target.value) || DEFAULT_EXTERIOR_WALL_MM)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Int. Wall (mm)</span>
                <input
                  type="number"
                  min={40}
                  max={400}
                  step={10}
                  value={newPlanIntWall}
                  onChange={(e) => setNewPlanIntWall(Number(e.target.value) || DEFAULT_INTERIOR_WALL_MM)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[#E6DDD0] bg-white px-3 py-2 font-mono text-[11px] tabular-nums text-[#4E463F]">
              <span>Clear area: {((Math.max(0, newPlanClearW) * Math.max(0, newPlanClearD)) / 1_000_000).toFixed(2)} m²</span>
              <span>Ceiling: {newPlanCeiling} mm</span>
            </div>
            <label className="block space-y-1">
              <span className="font-medium text-[#2B2623]">Ceiling Height (mm)</span>
              <input
                type="number"
                min={1800}
                max={6000}
                step={50}
                value={newPlanCeiling}
                onChange={(e) => setNewPlanCeiling(Number(e.target.value) || DEFAULT_CEILING_HEIGHT_MM)}
                className="w-32 rounded-md border border-[#E6DDD0] bg-white px-2.5 py-1.5 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
              />
            </label>
            <div className="flex justify-end gap-2 border-t border-[#E6DDD0] pt-3">
              <button
                onClick={() => setNewPlanOpen(false)}
                className="rounded-md border border-[#E6DDD0] bg-white px-3 py-1.5 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleCreateBlankPlan()}
                className="rounded-md bg-[#C25E2A] px-4 py-1.5 font-medium text-white hover:bg-[#A94E20]"
              >
                Create Plan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit / Rename Plan Modal */}
      {editingFlat && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setEditingFlat(null)}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-lg border border-[#E6DDD0] bg-[#FAF6F0] p-5 text-xs shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E6DDD0] pb-3">
              <h3 className="font-display text-sm font-semibold text-[#2B2623]">
                Edit Plan Settings
              </h3>
              <button
                onClick={() => setEditingFlat(null)}
                className="rounded p-1 text-[#6B6259] hover:bg-[#EFE9DF]"
                aria-label="Close edit modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="font-medium text-[#2B2623]">Plan Name</span>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full rounded-md border border-[#E6DDD0] bg-white px-3 py-2 text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Dataset Split</span>
                <select
                  value={editSplit}
                  onChange={(e) => setEditSplit(e.target.value as DatasetSplit)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono text-xs text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                >
                  <option value="train">train</option>
                  <option value="val">val</option>
                  <option value="test">test</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[#2B2623]">Ceiling Height (mm)</span>
                <input
                  type="number"
                  min={1800}
                  max={6000}
                  step={50}
                  value={editCeilingMm}
                  onChange={(e) => setEditCeilingMm(Number(e.target.value) || DEFAULT_CEILING_HEIGHT_MM)}
                  className="w-full rounded-md border border-[#E6DDD0] bg-white px-2.5 py-2 font-mono tabular-nums text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#E6DDD0] pt-3">
              <button
                onClick={() => setEditingFlat(null)}
                className="rounded-md border border-[#E6DDD0] bg-white px-3 py-1.5 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleSaveEditedFlat()}
                className="rounded-md bg-[#C25E2A] px-4 py-1.5 font-medium text-white hover:bg-[#A94E20]"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Confirmation Modal (custom saved flats only) */}
      {confirmDeleteFlat && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setConfirmDeleteFlat(null)}
        >
          <div
            className="w-full max-w-sm space-y-4 rounded-lg border border-[#E6DDD0] bg-[#FAF6F0] p-5 text-xs shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-display text-sm font-semibold text-[#2B2623]">
                Delete “{confirmDeleteFlat.title}”?
              </h3>
              <p className="mt-1.5 leading-relaxed text-[#6B6259]">
                This permanently removes the custom flat{confirmDeleteFlat.dbId ? ' from Cloud SQL' : ''}. Built-in presets are unaffected.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmDeleteFlat(null)}
                className="rounded-md border border-[#E6DDD0] bg-white px-3 py-1.5 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleConfirmDeleteFlat()}
                className="rounded-md bg-[#8C3B31] px-4 py-1.5 font-medium text-white hover:bg-[#722E26]"
              >
                Delete Plan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtle completion toast */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-md border border-[#3A342F] bg-[#2B2623] px-4 py-2.5 text-xs font-medium text-[#FBF8F3] shadow-md">
          {toast}
        </div>
      )}
    </div>
  );
}
