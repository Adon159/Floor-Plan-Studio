import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Circle,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Lock,
  Minus,
  MousePointer2,
  Move,
  Plus,
  Redo2,
  RotateCw,
  Ruler,
  Square,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Waypoints,
  X,
} from 'lucide-react';
import type { FlatProject, FurnitureItem, Point, Room, RoomType } from '../types/plan.ts';
import { ROOM_TYPE_LABELS } from '../lib/catalog.ts';
import { formatArea, formatLength } from '../lib/geometry.ts';
import {
  LAYER_SWATCHES,
  type CadDocument,
  type CadEntity,
  type CadLayer,
  type CadPolylineEntity,
  type CadRectEntity,
  type CadToolId,
} from '../lib/cad-types.ts';
import {
  angleDeg,
  cadEntityToStudioRoom,
  dist,
  entityAreaSqm,
  entityCenter,
  entityLengthMm,
  findSnapPoint,
  hitTestEntity,
  loadCadDocument,
  makeCadId,
  mirrorEntity,
  offsetEntity,
  parseCadCommandInput,
  polygonAreaSqmCad,
  polygonCentroidCad,
  rotateEntity,
  saveCadDocument,
  translateEntity,
} from '../lib/cad-engine.ts';
import { exportCadToDxf, parseDxfSafely, triggerDxfDownload, type DxfImportPreview } from '../lib/dxf.ts';

interface AdvancedCadViewProps {
  flat: FlatProject;
  itemsByRoom: Record<string, FurnitureItem[]>;
  leftOpen: boolean;
  rightOpen: boolean;
  onAddRoomFromCad: (room: Room) => void;
  onNotify: (msg: string) => void;
}

const TOOL_GROUPS: Array<{
  title: string;
  items: Array<{ id: CadToolId; label: string; alias: string; icon: typeof MousePointer2 }>;
}> = [
  {
    title: 'Draw',
    items: [
      { id: 'select', label: 'Select', alias: 'SEL', icon: MousePointer2 },
      { id: 'wall', label: 'Wall Poly', alias: 'WALL', icon: Waypoints },
      { id: 'line', label: 'Line', alias: 'L', icon: Minus },
      { id: 'rect', label: 'Rect', alias: 'REC', icon: Square },
      { id: 'circle', label: 'Circle', alias: 'C', icon: Circle },
      { id: 'arc', label: 'Arc', alias: 'A', icon: RotateCw },
    ],
  },
  {
    title: 'Modify',
    items: [
      { id: 'move', label: 'Move', alias: 'M', icon: Move },
      { id: 'copy', label: 'Copy', alias: 'CO', icon: Copy },
      { id: 'rotate', label: 'Rotate', alias: 'RO', icon: RotateCw },
      { id: 'mirror', label: 'Mirror', alias: 'MI', icon: FlipHorizontal2 },
      { id: 'offset', label: 'Offset', alias: 'O', icon: Plus },
      { id: 'delete', label: 'Delete', alias: 'E', icon: Trash2 },
    ],
  },
  {
    title: 'Annotate',
    items: [
      { id: 'dim_linear', label: 'Linear Dim', alias: 'DIM', icon: Ruler },
      { id: 'dim_aligned', label: 'Aligned', alias: 'DA', icon: Ruler },
      { id: 'dim_area', label: 'Area', alias: 'AREA', icon: Square },
    ],
  },
];

function describeArcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const sRad = (startDeg * Math.PI) / 180;
  const eRad = (endDeg * Math.PI) / 180;
  const x1 = cx + Math.cos(sRad) * r;
  const y1 = cy + Math.sin(sRad) * r;
  const x2 = cx + Math.cos(eRad) * r;
  const y2 = cy + Math.sin(eRad) * r;
  const sweep = ((endDeg - startDeg + 360) % 360) || 360;
  const large = sweep > 180 ? 1 : 0;
  return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
}

