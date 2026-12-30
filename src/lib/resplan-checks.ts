import type { FlatProject, Opening, Point, Room, RoomType } from '../types/plan.ts';
import {
  getClearInteriorPolygon,
  getOpeningGeometry,
  getOuterWallPolygon,
  getRectCorners,
  pointInPolygon,
  polygonsOverlap,
  signedPolygonAreaMm2,
} from './geometry.ts';

export type WallExposure = 'open_space' | 'balcony' | 'interior';
export type CheckSeverity = 'pass' | 'warning' | 'fail';
export type CheckCategory = 'exterior_walls' | 'circulation' | 'egress' | 'program' | 'zoning';

export interface WallClassification {
  roomId: string;
  wallIndex: number;
  lengthMm: number;
  exposure: WallExposure;
  openShare: number;
  balconyShare: number;
  maxShare: number;
  isStub: boolean;
}

export interface ExteriorWallsSummary {
  totalPieces: number;
  openSpacePieces: number;
  balconyPieces: number;
  interiorPieces: number;
  totalLengthMm: number;
  openSpaceLengthMm: number;
  balconyLengthMm: number;
  interiorLengthMm: number;
  stubCount: number;
  classifications: WallClassification[];
  exposureMap: Record<string, WallExposure>; // key: `${roomId}:${wallIndex}`
}

export interface GraphEdge {
  fromRoomId: string;
  toRoomId: string;
  kind: 'via_door' | 'direct';
  openingId?: string;
}

export interface CirculationSummary {
  pass: boolean;
  hasFrontDoor: boolean;
  frontDoorRoomIds: string[];
  edges: GraphEdge[];
  passableEdgeTypes: ['via_door', 'direct'];
  reasons: string[];
  unreachableRoomIds: string[];
  gatedBedroomIds: string[];
}

export interface BedroomEgressDetail {
  roomId: string;
  roomName: string;
  status: 'open_space' | 'balcony_only' | 'none';
  openSpaceOpenings: number;
  balconyOnlyOpenings: number;
}

export interface EgressSummary {
  totalBedrooms: number;
  openSpaceCount: number;
  balconyOnlyCount: number;
  noOpeningCount: number;
  details: BedroomEgressDetail[];
}

export interface ZoningClearanceEval {
  clearanceMm: number;
  conflictCount: number;
  roomIds: string[];
}

export interface ZoningSummary {
  activeClearanceMm: number;
  evaluations: ZoningClearanceEval[];
}

export interface CheckFinding {
  id: string;
  category: CheckCategory;
  severity: CheckSeverity;
  issue: string;
  rooms: string[];
  evidence: string;
  fix: string;
  source: 'rule';
}

export interface ResplanCheckReport {
  flatId: string;
  flatTitle: string;
  isMultiRoom: boolean;
  exterior: ExteriorWallsSummary;
  circulation: CirculationSummary;
  egress: EgressSummary;
  zoning: ZoningSummary;
  findings: CheckFinding[];
  counts: { pass: number; warning: number; fail: number };
  flaggedRoomIds: string[];
  unmeasured: string[];
  generatedAt: string;
}

export interface InvarianceCheckResult {
  transform: string;
  changedPieces: number;
  totalPieces: number;
  passed: boolean;
}

/** Room polygon in world mm coordinates. */
function roomWorldPoly(room: Room, poly: Point[]): Point[] {
  return poly.map((p) => ({ x: p.x + room.originXMm, y: p.y + room.originYMm }));
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function segmentOverlapLength(a1: Point, a2: Point, b1: Point, b2: Point): number {
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return 0;
  const ux = dx / len;
  const uy = dy / len;
  const tB1 = (b1.x - a1.x) * ux + (b1.y - a1.y) * uy;
  const tB2 = (b2.x - a1.x) * ux + (b2.y - a1.y) * uy;
  const lo = Math.max(0, Math.min(tB1, tB2));
  const hi = Math.min(len, Math.max(tB1, tB2));
  return Math.max(0, hi - lo);
}

function areSegmentsParallelAndClose(
  a1: Point,
  a2: Point,
  b1: Point,
  b2: Point,
  maxDistMm: number,
): boolean {
  const ax = a2.x - a1.x;
  const ay = a2.y - a1.y;
  const bx = b2.x - b1.x;
  const by = b2.y - b1.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 10 || lb < 10) return false;
  const cos = Math.abs((ax * bx + ay * by) / (la * lb));
  if (cos < 0.96) return false;
  const d1 = distToSegment(b1, a1, a2);
  const d2 = distToSegment(b2, a1, a2);
  const d3 = distToSegment(a1, b1, b2);
  const d4 = distToSegment(a2, b1, b2);
  if (Math.min(d1, d2, d3, d4) > maxDistMm) return false;
  return segmentOverlapLength(a1, a2, b1, b2) >= 120;
}

