import React, { useMemo, useRef, useState } from 'react';
import type {
  AreaMode,
  DisplayUnit,
  FurnitureItem,
  GeometryDiagnostics,
  Opening,
  Point,
  Room,
} from '../types/plan.ts';
import {
  formatLength,
  getClearInteriorPolygon,
  getOpeningGeometry,
  getOuterWallPolygon,
  polygonBounds,
} from '../lib/geometry.ts';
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
  showConflicts?: boolean;
  tintFloor?: boolean;
  monochromePrint?: boolean;
  selectedItemId?: string | null;
  tool?: CanvasTool;
  snapMm?: number;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  onSelectItem?: (itemId: string | null) => void;
  onSelectRoom?: (roomId: string) => void;
  onUpdateItem?: (roomId: string, itemId: string, patch: Partial<FurnitureItem>) => void;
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

  // Clean white mask cutting the solid black poché wall
  const gapPoly = [c1, c2, o2, o1];

  if (opening.type === 'window') {
    // Double parallel glass lines between inner and outer wall edges
    const w1a = { x: c1.x * 0.62 + o1.x * 0.38, y: c1.y * 0.62 + o1.y * 0.38 };
    const w1b = { x: c2.x * 0.62 + o2.x * 0.38, y: c2.y * 0.62 + o2.y * 0.38 };
    const w2a = { x: c1.x * 0.38 + o1.x * 0.62, y: c1.y * 0.38 + o1.y * 0.62 };
    const w2b = { x: c2.x * 0.38 + o2.x * 0.62, y: c2.y * 0.38 + o2.y * 0.62 };
    return (
      <g key={opening.id}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill="#FFFFFF" />
        <line x1={c1.x} y1={c1.y} x2={c2.x} y2={c2.y} stroke={wallColor} strokeWidth={strokeWidth * 0.65} />
        <line x1={o1.x} y1={o1.y} x2={o2.x} y2={o2.y} stroke={wallColor} strokeWidth={strokeWidth * 0.65} />
        <line x1={w1a.x} y1={w1a.y} x2={w1b.x} y2={w1b.y} stroke={wallColor} strokeWidth={strokeWidth * 0.5} />
        <line x1={w2a.x} y1={w2a.y} x2={w2b.x} y2={w2b.y} stroke={wallColor} strokeWidth={strokeWidth * 0.5} />
      </g>
    );
  }

  if (opening.type === 'door_sliding') {
    return (
      <g key={opening.id}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill="#FFFFFF" />
        <line x1={c1.x} y1={c1.y} x2={midCenter.x} y2={midCenter.y} stroke={wallColor} strokeWidth={strokeWidth * 0.85} />
        <line x1={midOuter.x} y1={midOuter.y} x2={o2.x} y2={o2.y} stroke={wallColor} strokeWidth={strokeWidth * 0.85} />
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
      <g key={opening.id}>
        <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill="#FFFFFF" />
        <line x1={base1.x} y1={base1.y} x2={tip1.x} y2={tip1.y} stroke={wallColor} strokeWidth={strokeWidth * 0.8} />
        <path
          d={`M ${tip1.x} ${tip1.y} A ${r} ${r} 0 0 ${sweep1} ${mid.x} ${mid.y}`}
          fill="none"
          stroke={wallColor}
          strokeWidth={strokeWidth * 0.45}
          strokeOpacity={0.6}
        />
        <line x1={base2.x} y1={base2.y} x2={tip2.x} y2={tip2.y} stroke={wallColor} strokeWidth={strokeWidth * 0.8} />
        <path
          d={`M ${tip2.x} ${tip2.y} A ${r} ${r} 0 0 ${sweep2} ${mid.x} ${mid.y}`}
          fill="none"
          stroke={wallColor}
          strokeWidth={strokeWidth * 0.45}
          strokeOpacity={0.6}
        />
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
    <g key={opening.id}>
      <polygon points={gapPoly.map((p) => `${p.x},${p.y}`).join(' ')} fill="#FFFFFF" />
      <line x1={hinge.x} y1={hinge.y} x2={tip.x} y2={tip.y} stroke={wallColor} strokeWidth={strokeWidth * 0.85} />
      <path
        d={`M ${tip.x} ${tip.y} A ${r} ${r} 0 0 ${sweep} ${latch.x} ${latch.y}`}
        fill="none"
        stroke={wallColor}
        strokeWidth={strokeWidth * 0.45}
        strokeOpacity={0.6}
      />
    </g>
  );
}