export function AdvancedCadView({
  flat,
  itemsByRoom,
  leftOpen,
  rightOpen,
  onAddRoomFromCad,
  onNotify,
}: AdvancedCadViewProps) {
  const [doc, setDoc] = useState<CadDocument>(() => loadCadDocument(flat.id));
  const [undoStack, setUndoStack] = useState<CadDocument[]>([]);
  const [redoStack, setRedoStack] = useState<CadDocument[]>([]);

  const [tool, setTool] = useState<CadToolId>('wall');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftPts, setDraftPts] = useState<Point[]>([]);
  const [cursorWorld, setCursorWorld] = useState<Point>({ x: 0, y: 0 });
  const [snappedKind, setSnappedKind] = useState<string | null>(null);

  // Viewport transform (world mm -> SVG viewBox coordinates centered on view)
  const [view, setView] = useState({ cx: 4500, cy: 3500, widthMm: 15000 });
  const [isPanning, setIsPanning] = useState(false);
  const panRef = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const cmdInputRef = useRef<HTMLInputElement | null>(null);
  const dxfInputRef = useRef<HTMLInputElement | null>(null);

  // Drafting aids
  const [showGrid, setShowGrid] = useState(true);
  const [gridStepMm, setGridStepMm] = useState(100);
  const [ortho, setOrtho] = useState(false);
  const [polar, setPolar] = useState(true);
  const [osnap, setOsnap] = useState(true);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const [defaultWallMm, setDefaultWallMm] = useState(flat.exteriorWallMm || 200);
  const [defaultOffsetMm, setDefaultOffsetMm] = useState(200);

  // Command line
  const [cmdText, setCmdText] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [cmdHistIdx, setCmdHistIdx] = useState(-1);
  const [cmdFeedback, setCmdFeedback] = useState('Ready — pick a tool or type WALL, L, REC, C, A, M, O, DIM, AREA, DXF.');

  // Layer creation & room conversion
  const [newLayerName, setNewLayerName] = useState('');
  const [newLayerColor, setNewLayerColor] = useState(LAYER_SWATCHES[1]);
  const [showNewLayer, setShowNewLayer] = useState(false);
  const [convertRoomName, setConvertRoomName] = useState('Drafted Room');
  const [convertRoomType, setConvertRoomType] = useState<RoomType>('living_room');

  // DXF import preview modal
  const [dxfPreview, setDxfPreview] = useState<{ fileName: string; data: DxfImportPreview } | null>(null);

  // Sync CAD document when user switches active flat
  useEffect(() => {
    const loaded = loadCadDocument(flat.id);
    setDoc(loaded);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedId(null);
    setDraftPts([]);
  }, [flat.id]);

  // Persist CAD doc locally on change
  useEffect(() => {
    saveCadDocument(flat.id, doc);
  }, [flat.id, doc]);

  const commitDoc = useCallback((next: CadDocument) => {
    setDoc((prev) => {
      setUndoStack((u) => [...u.slice(-39), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setDoc((cur) => {
        setRedoStack((r) => [...r.slice(-39), cur]);
        return last;
      });
      setSelectedId(null);
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setDoc((cur) => {
        setUndoStack((u) => [...u.slice(-39), cur]);
        return last;
      });
      setSelectedId(null);
      return prev.slice(0, -1);
    });
  }, []);

  const underlaySegments = useMemo(() => {
    if (!showUnderlay) return [];
    const segs: Array<{ a: Point; b: Point }> = [];
    for (const r of flat.rooms) {
      const pts = r.polygon.map((p) => ({ x: p.x + r.originXMm, y: p.y + r.originYMm }));
      for (let i = 0; i < pts.length; i++) {
        segs.push({ a: pts[i], b: pts[(i + 1) % pts.length] });
      }
    }
    return segs;
  }, [flat.rooms, showUnderlay]);

  const layerMap = useMemo(() => new Map(doc.layers.map((l) => [l.id, l])), [doc.layers]);
  const selectedEntity = useMemo(
    () => doc.entities.find((e) => e.id === selectedId) ?? null,
    [doc.entities, selectedId],
  );
  const activeLayer = layerMap.get(doc.activeLayerId) ?? doc.layers[0];

  const handleZoomExtents = useCallback(() => {
    const pts: Point[] = [];
    if (showUnderlay) {
      for (const r of flat.rooms) {
        for (const p of r.polygon) pts.push({ x: p.x + r.originXMm, y: p.y + r.originYMm });
      }
    }
    for (const e of doc.entities) {
      if (e.kind === 'line' || e.kind === 'dim_linear') {
        pts.push({ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 });
      } else if (e.kind === 'polyline' || e.kind === 'dim_area') {
        pts.push(...e.points);
      } else if (e.kind === 'rect') {
        pts.push({ x: e.x, y: e.y }, { x: e.x + e.width, y: e.y + e.height });
      } else if (e.kind === 'circle' || e.kind === 'arc') {
        pts.push({ x: e.cx - e.radius, y: e.cy - e.radius }, { x: e.cx + e.radius, y: e.cy + e.radius });
      }
    }
    if (pts.length === 0) {
      setView({ cx: 4500, cy: 3500, widthMm: 14000 });
      return;
    }
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const span = Math.max(maxX - minX, maxY - minY, 2000);
    setView({
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      widthMm: span * 1.45,
    });
    setCmdFeedback('Zoomed to extents.');
  }, [doc.entities, flat.rooms, showUnderlay]);

  const finishPolyline = useCallback(
    (close = false) => {
      if ((tool === 'wall' || tool === 'dim_area') && draftPts.length >= (tool === 'dim_area' ? 3 : 2)) {
        const targetLayerId =
          tool === 'dim_area'
            ? (doc.layers.find((l) => l.name === 'A-DIM')?.id ?? doc.activeLayerId)
            : doc.activeLayerId;
        const entity: CadEntity =
          tool === 'dim_area'
            ? {
                id: makeCadId('area'),
                layerId: targetLayerId,
                kind: 'dim_area',
                points: draftPts,
              }
            : {
                id: makeCadId('wall'),
                layerId: targetLayerId,
                kind: 'polyline',
                points: draftPts,
                closed: close && draftPts.length >= 3,
                isWall: true,
                thicknessMm: defaultWallMm,
              };
        commitDoc({ ...doc, entities: [...doc.entities, entity] });
        setSelectedId(entity.id);
        setCmdFeedback(
          tool === 'dim_area'
            ? `Added area annotation (${formatArea(polygonAreaSqmCad(draftPts), flat.displayUnit)}).`
            : `Committed wall polyline (${draftPts.length} pts${close ? ', closed' : ''}).`,
        );
      }
      setDraftPts([]);
    },
    [commitDoc, defaultWallMm, doc, draftPts, flat.displayUnit, tool],
  );

  // Compute SVG viewBox using live aspect ratio assumption (16:10 safe fallback)
  const vbWidth = view.widthMm;
  const vbHeight = view.widthMm * 0.68;
  const vbX = view.cx - vbWidth / 2;
  const vbY = view.cy - vbHeight / 2;
  const unitScale = view.widthMm / 1000; // adaptive stroke & crosshair sizing

  const clientToWorld = useCallback(
    (clientX: number, clientY: number): Point => {
      const svg = svgRef.current;
      if (!svg) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
      const scale = Math.max(vbWidth / rect.width, vbHeight / rect.height);
      const midX = rect.left + rect.width / 2;
      const midY = rect.top + rect.height / 2;
      return {
        x: view.cx + (clientX - midX) * scale,
        y: view.cy + (clientY - midY) * scale,
      };
    },
    [vbHeight, vbWidth, view.cx, view.cy],
  );

  const handlePlacePoint = useCallback(
    (pt: Point) => {
      if (activeLayer?.locked && !['select', 'delete'].includes(tool)) {
        setCmdFeedback(`Layer ${activeLayer.name} is locked. Unlock or switch layers.`);
        return;
      }

      if (tool === 'line') {
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback('LINE: specify end point (or type @dx,dy / length)…');
        } else {
          const p0 = draftPts[0];
          const entity: CadEntity = {
            id: makeCadId('ln'),
            layerId: doc.activeLayerId,
            kind: 'line',
            x1: p0.x,
            y1: p0.y,
            x2: pt.x,
            y2: pt.y,
          };
          commitDoc({ ...doc, entities: [...doc.entities, entity] });
          setSelectedId(entity.id);
          setDraftPts([]);
          setCmdFeedback(`LINE: ${Math.round(dist(p0, pt))} mm drawn.`);
        }
        return;
      }

      if (tool === 'wall') {
        if (draftPts.length >= 3 && dist(pt, draftPts[0]) < Math.max(120, unitScale * 18)) {
          finishPolyline(true);
          return;
        }
        setDraftPts((prev) => [...prev, pt]);
        setCmdFeedback('WALL: specify next corner, click start to close, or press Enter to finish.');
        return;
      }

      if (tool === 'dim_area') {
        if (draftPts.length >= 3 && dist(pt, draftPts[0]) < Math.max(120, unitScale * 18)) {
          finishPolyline(true);
          return;
        }
        setDraftPts((prev) => [...prev, pt]);
        setCmdFeedback('AREA: click next boundary corner, or press Enter to compute area.');
        return;
      }

      if (tool === 'rect') {
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback('RECT: specify opposite corner…');
        } else {
          const p0 = draftPts[0];
          const x = Math.min(p0.x, pt.x);
          const y = Math.min(p0.y, pt.y);
          const w = Math.abs(pt.x - p0.x);
          const h = Math.abs(pt.y - p0.y);
          if (w >= 50 && h >= 50) {
            const entity: CadEntity = {
              id: makeCadId('rec'),
              layerId: doc.activeLayerId,
              kind: 'rect',
              x,
              y,
              width: w,
              height: h,
              isWall: activeLayer?.name === 'A-WALL',
              thicknessMm: activeLayer?.name === 'A-WALL' ? defaultWallMm : undefined,
            };
            commitDoc({ ...doc, entities: [...doc.entities, entity] });
            setSelectedId(entity.id);
            setCmdFeedback(`RECT: ${Math.round(w)} × ${Math.round(h)} mm.`);
          }
          setDraftPts([]);
        }
        return;
      }

      if (tool === 'circle') {
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback('CIRCLE: specify radius point (or type radius in mm)…');
        } else {
          const r = Math.max(25, Math.round(dist(draftPts[0], pt)));
          const entity: CadEntity = {
            id: makeCadId('cir'),
            layerId: doc.activeLayerId,
            kind: 'circle',
            cx: draftPts[0].x,
            cy: draftPts[0].y,
            radius: r,
          };
          commitDoc({ ...doc, entities: [...doc.entities, entity] });
          setSelectedId(entity.id);
          setDraftPts([]);
          setCmdFeedback(`CIRCLE: R=${r} mm.`);
        }
        return;
      }

      if (tool === 'arc') {
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback('ARC: specify start point on radius…');
        } else if (draftPts.length === 1) {
          setDraftPts([draftPts[0], pt]);
          setCmdFeedback('ARC: specify end angle point…');
        } else {
          const c = draftPts[0];
          const r = Math.max(25, Math.round(dist(c, draftPts[1])));
          const entity: CadEntity = {
            id: makeCadId('arc'),
            layerId: doc.activeLayerId,
            kind: 'arc',
            cx: c.x,
            cy: c.y,
            radius: r,
            startAngleDeg: angleDeg(c, draftPts[1]),
            endAngleDeg: angleDeg(c, pt),
          };
          commitDoc({ ...doc, entities: [...doc.entities, entity] });
          setSelectedId(entity.id);
          setDraftPts([]);
          setCmdFeedback(`ARC: R=${r} mm.`);
        }
        return;
      }

      if (tool === 'dim_linear' || tool === 'dim_aligned') {
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback('DIM: specify second extension point…');
        } else {
          const p0 = draftPts[0];
          const dimLayer = doc.layers.find((l) => l.name === 'A-DIM')?.id ?? doc.activeLayerId;
          const isHoriz = Math.abs(pt.x - p0.x) >= Math.abs(pt.y - p0.y);
          const entity: CadEntity = {
            id: makeCadId('dim'),
            layerId: dimLayer,
            kind: 'dim_linear',
            x1: p0.x,
            y1: p0.y,
            x2: pt.x,
            y2: pt.y,
            offsetPx: 320,
            orientation: tool === 'dim_aligned' ? 'aligned' : isHoriz ? 'horizontal' : 'vertical',
          };
          commitDoc({ ...doc, entities: [...doc.entities, entity] });
          setSelectedId(entity.id);
          setDraftPts([]);
          setCmdFeedback(`DIM: ${Math.round(dist(p0, pt))} mm.`);
        }
        return;
      }

      if (tool === 'move' || tool === 'copy') {
        if (!selectedEntity) {
          const hit = hitTestEntity(pt, doc.entities, doc.layers, Math.max(120, unitScale * 18));
          if (hit) {
            setSelectedId(hit.id);
            setDraftPts([pt]);
            setCmdFeedback(`${tool.toUpperCase()}: specify destination point…`);
          } else {
            setCmdFeedback(`${tool.toUpperCase()}: click an entity to select it first.`);
          }
          return;
        }
        if (draftPts.length === 0) {
          setDraftPts([pt]);
          setCmdFeedback(`${tool.toUpperCase()}: specify destination point…`);
          return;
        }
        const dx = pt.x - draftPts[0].x;
        const dy = pt.y - draftPts[0].y;
        if (tool === 'move') {
          const moved = translateEntity(selectedEntity, dx, dy);
          commitDoc({
            ...doc,
            entities: doc.entities.map((e) => (e.id === selectedEntity.id ? moved : e)),
          });
          setCmdFeedback(`Moved entity (${Math.round(dx)}, ${Math.round(dy)} mm).`);
        } else {
          const copied = { ...translateEntity(selectedEntity, dx, dy), id: makeCadId('cp') };
          commitDoc({ ...doc, entities: [...doc.entities, copied] });
          setSelectedId(copied.id);
          setCmdFeedback(`Copied entity (${Math.round(dx)}, ${Math.round(dy)} mm).`);
        }
        setDraftPts([]);
        return;
      }

      // Select / Delete / Rotate / Mirror / Offset hit-testing
      const hit = hitTestEntity(pt, doc.entities, doc.layers, Math.max(120, unitScale * 18));
      if (!hit) {
        setSelectedId(null);
        return;
      }
      if (tool === 'delete') {
        commitDoc({ ...doc, entities: doc.entities.filter((e) => e.id !== hit.id) });
        if (selectedId === hit.id) setSelectedId(null);
        setCmdFeedback('Deleted entity.');
      } else if (tool === 'rotate') {
        const rotated = rotateEntity(hit, entityCenter(hit), 90);
        commitDoc({
          ...doc,
          entities: doc.entities.map((e) => (e.id === hit.id ? rotated : e)),
        });
        setSelectedId(rotated.id);
        setCmdFeedback('Rotated entity +90°.');
      } else if (tool === 'mirror') {
        const mirrored = mirrorEntity(hit, entityCenter(hit), 'vertical');
        commitDoc({
          ...doc,
          entities: doc.entities.map((e) => (e.id === hit.id ? mirrored : e)),
        });
        setSelectedId(mirrored.id);
        setCmdFeedback('Mirrored entity across vertical axis.');
      } else if (tool === 'offset') {
        const created = offsetEntity(hit, defaultOffsetMm);
        if (created) {
          commitDoc({ ...doc, entities: [...doc.entities, created] });
          setSelectedId(created.id);
          setCmdFeedback(`Offset entity by ${defaultOffsetMm} mm.`);
        } else {
          setCmdFeedback('Offset not supported for this entity type.');
        }
      } else {
        setSelectedId(hit.id);
        setCmdFeedback(`Selected ${hit.kind} on ${layerMap.get(hit.layerId)?.name ?? 'layer'}.`);
      }
    },
    [
      activeLayer,
      commitDoc,
      defaultOffsetMm,
      defaultWallMm,
      doc,
      draftPts,
      finishPolyline,
      layerMap,
      selectedEntity,
      selectedId,
      tool,
      unitScale,
    ],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === 'F8') {
        e.preventDefault();
        setOrtho((v) => !v);
        return;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        setOsnap((v) => !v);
        return;
      }
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === 'Escape') {
        setDraftPts([]);
        setSelectedId(null);
        setTool('select');
        setCmdFeedback('Cancelled.');
      } else if (e.key === 'Enter' && draftPts.length > 0) {
        e.preventDefault();
        finishPolyline(false);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        commitDoc({ ...doc, entities: doc.entities.filter((en) => en.id !== selectedId) });
        setSelectedId(null);
        setCmdFeedback('Deleted selected entity.');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commitDoc, doc, draftPts.length, finishPolyline, handleRedo, handleUndo, selectedId]);

  const handleExportDxf = useCallback(() => {
    const dxf = exportCadToDxf(doc, flat, itemsByRoom, showUnderlay);
    triggerDxfDownload(dxf, `${flat.title}-cad`);
    onNotify(`Exported DXF (${doc.entities.length} custom entities${showUnderlay ? ' + room plan' : ''}).`);
    setCmdFeedback('DXF exported.');
  }, [doc, flat, itemsByRoom, onNotify, showUnderlay]);

  const handleDxfFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseDxfSafely(String(reader.result ?? ''), doc.layers);
        setDxfPreview({ fileName: file.name, data: parsed });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid DXF file.';
        setCmdFeedback(msg);
        onNotify(msg);
      }
    };
    reader.readAsText(file);
  };

  const applyDxfImport = () => {
    if (!dxfPreview) return;
    const mergedLayers = [...doc.layers, ...dxfPreview.data.layers];
    const mergedEntities = [...doc.entities, ...dxfPreview.data.entities];
    commitDoc({
      ...doc,
      layers: mergedLayers,
      entities: mergedEntities,
    });
    onNotify(`Imported ${dxfPreview.data.entities.length} entities from ${dxfPreview.fileName}.`);
    setCmdFeedback(`Imported ${dxfPreview.data.entities.length} DXF entities.`);
    setDxfPreview(null);
    setTimeout(handleZoomExtents, 50);
  };

  const runCommand = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = cmdText.trim();
    if (!raw && draftPts.length > 0) {
      finishPolyline(false);
      return;
    }
    if (!raw) return;
    setCmdHistory((prev) => [raw, ...prev.slice(0, 29)]);
    setCmdHistIdx(-1);
    setCmdText('');

    const anchor = draftPts.length > 0 ? draftPts[draftPts.length - 1] : null;
    const parsed = parseCadCommandInput(raw, anchor);

    if (parsed.type === 'tool') {
      setTool(parsed.tool);
      setDraftPts([]);
      setCmdFeedback(`Tool: ${parsed.tool.toUpperCase()}`);
    } else if (parsed.type === 'action') {
      if (parsed.action === 'undo') handleUndo();
      else if (parsed.action === 'redo') handleRedo();
      else if (parsed.action === 'zoom_extents') handleZoomExtents();
      else if (parsed.action === 'export_dxf') handleExportDxf();
      else if (parsed.action === 'import_dxf') dxfInputRef.current?.click();
      else if (parsed.action === 'new_layer') setShowNewLayer(true);
      else if (parsed.action === 'finish') finishPolyline(false);
    } else if (parsed.type === 'point') {
      handlePlacePoint(parsed.point);
    } else if (parsed.type === 'distance') {
      if (tool === 'circle' && draftPts.length === 1) {
        const c = draftPts[0];
        handlePlacePoint({ x: c.x + Math.round(parsed.value), y: c.y });
      } else if ((tool === 'line' || tool === 'wall') && draftPts.length >= 1) {
        const a = draftPts[draftPts.length - 1];
        const ang = Math.atan2(cursorWorld.y - a.y, cursorWorld.x - a.x);
        handlePlacePoint({
          x: Math.round(a.x + Math.cos(ang) * parsed.value),
          y: Math.round(a.y + Math.sin(ang) * parsed.value),
        });
      } else if (tool === 'offset') {
        setDefaultOffsetMm(Math.max(10, Math.round(parsed.value)));
        setCmdFeedback(`Offset distance set to ${Math.round(parsed.value)} mm.`);
      } else if (tool === 'rotate' && selectedEntity) {
        const rotated = rotateEntity(selectedEntity, entityCenter(selectedEntity), parsed.value);
        commitDoc({
          ...doc,
          entities: doc.entities.map((en) => (en.id === selectedEntity.id ? rotated : en)),
        });
        setCmdFeedback(`Rotated entity by ${parsed.value}°.`);
      } else {
        setCmdFeedback(`Numeric value ${parsed.value} noted. Pick a start point first.`);
      }
    } else {
      setCmdFeedback(`Unknown command "${parsed.raw}". Try WALL, L, REC, C, A, M, CO, RO, MI, O, E, DIM, AREA, DXF, U, Z.`);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isPanning && panRef.current) {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const scale = Math.max(vbWidth / rect.width, vbHeight / rect.height);
      const dx = (e.clientX - panRef.current.x) * scale;
      const dy = (e.clientY - panRef.current.y) * scale;
      setView((v) => ({ ...v, cx: panRef.current!.cx - dx, cy: panRef.current!.cy - dy }));
      return;
    }
    const raw = clientToWorld(e.clientX, e.clientY);
    const snap = findSnapPoint(raw, doc.entities, doc.layers, {
      osnapEnabled: osnap,
      gridSnapMm: gridStepMm,
      orthoEnabled: ortho,
      polarEnabled: polar,
      anchorPoint: draftPts.length > 0 ? draftPts[draftPts.length - 1] : null,
      toleranceMm: Math.max(90, unitScale * 15),
      underlaySegments,
    });
    setCursorWorld(snap.point);
    setSnappedKind(snap.kind);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button === 2 || e.button === 1) {
      e.preventDefault();
      setIsPanning(true);
      panRef.current = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    if (e.button === 0) {
      handlePlacePoint(cursorWorld);
    }
  };

  const handlePointerUp = () => {
    setIsPanning(false);
    panRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    setView((v) => ({
      ...v,
      widthMm: Math.max(1800, Math.min(80000, v.widthMm * factor)),
    }));
  };

  const addLayer = () => {
    const clean = newLayerName.trim();
    if (!clean) return;
    const layer: CadLayer = {
      id: makeCadId('layer'),
      name: clean.toUpperCase().slice(0, 24),
      color: newLayerColor,
      lineWeight: 1.2,
      visible: true,
      locked: false,
    };
    commitDoc({ ...doc, layers: [...doc.layers, layer], activeLayerId: layer.id });
    setNewLayerName('');
    setShowNewLayer(false);
    setCmdFeedback(`Added layer ${layer.name}.`);
  };

  const updateSelectedEntity = (patch: Partial<CadEntity>) => {
    if (!selectedEntity) return;
    commitDoc({
      ...doc,
      entities: doc.entities.map((e) => (e.id === selectedEntity.id ? ({ ...e, ...patch } as CadEntity) : e)),
    });
  };

  const anchorPt = draftPts.length > 0 ? draftPts[draftPts.length - 1] : null;
  const liveDist = anchorPt ? Math.round(dist(anchorPt, cursorWorld)) : 0;
  const liveAng = anchorPt ? Math.round(angleDeg(anchorPt, cursorWorld)) : 0;
  const majorGrid = view.widthMm > 26000 ? 2000 : view.widthMm > 9000 ? 1000 : 500;
  const minorGrid = majorGrid / 5;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-[#FBF8F3] text-[#2B2623]">
      {/* Hidden DXF input */}
      <input
        ref={dxfInputRef}
        type="file"
        accept=".dxf,text/plain"
        className="hidden"
        onChange={handleDxfFileChange}
      />

      {/* Compact single-line CAD Action Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#E6DDD0] bg-[#FAF6F0] px-3 text-xs">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded border border-[#E6DDD0] bg-white px-2 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF] disabled:opacity-35"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo
          </button>
          <button
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded border border-[#E6DDD0] bg-white px-2 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF] disabled:opacity-35"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="h-3.5 w-3.5" />
            Redo
          </button>
          <span className="mx-1 h-4 w-px bg-[#E6DDD0]" />
          <button
            onClick={handleZoomExtents}
            className="h-7 whitespace-nowrap rounded border border-[#E6DDD0] bg-white px-2.5 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
          >
            Zoom Extents
          </button>
          <span className="ml-1 font-mono text-[11px] tabular-nums text-[#6B6259] whitespace-nowrap">
            Layer: <strong className="text-[#2B2623]">{activeLayer?.name}</strong>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            onClick={() => dxfInputRef.current?.click()}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded border border-[#E6DDD0] bg-white px-2.5 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
          >
            <Upload className="h-3.5 w-3.5" />
            Import DXF
          </button>
          <button
            onClick={handleExportDxf}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded border border-[#2B2623] bg-[#2B2623] px-2.5 text-[11px] font-medium text-[#FBF8F3] hover:bg-[#3F3833]"
          >
            <Download className="h-3.5 w-3.5" />
            Export DXF
          </button>
        </div>
      </div>

      {/* Main 3-column Drafting Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Rail: Tools & Layers */}
        {leftOpen && (
          <aside className="flex w-[248px] shrink-0 flex-col border-r border-[#E6DDD0] bg-[#FAF6F0] text-xs">
            <div className="flex-1 space-y-4 overflow-y-auto p-3">
              {TOOL_GROUPS.map((group) => (
                <div key={group.title} className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6B6259]">
                    {group.title}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = tool === item.id;
                      return (
                        <button
                          key={item.id}
                          onClick={() => {
                            setTool(item.id);
                            setDraftPts([]);
                            setCmdFeedback(`${item.label.toUpperCase()} (${item.alias})`);
                          }}
                          className={`flex items-center gap-1.5 rounded border px-2 py-1.5 text-left text-[11px] font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[#C25E2A]/50 bg-[#C25E2A]/12 text-[#C25E2A]'
                              : 'border-[#E6DDD0] bg-white text-[#4E463F] hover:border-[#C9BEB0] hover:text-[#2B2623]'
                          }`}
                          title={`${item.label} — type ${item.alias} in command bar`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Layers Panel */}
              <div className="space-y-2 border-t border-[#E6DDD0] pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6B6259]">
                    Layers ({doc.layers.length})
                  </span>
                  <button
                    onClick={() => setShowNewLayer((v) => !v)}
                    className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[#C25E2A] hover:underline"
                  >
                    <Plus className="h-3 w-3" />
                    New
                  </button>
                </div>

                {showNewLayer && (
                  <div className="space-y-1.5 rounded border border-[#E6DDD0] bg-white p-2">
                    <input
                      type="text"
                      value={newLayerName}
                      onChange={(e) => setNewLayerName(e.target.value)}
                      placeholder="e.g. A-LIGHT"
                      className="w-full rounded border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-mono text-[11px] text-[#2B2623] focus:border-[#C25E2A] focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        {LAYER_SWATCHES.slice(0, 6).map((sw) => (
                          <button
                            key={sw}
                            onClick={() => setNewLayerColor(sw)}
                            className={`h-4 w-4 rounded-sm border ${
                              newLayerColor === sw ? 'border-[#2B2623] ring-1 ring-[#2B2623]' : 'border-transparent'
                            }`}
                            style={{ backgroundColor: sw }}
                            aria-label={`Color ${sw}`}
                          />
                        ))}
                      </div>
                      <button
                        onClick={addLayer}
                        className="rounded bg-[#C25E2A] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#A94E20]"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-[#E6DDD0]/70 rounded border border-[#E6DDD0] bg-white">
                  {doc.layers.map((layer) => {
                    const isActive = layer.id === doc.activeLayerId;
                    const count = doc.entities.filter((e) => e.layerId === layer.id).length;
                    return (
                      <div
                        key={layer.id}
                        className={`flex h-9 items-center gap-1.5 px-2 text-[11px] ${
                          isActive ? 'bg-[#C25E2A]/8' : 'hover:bg-[#FAF6F0]'
                        }`}
                      >
                        <button
                          onClick={() => setDoc({ ...doc, activeLayerId: layer.id })}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-sm border border-black/15"
                            style={{ backgroundColor: layer.color }}
                          />
                          <span
                            className={`truncate font-mono ${
                              isActive ? 'font-semibold text-[#C25E2A]' : 'text-[#2B2623]'
                            }`}
                          >
                            {layer.name}
                          </span>
                          <span className="ml-auto font-mono text-[10px] tabular-nums text-[#9B8F80]">
                            {count}
                          </span>
                        </button>
                        <button
                          onClick={() =>
                            setDoc({
                              ...doc,
                              layers: doc.layers.map((l) =>
                                l.id === layer.id ? { ...l, visible: !l.visible } : l,
                              ),
                            })
                          }
                          className="rounded p-1 text-[#6B6259] hover:text-[#2B2623]"
                          title={layer.visible ? 'Hide layer' : 'Show layer'}
                        >
                          {layer.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3 opacity-45" />}
                        </button>
                        <button
                          onClick={() =>
                            setDoc({
                              ...doc,
                              layers: doc.layers.map((l) =>
                                l.id === layer.id ? { ...l, locked: !l.locked } : l,
                              ),
                            })
                          }
                          className="rounded p-1 text-[#6B6259] hover:text-[#2B2623]"
                          title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                        >
                          {layer.locked ? <Lock className="h-3 w-3 text-[#8C3B31]" /> : <Unlock className="h-3 w-3 opacity-60" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </aside>
        )}

        {/* Center Precision Drafting Canvas */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[#FBF8F3]">
          <svg
            ref={svgRef}
            className={`h-full w-full select-none ${isPanning ? 'cursor-grabbing' : 'cursor-crosshair'}`}
            viewBox={`${vbX} ${vbY} ${vbWidth} ${vbHeight}`}
            preserveAspectRatio="xMidYMid meet"
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            onDoubleClick={() => {
              if (tool === 'wall' || tool === 'dim_area') finishPolyline(false);
            }}
          >
            <defs>
              <pattern id="cad-grid-minor" width={minorGrid} height={minorGrid} patternUnits="userSpaceOnUse">
                <path
                  d={`M ${minorGrid} 0 L 0 0 0 ${minorGrid}`}
                  fill="none"
                  stroke="#E6DDD0"
                  strokeWidth={unitScale * 0.4}
                  opacity={0.45}
                />
              </pattern>
              <pattern id="cad-grid-major" width={majorGrid} height={majorGrid} patternUnits="userSpaceOnUse">
                <rect width={majorGrid} height={majorGrid} fill="url(#cad-grid-minor)" />
                <path
                  d={`M ${majorGrid} 0 L 0 0 0 ${majorGrid}`}
                  fill="none"
                  stroke="#D5C8B6"
                  strokeWidth={unitScale * 0.75}
                />
              </pattern>
            </defs>

            {showGrid && (
              <rect
                x={vbX - vbWidth}
                y={vbY - vbHeight}
                width={vbWidth * 3}
                height={vbHeight * 3}
                fill="url(#cad-grid-major)"
              />
            )}

            {/* World Origin Axis Marker */}
            <g opacity={0.45}>
              <line x1={-400} y1={0} x2={400} y2={0} stroke="#8C3B31" strokeWidth={unitScale * 1.1} />
              <line x1={0} y1={-400} x2={0} y2={400} stroke="#3D5C3A" strokeWidth={unitScale * 1.1} />
            </g>

            {/* Optional Plan Underlay from Simple Mode */}
            {showUnderlay && (
              <g opacity={0.38} pointerEvents="none">
                {flat.rooms.map((r) => {
                  const pts = r.polygon.map((p) => `${p.x + r.originXMm},${p.y + r.originYMm}`).join(' ');
                  const c = polygonCentroidCad(r.polygon);
                  return (
                    <g key={r.id}>
                      <polygon
                        points={pts}
                        fill="#EFE9DF"
                        fillOpacity={0.35}
                        stroke="#2B2623"
                        strokeWidth={flat.exteriorWallMm * 0.35}
                      />
                      <text
                        x={r.originXMm + c.x}
                        y={r.originYMm + c.y}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={unitScale * 14}
                        fill="#6B6259"
                        fontFamily="monospace"
                      >
                        {r.name}
                      </text>
                      {(itemsByRoom[r.id] ?? []).map((it) => (
                        <rect
                          key={it.id}
                          x={r.originXMm + it.xMm - it.widthMm / 2}
                          y={r.originYMm + it.yMm - it.depthMm / 2}
                          width={it.widthMm}
                          height={it.depthMm}
                          transform={`rotate(${it.rotationDeg} ${r.originXMm + it.xMm} ${r.originYMm + it.yMm})`}
                          fill="none"
                          stroke="#6B6259"
                          strokeWidth={unitScale * 0.7}
                          strokeDasharray={`${unitScale * 4} ${unitScale * 3}`}
                        />
                      ))}
                    </g>
                  );
                })}
              </g>
            )}

            {/* User CAD Entities */}
            {doc.entities.map((e) => {
              const layer = layerMap.get(e.layerId);
              if (!layer || !layer.visible) return null;
              const stroke = e.colorOverride ?? layer.color;
              const isSel = e.id === selectedId;
              const sw =
                e.kind === 'polyline' && e.isWall
                  ? Math.max(unitScale * 1.4, (e.thicknessMm ?? defaultWallMm) * 0.35)
                  : Math.max(unitScale * 0.9, layer.lineWeight * unitScale);
              const hiStroke = isSel ? '#C25E2A' : stroke;

              if (e.kind === 'line') {
                return (
                  <line
                    key={e.id}
                    x1={e.x1}
                    y1={e.y1}
                    x2={e.x2}
                    y2={e.y2}
                    stroke={hiStroke}
                    strokeWidth={sw}
                    strokeLinecap="round"
                  />
                );
              }
              if (e.kind === 'polyline') {
                const d = e.points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ') + (e.closed ? ' Z' : '');
                return (
                  <path
                    key={e.id}
                    d={d}
                    fill={e.closed && e.isWall ? '#EFE9DF' : 'none'}
                    fillOpacity={e.closed && e.isWall ? 0.28 : 0}
                    stroke={hiStroke}
                    strokeWidth={sw}
                    strokeLinejoin="miter"
                    strokeLinecap="round"
                  />
                );
              }
              if (e.kind === 'rect') {
                return (
                  <rect
                    key={e.id}
                    x={e.x}
                    y={e.y}
                    width={e.width}
                    height={e.height}
                    fill={e.isWall ? '#EFE9DF' : 'none'}
                    fillOpacity={e.isWall ? 0.25 : 0}
                    stroke={hiStroke}
                    strokeWidth={e.isWall ? Math.max(sw, (e.thicknessMm ?? defaultWallMm) * 0.35) : sw}
                  />
                );
              }
              if (e.kind === 'circle') {
                return (
                  <circle
                    key={e.id}
                    cx={e.cx}
                    cy={e.cy}
                    r={e.radius}
                    fill="none"
                    stroke={hiStroke}
                    strokeWidth={sw}
                  />
                );
              }
              if (e.kind === 'arc') {
                return (
                  <path
                    key={e.id}
                    d={describeArcPath(e.cx, e.cy, e.radius, e.startAngleDeg, e.endAngleDeg)}
                    fill="none"
                    stroke={hiStroke}
                    strokeWidth={sw}
                  />
                );
              }
              if (e.kind === 'dim_linear') {
                const len = dist({ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 });
                const mx = (e.x1 + e.x2) / 2;
                const my = (e.y1 + e.y2) / 2;
                return (
                  <g key={e.id}>
                    <line
                      x1={e.x1}
                      y1={e.y1}
                      x2={e.x2}
                      y2={e.y2}
                      stroke={hiStroke}
                      strokeWidth={Math.max(unitScale * 0.8, 1)}
                    />
                    <circle cx={e.x1} cy={e.y1} r={unitScale * 2.5} fill={hiStroke} />
                    <circle cx={e.x2} cy={e.y2} r={unitScale * 2.5} fill={hiStroke} />
                    <rect
                      x={mx - unitScale * 28}
                      y={my - unitScale * 9}
                      width={unitScale * 56}
                      height={unitScale * 18}
                      fill="#FBF8F3"
                      stroke={hiStroke}
                      strokeWidth={unitScale * 0.6}
                    />
                    <text
                      x={mx}
                      y={my}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={unitScale * 11}
                      fontFamily="monospace"
                      fill={hiStroke}
                    >
                      {formatLength(len, flat.displayUnit)}
                    </text>
                  </g>
                );
              }
              if (e.kind === 'dim_area') {
                const pts = e.points.map((p) => `${p.x},${p.y}`).join(' ');
                const c = polygonCentroidCad(e.points);
                return (
                  <g key={e.id}>
                    <polygon
                      points={pts}
                      fill="#C25E2A"
                      fillOpacity={0.08}
                      stroke={hiStroke}
                      strokeWidth={unitScale * 1}
                      strokeDasharray={`${unitScale * 6} ${unitScale * 3}`}
                    />
                    <text
                      x={c.x}
                      y={c.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={unitScale * 13}
                      fontFamily="monospace"
                      fontWeight={600}
                      fill={hiStroke}
                    >
                      {formatArea(polygonAreaSqmCad(e.points), flat.displayUnit)}
                    </text>
                  </g>
                );
              }
              return null;
            })}

            {/* Live Rubber-Band Draft Preview */}
            {draftPts.length > 0 && (
              <g pointerEvents="none">
                {tool === 'line' || tool === 'dim_linear' || tool === 'dim_aligned' || tool === 'move' || tool === 'copy' ? (
                  <line
                    x1={draftPts[0].x}
                    y1={draftPts[0].y}
                    x2={cursorWorld.x}
                    y2={cursorWorld.y}
                    stroke="#C25E2A"
                    strokeWidth={unitScale * 1.4}
                    strokeDasharray={`${unitScale * 6} ${unitScale * 3}`}
                  />
                ) : null}
                {(tool === 'wall' || tool === 'dim_area') && (
                  <path
                    d={
                      [...draftPts, cursorWorld]
                        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
                        .join(' ')
                    }
                    fill={tool === 'dim_area' ? '#C25E2A' : 'none'}
                    fillOpacity={tool === 'dim_area' ? 0.08 : 0}
                    stroke="#C25E2A"
                    strokeWidth={tool === 'wall' ? Math.max(unitScale * 1.8, defaultWallMm * 0.32) : unitScale * 1.2}
                    strokeDasharray={`${unitScale * 6} ${unitScale * 3}`}
                  />
                )}
                {tool === 'rect' && (
                  <rect
                    x={Math.min(draftPts[0].x, cursorWorld.x)}
                    y={Math.min(draftPts[0].y, cursorWorld.y)}
                    width={Math.abs(cursorWorld.x - draftPts[0].x)}
                    height={Math.abs(cursorWorld.y - draftPts[0].y)}
                    fill="none"
                    stroke="#C25E2A"
                    strokeWidth={unitScale * 1.4}
                    strokeDasharray={`${unitScale * 6} ${unitScale * 3}`}
                  />
                )}
                {tool === 'circle' && (
                  <circle
                    cx={draftPts[0].x}
                    cy={draftPts[0].y}
                    r={dist(draftPts[0], cursorWorld)}
                    fill="none"
                    stroke="#C25E2A"
                    strokeWidth={unitScale * 1.4}
                    strokeDasharray={`${unitScale * 6} ${unitScale * 3}`}
                  />
                )}
                {tool === 'arc' && draftPts.length >= 1 && (
                  <circle
                    cx={draftPts[0].x}
                    cy={draftPts[0].y}
                    r={dist(draftPts[0], draftPts[1] ?? cursorWorld)}
                    fill="none"
                    stroke="#C25E2A"
                    strokeWidth={unitScale * 1.1}
                    strokeDasharray={`${unitScale * 5} ${unitScale * 4}`}
                  />
                )}
                {/* Live length badge */}
                {anchorPt && liveDist > 0 && (
                  <text
                    x={(anchorPt.x + cursorWorld.x) / 2}
                    y={(anchorPt.y + cursorWorld.y) / 2 - unitScale * 10}
                    textAnchor="middle"
                    fontSize={unitScale * 12}
                    fontFamily="monospace"
                    fill="#C25E2A"
                  >
                    {liveDist} mm · {liveAng}°
                  </text>
                )}
              </g>
            )}

            {/* Subtle OSNAP Marker */}
            {osnap && snappedKind && snappedKind !== 'grid' && (
              <g pointerEvents="none">
                {snappedKind === 'endpoint' && (
                  <rect
                    x={cursorWorld.x - unitScale * 5}
                    y={cursorWorld.y - unitScale * 5}
                    width={unitScale * 10}
                    height={unitScale * 10}
                    fill="none"
                    stroke="#C25E2A"
                    strokeWidth={unitScale * 1.5}
                  />
                )}
                {snappedKind === 'midpoint' && (
                  <polygon
                    points={`${cursorWorld.x},${cursorWorld.y - unitScale * 6} ${cursorWorld.x - unitScale * 6},${cursorWorld.y + unitScale * 5} ${cursorWorld.x + unitScale * 6},${cursorWorld.y + unitScale * 5}`}
                    fill="none"
                    stroke="#3D5C3A"
                    strokeWidth={unitScale * 1.5}
                  />
                )}
                {(snappedKind === 'intersection' || snappedKind === 'perpendicular') && (
                  <circle
                    cx={cursorWorld.x}
                    cy={cursorWorld.y}
                    r={unitScale * 5.5}
                    fill="none"
                    stroke="#8C3B31"
                    strokeWidth={unitScale * 1.5}
                  />
                )}
              </g>
            )}

            {/* Precision Drafting Crosshairs */}
            <g pointerEvents="none" opacity={0.32}>
              <line
                x1={vbX - vbWidth}
                y1={cursorWorld.y}
                x2={vbX + vbWidth * 2}
                y2={cursorWorld.y}
                stroke="#2B2623"
                strokeWidth={unitScale * 0.5}
              />
              <line
                x1={cursorWorld.x}
                y1={vbY - vbHeight}
                x2={cursorWorld.x}
                y2={vbY + vbHeight * 2}
                stroke="#2B2623"
                strokeWidth={unitScale * 0.5}
              />
            </g>
          </svg>

          {/* Compact floating Drafting Aid Toggles */}
          <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-1 rounded border border-[#E6DDD0] bg-[#FAF6F0]/95 p-1 text-[10.5px]">
            {(
              [
                ['Ortho F8', ortho, () => setOrtho((v) => !v)],
                ['Polar', polar, () => setPolar((v) => !v)],
                ['OSNAP F3', osnap, () => setOsnap((v) => !v)],
                ['Grid', showGrid, () => setShowGrid((v) => !v)],
                ['Plan Underlay', showUnderlay, () => setShowUnderlay((v) => !v)],
              ] as const
            ).map(([label, active, onClick]) => (
              <button
                key={label}
                onClick={onClick}
                className={`rounded px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                  active ? 'bg-[#2B2623] text-[#FBF8F3]' : 'text-[#6B6259] hover:text-[#2B2623]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Numeric Cursor Coordinates (tabular-nums) */}
          <div className="pointer-events-none absolute bottom-3 right-3 rounded border border-[#E6DDD0] bg-[#FAF6F0]/95 px-2.5 py-1 font-mono text-[10.5px] tabular-nums text-[#2B2623]">
            X {Math.round(cursorWorld.x)} · Y {Math.round(cursorWorld.y)} mm
            {snappedKind && snappedKind !== 'grid' ? ` · ${snappedKind}` : ''}
          </div>
        </div>

        {/* Right Rail: Context-Sensitive Properties Inspector */}
        {rightOpen && (
          <aside className="w-[268px] shrink-0 space-y-4 overflow-y-auto border-l border-[#E6DDD0] bg-[#FAF6F0] p-3.5 text-xs">
            <div className="border-b border-[#E6DDD0] pb-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6B6259]">
                Properties
              </div>
              <div className="mt-0.5 text-xs font-semibold text-[#2B2623]">
                {selectedEntity ? selectedEntity.kind.replace('_', ' ').toUpperCase() : 'Drafting Defaults'}
              </div>
            </div>

            {!selectedEntity ? (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#6B6259]">Default Wall Thickness (mm)</span>
                  <input
                    type="number"
                    min={40}
                    max={600}
                    step={10}
                    value={defaultWallMm}
                    onChange={(e) => setDefaultWallMm(Math.max(40, Number(e.target.value) || 200))}
                    className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 font-mono tabular-nums text-[#2B2623]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#6B6259]">Grid Snap Increment (mm)</span>
                  <select
                    value={gridStepMm}
                    onChange={(e) => setGridStepMm(Number(e.target.value))}
                    className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 font-mono tabular-nums text-[#2B2623]"
                  >
                    <option value={0}>Off (free)</option>
                    <option value={25}>25 mm</option>
                    <option value={50}>50 mm</option>
                    <option value={100}>100 mm</option>
                    <option value={250}>250 mm</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#6B6259]">Default Offset Distance (mm)</span>
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    step={50}
                    value={defaultOffsetMm}
                    onChange={(e) => setDefaultOffsetMm(Math.max(10, Number(e.target.value) || 200))}
                    className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 font-mono tabular-nums text-[#2B2623]"
                  />
                </label>
                <div className="rounded border border-dashed border-[#D8CCB8] bg-white/70 p-2.5 text-[11px] leading-relaxed text-[#6B6259]">
                  {doc.entities.length === 0
                    ? 'No custom CAD geometry yet — pick Wall Polyline or type WALL in the command bar below.'
                    : `${doc.entities.length} drafting entit${doc.entities.length === 1 ? 'y' : 'ies'} across ${doc.layers.length} layers. Click any object to inspect or convert closed walls into Studio rooms.`}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[#6B6259]">Layer</span>
                  <select
                    value={selectedEntity.layerId}
                    onChange={(e) => updateSelectedEntity({ layerId: e.target.value })}
                    className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 font-mono text-[11px] text-[#2B2623]"
                  >
                    {doc.layers.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2 rounded border border-[#E6DDD0] bg-white p-2 font-mono text-[11px] tabular-nums">
                  <div>
                    <div className="text-[9.5px] text-[#6B6259]">Length</div>
                    <div className="font-medium text-[#2B2623]">
                      {formatLength(entityLengthMm(selectedEntity), flat.displayUnit)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9.5px] text-[#6B6259]">Area</div>
                    <div className="font-medium text-[#2B2623]">
                      {entityAreaSqm(selectedEntity) !== null
                        ? formatArea(entityAreaSqm(selectedEntity)!, flat.displayUnit)
                        : '—'}
                    </div>
                  </div>
                </div>

                {selectedEntity.kind === 'line' && (
                  <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                    {(['x1', 'y1', 'x2', 'y2'] as const).map((k) => (
                      <label key={k} className="space-y-0.5">
                        <span className="text-[10px] uppercase text-[#6B6259]">{k} (mm)</span>
                        <input
                          type="number"
                          value={selectedEntity[k]}
                          onChange={(e) => updateSelectedEntity({ [k]: Math.round(Number(e.target.value) || 0) })}
                          className="w-full rounded border border-[#E6DDD0] bg-white px-1.5 py-1 text-[#2B2623]"
                        />
                      </label>
                    ))}
                  </div>
                )}

                {selectedEntity.kind === 'circle' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] text-[#6B6259]">Radius (mm)</span>
                    <input
                      type="number"
                      min={10}
                      value={selectedEntity.radius}
                      onChange={(e) => updateSelectedEntity({ radius: Math.max(10, Math.round(Number(e.target.value) || 100)) })}
                      className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 font-mono tabular-nums text-[#2B2623]"
                    />
                  </label>
                )}

                {(selectedEntity.kind === 'polyline' || selectedEntity.kind === 'rect') && (
                  <div className="space-y-2 border-t border-[#E6DDD0] pt-2.5">
                    {selectedEntity.kind === 'polyline' && (
                      <label className="flex items-center justify-between text-[11px]">
                        <span className="text-[#4E463F]">Closed loop</span>
                        <input
                          type="checkbox"
                          checked={selectedEntity.closed}
                          onChange={(e) => updateSelectedEntity({ closed: e.target.checked })}
                          className="accent-[#C25E2A]"
                        />
                      </label>
                    )}
                    <label className="flex items-center justify-between text-[11px]">
                      <span className="text-[#4E463F]">Wall thickness (mm)</span>
                      <input
                        type="number"
                        min={40}
                        max={600}
                        step={10}
                        value={selectedEntity.thicknessMm ?? defaultWallMm}
                        onChange={(e) =>
                          updateSelectedEntity({
                            isWall: true,
                            thicknessMm: Math.max(40, Number(e.target.value) || 200),
                          })
                        }
                        className="w-20 rounded border border-[#E6DDD0] bg-white px-1.5 py-0.5 text-right font-mono tabular-nums text-[#2B2623]"
                      />
                    </label>

                    {(selectedEntity.kind === 'rect' || (selectedEntity.kind === 'polyline' && selectedEntity.closed && selectedEntity.points.length >= 3)) && (
                      <div className="space-y-1.5 border-t border-[#E6DDD0] pt-2.5">
                        <div className="text-[10.5px] font-medium text-[#2B2623]">Sync to Simple Studio</div>
                        <input
                          type="text"
                          value={convertRoomName}
                          onChange={(e) => setConvertRoomName(e.target.value)}
                          placeholder="Room name"
                          className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 text-[11px] text-[#2B2623]"
                        />
                        <select
                          value={convertRoomType}
                          onChange={(e) => setConvertRoomType(e.target.value as RoomType)}
                          className="w-full rounded border border-[#E6DDD0] bg-white px-2 py-1 text-[11px] text-[#2B2623]"
                        >
                          {(Object.keys(ROOM_TYPE_LABELS) as RoomType[]).map((rt) => (
                            <option key={rt} value={rt}>{ROOM_TYPE_LABELS[rt]}</option>
                          ))}
                        </select>
                        <button
                          onClick={() => {
                            const created = cadEntityToStudioRoom(
                              selectedEntity as CadPolylineEntity | CadRectEntity,
                              convertRoomName,
                              convertRoomType,
                            );
                            if (created) {
                              onAddRoomFromCad(created);
                              setCmdFeedback(`Converted to Studio room "${created.name}".`);
                            }
                          }}
                          className="w-full rounded bg-[#C25E2A] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#A94E20]"
                        >
                          Add as Studio Room
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex gap-1.5 border-t border-[#E6DDD0] pt-2.5">
                  <button
                    onClick={() => {
                      const rotated = rotateEntity(selectedEntity, entityCenter(selectedEntity), 45);
                      commitDoc({
                        ...doc,
                        entities: doc.entities.map((e) => (e.id === selectedEntity.id ? rotated : e)),
                      });
                    }}
                    className="flex-1 rounded border border-[#E6DDD0] bg-white py-1 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                  >
                    +45°
                  </button>
                  <button
                    onClick={() => {
                      const mirrored = mirrorEntity(selectedEntity, entityCenter(selectedEntity), 'vertical');
                      commitDoc({
                        ...doc,
                        entities: doc.entities.map((e) => (e.id === selectedEntity.id ? mirrored : e)),
                      });
                    }}
                    className="flex-1 rounded border border-[#E6DDD0] bg-white py-1 text-[11px] font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                  >
                    Mirror
                  </button>
                  <button
                    onClick={() => {
                      commitDoc({ ...doc, entities: doc.entities.filter((e) => e.id !== selectedEntity.id) });
                      setSelectedId(null);
                    }}
                    className="rounded border border-[#DFC2BC] bg-[#EFE1DE] px-2.5 py-1 text-[11px] font-medium text-[#8C3B31] hover:bg-[#E7D1CC]"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Single Clean Command Line Bar (no fake telemetry) */}
      <form
        onSubmit={runCommand}
        className="flex h-10 shrink-0 items-center gap-2 border-t border-[#E6DDD0] bg-[#FAF6F0] px-3"
      >
        <span className="shrink-0 font-mono text-[11px] font-semibold text-[#C25E2A]">
          Command:
        </span>
        <input
          ref={cmdInputRef}
          type="text"
          value={cmdText}
          onChange={(e) => setCmdText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
              e.preventDefault();
              const next = Math.min(cmdHistory.length - 1, cmdHistIdx + 1);
              setCmdHistIdx(next);
              setCmdText(cmdHistory[next]);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              const next = cmdHistIdx - 1;
              setCmdHistIdx(next);
              setCmdText(next >= 0 ? cmdHistory[next] : '');
            }
          }}
          placeholder="WALL, L, REC, C, A, M, CO, RO, MI, O, E, DIM, AREA, DXF, U, Z  or  @2400,0"
          className="min-w-0 flex-1 bg-transparent font-mono text-xs text-[#2B2623] placeholder:text-[#9B8F80] focus:outline-none"
        />
        <span className="hidden max-w-[42%] truncate font-mono text-[10.5px] text-[#6B6259] md:inline">
          {cmdFeedback}
        </span>
      </form>

      {/* Safe DXF Import Preview Modal */}
      {dxfPreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
          onClick={() => setDxfPreview(null)}
        >
          <div
            className="w-full max-w-md space-y-3 rounded-lg border border-[#E6DDD0] bg-[#FAF6F0] p-5 text-xs shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E6DDD0] pb-2.5">
              <h3 className="font-display text-sm font-semibold text-[#2B2623]">
                Import DXF — {dxfPreview.fileName}
              </h3>
              <button onClick={() => setDxfPreview(null)} className="text-[#6B6259] hover:text-[#2B2623]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 rounded border border-[#E6DDD0] bg-white p-3 font-mono text-[11px] tabular-nums">
              <div>
                <div className="text-[#6B6259]">Entities ready</div>
                <div className="text-sm font-semibold text-[#2B2623]">
                  {dxfPreview.data.entities.length}
                </div>
              </div>
              <div>
                <div className="text-[#6B6259]">New layers</div>
                <div className="text-sm font-semibold text-[#2B2623]">
                  {dxfPreview.data.layers.length}
                </div>
              </div>
            </div>
            {dxfPreview.data.warnings.length > 0 && (
              <div className="space-y-1 rounded border border-[#E6CE9E] bg-[#FAF1DF] p-2.5 text-[11px] text-[#7D531A]">
                {dxfPreview.data.warnings.map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setDxfPreview(null)}
                className="rounded border border-[#E6DDD0] bg-white px-3 py-1.5 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
              >
                Cancel
              </button>
              <button
                onClick={applyDxfImport}
                disabled={dxfPreview.data.entities.length === 0}
                className="rounded bg-[#C25E2A] px-3.5 py-1.5 font-medium text-white hover:bg-[#A94E20] disabled:opacity-45"
              >
                Import Entities
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
