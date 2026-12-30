import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minus, Plus, Trash2, X } from 'lucide-react';
import type {
  AreaMode,
  CatalogItemDef,
  DisplayUnit,
  FurnitureItem,
  GeometryDiagnostics,
  Opening,
  OpeningType,
  Point,
  Room,
} from '../types/plan.ts';
import {
  formatArea,
  formatDimsWDH,
  formatLength,
  formatLengthShort,
  getClearInteriorPolygon,
  getItemFootprintSqm,
  getOpeningGeometry,
  getOuterWallPolygon,
  polygonBounds,
} from '../lib/geometry.ts';
import { projectPointToNearestWall } from '../lib/scan-parsers.ts';
import { getDefaultHeightForType } from '../lib/catalog.ts';
import { FixtureCadSymbol, FurnitureCadSymbol } from './CadSymbols.tsx';

export type CanvasTool = 'select' | 'vertex';

interface FloorPlanCanvasProps {
  rooms: Room[];
  activeRoomId: string;
  itemsByRoom: Record<string, FurnitureItem[]>;
  exteriorWallMm: number;
  interiorWallMm: number;
  areaMode: AreaMode;
  displayUnit: DisplayUnit;
  diagnostics?: GeometryDiagnostics | null;
  interactive?: boolean;
  showDimensions?: boolean;
  showRoomLabels?: boolean;
  showItemDims?: boolean;
  showConflicts?: boolean;
  tintFloor?: boolean;
  monochromePrint?: boolean;
  catalog?: CatalogItemDef[];
  selectedItemId?: string | null;
  selectedOpeningId?: string | null;
  openingPlacement?: { type: OpeningType; widthMm: number } | null;
  wallExposureMap?: Record<string, 'open_space' | 'balcony' | 'interior'> | null;
  flaggedRoomIds?: string[] | null;
  tool?: CanvasTool;
  snapMm?: number;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  onSelectItem?: (itemId: string | null) => void;
  onSelectOpening?: (openingId: string | null) => void;
  onSelectRoom?: (roomId: string) => void;
  onUpdateItem?: (roomId: string, itemId: string, patch: Partial<FurnitureItem>) => void;
  onUpdateOpening?: (roomId: string, openingId: string, patch: Partial<Opening>) => void;
  onDeleteOpening?: (roomId: string, openingId: string) => void;
  onUpdateVertex?: (roomId: string, index: number, pt: Point) => void;
  onWallClick?: (roomId: string, wallIndex: number, ratio: number) => void;
  className?: string;
}

function polyPath(pts: Point[]): string {
  if (pts.length === 0) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') + ' Z';
}

function renderOpening(
  clearPoly: Point[],
  outerPoly: Point[],
  opening: Opening,
  strokeWidth: number,
  wallColor: string,
  opts?: { ghost?: boolean; highlighted?: boolean; selected?: boolean },
) {
  const gCenter = getOpeningGeometry(clearPoly, opening);
  const gOuter = getOpeningGeometry(outerPoly, opening);
  const midCenter = gCenter.center;
  const midOuter = gOuter.center;
  const hw = gCenter.widthMm / 2;

  const angleRad = (gCenter.angleDeg * Math.PI) / 180;
  const tx = Math.cos(angleRad);
  const ty = Math.sin(angleRad);

  const c1 = { x: midCenter.x - tx * hw, y: midCenter.y - ty * hw };
  const c2 = { x: midCenter.x + tx * hw, y: midCenter.y + ty * hw };
  const o1 = { x: midOuter.x - tx * hw, y: midOuter.y - ty * hw };
  const o2 = { x: midOuter.x + tx * hw, y: midOuter.y + ty * hw };

  // Clean white mask cutting the solid poché wall
  const gapPoly = [c1, c2, o2, o1];
  const inkColor = opts?.selected || opts?.highlighted || opts?.ghost ? '#C25E2A' : wallColor;
  const groupOpacity = opts?.ghost ? 0.72 : 1;

  if (opening.type === 'window') {
    // Double parallel glass lines between inner and outer wall edges
    const w1a = { x: c1.x * 0.62 + o1.x * 0.38, y: c1.y * 0.62 + o1.y * 0.38 };
    const w1b = { x: c2.x * 0.62 + o2.x * 0.38, y: c2.y * 0.62 + o2.y * 0.38 };
    const w2a = { x: c1.x * 0.38 + o1.x * 0.62, y: c1.y * 0.38 + o1.y * 0.62 };
    const w2b = { x: c2.x * 0.38 + o2.x * 0.62, y: c2.y * 0.38 + o2.y * 0.62 };
    return (
      <g key={opening.id} opacity={groupOpacity}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill={opts?.ghost ? '#FCEEE7' : '#FFFFFF'} />
        <line x1={c1.x} y1={c1.y} x2={c2.x} y2={c2.y} stroke={inkColor} strokeWidth={strokeWidth * 0.65} />
        <line x1={o1.x} y1={o1.y} x2={o2.x} y2={o2.y} stroke={inkColor} strokeWidth={strokeWidth * 0.65} />
        <line x1={w1a.x} y1={w1a.y} x2={w1b.x} y2={w1b.y} stroke={inkColor} strokeWidth={strokeWidth * 0.5} />
        <line x1={w2a.x} y1={w2a.y} x2={w2b.x} y2={w2b.y} stroke={inkColor} strokeWidth={strokeWidth * 0.5} />
        {(opts?.selected || opts?.highlighted) && (
          <polygon
            points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke="#C25E2A"
            strokeWidth={strokeWidth * 1.1}
          />
        )}
      </g>
    );
  }

  if (opening.type === 'door_sliding') {
    return (
      <g key={opening.id} opacity={groupOpacity}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill={opts?.ghost ? '#FCEEE7' : '#FFFFFF'} />
        <line x1={c1.x} y1={c1.y} x2={midCenter.x} y2={midCenter.y} stroke={inkColor} strokeWidth={strokeWidth * 0.85} />
        <line x1={midOuter.x} y1={midOuter.y} x2={o2.x} y2={o2.y} stroke={inkColor} strokeWidth={strokeWidth * 0.85} />
        {(opts?.selected || opts?.highlighted) && (
          <polygon
            points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke="#C25E2A"
            strokeWidth={strokeWidth * 1.1}
          />
        )}
      </g>
    );
  }

  const dir = opening.swingInward ? 1 : -1;
  const nx = gCenter.nx * dir;
  const ny = gCenter.ny * dir;
  const base1 = opening.swingInward ? c1 : o1;
  const base2 = opening.swingInward ? c2 : o2;

  if (opening.type === 'door_double') {
    const r = gCenter.widthMm / 2;
    const mid = opening.swingInward ? midCenter : midOuter;
    const tip1 = { x: base1.x + nx * r, y: base1.y + ny * r };
    const tip2 = { x: base2.x + nx * r, y: base2.y + ny * r };
    const sweep1 = (tip1.x - base1.x) * (mid.y - base1.y) - (tip1.y - base1.y) * (mid.x - base1.x) > 0 ? 1 : 0;
    const sweep2 = (tip2.x - base2.x) * (mid.y - base2.y) - (tip2.y - base2.y) * (mid.x - base2.x) > 0 ? 1 : 0;
    return (
      <g key={opening.id} opacity={groupOpacity}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill={opts?.ghost ? '#FCEEE7' : '#FFFFFF'} />
        <line x1={base1.x} y1={base1.y} x2={tip1.x} y2={tip1.y} stroke={inkColor} strokeWidth={strokeWidth * 0.8} />
        <path
          d={`M ${tip1.x} ${tip1.y} A ${r} ${r} 0 0 ${sweep1} ${mid.x} ${mid.y}`}
          fill="none"
          stroke={inkColor}
          strokeWidth={strokeWidth * 0.45}
          strokeOpacity={0.65}
        />
        <line x1={base2.x} y1={base2.y} x2={tip2.x} y2={tip2.y} stroke={inkColor} strokeWidth={strokeWidth * 0.8} />
        <path
          d={`M ${tip2.x} ${tip2.y} A ${r} ${r} 0 0 ${sweep2} ${mid.x} ${mid.y}`}
          fill="none"
          stroke={inkColor}
          strokeWidth={strokeWidth * 0.45}
          strokeOpacity={0.65}
        />
        {(opts?.selected || opts?.highlighted) && (
          <polygon
            points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke="#C25E2A"
            strokeWidth={strokeWidth * 1.1}
          />
        )}
      </g>
    );
  }

  // Single swing door
  const hinge = opening.hingeSide === 'start' ? base1 : base2;
  const latch = opening.hingeSide === 'start' ? base2 : base1;
  const r = gCenter.widthMm;
  const tip = { x: hinge.x + nx * r, y: hinge.y + ny * r };
  const cross = (tip.x - hinge.x) * (latch.y - hinge.y) - (tip.y - hinge.y) * (latch.x - hinge.x);
  const sweep = cross > 0 ? 1 : 0;

  return (
    <g key={opening.id} opacity={groupOpacity}>
      <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill={opts?.ghost ? '#FCEEE7' : '#FFFFFF'} />
      <line x1={hinge.x} y1={hinge.y} x2={tip.x} y2={tip.y} stroke={inkColor} strokeWidth={strokeWidth * 0.85} />
      <path
        d={`M ${tip.x} ${tip.y} A ${r} ${r} 0 0 ${sweep} ${latch.x} ${latch.y}`}
        fill="none"
        stroke={inkColor}
        strokeWidth={strokeWidth * 0.45}
        strokeOpacity={0.65}
      />
      {(opts?.selected || opts?.highlighted) && (
        <polygon
          points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')}
          fill="none"
          stroke="#C25E2A"
          strokeWidth={strokeWidth * 1.1}
        />
      )}
    </g>
  );
}