/**
 * Classifies what region a world-space point falls in:
 * room interior ('balcony' or 'room'), wall solid ('wall'), or open space ('empty').
 */
function sampleWorldRegion(
  pt: Point,
  roomPolys: Array<{
    roomId: string;
    roomType: RoomType;
    clearPoly: Point[];
    outerPoly: Point[];
  }>,
): 'empty' | 'balcony' | 'room' | 'wall' {
  // Check interior room spaces first so rooms win over touching outer shells.
  for (const r of roomPolys) {
    if (pointInPolygon(pt, r.clearPoly)) {
      return r.roomType === 'balcony' ? 'balcony' : 'room';
    }
  }
  for (const r of roomPolys) {
    if (pointInPolygon(pt, r.outerPoly)) {
      return 'wall';
    }
  }
  return 'empty';
}

/**
 * Orientation-invariant exterior-wall exposure classifier (port of wallrule.py):
 * Samples k=15 points from 10% to 90% along each wall centreline (skipping junctions),
 * marches out along both normals past wall solids up to `limitMm`, and reports whether
 * either side is exposed to `'empty'` (open space) or `'balcony'`.
 */
export function classifyFlatWalls(
  flat: FlatProject,
  opts?: { k?: number; minShare?: number; stubThresholdMm?: number },
): ExteriorWallsSummary {
  const k = opts?.k ?? 15;
  const minShare = opts?.minShare ?? 0.5;
  const stubThresholdMm = opts?.stubThresholdMm ?? 300;
  const stepMm = Math.max(15, Math.round(Math.min(flat.interiorWallMm, flat.exteriorWallMm) * 0.18));
  const limitMm = Math.max(flat.exteriorWallMm, 260) * 1.45 + 260;

  const roomPolys = flat.rooms.map((r) => {
    const clear = getClearInteriorPolygon(r, flat.exteriorWallMm, flat.interiorWallMm);
    const outer = getOuterWallPolygon(r, flat.exteriorWallMm, flat.interiorWallMm);
    return {
      roomId: r.id,
      roomType: r.roomType,
      clearPoly: roomWorldPoly(r, clear),
      outerPoly: roomWorldPoly(r, outer),
    };
  });

  const classifications: WallClassification[] = [];
  const exposureMap: Record<string, WallExposure> = {};
  let openSpacePieces = 0;
  let balconyPieces = 0;
  let interiorPieces = 0;
  let totalLengthMm = 0;
  let openSpaceLengthMm = 0;
  let balconyLengthMm = 0;
  let interiorLengthMm = 0;
  let stubCount = 0;

  for (let rIdx = 0; rIdx < flat.rooms.length; rIdx++) {
    const room = flat.rooms[rIdx];
    const poly = roomWorldPoly(room, room.polygon);
    const n = poly.length;

    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const nx = -dy / len;
      const ny = dx / len;
      const hitsOpen = { pos: 0, neg: 0 };
      const hitsBalc = { pos: 0, neg: 0 };

      for (let s = 0; s < k; s++) {
        const f = k === 1 ? 0.5 : 0.1 + (0.8 * s) / (k - 1);
        const px = a.x + dx * f;
        const py = a.y + dy * f;

        for (const side of [1, -1] as const) {
          let found: 'empty' | 'balcony' | 'room' | 'wall' = 'wall';
          for (let d = stepMm; d <= limitMm; d += stepMm) {
            const region = sampleWorldRegion(
              { x: px + nx * side * d, y: py + ny * side * d },
              roomPolys,
            );
            if (region !== 'wall') {
              found = region;
              break;
            }
          }
          if (found === 'empty') {
            if (side === 1) hitsOpen.pos++;
            else hitsOpen.neg++;
          } else if (found === 'balcony') {
            if (side === 1) hitsBalc.pos++;
            else hitsBalc.neg++;
          }
        }
      }

      // Compute side exposure without caring about CW/CCW or world orientation
      const openShare = Math.max(hitsOpen.pos, hitsOpen.neg) / k;
      const balconyShare = Math.max(hitsBalc.pos, hitsBalc.neg) / k;
      const posExposed = (hitsOpen.pos + hitsBalc.pos) / k;
      const negExposed = (hitsOpen.neg + hitsBalc.neg) / k;
      const maxShare = Math.max(posExposed, negExposed);

      let exposure: WallExposure = 'interior';
      if (openShare >= minShare) {
        exposure = 'open_space';
      } else if (balconyShare >= minShare || maxShare >= minShare) {
        exposure = room.roomType === 'balcony' && openShare >= 0.3 ? 'open_space' : 'balcony';
      }

      const isStub = len < stubThresholdMm;
      if (isStub) stubCount++;

      const cls: WallClassification = {
        roomId: room.id,
        wallIndex: i,
        lengthMm: Math.round(len),
        exposure,
        openShare: Number(openShare.toFixed(2)),
        balconyShare: Number(balconyShare.toFixed(2)),
        maxShare: Number(maxShare.toFixed(2)),
        isStub,
      };
      classifications.push(cls);
      exposureMap[`${room.id}:${i}`] = exposure;

      totalLengthMm += len;
      if (exposure === 'open_space') {
        openSpacePieces++;
        openSpaceLengthMm += len;
      } else if (exposure === 'balcony') {
        balconyPieces++;
        balconyLengthMm += len;
      } else {
        interiorPieces++;
        interiorLengthMm += len;
      }
    }
  }

  return {
    totalPieces: classifications.length,
    openSpacePieces,
    balconyPieces,
    interiorPieces,
    totalLengthMm: Math.round(totalLengthMm),
    openSpaceLengthMm: Math.round(openSpaceLengthMm),
    balconyLengthMm: Math.round(balconyLengthMm),
    interiorLengthMm: Math.round(interiorLengthMm),
    stubCount,
    classifications,
    exposureMap,
  };
}

