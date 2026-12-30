import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Database,
  FileSearch,
  LayoutGrid,
  LogIn,
  LogOut,
  Menu,
  Ruler,
  SlidersHorizontal,
  Wand2,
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
  DEFAULT_WALKWAY_WIDTH_MM,
} from './lib/catalog.ts';
import { ALL_PRESETS, INITIAL_SEED_LAYOUTS, PRESET_BAY_LIVING } from './lib/presets.ts';
import { runGeometryDiagnostics } from './lib/geometry.ts';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import { StudioView } from './components/StudioView.tsx';
import { TrainingLibraryView } from './components/TrainingLibraryView.tsx';
import { InspectorView } from './components/InspectorView.tsx';
import { CatalogView } from './components/CatalogView.tsx';

type NavSection = 'studio' | 'library' | 'inspector' | 'catalog';

export default function App() {
  const [nav, setNav] = useState<NavSection>('studio');
  const [sidebarOpen, setSidebarOpen] = useState(false);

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

  // Async & feedback states
  const [generating, setGenerating] = useState(false);
  const [furnishingAll, setFurnishingAll] = useState(false);
  const [refining, setRefining] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  const activeFlat = useMemo(
    () => flats.find((f) => f.id === activeFlatId) ?? flats[0],
    [activeFlatId, flats],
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
          setCatalog(data.settings.catalog);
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

  function handleAddNewRoom(name: string, roomType: RoomType, widthMm: number, depthMm: number) {
    const offset = activeFlat.rooms.reduce((max, r) => Math.max(max, r.originXMm + 4800), 0);
    const room: Room = {
      id: `room-${Date.now().toString(36)}`,
      name,
      roomType,
      originXMm: offset,
      originYMm: 0,
      polygon: [
        { x: 0, y: 0 },
        { x: widthMm, y: 0 },
        { x: widthMm, y: depthMm },
        { x: 0, y: depthMm },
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
    showToast(`Added ${name} and switched to Multi-Room view.`);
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
    <div className="flex h-screen w-full overflow-hidden bg-[#FAF9F6] text-[#111827]">
      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/25 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar (248px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[248px] shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-150 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5">
          <span className="font-display text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            FlatPlan Studio
          </span>
          <button
            onClick={() => setSidebarOpen(false)}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3">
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
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Flats & Architectural Presets switcher */}
        <div className="mt-2 flex-1 overflow-y-auto border-t border-slate-200 px-3 py-4">
          <div className="mb-2 flex items-center gap-1.5 px-2 text-xs font-medium text-slate-500">
            <Ruler className="h-3.5 w-3.5" />
            Plans &amp; Presets
          </div>
          <div className="space-y-1">
            {flats.map((f) => {
              const active = f.id === activeFlat.id && nav === 'studio';
              return (
                <button
                  key={f.id}
                  onClick={() => handleSelectFlat(f)}
                  className={`block w-full rounded-md px-2.5 py-2 text-left transition-colors ${
                    active ? 'bg-[#1D4ED8]/8 text-[#1D4ED8]' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="truncate text-xs font-medium">{f.title}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    {f.rooms.length} room{f.rooms.length === 1 ? '' : 's'} ·{' '}
                    {f.sourceDataset && f.sourceDataset !== 'preset'
                      ? f.sourceDataset
                      : f.sourceType === 'preset'
                        ? 'Preset'
                        : f.sourceType === 'imported'
                          ? 'Imported'
                          : 'Drawn'}
                    {f.datasetSplit && f.datasetSplit !== 'train'
                      ? ` · ${f.datasetSplit}`
                      : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Account footer */}
        <div className="border-t border-slate-200 p-3">
          {!authReady ? (
            <div className="px-2 py-1 text-xs text-slate-400">Checking account…</div>
          ) : user ? (
            <div className="space-y-2">
              <div className="truncate px-2 text-xs text-slate-600">{user.email}</div>
              <button
                onClick={() => void logOut()}
                className="flex w-full items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <button
              onClick={() => void handleSignIn()}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In to Sync
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Clean single-row top header (Breadcrumb + 1 primary CTA) */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="rounded p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="text-slate-500 whitespace-nowrap">{sectionLabel}</span>
              {nav === 'studio' && (
                <>
                  <span className="text-slate-300">/</span>
                  <span className="truncate font-medium text-slate-900">{activeFlat.title}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {nav === 'studio' ? (
              <button
                onClick={() =>
                  void handleGenerateVariations({
                    styleBrief,
                    mustInclude,
                    excludeTypes,
                    useFewShot,
                  })
                }
                disabled={generating || furnishingAll || refining}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {generating ? 'Drafting…' : 'Generate 3 Options'}
              </button>
            ) : (
              <button
                onClick={() => setNav('studio')}
                className="whitespace-nowrap rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                Back to Studio
              </button>
            )}
          </div>
        </header>

        {/* Active workspace */}
        <main className="min-h-0 flex-1 overflow-auto">
          {nav === 'studio' && (
            <StudioView
              flat={activeFlat}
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
              onAddNewRoom={handleAddNewRoom}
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

      {/* Subtle completion toast */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-md border border-slate-200 bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-md">
          {toast}
        </div>
      )}
    </div>
  );
}