export function FloorPlanCanvas({
  rooms,
  activeRoomId,
  itemsByRoom,
  exteriorWallMm,
  interiorWallMm,
  areaMode,
  displayUnit,
  diagnostics,
  interactive = false,
  showDimensions = false,
  showRoomLabels = false,
  showItemDims = false,
  showConflicts = true,
  tintFloor = false,
  monochromePrint = false,
  catalog,
  selectedItemId = null,
  selectedOpeningId = null,
  openingPlacement = null,
  wallExposureMap = null,
  flaggedRoomIds = null,
  tool = 'select',
  snapMm = 50,
  svgRef: externalSvgRef,
  onSelectItem,
  onSelectOpening,
  onSelectRoom,
  onUpdateItem,
  onUpdateOpening,
  onDeleteOpening,
  onUpdateVertex,
  onWallClick,
  className = '',
}: FloorPlanCanvasProps) {
  const internalRef = useRef<SVGSVGElement | null>(null);
  const svgRef = externalSvgRef ?? internalRef;
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Zoom & pan viewport state (never mutates room geometry)
  const [zoom, setZoom] = useState(1);
  const [panMm, setPanMm] = useState<Point>({ x: 0, y: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);

  // Opening hover & ghost preview state
  const [hoveredOpeningId, setHoveredOpeningId] = useState<string | null>(null);
  const [ghostWall, setGhostWall] = useState<{
    roomId: string;
    wallIndex: number;
    ratio: number;
    cornerDistMm: number;
    wallLenMm: number;
  } | null>(null);

  // Hover tooltip state for furniture W×D×H + footprint readout
  const [hovered, setHovered] = useState<{
    item: FurnitureItem;
    roomCeilingMm: number;
    x: number;
    y: number;
  } | null>(null);

  const [dragState, setDragState] = useState<
    | {
        mode: 'move';
        roomId: string;
        itemId: string;
        startPointer: Point;
        startItem: Point;
      }
    | {
        mode: 'rotate';
        roomId: string;
        itemId: string;
        center: Point;
      }
    | {
        mode: 'vertex';
        roomId: string;
        index: number;
      }
    | {
        mode: 'opening';
        roomId: string;
        openingId: string;
        startClient: Point;
        moved: boolean;
      }
    | {
        mode: 'pan';
        startClient: Point;
        startPan: Point;
        moved: boolean;
        button: number;
      }
    | null
  >(null);

  const conflictItemIds = useMemo(() => {
    const s = new Set<string>();
    if (showConflicts && !monochromePrint && diagnostics) {
      for (const issue of diagnostics.issues) {
        for (const id of issue.itemIds) s.add(id);
      }
    }
    return s;
  }, [diagnostics, monochromePrint, showConflicts]);

  // Compute combined world bounding box and areaMode-matched dimension chain bounds
  const { baseViewBox, flatBounds, dimBounds, dimModeLabel } = useMemo(() => {
    const allOuterPts: Point[] = [];
    for (const room of rooms) {
      const outer = getOuterWallPolygon(room, exteriorWallMm, interiorWallMm);
      for (const p of outer) {
        allOuterPts.push({ x: p.x + room.originXMm, y: p.y + room.originYMm });
      }
    }
    if (allOuterPts.length === 0) {
      const fallback = { minX: 0, maxX: 5000, minY: 0, maxY: 4000, width: 5000, height: 4000 };
      return {
        baseViewBox: { x: 0, y: 0, w: 5000, h: 4000 },
        flatBounds: fallback,
        dimBounds: fallback,
        dimModeLabel: '',
      };
    }
    const outerB = polygonBounds(allOuterPts);
    let measuredB = outerB;
    let modeLabel = 'ext.';
    if (rooms.length === 1) {
      const r = rooms[0];
      const targetPoly =
        areaMode === 'clear'
          ? getClearInteriorPolygon(r, exteriorWallMm, interiorWallMm)
          : r.polygon;
      measuredB = polygonBounds(
        targetPoly.map((p) => ({ x: p.x + r.originXMm, y: p.y + r.originYMm })),
      );
      modeLabel = areaMode === 'clear' ? 'clear' : 'centre';
    }
    const pad = showDimensions ? (rooms.length > 1 ? 960 : 820) : 340;
    return {
      flatBounds: outerB,
      dimBounds: measuredB,
      dimModeLabel: modeLabel,
      baseViewBox: {
        x: outerB.minX - pad,
        y: outerB.minY - pad,
        w: Math.max(1200, outerB.width + pad * 2),
        h: Math.max(1200, outerB.height + pad * 2),
      },
    };
  }, [areaMode, exteriorWallMm, interiorWallMm, rooms, showDimensions]);

  // Apply zoom & pan to produce crisp vector viewBox
  const viewBox = useMemo(() => {
    const w = baseViewBox.w / zoom;
    const h = baseViewBox.h / zoom;
    const cx = baseViewBox.x + baseViewBox.w / 2 + panMm.x;
    const cy = baseViewBox.y + baseViewBox.h / 2 + panMm.y;
    return {
      x: cx - w / 2,
      y: cy - h / 2,
      w,
      h,
    };
  }, [baseViewBox, panMm.x, panMm.y, zoom]);

  const resetViewport = useCallback(() => {
    setZoom(1);
    setPanMm({ x: 0, y: 0 });
  }, []);

  // Track Space key for safe panning (never overrides right-click)
  useEffect(() => {
    if (!interactive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') setSpaceHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [interactive]);

  // Cursor-anchored mouse-wheel zoom (non-passive listener)
  useEffect(() => {
    if (!interactive) return;
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const svgEl = svgRef.current;
      let cursorBefore: Point | null = null;
      if (svgEl) {
        const pt = svgEl.createSVGPoint();
        pt.x = e.clientX;
        pt.y = e.clientY;
        const ctm = svgEl.getScreenCTM();
        if (ctm) {
          const transformed = pt.matrixTransform(ctm.inverse());
          cursorBefore = { x: transformed.x, y: transformed.y };
        }
      }
      setZoom((prevZoom) => {
        const nextZoom = Math.max(0.4, Math.min(3.5, prevZoom * factor));
        if (cursorBefore && nextZoom !== prevZoom) {
          const ratio = prevZoom / nextZoom;
          setPanMm((prevPan) => {
            const oldCx = baseViewBox.x + baseViewBox.w / 2 + prevPan.x;
            const oldCy = baseViewBox.y + baseViewBox.h / 2 + prevPan.y;
            const newCx = cursorBefore!.x + (oldCx - cursorBefore!.x) * ratio;
            const newCy = cursorBefore!.y + (oldCy - cursorBefore!.y) * ratio;
            return {
              x: newCx - (baseViewBox.x + baseViewBox.w / 2),
              y: newCy - (baseViewBox.y + baseViewBox.h / 2),
            };
          });
        }
        return nextZoom;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [baseViewBox, interactive, svgRef]);

  // Stroke scales relative to base viewBox so architectural line weights stay consistent
  const baseStroke = Math.max(12, Math.min(30, baseViewBox.w * 0.0032));
  const wallColor = monochromePrint ? '#111827' : '#3A342F';
  const strokeInk = monochromePrint ? '#111827' : '#2B2623';
  const dimFontSize = Math.max(105, Math.min(280, baseViewBox.w * 0.02));

  function clientToWorld(clientX: number, clientY: number): Point {
    const el = svgRef.current;
    if (!el) return { x: 0, y: 0 };
    const pt = el.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = el.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const transformed = pt.matrixTransform(ctm.inverse());
    return { x: transformed.x, y: transformed.y };
  }

  function snap(v: number): number {
    return snapMm > 0 ? Math.round(v / snapMm) * snapMm : Math.round(v);
  }

  function worldToContainerPx(worldPt: Point): Point | null {
    const svgEl = svgRef.current;
    const containerEl = containerRef.current;
    if (!svgEl || !containerEl) return null;
    const ctm = svgEl.getScreenCTM();
    if (!ctm) return null;
    const pt = svgEl.createSVGPoint();
    pt.x = worldPt.x;
    pt.y = worldPt.y;
    const screenPt = pt.matrixTransform(ctm);
    const rect = containerEl.getBoundingClientRect();
    return { x: screenPt.x - rect.left, y: screenPt.y - rect.top };
  }

  function findClampedWallSnap(room: Room, localPt: Point, openingWidthMm: number) {
    const proj = projectPointToNearestWall(localPt, room.polygon);
    const minMarginMm = Math.min(proj.wallLenMm * 0.44, openingWidthMm / 2 + 40);
    const rawDistMm = proj.offsetRatio * proj.wallLenMm;
    const snappedDistMm = snap(rawDistMm);
    const clampedDistMm = Math.max(
      minMarginMm,
      Math.min(proj.wallLenMm - minMarginMm, snappedDistMm),
    );
    const ratio = proj.wallLenMm > 0 ? clampedDistMm / proj.wallLenMm : 0.5;
    return {
      wallIndex: proj.wallIndex,
      ratio: Number(ratio.toFixed(4)),
      distanceMm: proj.distanceMm,
      cornerDistMm: Math.round(clampedDistMm),
      wallLenMm: Math.round(proj.wallLenMm),
    };
  }

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (hovered && !dragState) {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        setHovered((prev) =>
          prev
            ? { ...prev, x: e.clientX - rect.left, y: e.clientY - rect.top }
            : null,
        );
      }
    }

    // Interactive wall hover preview when placing a door or window
    if (interactive && openingPlacement && !dragState) {
      const world = clientToWorld(e.clientX, e.clientY);
      const targetRooms =
        rooms.length > 1 ? rooms : rooms.filter((r) => r.id === activeRoomId || true);
      let best: {
        roomId: string;
        wallIndex: number;
        ratio: number;
        cornerDistMm: number;
        wallLenMm: number;
        dist: number;
      } | null = null;
      for (const r of targetRooms) {
        const local = { x: world.x - r.originXMm, y: world.y - r.originYMm };
        const snapRes = findClampedWallSnap(r, local, openingPlacement.widthMm);
        if (!best || snapRes.distanceMm < best.dist) {
          best = {
            roomId: r.id,
            wallIndex: snapRes.wallIndex,
            ratio: snapRes.ratio,
            cornerDistMm: snapRes.cornerDistMm,
            wallLenMm: snapRes.wallLenMm,
            dist: snapRes.distanceMm,
          };
        }
      }
      if (best && best.dist < Math.max(650, exteriorWallMm * 3)) {
        setGhostWall({
          roomId: best.roomId,
          wallIndex: best.wallIndex,
          ratio: best.ratio,
          cornerDistMm: best.cornerDistMm,
          wallLenMm: best.wallLenMm,
        });
      } else {
        setGhostWall(null);
      }
      return;
    }

    if (!dragState || !interactive) return;
    if (dragState.mode === 'pan') {
      const el = svgRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const scaleX = viewBox.w / Math.max(1, rect.width);
      const scaleY = viewBox.h / Math.max(1, rect.height);
      const dxPx = e.clientX - dragState.startClient.x;
      const dyPx = e.clientY - dragState.startClient.y;
      setPanMm({
        x: dragState.startPan.x - dxPx * scaleX,
        y: dragState.startPan.y - dyPx * scaleY,
      });
      if (!dragState.moved && (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3)) {
        setDragState({ ...dragState, moved: true });
      }
      return;
    }

    const world = clientToWorld(e.clientX, e.clientY);
    const room = rooms.find((r) => r.id === dragState.roomId);
    if (!room) return;

    if (dragState.mode === 'opening' && onUpdateOpening) {
      const dxPx = e.clientX - dragState.startClient.x;
      const dyPx = e.clientY - dragState.startClient.y;
      const moved = dragState.moved || Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3;
      if (moved) {
        const opening = room.openings.find((o) => o.id === dragState.openingId);
        if (opening) {
          const local = { x: world.x - room.originXMm, y: world.y - room.originYMm };
          const snapRes = findClampedWallSnap(room, local, opening.widthMm);
          onUpdateOpening(room.id, opening.id, {
            wallIndex: snapRes.wallIndex,
            offsetRatio: snapRes.ratio,
          });
        }
        if (!dragState.moved) {
          setDragState({ ...dragState, moved: true });
        }
      }
      return;
    }

    if (dragState.mode === 'move' && onUpdateItem) {
      const dx = world.x - dragState.startPointer.x;
      const dy = world.y - dragState.startPointer.y;
      onUpdateItem(room.id, dragState.itemId, {
        xMm: snap(dragState.startItem.x + dx),
        yMm: snap(dragState.startItem.y + dy),
      });
    } else if (dragState.mode === 'rotate' && onUpdateItem) {
      const ang =
        (Math.atan2(world.y - dragState.center.y, world.x - dragState.center.x) * 180) /
          Math.PI +
        90;
      const normalized = ((ang % 360) + 360) % 360;
      const finalAngle = e.shiftKey
        ? Math.round(normalized / 15) * 15
        : Math.round(normalized);
      onUpdateItem(room.id, dragState.itemId, {
        rotationDeg: finalAngle % 360,
      });
    } else if (dragState.mode === 'vertex' && onUpdateVertex) {
      onUpdateVertex(room.id, dragState.index, {
        x: snap(world.x - room.originXMm),
        y: snap(world.y - room.originYMm),
      });
    }
  }

  function handlePointerUp() {
    if (dragState?.mode === 'pan' && !dragState.moved && dragState.button === 0) {
      onSelectItem?.(null);
      onSelectOpening?.(null);
    }
    if (dragState) setDragState(null);
  }

  const layerOrder: Record<FurnitureItem['zLayer'], number> = {
    floor_rug: 0,
    base: 1,
    tabletop: 2,
  };

  const svgElement = (
    <svg
      ref={svgRef}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      className={`select-none ${interactive ? 'touch-none' : ''} ${
        dragState?.mode === 'pan'
          ? 'cursor-grabbing'
          : spaceHeld
            ? 'cursor-grab'
            : openingPlacement
              ? 'cursor-crosshair'
              : ''
      } ${interactive ? 'h-full w-full' : className}`}
      onContextMenu={(e) => {
        if (interactive) e.preventDefault();
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => {
        handlePointerUp();
        setHovered(null);
        setGhostWall(null);
      }}
      onPointerDown={(e) => {
        if (!interactive) return;
        // Right-click pans everywhere on canvas (Excalidraw style)
        if (e.button === 2 || e.button === 1 || spaceHeld) {
          e.preventDefault();
          setHovered(null);
          setDragState({
            mode: 'pan',
            startClient: { x: e.clientX, y: e.clientY },
            startPan: panMm,
            moved: false,
            button: e.button,
          });
          return;
        }
        // Left-click places door/window when placement mode is active and hovering a wall
        if (openingPlacement && ghostWall && e.button === 0 && onWallClick) {
          e.preventDefault();
          e.stopPropagation();
          onWallClick(ghostWall.roomId, ghostWall.wallIndex, ghostWall.ratio);
          return;
        }
        const isBackground = e.target === e.currentTarget || (e.target as Element)?.getAttribute('data-bg') === 'true';
        if (isBackground && e.button === 0) {
          e.preventDefault();
          setHovered(null);
          setDragState({
            mode: 'pan',
            startClient: { x: e.clientX, y: e.clientY },
            startPan: panMm,
            moved: false,
            button: e.button,
          });
          return;
        }
      }}
    >
      {/* White architectural plan background for clean SVG export */}
      <rect
        data-bg="true"
        x={viewBox.x - baseViewBox.w}
        y={viewBox.y - baseViewBox.h}
        width={viewBox.w + baseViewBox.w * 2}
        height={viewBox.h + baseViewBox.h * 2}
        fill={monochromePrint ? '#FFFFFF' : 'transparent'}
      />

      {rooms.map((room) => {
        const clearPoly = getClearInteriorPolygon(room, exteriorWallMm, interiorWallMm);
        const outerPoly = getOuterWallPolygon(room, exteriorWallMm, interiorWallMm);
        const isActive = room.id === activeRoomId;
        const rawItems = itemsByRoom[room.id] ?? [];
        const sortedItems = [...rawItems].sort(
          (a, b) => layerOrder[a.zLayer] - layerOrder[b.zLayer],
        );

        const pochéPath = `${polyPath(outerPoly)} ${polyPath(clearPoly)}`;
        const roomLabelBounds = polygonBounds(areaMode === 'clear' ? clearPoly : room.polygon);
        const floorFill =
          tintFloor && !monochromePrint
            ? room.roomType === 'balcony'
              ? '#F3E8D2'
              : '#F0ECE3'
            : '#FFFFFF';

        return (
          <g
            key={room.id}
            transform={`translate(${room.originXMm}, ${room.originYMm})`}
            opacity={1}
            onPointerDown={() => {
              if (interactive && rooms.length > 1 && onSelectRoom && !isActive) {
                onSelectRoom(room.id);
              }
            }}
          >
            {/* Crisp white or soft warm-tinted floor plate */}
            <path d={polyPath(clearPoly)} fill={floorFill} />

            {/* Subtle active room perimeter halo in multi-room interactive mode */}
            {interactive && rooms.length > 1 && isActive && !monochromePrint && (
              <path
                d={polyPath(outerPoly)}
                fill="none"
                stroke="#C25E2A"
                strokeWidth={baseStroke * 2.1}
                strokeOpacity={0.28}
              />
            )}

            {/* Solid charcoal-espresso poché walls using evenodd fill rule */}
            <path d={pochéPath} fill={wallColor} fillRule="evenodd" />

            {/* Optional objective exterior-wall exposure highlights (Checks tab) */}
            {wallExposureMap && !monochromePrint && (
              <g pointerEvents="none">
                {room.polygon.map((pA, edgeIdx) => {
                  const pB = room.polygon[(edgeIdx + 1) % room.polygon.length];
                  const exp = wallExposureMap[`${room.id}:${edgeIdx}`];
                  if (!exp) return null;
                  const strokeCol =
                    exp === 'open_space'
                      ? '#C25E2A'
                      : exp === 'balcony'
                        ? '#B7791F'
                        : '#7B736A';
                  return (
                    <line
                      key={`exp-${room.id}-${edgeIdx}`}
                      x1={pA.x}
                      y1={pA.y}
                      x2={pB.x}
                      y2={pB.y}
                      stroke={strokeCol}
                      strokeWidth={Math.max(baseStroke * 2.2, 65)}
                      strokeLinecap="round"
                      strokeOpacity={exp === 'interior' ? 0.5 : 0.88}
                    />
                  );
                })}
                {flaggedRoomIds?.includes(room.id) && (
                  <path
                    d={polyPath(clearPoly)}
                    fill="#8C3B31"
                    fillOpacity={0.05}
                    stroke="#8C3B31"
                    strokeWidth={baseStroke * 1.6}
                    strokeDasharray={`${baseStroke * 4} ${baseStroke * 3}`}
                  />
                )}
              </g>
            )}

            {/* Wall openings (windows & doors with swing arcs) + interactive hit target */}
            {room.openings.map((op) => {
              const isOpSelected = interactive && selectedOpeningId === op.id;
              const isOpHovered = interactive && hoveredOpeningId === op.id;
              const gC = getOpeningGeometry(clearPoly, op);
              const gO = getOpeningGeometry(outerPoly, op);
              const hw = gC.widthMm / 2 + 60;
              const angRad = (gC.angleDeg * Math.PI) / 180;
              const tx = Math.cos(angRad);
              const ty = Math.sin(angRad);
              const hitPts = [
                { x: gC.center.x - tx * hw, y: gC.center.y - ty * hw },
                { x: gC.center.x + tx * hw, y: gC.center.y + ty * hw },
                { x: gO.center.x + tx * hw, y: gO.center.y + ty * hw },
                { x: gO.center.x - tx * hw, y: gO.center.y - ty * hw },
              ]
                .map((p) => `${p.x},${p.y}`)
                .join(' ');
              return (
                <g key={op.id}>
                  {renderOpening(clearPoly, outerPoly, op, baseStroke, strokeInk, {
                    selected: isOpSelected,
                    highlighted: isOpHovered,
                  })}
                  {interactive && !openingPlacement && (
                    <polygon
                      points={hitPts}
                      fill="transparent"
                      style={{ cursor: tool === 'select' && !spaceHeld ? 'grab' : 'default' }}
                      onPointerEnter={() => setHoveredOpeningId(op.id)}
                      onPointerLeave={() =>
                        setHoveredOpeningId((prev) => (prev === op.id ? null : prev))
                      }
                      onPointerDown={(e) => {
                        if (tool !== 'select' || spaceHeld || e.button !== 0) return;
                        e.stopPropagation();
                        setHovered(null);
                        if (onSelectRoom && !isActive) onSelectRoom(room.id);
                        onSelectItem?.(null);
                        onSelectOpening?.(op.id);
                        setDragState({
                          mode: 'opening',
                          roomId: room.id,
                          openingId: op.id,
                          startClient: { x: e.clientX, y: e.clientY },
                          moved: false,
                        });
                      }}
                    />
                  )}
                </g>
              );
            })}

            {/* Highlighted wall segment + live ghost opening preview while placing */}
            {interactive && openingPlacement && ghostWall && ghostWall.roomId === room.id && (() => {
              const a = room.polygon[ghostWall.wallIndex];
              const b = room.polygon[(ghostWall.wallIndex + 1) % room.polygon.length];
              if (!a || !b) return null;
              const ghostOp: Opening = {
                id: 'ghost-preview',
                type: openingPlacement.type,
                wallIndex: ghostWall.wallIndex,
                offsetRatio: ghostWall.ratio,
                widthMm: openingPlacement.widthMm,
                swingInward: true,
                hingeSide: 'start',
              };
              const gg = getOpeningGeometry(clearPoly, ghostOp);
              return (
                <g pointerEvents="none">
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke="#C25E2A"
                    strokeWidth={baseStroke * 2.2}
                    strokeOpacity={0.38}
                  />
                  {renderOpening(clearPoly, outerPoly, ghostOp, baseStroke, '#C25E2A', { ghost: true })}
                  <text
                    x={gg.center.x + gg.nx * 260}
                    y={gg.center.y + gg.ny * 260}
                    textAnchor="middle"
                    fontFamily="JetBrains Mono, monospace"
                    fontSize={Math.max(82, dimFontSize * 0.62)}
                    fill="#C25E2A"
                    stroke="#FFFFFF"
                    strokeWidth={Math.max(14, baseStroke * 1.2)}
                    paintOrder="stroke"
                  >
                    {formatLength(ghostWall.cornerDistMm, displayUnit)} from corner
                  </text>
                </g>
              );
            })()}

            {/* Fixed architectural fixtures */}
            {room.fixtures.map((fix) => (
              <FixtureCadSymbol
                key={fix.id}
                fixture={fix}
                stroke={strokeInk}
                strokeWidth={baseStroke * 0.85}
                warmPalette={!monochromePrint}
              />
            ))}

            {/* Movable furniture items ordered by zLayer */}
            {sortedItems.map((item) => {
              const isSelected = interactive && isActive && selectedItemId === item.id;
              const hasConflict = isActive && conflictItemIds.has(item.id);
              const itemHeight = item.heightMm ?? getDefaultHeightForType(item.type, catalog);
              const itemAreaSqm = getItemFootprintSqm(item.widthMm, item.depthMm);
              const itemLabelFont = Math.max(66, Math.min(110, dimFontSize * 0.56));
              return (
                <g
                  key={item.id}
                  transform={`translate(${item.xMm}, ${item.yMm}) rotate(${item.rotationDeg})`}
                  style={{ cursor: interactive && tool === 'select' && !spaceHeld ? 'grab' : 'default' }}
                  onPointerEnter={(e) => {
                    if (!interactive || dragState) return;
                    const rect = containerRef.current?.getBoundingClientRect();
                    if (!rect) return;
                    setHovered({
                      item,
                      roomCeilingMm: room.ceilingHeightMm ?? 2700,
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    });
                  }}
                  onPointerLeave={() => {
                    setHovered((prev) => (prev?.item.id === item.id ? null : prev));
                  }}
                  onPointerDown={(e) => {
                    if (!interactive || tool !== 'select' || spaceHeld || e.button !== 0) return;
                    e.stopPropagation();
                    setHovered(null);
                    if (onSelectRoom && !isActive) onSelectRoom(room.id);
                    onSelectItem?.(item.id);
                    const world = clientToWorld(e.clientX, e.clientY);
                    setDragState({
                      mode: 'move',
                      roomId: room.id,
                      itemId: item.id,
                      startPointer: world,
                      startItem: { x: item.xMm, y: item.yMm },
                    });
                  }}
                >
                  <FurnitureCadSymbol
                    item={item}
                    stroke={strokeInk}
                    strokeWidth={baseStroke * 0.9}
                    selected={isSelected}
                    hasConflict={hasConflict}
                    warmPalette={!monochromePrint}
                  />

                  {/* Optional compact W×D×H + footprint labels on furniture */}
                  {showItemDims && !monochromePrint && item.zLayer !== 'tabletop' && (
                    <g pointerEvents="none">
                      <text
                        x={0}
                        y={item.zLayer === 'floor_rug' ? item.depthMm / 2 - itemLabelFont * 0.5 : itemLabelFont * 0.35}
                        textAnchor="middle"
                        fontFamily="JetBrains Mono, monospace"
                        fontSize={itemLabelFont}
                        fill="#2B2623"
                        stroke="#FFFFFF"
                        strokeWidth={Math.max(12, baseStroke * 1.1)}
                        paintOrder="stroke"
                      >
                        {formatLengthShort(item.widthMm, displayUnit)}×{formatLengthShort(item.depthMm, displayUnit)}×{formatLengthShort(itemHeight, displayUnit)}
                        {item.widthMm >= 700 ? ` · ${formatArea(itemAreaSqm, displayUnit)}` : ''}
                      </text>
                    </g>
                  )}

                  {/* Subtle corner highlight on selected piece + rotation handle */}
                  {isSelected && (
                    <g>
                      <rect
                        x={-item.widthMm / 2 - 40}
                        y={-item.depthMm / 2 - 40}
                        width={item.widthMm + 80}
                        height={item.depthMm + 80}
                        fill="none"
                        stroke="#C25E2A"
                        strokeWidth={baseStroke * 0.7}
                        strokeDasharray={`${baseStroke * 3} ${baseStroke * 2}`}
                      />
                      <line
                        x1={0}
                        y1={-item.depthMm / 2 - 40}
                        x2={0}
                        y2={-item.depthMm / 2 - 220}
                        stroke="#C25E2A"
                        strokeWidth={baseStroke * 0.8}
                      />
                      <circle
                        cx={0}
                        cy={-item.depthMm / 2 - 220}
                        r={baseStroke * 3.1}
                        fill="#C25E2A"
                        stroke="#FFFFFF"
                        strokeWidth={baseStroke * 0.9}
                        style={{ cursor: 'crosshair' }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setDragState({
                            mode: 'rotate',
                            roomId: room.id,
                            itemId: item.id,
                            center: {
                              x: item.xMm + room.originXMm,
                              y: item.yMm + room.originYMm,
                            },
                          });
                        }}
                      />
                    </g>
                  )}
                </g>
              );
            })}

            {/* Vertex editing handles when Vertex tool is active */}
            {interactive && tool === 'vertex' && isActive && (
              <g>
                {room.polygon.map((pt, idx) => (
                  <circle
                    key={idx}
                    cx={pt.x}
                    cy={pt.y}
                    r={baseStroke * 3.8}
                    fill="#C25E2A"
                    stroke="#FFFFFF"
                    strokeWidth={baseStroke * 1.1}
                    style={{ cursor: 'move' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDragState({ mode: 'vertex', roomId: room.id, index: idx });
                    }}
                  />
                ))}
              </g>
            )}

            {/* Subtle centered architectural room label & dimensions aligned to areaMode */}
            {showRoomLabels && (
              <g pointerEvents="none" opacity={0.88}>
                <text
                  x={(roomLabelBounds.minX + roomLabelBounds.maxX) / 2}
                  y={(roomLabelBounds.minY + roomLabelBounds.maxY) / 2 - dimFontSize * 0.15}
                  textAnchor="middle"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                  fontWeight={600}
                  fontSize={Math.max(105, Math.min(dimFontSize * 0.92, roomLabelBounds.width * 0.085))}
                  fill="#2B2623"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(16, baseStroke * 1.4)}
                  paintOrder="stroke"
                >
                  {room.name}
                </text>
                <text
                  x={(roomLabelBounds.minX + roomLabelBounds.maxX) / 2}
                  y={(roomLabelBounds.minY + roomLabelBounds.maxY) / 2 + dimFontSize * 0.95}
                  textAnchor="middle"
                  fontFamily="JetBrains Mono, monospace"
                  fontSize={Math.max(85, Math.min(dimFontSize * 0.68, roomLabelBounds.width * 0.068))}
                  fill="#6B6259"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(14, baseStroke * 1.2)}
                  paintOrder="stroke"
                >
                  {formatLength(roomLabelBounds.width, displayUnit)} ×{' '}
                  {formatLength(roomLabelBounds.height, displayUnit)}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* Accurate dimension chains anchored directly to areaMode (clear interior / centreline) or outer ext. footprint for multi-room */}
      {showDimensions && (() => {
        const topLineY = flatBounds.minY - 300;
        const leftLineX = flatBounds.minX - 300;
        const dimStroke = monochromePrint ? '#64748B' : '#9B8F80';
        const dimTextFill = monochromePrint ? '#334155' : '#4E463F';
        const extColor = monochromePrint ? '#CBD5E1' : '#C9BEB0';
        const showWitnessLines = rooms.length === 1;
        return (
          <g
            fontFamily="JetBrains Mono, monospace"
            fontSize={dimFontSize}
            fill={dimTextFill}
            pointerEvents="none"
          >
            {/* Subtle witness lines extending from measured wall face/centreline to top dimension line */}
            {showWitnessLines && (
              <>
                <line x1={dimBounds.minX} y1={dimBounds.minY - 40} x2={dimBounds.minX} y2={topLineY} stroke={extColor} strokeWidth={baseStroke * 0.35} strokeDasharray={`${baseStroke * 2} ${baseStroke * 2}`} />
                <line x1={dimBounds.maxX} y1={dimBounds.minY - 40} x2={dimBounds.maxX} y2={topLineY} stroke={extColor} strokeWidth={baseStroke * 0.35} strokeDasharray={`${baseStroke * 2} ${baseStroke * 2}`} />
                <line x1={dimBounds.minX - 40} y1={dimBounds.minY} x2={leftLineX} y2={dimBounds.minY} stroke={extColor} strokeWidth={baseStroke * 0.35} strokeDasharray={`${baseStroke * 2} ${baseStroke * 2}`} />
                <line x1={dimBounds.minX - 40} y1={dimBounds.maxY} x2={leftLineX} y2={dimBounds.maxY} stroke={extColor} strokeWidth={baseStroke * 0.35} strokeDasharray={`${baseStroke * 2} ${baseStroke * 2}`} />
              </>
            )}

            {/* Top width chain */}
            <line
              x1={dimBounds.minX}
              y1={topLineY}
              x2={dimBounds.maxX}
              y2={topLineY}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <line
              x1={dimBounds.minX}
              y1={topLineY - 75}
              x2={dimBounds.minX}
              y2={topLineY + 75}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <line
              x1={dimBounds.maxX}
              y1={topLineY - 75}
              x2={dimBounds.maxX}
              y2={topLineY + 75}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <text
              x={(dimBounds.minX + dimBounds.maxX) / 2}
              y={topLineY - 68}
              textAnchor="middle"
              fontWeight={500}
            >
              {formatLength(dimBounds.width, displayUnit)}{dimModeLabel ? ` ${dimModeLabel}` : ''}
            </text>

            {/* Left depth chain */}
            <line
              x1={leftLineX}
              y1={dimBounds.minY}
              x2={leftLineX}
              y2={dimBounds.maxY}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <line
              x1={leftLineX - 75}
              y1={dimBounds.minY}
              x2={leftLineX + 75}
              y2={dimBounds.minY}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <line
              x1={leftLineX - 75}
              y1={dimBounds.maxY}
              x2={leftLineX + 75}
              y2={dimBounds.maxY}
              stroke={dimStroke}
              strokeWidth={baseStroke * 0.55}
            />
            <text
              x={leftLineX - 75}
              y={(dimBounds.minY + dimBounds.maxY) / 2}
              textAnchor="middle"
              fontWeight={500}
              transform={`rotate(-90 ${leftLineX - 75} ${(dimBounds.minY + dimBounds.maxY) / 2})`}
            >
              {formatLength(dimBounds.height, displayUnit)}{dimModeLabel ? ` ${dimModeLabel}` : ''}
            </text>

            {/* Sub-room X-span ticks along bottom chain using sorted unique wall edges */}
            {rooms.length > 1 && (() => {
            const rawEdges: number[] = [];
            for (const r of rooms) {
              const rb = polygonBounds(getOuterWallPolygon(r, exteriorWallMm, interiorWallMm));
              rawEdges.push(r.originXMm + rb.minX, r.originXMm + rb.maxX);
            }
            rawEdges.sort((a, b) => a - b);
            const edges: number[] = [];
            for (const x of rawEdges) {
              if (edges.length === 0 || x - edges[edges.length - 1] > 450) {
                edges.push(x);
              }
            }
            return (
              <>
                  <line
                    x1={flatBounds.minX}
                    y1={flatBounds.maxY + 300}
                    x2={flatBounds.maxX}
                    y2={flatBounds.maxY + 300}
                    stroke={extColor}
                    strokeWidth={baseStroke * 0.45}
                  />
                  {edges.map((x, idx) => (
                    <line
                      key={idx}
                      x1={x}
                      y1={flatBounds.maxY + 230}
                      x2={x}
                      y2={flatBounds.maxY + 370}
                      stroke={dimStroke}
                      strokeWidth={baseStroke * 0.5}
                    />
                  ))}
                  {edges.slice(0, -1).map((x1, idx) => {
                    const x2 = edges[idx + 1];
                    const spanW = x2 - x1;
                    if (spanW < flatBounds.width * 0.14) return null;
                    return (
                      <text
                        key={`lbl-${idx}`}
                        x={(x1 + x2) / 2}
                        y={flatBounds.maxY + 300 + dimFontSize * 1.25}
                        textAnchor="middle"
                        fontSize={dimFontSize * 0.78}
                        fill="#6B6259"
                      >
                        {formatLength(spanW, displayUnit)}
                      </text>
                    );
                  })}
                </>
              );
            })()}
          </g>
        );
      })()}
    </svg>
  );

  if (!interactive) return svgElement;

  const hoverHeightMm = hovered
    ? hovered.item.heightMm ?? getDefaultHeightForType(hovered.item.type, catalog)
    : 0;
  const hoverAreaSqm = hovered
    ? getItemFootprintSqm(hovered.item.widthMm, hovered.item.depthMm)
    : 0;
  const hoverTooTall = hovered ? hoverHeightMm > hovered.roomCeilingMm : false;

  return (
    <div ref={containerRef} className={`relative overflow-hidden ${className}`}>
      {svgElement}

      {/* Hover Tooltip with W × D × H + footprint area */}
      {hovered && !dragState && (
        <div
          className="pointer-events-none absolute z-20 rounded-md border border-[#E6DDD0] bg-[#FFFFFF]/95 px-2.5 py-2 text-[11px] text-[#2B2623] shadow-sm transition-opacity duration-100"
          style={{
            left: Math.min(
              Math.max(8, hovered.x + 14),
              (containerRef.current?.clientWidth ?? 600) - 210,
            ),
            top: Math.min(
              Math.max(8, hovered.y + 14),
              (containerRef.current?.clientHeight ?? 400) - 96,
            ),
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-semibold text-[#2B2623]">{hovered.item.label}</span>
            <span className="font-mono text-[10px] text-[#6B6259]">
              {hovered.item.zLayer.replace('_', ' ')}
            </span>
          </div>
          <div className="mt-0.5 font-mono tabular-nums text-[#4E463F]">
            {formatDimsWDH(hovered.item.widthMm, hovered.item.depthMm, hoverHeightMm, displayUnit)}
          </div>
          <div className="mt-0.5 font-mono tabular-nums text-[#6B6259]">
            Footprint {formatArea(hoverAreaSqm, displayUnit)} · Rot {Math.round(hovered.item.rotationDeg)}°
          </div>
          {hoverTooTall && (
            <div className="mt-1 font-medium text-[#8C3B31]">
              Exceeds ceiling ({formatLength(hovered.roomCeilingMm, displayUnit)})
            </div>
          )}
        </div>
      )}

      {/* Quick floating popover anchored beside selected door or window */}
      {(() => {
        if (!selectedOpeningId || openingPlacement || !onUpdateOpening || !onDeleteOpening) return null;
        let foundRoom: Room | null = null;
        let foundOp: Opening | null = null;
        for (const r of rooms) {
          const op = r.openings.find((o) => o.id === selectedOpeningId);
          if (op) {
            foundRoom = r;
            foundOp = op;
            break;
          }
        }
        if (!foundRoom || !foundOp) return null;
        const a = foundRoom.polygon[foundOp.wallIndex];
        const b = foundRoom.polygon[(foundOp.wallIndex + 1) % foundRoom.polygon.length];
        if (!a || !b) return null;
        const wallLenMm = Math.hypot(b.x - a.x, b.y - a.y) || 1000;
        const offsetMm = Math.round(foundOp.offsetRatio * wallLenMm);
        const worldCenter = {
          x: a.x + (b.x - a.x) * foundOp.offsetRatio + foundRoom.originXMm,
          y: a.y + (b.y - a.y) * foundOp.offsetRatio + foundRoom.originYMm,
        };
        const screenPt = worldToContainerPx(worldCenter);
        const cw = containerRef.current?.clientWidth ?? 640;
        const ch = containerRef.current?.clientHeight ?? 480;
        const popLeft = screenPt
          ? Math.max(12, Math.min(cw - 260, screenPt.x + 18))
          : 16;
        const popTop = screenPt
          ? Math.max(12, Math.min(ch - 210, screenPt.y - 40))
          : 64;
        const widthPresets = foundOp.type === 'window' ? [900, 1200, 1600, 2000] : [760, 860, 920, 1500];
        return (
          <div
            className="absolute z-30 w-[244px] space-y-2.5 rounded-lg border border-[#E6DDD0] bg-[#FFFFFF] p-3 text-[11px] text-[#2B2623] shadow-md"
            style={{ left: popLeft, top: popTop }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E6DDD0] pb-1.5">
              <span className="font-medium text-[#2B2623]">
                {foundOp.type === 'window' ? 'Window' : 'Door'} · Wall {foundOp.wallIndex + 1}
              </span>
              <button
                onClick={() => onSelectOpening?.(null)}
                className="rounded p-0.5 text-[#6B6259] hover:bg-[#FAF6F0] hover:text-[#2B2623]"
                aria-label="Close opening editor"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1 rounded bg-[#FAF6F0] p-0.5 text-[10px]">
              {(
                [
                  ['door_single', 'Door'],
                  ['door_double', 'Double'],
                  ['door_sliding', 'Slide'],
                  ['window', 'Win'],
                ] as const
              ).map(([t, lbl]) => (
                <button
                  key={t}
                  onClick={() => onUpdateOpening(foundRoom!.id, foundOp!.id, { type: t })}
                  className={`rounded py-1 font-medium transition-colors ${
                    foundOp!.type === t ? 'bg-white text-[#C25E2A] shadow-xs' : 'text-[#6B6259] hover:text-[#2B2623]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B6259]">Width (mm)</span>
                <input
                  type="number"
                  min={500}
                  max={3500}
                  step={20}
                  value={Math.round(foundOp.widthMm)}
                  onChange={(e) =>
                    onUpdateOpening(foundRoom!.id, foundOp!.id, {
                      widthMm: Math.max(500, Math.min(3500, Number(e.target.value) || 860)),
                    })
                  }
                  className="w-20 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-right font-mono tabular-nums text-[#2B2623]"
                />
              </div>
              <div className="flex gap-1">
                {widthPresets.map((preset) => (
                  <button
                    key={preset}
                    onClick={() =>
                      onUpdateOpening(foundRoom!.id, foundOp!.id, { widthMm: preset })
                    }
                    className={`flex-1 rounded border py-0.5 font-mono text-[10px] ${
                      Math.round(foundOp!.widthMm) === preset
                        ? 'border-[#C25E2A]/40 bg-[#C25E2A]/10 text-[#C25E2A]'
                        : 'border-[#E6DDD0] bg-[#FAF6F0] text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[#6B6259]">Corner Offset (mm)</span>
              <input
                type="number"
                min={0}
                max={Math.round(wallLenMm)}
                step={50}
                value={offsetMm}
                onChange={(e) => {
                  const nextMm = Number(e.target.value) || 0;
                  const margin = Math.min(wallLenMm * 0.44, foundOp!.widthMm / 2 + 40);
                  const clamped = Math.max(margin, Math.min(wallLenMm - margin, nextMm));
                  onUpdateOpening(foundRoom!.id, foundOp!.id, {
                    offsetRatio: Number((clamped / wallLenMm).toFixed(4)),
                  });
                }}
                className="w-20 rounded border border-[#E6DDD0] bg-[#FAF6F0] px-1.5 py-0.5 text-right font-mono tabular-nums text-[#2B2623]"
              />
            </div>

            <div className="flex items-center justify-between gap-1.5 border-t border-[#E6DDD0] pt-2">
              {(foundOp.type === 'door_single' || foundOp.type === 'door_double') ? (
                <div className="flex gap-1">
                  <button
                    onClick={() =>
                      onUpdateOpening(foundRoom!.id, foundOp!.id, {
                        swingInward: !foundOp!.swingInward,
                      })
                    }
                    className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                  >
                    {foundOp.swingInward ? 'Swing In' : 'Swing Out'}
                  </button>
                  {foundOp.type === 'door_single' && (
                    <button
                      onClick={() =>
                        onUpdateOpening(foundRoom!.id, foundOp!.id, {
                          hingeSide: foundOp!.hingeSide === 'start' ? 'end' : 'start',
                        })
                      }
                      className="rounded border border-[#E6DDD0] bg-[#FAF6F0] px-2 py-1 font-medium text-[#2B2623] hover:bg-[#EFE9DF]"
                    >
                      Flip Hinge
                    </button>
                  )}
                </div>
              ) : (
                <span className="text-[10px] text-[#6B6259]">Drag to reposition</span>
              )}
              <button
                onClick={() => {
                  onDeleteOpening(foundRoom!.id, foundOp!.id);
                  onSelectOpening?.(null);
                }}
                className="inline-flex items-center gap-1 rounded border border-[#DFC2BC] bg-[#EFE1DE] px-2 py-1 font-medium text-[#8C3B31] hover:bg-[#E7D0CB]"
                title="Delete opening"
              >
                <Trash2 className="h-3 w-3" />
                Delete
              </button>
            </div>
          </div>
        );
      })()}

      {/* Bottom-right drafting zoom controls */}
      <div className="absolute bottom-3 right-3 z-10 inline-flex items-center rounded-md border border-[#E6DDD0] bg-[#FFFFFF]/95 text-[11px] shadow-xs">
        <button
          onClick={() => setZoom((z) => Math.max(0.4, Number((z / 1.2).toFixed(2))))}
          className="inline-flex h-7 w-7 items-center justify-center border-r border-[#E6DDD0] text-[#6B6259] hover:bg-[#FAF6F0] hover:text-[#2B2623]"
          title="Zoom out"
          aria-label="Zoom out"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={resetViewport}
          className="h-7 min-w-[48px] border-r border-[#E6DDD0] px-2 font-mono font-medium tabular-nums text-[#2B2623] hover:bg-[#FAF6F0]"
          title="Reset zoom to 100%"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          onClick={() => setZoom((z) => Math.min(3.5, Number((z * 1.2).toFixed(2))))}
          className="inline-flex h-7 w-7 items-center justify-center border-r border-[#E6DDD0] text-[#6B6259] hover:bg-[#FAF6F0] hover:text-[#2B2623]"
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={resetViewport}
          className="inline-flex h-7 items-center gap-1 px-2 font-medium text-[#6B6259] hover:bg-[#FAF6F0] hover:text-[#2B2623]"
          title="Fit full floor plan (Right-drag anywhere to pan)"
        >
          <Maximize2 className="h-3 w-3" />
          Fit
        </button>
      </div>
    </div>
  );
}