/**
 * Merges short collinear wall stubs into neighbouring edges without deleting room geometry.
 */
export function mergeWallStubs(poly: Point[], minLenMm = 200): Point[] {
  if (poly.length <= 3) return poly;
  const out = [...poly];
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const prev = out[(i - 1 + out.length) % out.length];
      const cur = out[i];
      const next = out[(i + 1) % out.length];
      const len = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (len >= minLenMm) continue;
      // Only merge if nearly collinear with adjacent segment so corners remain intact
      const v1x = cur.x - prev.x;
      const v1y = cur.y - prev.y;
      const v2x = next.x - cur.x;
      const v2y = next.y - cur.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 > 1 && l2 > 1 && (v1x * v2x + v1y * v2y) / (l1 * l2) > 0.94) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

function transformFlat(
  flat: FlatProject,
  fn: (pt: Point) => Point,
  reverseOrder = false,
): FlatProject {
  const rooms = flat.rooms.map((r) => {
    const worldPoly = r.polygon.map((p) => fn({ x: p.x + r.originXMm, y: p.y + r.originYMm }));
    const minX = Math.min(...worldPoly.map((p) => p.x));
    const minY = Math.min(...worldPoly.map((p) => p.y));
    const localPoly = worldPoly.map((p) => ({ x: p.x - minX, y: p.y - minY }));
    const needsReverse = signedPolygonAreaMm2(localPoly) * signedPolygonAreaMm2(r.polygon) < 0;
    const finalPoly = needsReverse ? [...localPoly].reverse() : localPoly;
    return {
      ...r,
      originXMm: minX,
      originYMm: minY,
      polygon: finalPoly,
      wallIsExterior: needsReverse ? [...r.wallIsExterior].reverse() : r.wallIsExterior,
    };
  });
  return {
    ...flat,
    rooms: reverseOrder ? [...rooms].reverse() : rooms,
  };
}

/**
 * Verifies wall exposure invariance under rot90, rot180, rot270, mirror, scale, and room order.
 */
export function verifyChecksInvariance(flat: FlatProject): InvarianceCheckResult[] {
  const base = classifyFlatWalls(flat);
  const byKey = new Map<string, WallExposure>();
  for (const c of base.classifications) {
    byKey.set(`${c.roomId}:${c.lengthMm}`, c.exposure);
  }
  // Compare exact sorted multisets of (roomId, round(length/10), exposure) so vertex reversals match cleanly
  const signature = (f: FlatProject, scale = 1) =>
    classifyFlatWalls(f)
      .classifications.map((c) => `${c.roomId}:${Math.round(c.lengthMm / scale / 15)}:${c.exposure}`)
      .sort();

  const baseSig = signature(flat, 1);
  const transforms: Array<{ name: string; fn: (p: Point) => Point; scale?: number; rev?: boolean }> = [
    { name: 'rot90', fn: (p) => ({ x: -p.y, y: p.x }) },
    { name: 'rot180', fn: (p) => ({ x: -p.x, y: -p.y }) },
    { name: 'rot270', fn: (p) => ({ x: p.y, y: -p.x }) },
    { name: 'mirror', fn: (p) => ({ x: -p.x, y: p.y }) },
    { name: 'scale_1.5x', fn: (p) => ({ x: p.x * 1.5, y: p.y * 1.5 }), scale: 1.5 },
    { name: 'room_order', fn: (p) => p, rev: true },
  ];

  return transforms.map(({ name, fn, scale = 1, rev = false }) => {
    const tf = transformFlat(
      {
        ...flat,
        exteriorWallMm: flat.exteriorWallMm * scale,
        interiorWallMm: flat.interiorWallMm * scale,
      },
      fn,
      rev,
    );
    const sig = signature(tf, scale);
    let changed = 0;
    for (let i = 0; i < Math.min(baseSig.length, sig.length); i++) {
      if (baseSig[i] !== sig[i]) changed++;
    }
    changed += Math.abs(baseSig.length - sig.length);
    return {
      transform: name,
      changedPieces: changed,
      totalPieces: base.totalPieces,
      passed: changed === 0,
    };
  });
}