export function FloorPlanCanvas({
  rooms,
  activeRoomId,
  itemsByRoom,
  exteriorWallMm,
  interiorWallMm,
  displayUnit,
  diagnostics,
  interactive = false,
  showDimensions = false,
  showRoomLabels = false,
  showConflicts = true,
  tintFloor = false,
  monochromePrint = false,
  selectedItemId = null,
  tool = 'select',
  snapMm = 50,
  svgRef: externalSvgRef,
  onSelectItem,
  onSelectRoom,
  onUpdateItem,
  onUpdateVertex,
  className = '',
}: FloorPlanCanvasProps) {
  const internalRef = useRef<SVGSVGElement | null>(null);
  const svgRef = externalSvgRef ?? internalRef;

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

  // Compute combined world bounding box across all displayed rooms
  const { viewBox, flatBounds } = useMemo(() => {
    const allPts: Point[] = [];
    for (const room of rooms) {
      const outer = getOuterWallPolygon(room, exteriorWallMm, interiorWallMm);
      for (const p of outer) {
        allPts.push({ x: p.x + room.originXMm, y: p.y + room.originYMm });
      }
    }
    if (allPts.length === 0) {
      const fallback = { minX: 0, maxX: 5000, minY: 0, maxY: 4000, width: 5000, height: 4000 };
      return { viewBox: { x: 0, y: 0, w: 5000, h: 4000 }, flatBounds: fallback };
    }
    const b = polygonBounds(allPts);
    const pad = showDimensions ? (rooms.length > 1 ? 940 : 760) : 380;
    return {
      flatBounds: b,
      viewBox: {
        x: b.minX - pad,
        y: b.minY - pad,
        w: Math.max(1200, b.width + pad * 2),
        h: Math.max(1200, b.height + pad * 2),
      },
    };
  }, [exteriorWallMm, interiorWallMm, rooms, showDimensions]);

  // Stroke scales relative to viewBox so plans stay razor-sharp at any thumbnail or zoom size
  const baseStroke = Math.max(12, Math.min(30, viewBox.w * 0.0032));
  const wallColor = '#111827';
  const dimFontSize = Math.max(105, Math.min(280, viewBox.w * 0.02));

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

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragState || !interactive) return;
    const world = clientToWorld(e.clientX, e.clientY);
    const room = rooms.find((r) => r.id === dragState.roomId);
    if (!room) return;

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
    if (dragState) setDragState(null);
  }

  const layerOrder: Record<FurnitureItem['zLayer'], number> = {
    floor_rug: 0,
    base: 1,
    tabletop: 2,
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      className={`select-none ${interactive ? 'touch-none' : ''} ${className}`}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      onPointerDown={(e) => {
        if (interactive && e.target === e.currentTarget && onSelectItem) {
          onSelectItem(null);
        }
      }}
    >
      {/* White architectural plan background for clean SVG export */}
      <rect
        x={viewBox.x}
        y={viewBox.y}
        width={viewBox.w}
        height={viewBox.h}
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
        const roomBounds = polygonBounds(clearPoly);
        const floorFill =
          tintFloor && !monochromePrint
            ? room.roomType === 'balcony'
              ? '#FEF5E4'
              : '#EBF4F8'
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
            {/* Interior crisp white or subtle blueprint-tinted floor plate */}
            <path d={polyPath(clearPoly)} fill={floorFill} />

            {/* Subtle active room perimeter halo in multi-room interactive mode */}
            {interactive && rooms.length > 1 && isActive && !monochromePrint && (
              <path
                d={polyPath(outerPoly)}
                fill="none"
                stroke="#1D4ED8"
                strokeWidth={baseStroke * 2.1}
                strokeOpacity={0.2}
              />
            )}

            {/* Solid black poché walls using evenodd fill rule */}
            <path d={pochéPath} fill={wallColor} fillRule="evenodd" />

            {/* Wall openings (windows & doors with swing arcs) */}
            {room.openings.map((op) =>
              renderOpening(clearPoly, outerPoly, op, baseStroke, wallColor),
            )}

            {/* Fixed architectural fixtures */}
            {room.fixtures.map((fix) => (
              <FixtureCadSymbol
                key={fix.id}
                fixture={fix}
                stroke={wallColor}
                strokeWidth={baseStroke * 0.85}
              />
            ))}

            {/* Movable furniture items ordered by zLayer */}
            {sortedItems.map((item) => {
              const isSelected = interactive && isActive && selectedItemId === item.id;
              const hasConflict = isActive && conflictItemIds.has(item.id);
              return (
                <g
                  key={item.id}
                  transform={`translate(${item.xMm}, ${item.yMm}) rotate(${item.rotationDeg})`}
                  style={{ cursor: interactive && tool === 'select' ? 'grab' : 'default' }}
                  onPointerDown={(e) => {
                    if (!interactive || tool !== 'select') return;
                    e.stopPropagation();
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
                    stroke={wallColor}
                    strokeWidth={baseStroke * 0.9}
                    selected={isSelected}
                    hasConflict={hasConflict}
                  />

                  {/* Subtle corner highlight on selected piece + rotation handle */}
                  {isSelected && (
                    <g>
                      <rect
                        x={-item.widthMm / 2 - 40}
                        y={-item.depthMm / 2 - 40}
                        width={item.widthMm + 80}
                        height={item.depthMm + 80}
                        fill="none"
                        stroke="#1D4ED8"
                        strokeWidth={baseStroke * 0.7}
                        strokeDasharray={`${baseStroke * 3} ${baseStroke * 2}`}
                      />
                      <line
                        x1={0}
                        y1={-item.depthMm / 2 - 40}
                        x2={0}
                        y2={-item.depthMm / 2 - 220}
                        stroke="#1D4ED8"
                        strokeWidth={baseStroke * 0.8}
                      />
                      <circle
                        cx={0}
                        cy={-item.depthMm / 2 - 220}
                        r={baseStroke * 3.1}
                        fill="#1D4ED8"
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
                    fill="#1D4ED8"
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

            {/* Subtle centered architectural room label & dimensions */}
            {showRoomLabels && (
              <g pointerEvents="none" opacity={0.86}>
                <text
                  x={(roomBounds.minX + roomBounds.maxX) / 2}
                  y={(roomBounds.minY + roomBounds.maxY) / 2 - dimFontSize * 0.15}
                  textAnchor="middle"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                  fontWeight={600}
                  fontSize={Math.max(105, Math.min(dimFontSize * 0.92, roomBounds.width * 0.085))}
                  fill="#334155"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(16, baseStroke * 1.4)}
                  paintOrder="stroke"
                >
                  {room.name}
                </text>
                <text
                  x={(roomBounds.minX + roomBounds.maxX) / 2}
                  y={(roomBounds.minY + roomBounds.maxY) / 2 + dimFontSize * 0.95}
                  textAnchor="middle"
                  fontFamily="JetBrains Mono, monospace"
                  fontSize={Math.max(85, Math.min(dimFontSize * 0.68, roomBounds.width * 0.068))}
                  fill="#64748B"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(14, baseStroke * 1.2)}
                  paintOrder="stroke"
                >
                  {formatLength(roomBounds.width, displayUnit)} ×{' '}
                  {formatLength(roomBounds.height, displayUnit)}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* Overall exterior flat dimension chains (non-overlapping for both single & multi-room plans) */}
      {showDimensions && (
        <g
          fontFamily="JetBrains Mono, monospace"
          fontSize={dimFontSize}
          fill="#475569"
          pointerEvents="none"
        >
          {/* Overall top width chain */}
          <line
            x1={flatBounds.minX}
            y1={flatBounds.minY - 300}
            x2={flatBounds.maxX}
            y2={flatBounds.minY - 300}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <line
            x1={flatBounds.minX}
            y1={flatBounds.minY - 380}
            x2={flatBounds.minX}
            y2={flatBounds.minY - 220}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <line
            x1={flatBounds.maxX}
            y1={flatBounds.minY - 380}
            x2={flatBounds.maxX}
            y2={flatBounds.minY - 220}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <text
            x={(flatBounds.minX + flatBounds.maxX) / 2}
            y={flatBounds.minY - 365}
            textAnchor="middle"
            fontWeight={500}
          >
            {formatLength(flatBounds.width, displayUnit)}
          </text>

          {/* Overall left depth chain */}
          <line
            x1={flatBounds.minX - 300}
            y1={flatBounds.minY}
            x2={flatBounds.minX - 300}
            y2={flatBounds.maxY}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <line
            x1={flatBounds.minX - 380}
            y1={flatBounds.minY}
            x2={flatBounds.minX - 220}
            y2={flatBounds.minY}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <line
            x1={flatBounds.minX - 380}
            y1={flatBounds.maxY}
            x2={flatBounds.minX - 220}
            y2={flatBounds.maxY}
            stroke="#94A3B8"
            strokeWidth={baseStroke * 0.55}
          />
          <text
            x={flatBounds.minX - 375}
            y={(flatBounds.minY + flatBounds.maxY) / 2}
            textAnchor="middle"
            fontWeight={500}
            transform={`rotate(-90 ${flatBounds.minX - 375} ${(flatBounds.minY + flatBounds.maxY) / 2})`}
          >
            {formatLength(flatBounds.height, displayUnit)}
          </text>

          {/* Sub-room X-span ticks along the bottom chain using sorted unique wall edges (zero colliding labels) */}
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
                  stroke="#CBD5E1"
                  strokeWidth={baseStroke * 0.45}
                />
                {edges.map((x, idx) => (
                  <line
                    key={idx}
                    x1={x}
                    y1={flatBounds.maxY + 230}
                    x2={x}
                    y2={flatBounds.maxY + 370}
                    stroke="#94A3B8"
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
                      fill="#64748B"
                    >
                      {formatLength(spanW, displayUnit)}
                    </text>
                  );
                })}
              </>
            );
          })()}
        </g>
      )}
    </svg>
  );
}