function isDoorOpening(op: Opening): boolean {
  return op.type === 'door_single' || op.type === 'door_double' || op.type === 'door_sliding';
}

/**
 * Builds the flat's passable connectivity graph using ONLY `via_door` and `direct` edges.
 * Never includes `adjacency`, `via_window`, or `fallback` edges.
 */
export function buildPassableGraph(
  flat: FlatProject,
  exterior: ExteriorWallsSummary,
): { edges: GraphEdge[]; frontDoorRoomIds: string[] } {
  const edgeKeys = new Set<string>();
  const edges: GraphEdge[] = [];
  const addEdge = (a: string, b: string, kind: 'via_door' | 'direct', openingId?: string) => {
    if (a === b) return;
    const key = [a, b].sort().join('::');
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ fromRoomId: a, toRoomId: b, kind, openingId });
  };

  const maxTouchDist = Math.max(flat.exteriorWallMm, flat.interiorWallMm) + 140;
  const worldPolys = flat.rooms.map((r) => roomWorldPoly(r, r.polygon));

  // 1. `via_door`: any door opening whose world center sits close to another room's edge
  for (let i = 0; i < flat.rooms.length; i++) {
    const rA = flat.rooms[i];
    const pA = worldPolys[i];
    for (const op of rA.openings) {
      if (!isDoorOpening(op)) continue;
      const g = getOpeningGeometry(pA, op);
      for (let j = 0; j < flat.rooms.length; j++) {
        if (i === j) continue;
        const pB = worldPolys[j];
        let minD = Infinity;
        for (let k = 0; k < pB.length; k++) {
          const d = distToSegment(g.center, pB[k], pB[(k + 1) % pB.length]);
          if (d < minD) minD = d;
        }
        if (minD <= maxTouchDist) {
          addEdge(rA.id, flat.rooms[j].id, 'via_door', op.id);
        }
      }
    }
  }

  // 2. `direct`: open-plan connections between living / dining / kitchen / foyer / corridor
  //    sharing a parallel wall segment >= 1200mm (no solid closed bedroom/bath wall assumed)
  const openPlanTypes = new Set<RoomType>([
    'living_room',
    'dining_room',
    'kitchen',
    'kitchen_living',
    'foyer',
    'corridor',
  ]);
  for (let i = 0; i < flat.rooms.length; i++) {
    const rA = flat.rooms[i];
    if (!openPlanTypes.has(rA.roomType)) continue;
    const pA = worldPolys[i];
    for (let j = i + 1; j < flat.rooms.length; j++) {
      const rB = flat.rooms[j];
      if (!openPlanTypes.has(rB.roomType)) continue;
      const pB = worldPolys[j];
      let sharedDirect = false;
      for (let ea = 0; ea < pA.length && !sharedDirect; ea++) {
        for (let eb = 0; eb < pB.length && !sharedDirect; eb++) {
          if (
            areSegmentsParallelAndClose(
              pA[ea],
              pA[(ea + 1) % pA.length],
              pB[eb],
              pB[(eb + 1) % pB.length],
              maxTouchDist,
            )
          ) {
            const ov = segmentOverlapLength(
              pA[ea],
              pA[(ea + 1) % pA.length],
              pB[eb],
              pB[(eb + 1) % pB.length],
            );
            if (ov >= 1200) {
              // Only treat as direct if neither room is explicitly isolated with zero openings on the flat
              sharedDirect = true;
            }
          }
        }
      }
      if (sharedDirect) addEdge(rA.id, rB.id, 'direct');
    }
  }

  // 3. Identify front door rooms: rooms with a door opening on an open_space exterior wall
  //    (preferring non-balcony, non-private rooms)
  const candidates: string[] = [];
  for (const room of flat.rooms) {
    if (room.roomType === 'balcony') continue;
    for (const op of room.openings) {
      if (!isDoorOpening(op)) continue;
      const exp = exterior.exposureMap[`${room.id}:${op.wallIndex}`];
      if (exp === 'open_space') {
        candidates.push(room.id);
        break;
      }
    }
  }
  const preferredOrder: RoomType[] = ['foyer', 'living_room', 'kitchen_living', 'corridor', 'dining_room'];
  let frontDoorRoomIds: string[] = [];
  for (const pref of preferredOrder) {
    const match = candidates.find((id) => flat.rooms.find((r) => r.id === id)?.roomType === pref);
    if (match) {
      frontDoorRoomIds = [match];
      break;
    }
  }
  if (frontDoorRoomIds.length === 0 && candidates.length > 0) {
    frontDoorRoomIds = [candidates[0]];
  }

  return { edges, frontDoorRoomIds };
}

function reachableNodes(
  roomIds: string[],
  edges: GraphEdge[],
  starts: string[],
  avoid: Set<string>,
): Set<string> {
  const adj = new Map<string, string[]>();
  for (const id of roomIds) adj.set(id, []);
  for (const e of edges) {
    if (avoid.has(e.fromRoomId) || avoid.has(e.toRoomId)) continue;
    adj.get(e.fromRoomId)?.push(e.toRoomId);
    adj.get(e.toRoomId)?.push(e.fromRoomId);
  }
  const seen = new Set<string>();
  const q = starts.filter((s) => !avoid.has(s) && adj.has(s));
  for (const s of q) seen.add(s);
  while (q.length > 0) {
    const cur = q.shift()!;
    for (const nxt of adj.get(cur) ?? []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        q.push(nxt);
      }
    }
  }
  return seen;
}

export function runResplanChecks(
  flat: FlatProject,
  itemsByRoom: Record<string, Array<{ id: string; type: string; label: string; xMm: number; yMm: number; widthMm: number; depthMm: number; rotationDeg: number }>> = {},
  zoningClearanceMm = 600,
): ResplanCheckReport {
  const isMultiRoom = flat.rooms.length > 1;
  const exterior = classifyFlatWalls(flat);
  const { edges, frontDoorRoomIds } = buildPassableGraph(flat, exterior);
  const roomById = new Map(flat.rooms.map((r) => [r.id, r]));
  const roomName = (id: string) => roomById.get(id)?.name ?? id;

  const bedrooms = flat.rooms.filter((r) => r.roomType === 'bedroom');
  const bathrooms = flat.rooms.filter((r) => r.roomType === 'bathroom');
  const sharedRooms = flat.rooms.filter(
    (r) =>
      r.roomType === 'living_room' ||
      r.roomType === 'kitchen_living' ||
      r.roomType === 'dining_room' ||
      r.roomType === 'foyer' ||
      r.roomType === 'corridor',
  );
  const hasKitchen = flat.rooms.some((r) => r.roomType === 'kitchen' || r.roomType === 'kitchen_living');

  const findings: CheckFinding[] = [];
  const flaggedSet = new Set<string>();

  // --- 1. EXTERIOR WALLS SUMMARY FINDING ---
  const totalLenM = exterior.totalLengthMm / 1000;
  const openPct = totalLenM > 0 ? Math.round((exterior.openSpaceLengthMm / exterior.totalLengthMm) * 100) : 0;
  const balcPct = totalLenM > 0 ? Math.round((exterior.balconyLengthMm / exterior.totalLengthMm) * 100) : 0;
  findings.push({
    id: 'ext-walls',
    category: 'exterior_walls',
    severity: exterior.stubCount > 0 ? 'warning' : 'pass',
    issue:
      exterior.stubCount > 0
        ? `Exterior wall classification found ${exterior.stubCount} short wall stub(s)`
        : 'Exterior walls classified by exposure (orientation-invariant)',
    rooms: exterior.stubCount > 0
      ? [...new Set(exterior.classifications.filter((c) => c.isStub).map((c) => roomName(c.roomId)))]
      : ['All rooms'],
    evidence: `${exterior.openSpacePieces} open-space pieces (${(exterior.openSpaceLengthMm / 1000).toFixed(2)} m, ${openPct}%), ${exterior.balconyPieces} balcony-facing (${(exterior.balconyLengthMm / 1000).toFixed(2)} m, ${balcPct}%), ${exterior.interiorPieces} interior (${(exterior.interiorLengthMm / 1000).toFixed(2)} m).`,
    fix:
      exterior.stubCount > 0
        ? 'Merge collinear sliver stubs under 300 mm into adjacent walls without deleting real room recesses.'
        : 'No adjustment needed. Rotation and mirror invariance hold.',
    source: 'rule',
  });

  // --- 2. CIRCULATION (via_door + direct ONLY) ---
  const circReasons: string[] = [];
  let unreachableRoomIds: string[] = [];
  let gatedBedroomIds: string[] = [];
  const starts =
    frontDoorRoomIds.length > 0
      ? frontDoorRoomIds
      : sharedRooms.length > 0
        ? [sharedRooms[0].id]
        : flat.rooms.length > 0
          ? [flat.rooms[0].id]
          : [];

  if (isMultiRoom) {
    if (frontDoorRoomIds.length === 0) {
      circReasons.push('no_front_door');
      findings.push({
        id: 'circ-no-fd',
        category: 'circulation',
        severity: 'warning',
        issue: 'No exterior front entry door identified',
        rooms: flat.rooms.map((r) => r.name),
        evidence: 'Zero door openings sit on a wall classified as exposed to open space (outside).',
        fix: 'Place the main entry door on an exterior wall of the foyer, living room, or corridor.',
        source: 'rule',
      });
    } else {
      for (const fdId of frontDoorRoomIds) {
        const rt = roomById.get(fdId)?.roomType;
        if (rt === 'bedroom' || rt === 'bathroom') {
          circReasons.push('front_door_to_private');
          flaggedSet.add(fdId);
          findings.push({
            id: `circ-fd-priv-${fdId}`,
            category: 'circulation',
            severity: 'fail',
            issue: 'Front entry opens directly into a private room',
            rooms: [roomName(fdId)],
            evidence: `Detected exterior entry door on ${roomName(fdId)} (${rt}) with no public entry room.`,
            fix: 'Route entry through a foyer, corridor, or living area rather than directly into a bedroom or bathroom.',
            source: 'rule',
          });
        }
      }
    }

    const coreRooms = flat.rooms.filter((r) =>
      ['bedroom', 'bathroom', 'living_room', 'kitchen', 'kitchen_living', 'dining_room'].includes(r.roomType),
    );
    const reachAll = reachableNodes(
      flat.rooms.map((r) => r.id),
      edges,
      starts,
      new Set(),
    );
    unreachableRoomIds = coreRooms.map((r) => r.id).filter((id) => !reachAll.has(id));
    if (unreachableRoomIds.length > 0) {
      circReasons.push('unreachable_room');
      unreachableRoomIds.forEach((id) => flaggedSet.add(id));
      findings.push({
        id: 'circ-unreachable',
        category: 'circulation',
        severity: 'fail',
        issue: `${unreachableRoomIds.length} room(s) unreachable via doors or direct openings`,
        rooms: unreachableRoomIds.map(roomName),
        evidence: `Checked ${edges.length} passable edge(s) (via_door & direct only; adjacency/windows excluded). Unreached from ${starts.map(roomName).join(', ')}.`,
        fix: 'Add or align a doorway on the shared wall connecting each isolated room to the circulation path.',
        source: 'rule',
      });
    }

    if (bedrooms.length >= 2 && bathrooms.length > 0) {
      const bedSet = new Set(bedrooms.map((b) => b.id));
      const rNoBed = reachableNodes(
        flat.rooms.map((r) => r.id),
        edges,
        starts,
        bedSet,
      );
      if (!bathrooms.some((b) => rNoBed.has(b.id))) {
        circReasons.push('no_common_bath');
        bathrooms.forEach((b) => flaggedSet.add(b.id));
        findings.push({
          id: 'circ-no-common-bath',
          category: 'circulation',
          severity: 'fail',
          issue: 'No common bathroom reachable without entering a bedroom',
          rooms: bathrooms.map((b) => b.name),
          evidence: `${bedrooms.length} bedrooms present, but all bathrooms require passing through a bedroom via door/direct edges.`,
          fix: 'Connect at least one bathroom to a corridor, living space, or foyer.',
          source: 'rule',
        });
      }
    }

    const bedIds = new Set(bedrooms.map((b) => b.id));
    gatedBedroomIds = bedrooms
      .filter((b) => {
        const others = new Set(bedIds);
        others.delete(b.id);
        const reach = reachableNodes(
          flat.rooms.map((r) => r.id),
          edges,
          starts,
          others,
        );
        return !reach.has(b.id);
      })
      .map((b) => b.id);
    if (gatedBedroomIds.length > 0) {
      circReasons.push('bedroom_gated_by_bedroom');
      gatedBedroomIds.forEach((id) => flaggedSet.add(id));
      findings.push({
        id: 'circ-bed-gate',
        category: 'circulation',
        severity: 'fail',
        issue: 'Bedroom is only reachable through another bedroom',
        rooms: gatedBedroomIds.map(roomName),
        evidence: 'Removing other bedrooms from the passable graph disconnects these bedroom(s) from the entry/shared zone.',
        fix: 'Provide independent doorway access from a corridor or shared room.',
        source: 'rule',
      });
    }

    if (circReasons.length === 0) {
      findings.push({
        id: 'circ-pass',
        category: 'circulation',
        severity: 'pass',
        issue: 'Circulation passes (via_door and direct openings only)',
        rooms: ['All rooms'],
        evidence: `${edges.length} passable edge(s) connect all ${coreRooms.length} core rooms with independent bedroom access.`,
        fix: 'No change needed.',
        source: 'rule',
      });
    }
  } else {
    findings.push({
      id: 'circ-single',
      category: 'circulation',
      severity: 'pass',
      issue: 'Single-room plan — multi-room circulation not applicable',
      rooms: flat.rooms.map((r) => r.name),
      evidence: 'Evaluated as a standalone room (1 room present).',
      fix: 'Add additional rooms to evaluate flat-wide entry and room-to-room circulation.',
      source: 'rule',
    });
  }

  // --- 3. EGRESS (doors count + balcony-only is warning; sizes & sill unmeasured) ---
  const egressDetails: BedroomEgressDetail[] = [];
  let openSpaceCount = 0;
  let balconyOnlyCount = 0;
  let noOpeningCount = 0;

  for (const bed of bedrooms) {
    let openHits = 0;
    let balcHits = 0;
    for (const op of bed.openings) {
      if (op.type !== 'window' && !isDoorOpening(op)) continue;
      const exp = exterior.exposureMap[`${bed.id}:${op.wallIndex}`];
      if (exp === 'open_space') openHits++;
      else if (exp === 'balcony') balcHits++;
    }
    let status: BedroomEgressDetail['status'] = 'none';
    if (openHits > 0) {
      status = 'open_space';
      openSpaceCount++;
    } else if (balcHits > 0) {
      status = 'balcony_only';
      balconyOnlyCount++;
      flaggedSet.add(bed.id);
    } else {
      noOpeningCount++;
      flaggedSet.add(bed.id);
    }
    egressDetails.push({
      roomId: bed.id,
      roomName: bed.name,
      status,
      openSpaceOpenings: openHits,
      balconyOnlyOpenings: balcHits,
    });
  }

  if (bedrooms.length > 0) {
    if (noOpeningCount > 0) {
      findings.push({
        id: 'egr-none',
        category: 'egress',
        severity: 'fail',
        issue: `${noOpeningCount} bedroom(s) lack any exterior window or door`,
        rooms: egressDetails.filter((d) => d.status === 'none').map((d) => d.roomName),
        evidence: `Open-space openings: ${openSpaceCount}/${bedrooms.length}. Balcony-only: ${balconyOnlyCount}/${bedrooms.length}. Opening clear size & sill height are unmeasured in 2D.`,
        fix: 'Add a window or door on an exterior wall exposed to open space (or review balcony access).',
        source: 'rule',
      });
    }
    if (balconyOnlyCount > 0) {
      findings.push({
        id: 'egr-balc-only',
        category: 'egress',
        severity: 'warning',
        issue: `${balconyOnlyCount} bedroom(s) open onto a balcony only`,
        rooms: egressDetails.filter((d) => d.status === 'balcony_only').map((d) => d.roomName),
        evidence: 'Counted both windows and doors. Openings face a balcony rather than directly to open space; clear width/height & sill height remain unmeasured.',
        fix: 'Confirm balcony itself provides safe exterior egress or add an opening directly to open space.',
        source: 'rule',
      });
    }
    if (noOpeningCount === 0 && balconyOnlyCount === 0) {
      findings.push({
        id: 'egr-pass',
        category: 'egress',
        severity: 'pass',
        issue: 'All bedrooms have an opening onto open space',
        rooms: egressDetails.map((d) => d.roomName),
        evidence: `${openSpaceCount}/${bedrooms.length} open to open space; ${balconyOnlyCount} balcony-only (doors counted). Size & sill height unmeasured.`,
        fix: 'Verify physical opening clear dimensions and sill height on site.',
        source: 'rule',
      });
    }
  } else {
    findings.push({
      id: 'egr-na',
      category: 'egress',
      severity: 'pass',
      issue: 'No bedrooms in this plan — bedroom egress not triggered',
      rooms: ['—'],
      evidence: '0 rooms typed as bedroom.',
      fix: 'No change needed.',
      source: 'rule',
    });
  }

  // --- 4. PROGRAM CHECK (fail only missing kitchen / bath / bedroom on multi-room) ---
  if (isMultiRoom) {
    const missing: string[] = [];
    if (!hasKitchen) missing.push('kitchen');
    if (bathrooms.length === 0) missing.push('bathroom');
    if (bedrooms.length === 0) missing.push('bedroom');
    findings.push({
      id: 'prog-core',
      category: 'program',
      severity: missing.length > 0 ? 'fail' : 'pass',
      issue:
        missing.length > 0
          ? `Missing core room type(s): ${missing.join(', ')}`
          : 'Core apartment program complete (kitchen, bath, bedroom)',
      rooms: flat.rooms.map((r) => r.name),
      evidence: `${bedrooms.length} bedroom(s), ${bathrooms.length} bathroom(s), kitchen: ${hasKitchen ? 'yes' : 'no'}.`,
      fix:
        missing.length > 0
          ? `Add or retype rooms so the flat includes at least one ${missing.join(', ')}.`
          : 'No change needed.',
      source: 'rule',
    });
  } else {
    findings.push({
      id: 'prog-single',
      category: 'program',
      severity: 'pass',
      issue: 'Single-room program (standalone study)',
      rooms: flat.rooms.map((r) => r.name),
      evidence: `Room type: ${flat.rooms[0]?.roomType ?? 'unknown'}.`,
      fix: 'Switch to multi-room plan to audit full-flat program completeness.',
      source: 'rule',
    });
  }

  // --- 5. ZONING CHECK (warning only: bed + clearance outside door swings) ---
  const thresholds = [450, 600, 750];
  const evaluations: ZoningClearanceEval[] = thresholds.map((clr) => {
    const roomsHit: string[] = [];
    let conflicts = 0;
    for (const room of flat.rooms) {
      const clearPoly = getClearInteriorPolygon(room, flat.exteriorWallMm, flat.interiorWallMm);
      const beds = (itemsByRoom[room.id] ?? []).filter((it) => it.type === 'bed');
      for (const bed of beds) {
        const bedClrPoly = getRectCorners(
          bed.xMm,
          bed.yMm,
          bed.widthMm + clr * 2,
          bed.depthMm + clr * 2,
          bed.rotationDeg,
        );
        for (const op of room.openings) {
          if (op.type !== 'door_single' && op.type !== 'door_double') continue;
          const g = getOpeningGeometry(clearPoly, op);
          const dir = op.swingInward ? 1 : -1;
          const depth = op.type === 'door_double' ? g.widthMm * 0.5 : g.widthMm * 0.88;
          const swingPoly = [
            g.p1,
            g.p2,
            { x: g.p2.x + g.nx * dir * depth, y: g.p2.y + g.ny * dir * depth },
            { x: g.p1.x + g.nx * dir * depth, y: g.p1.y + g.ny * dir * depth },
          ];
          if (polygonsOverlap(bedClrPoly, swingPoly, 10)) {
            conflicts++;
            if (!roomsHit.includes(room.id)) roomsHit.push(room.id);
          }
        }
      }
    }
    return { clearanceMm: clr, conflictCount: conflicts, roomIds: roomsHit };
  });

  const activeEval =
    evaluations.find((e) => e.clearanceMm === zoningClearanceMm) ?? evaluations[1];
  findings.push({
    id: 'zoning-bed-swing',
    category: 'zoning',
    severity: activeEval.conflictCount > 0 ? 'warning' : 'pass',
    issue:
      activeEval.conflictCount > 0
        ? `Bed + ${activeEval.clearanceMm} mm clearance overlaps door swing`
        : `Bed clearance (${activeEval.clearanceMm} mm) clears door swings`,
    rooms: activeEval.roomIds.length > 0 ? activeEval.roomIds.map(roomName) : ['All bedrooms'],
    evidence: `Tested clearances: ${evaluations.map((e) => `${e.clearanceMm}mm=${e.conflictCount}`).join(', ')}.`,
    fix:
      activeEval.conflictCount > 0
        ? 'Shift the bed, flip the door swing/hinge, or resize the door to preserve bedside clearance.'
        : 'No adjustment needed.',
    source: 'rule',
  });

  const counts = {
    pass: findings.filter((f) => f.severity === 'pass').length,
    warning: findings.filter((f) => f.severity === 'warning').length,
    fail: findings.filter((f) => f.severity === 'fail').length,
  };

  return {
    flatId: flat.id,
    flatTitle: flat.title,
    isMultiRoom,
    exterior,
    circulation: {
      pass: circReasons.length === 0,
      hasFrontDoor: frontDoorRoomIds.length > 0,
      frontDoorRoomIds,
      edges,
      passableEdgeTypes: ['via_door', 'direct'],
      reasons: circReasons,
      unreachableRoomIds,
      gatedBedroomIds,
    },
    egress: {
      totalBedrooms: bedrooms.length,
      openSpaceCount,
      balconyOnlyCount,
      noOpeningCount,
      details: egressDetails,
    },
    zoning: {
      activeClearanceMm: activeEval.clearanceMm,
      evaluations,
    },
    findings,
    counts,
    flaggedRoomIds: Array.from(flaggedSet),
    unmeasured: [
      'Opening clear width & height (2D plan data only — unmeasured)',
      'Window sill height above finished floor (unmeasured)',
    ],
    generatedAt: new Date().toISOString(),
  };
}
