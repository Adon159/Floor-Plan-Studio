import type { Point, Room, RoomType } from '../types/plan.ts';
import type {
  CadDocument,
  CadEntity,
  CadLayer,
  CadLineEntity,
  CadPolylineEntity,
  CadRectEntity,
  CadSnapResult,
  CadToolId,
} from './cad-types.ts';
import { createDefaultCadDocument } from './cad-types.ts';

const CAD_STORAGE_PREFIX = 'flatplan_cad_doc_v1_';

export function loadCadDocument(flatId: string): CadDocument {
  if (typeof window === 'undefined') return createDefaultCadDocument();
  try {
    const raw = window.localStorage.getItem(CAD_STORAGE_PREFIX + flatId);
    if (!raw) return createDefaultCadDocument();
    const parsed = JSON.parse(raw) as Partial<CadDocument>;
    if (!Array.isArray(parsed.layers) || parsed.layers.length === 0) {
      return createDefaultCadDocument();
    }
    const entities = Array.isArray(parsed.entities) ? (parsed.entities as CadEntity[]) : [];
    const activeLayerId =
      typeof parsed.activeLayerId === 'string' &&
      parsed.layers.some((l) => l.id === parsed.activeLayerId)
        ? parsed.activeLayerId
        : parsed.layers[0].id;
    return {
      layers: parsed.layers as CadLayer[],
      entities,
      activeLayerId,
    };
  } catch {
    return createDefaultCadDocument();
  }
}

export function saveCadDocument(flatId: string, doc: CadDocument): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CAD_STORAGE_PREFIX + flatId, JSON.stringify(doc));
  } catch {
    // Ignore storage quota errors
  }
}

export function makeCadId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function angleDeg(a: Point, b: Point): number {
  return ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 360) % 360;
}

export function polygonSignedAreaMm2(pts: Point[]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

export function polygonAreaSqmCad(pts: Point[]): number {
  return Math.abs(polygonSignedAreaMm2(pts)) / 1_000_000;
}

export function polygonCentroidCad(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  const sx = pts.reduce((s, p) => s + p.x, 0);
  const sy = pts.reduce((s, p) => s + p.y, 0);
  return { x: sx / pts.length, y: sy / pts.length };
}

export function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function projectPointOntoSegment(p: Point, a: Point, b: Point): Point | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return null;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  if (t < 0 || t > 1) return null;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

interface Seg {
  a: Point;
  b: Point;
}

function segmentIntersection(s1: Seg, s2: Seg): Point | null {
  const x1 = s1.a.x;
  const y1 = s1.a.y;
  const x2 = s1.b.x;
  const y2 = s1.b.y;
  const x3 = s2.a.x;
  const y3 = s2.a.y;
  const x4 = s2.b.x;
  const y4 = s2.b.y;
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
}

export function extractEntitySegments(entities: CadEntity[], visibleIds: Set<string>): Seg[] {
  const segs: Seg[] = [];
  for (const e of entities) {
    if (!visibleIds.has(e.layerId)) continue;
    if (e.kind === 'line') {
      segs.push({ a: { x: e.x1, y: e.y1 }, b: { x: e.x2, y: e.y2 } });
    } else if (e.kind === 'polyline') {
      for (let i = 0; i < e.points.length - 1; i++) {
        segs.push({ a: e.points[i], b: e.points[i + 1] });
      }
      if (e.closed && e.points.length >= 3) {
        segs.push({ a: e.points[e.points.length - 1], b: e.points[0] });
      }
    } else if (e.kind === 'rect') {
      const p0 = { x: e.x, y: e.y };
      const p1 = { x: e.x + e.width, y: e.y };
      const p2 = { x: e.x + e.width, y: e.y + e.height };
      const p3 = { x: e.x, y: e.y + e.height };
      segs.push({ a: p0, b: p1 }, { a: p1, b: p2 }, { a: p2, b: p3 }, { a: p3, b: p0 });
    }
  }
  return segs;
}

export function findSnapPoint(
  raw: Point,
  entities: CadEntity[],
  layers: CadLayer[],
  options: {
    osnapEnabled: boolean;
    gridSnapMm: number;
    orthoEnabled: boolean;
    polarEnabled: boolean;
    anchorPoint: Point | null;
    toleranceMm: number;
    underlaySegments?: Seg[];
  },
): CadSnapResult {
  const visibleIds = new Set(layers.filter((l) => l.visible).map((l) => l.id));
  const tol = options.toleranceMm;

  // 1. OSNAP checks (endpoint, midpoint, intersection, perpendicular)
  if (options.osnapEnabled) {
    const segs = [
      ...extractEntitySegments(entities, visibleIds),
      ...(options.underlaySegments ?? []),
    ];

    let bestEnd: { p: Point; d: number } | null = null;
    let bestMid: { p: Point; d: number } | null = null;

    for (const s of segs) {
      for (const ep of [s.a, s.b]) {
        const d = dist(raw, ep);
        if (d <= tol && (!bestEnd || d < bestEnd.d)) bestEnd = { p: ep, d };
      }
      const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
      const dm = dist(raw, mid);
      if (dm <= tol && (!bestMid || dm < bestMid.d)) bestMid = { p: mid, d: dm };
    }

    for (const e of entities) {
      if (!visibleIds.has(e.layerId)) continue;
      if (e.kind === 'circle' || e.kind === 'arc') {
        const c = { x: e.cx, y: e.cy };
        const dc = dist(raw, c);
        if (dc <= tol && (!bestEnd || dc < bestEnd.d)) bestEnd = { p: c, d: dc };
      }
    }

    if (bestEnd) {
      return { point: { x: Math.round(bestEnd.p.x), y: Math.round(bestEnd.p.y) }, kind: 'endpoint' };
    }
    if (bestMid) {
      return { point: { x: Math.round(bestMid.p.x), y: Math.round(bestMid.p.y) }, kind: 'midpoint' };
    }

    // Intersection (check nearby segments up to 80 to stay instant)
    const nearby = segs.filter((s) => pointToSegmentDist(raw, s.a, s.b) <= tol * 2.5).slice(0, 40);
    for (let i = 0; i < nearby.length; i++) {
      for (let j = i + 1; j < nearby.length; j++) {
        const hit = segmentIntersection(nearby[i], nearby[j]);
        if (hit && dist(raw, hit) <= tol) {
          return { point: { x: Math.round(hit.x), y: Math.round(hit.y) }, kind: 'intersection' };
        }
      }
    }

    // Perpendicular from active anchor
    if (options.anchorPoint) {
      for (const s of nearby) {
        const proj = projectPointOntoSegment(options.anchorPoint, s.a, s.b);
        if (proj && dist(raw, proj) <= tol) {
          return { point: { x: Math.round(proj.x), y: Math.round(proj.y) }, kind: 'perpendicular' };
        }
      }
    }
  }

  // 2. Grid snap
  let p: Point = { x: raw.x, y: raw.y };
  let snappedKind: CadSnapResult['kind'] = null;
  if (options.gridSnapMm > 0) {
    const g = options.gridSnapMm;
    p = { x: Math.round(raw.x / g) * g, y: Math.round(raw.y / g) * g };
    snappedKind = 'grid';
  } else {
    p = { x: Math.round(raw.x), y: Math.round(raw.y) };
  }

  // 3. Ortho or Polar constraint from anchor point
  if (options.anchorPoint) {
    const dx = p.x - options.anchorPoint.x;
    const dy = p.y - options.anchorPoint.y;
    if (options.orthoEnabled) {
      if (Math.abs(dx) >= Math.abs(dy)) {
        p = { x: p.x, y: options.anchorPoint.y };
      } else {
        p = { x: options.anchorPoint.x, y: p.y };
      }
    } else if (options.polarEnabled && Math.hypot(dx, dy) > 1) {
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      const step = 15;
      const nearest = Math.round(ang / step) * step;
      if (Math.abs(ang - nearest) <= 4.5) {
        const len = Math.hypot(dx, dy);
        const rad = (nearest * Math.PI) / 180;
        p = {
          x: Math.round(options.anchorPoint.x + Math.cos(rad) * len),
          y: Math.round(options.anchorPoint.y + Math.sin(rad) * len),
        };
      }
    }
  }

  return { point: p, kind: snappedKind };
}

export function hitTestEntity(
  p: Point,
  entities: CadEntity[],
  layers: CadLayer[],
  toleranceMm: number,
): CadEntity | null {
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  for (let i = entities.length - 1; i >= 0; i--) {
    const e = entities[i];
    const layer = layerMap.get(e.layerId);
    if (!layer || !layer.visible || layer.locked) continue;

    if (e.kind === 'line') {
      if (pointToSegmentDist(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }) <= toleranceMm) return e;
    } else if (e.kind === 'polyline') {
      for (let j = 0; j < e.points.length - 1; j++) {
        if (pointToSegmentDist(p, e.points[j], e.points[j + 1]) <= toleranceMm) return e;
      }
      if (
        e.closed &&
        e.points.length >= 3 &&
        pointToSegmentDist(p, e.points[e.points.length - 1], e.points[0]) <= toleranceMm
      ) {
        return e;
      }
    } else if (e.kind === 'rect') {
      const p0 = { x: e.x, y: e.y };
      const p1 = { x: e.x + e.width, y: e.y };
      const p2 = { x: e.x + e.width, y: e.y + e.height };
      const p3 = { x: e.x, y: e.y + e.height };
      if (
        pointToSegmentDist(p, p0, p1) <= toleranceMm ||
        pointToSegmentDist(p, p1, p2) <= toleranceMm ||
        pointToSegmentDist(p, p2, p3) <= toleranceMm ||
        pointToSegmentDist(p, p3, p0) <= toleranceMm
      ) {
        return e;
      }
    } else if (e.kind === 'circle') {
      const d = Math.abs(Math.hypot(p.x - e.cx, p.y - e.cy) - e.radius);
      if (d <= toleranceMm) return e;
    } else if (e.kind === 'arc') {
      const d = Math.abs(Math.hypot(p.x - e.cx, p.y - e.cy) - e.radius);
      if (d <= toleranceMm) return e;
    } else if (e.kind === 'dim_linear') {
      if (pointToSegmentDist(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }) <= toleranceMm * 1.5) {
        return e;
      }
    } else if (e.kind === 'dim_area') {
      const c = polygonCentroidCad(e.points);
      if (dist(p, c) <= toleranceMm * 3) return e;
      for (let j = 0; j < e.points.length; j++) {
        if (pointToSegmentDist(p, e.points[j], e.points[(j + 1) % e.points.length]) <= toleranceMm) {
          return e;
        }
      }
    }
  }
  return null;
}

export function translateEntity(e: CadEntity, dx: number, dy: number): CadEntity {
  const rx = Math.round(dx);
  const ry = Math.round(dy);
  switch (e.kind) {
    case 'line':
      return { ...e, x1: e.x1 + rx, y1: e.y1 + ry, x2: e.x2 + rx, y2: e.y2 + ry };
    case 'polyline':
      return { ...e, points: e.points.map((p) => ({ x: p.x + rx, y: p.y + ry })) };
    case 'rect':
      return { ...e, x: e.x + rx, y: e.y + ry };
    case 'circle':
      return { ...e, cx: e.cx + rx, cy: e.cy + ry };
    case 'arc':
      return { ...e, cx: e.cx + rx, cy: e.cy + ry };
    case 'dim_linear':
      return { ...e, x1: e.x1 + rx, y1: e.y1 + ry, x2: e.x2 + rx, y2: e.y2 + ry };
    case 'dim_area':
      return { ...e, points: e.points.map((p) => ({ x: p.x + rx, y: p.y + ry })) };
  }
}

export function entityCenter(e: CadEntity): Point {
  switch (e.kind) {
    case 'line':
      return { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
    case 'polyline':
    case 'dim_area':
      return polygonCentroidCad(e.points);
    case 'rect':
      return { x: e.x + e.width / 2, y: e.y + e.height / 2 };
    case 'circle':
    case 'arc':
      return { x: e.cx, y: e.cy };
    case 'dim_linear':
      return { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 };
  }
}

function rotatePoint(p: Point, pivot: Point, deg: number): Point {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return {
    x: Math.round(pivot.x + dx * c - dy * s),
    y: Math.round(pivot.y + dx * s + dy * c),
  };
}

export function rotateEntity(e: CadEntity, pivot: Point, deg: number): CadEntity {
  switch (e.kind) {
    case 'line': {
      const p1 = rotatePoint({ x: e.x1, y: e.y1 }, pivot, deg);
      const p2 = rotatePoint({ x: e.x2, y: e.y2 }, pivot, deg);
      return { ...e, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }
    case 'polyline':
      return { ...e, points: e.points.map((pt) => rotatePoint(pt, pivot, deg)) };
    case 'rect': {
      const corners = [
        rotatePoint({ x: e.x, y: e.y }, pivot, deg),
        rotatePoint({ x: e.x + e.width, y: e.y }, pivot, deg),
        rotatePoint({ x: e.x + e.width, y: e.y + e.height }, pivot, deg),
        rotatePoint({ x: e.x, y: e.y + e.height }, pivot, deg),
      ];
      return {
        id: e.id,
        layerId: e.layerId,
        colorOverride: e.colorOverride,
        kind: 'polyline',
        points: corners,
        closed: true,
        isWall: e.isWall,
        thicknessMm: e.thicknessMm,
      };
    }
    case 'circle': {
      const c = rotatePoint({ x: e.cx, y: e.cy }, pivot, deg);
      return { ...e, cx: c.x, cy: c.y };
    }
    case 'arc': {
      const c = rotatePoint({ x: e.cx, y: e.cy }, pivot, deg);
      return {
        ...e,
        cx: c.x,
        cy: c.y,
        startAngleDeg: (e.startAngleDeg + deg + 360) % 360,
        endAngleDeg: (e.endAngleDeg + deg + 360) % 360,
      };
    }
    case 'dim_linear': {
      const p1 = rotatePoint({ x: e.x1, y: e.y1 }, pivot, deg);
      const p2 = rotatePoint({ x: e.x2, y: e.y2 }, pivot, deg);
      return { ...e, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, orientation: 'aligned' };
    }
    case 'dim_area':
      return { ...e, points: e.points.map((pt) => rotatePoint(pt, pivot, deg)) };
  }
}

export function mirrorEntity(e: CadEntity, pivot: Point, axis: 'vertical' | 'horizontal'): CadEntity {
  const m = (p: Point): Point =>
    axis === 'vertical'
      ? { x: Math.round(2 * pivot.x - p.x), y: p.y }
      : { x: p.x, y: Math.round(2 * pivot.y - p.y) };
  switch (e.kind) {
    case 'line': {
      const p1 = m({ x: e.x1, y: e.y1 });
      const p2 = m({ x: e.x2, y: e.y2 });
      return { ...e, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }
    case 'polyline':
      return { ...e, points: e.points.map(m) };
    case 'rect': {
      const p0 = m({ x: e.x, y: e.y });
      const p2 = m({ x: e.x + e.width, y: e.y + e.height });
      return {
        ...e,
        x: Math.min(p0.x, p2.x),
        y: Math.min(p0.y, p2.y),
        width: Math.abs(p2.x - p0.x),
        height: Math.abs(p2.y - p0.y),
      };
    }
    case 'circle': {
      const c = m({ x: e.cx, y: e.cy });
      return { ...e, cx: c.x, cy: c.y };
    }
    case 'arc': {
      const c = m({ x: e.cx, y: e.cy });
      const s = axis === 'vertical' ? (180 - e.endAngleDeg + 360) % 360 : (360 - e.endAngleDeg) % 360;
      const en = axis === 'vertical' ? (180 - e.startAngleDeg + 360) % 360 : (360 - e.startAngleDeg) % 360;
      return { ...e, cx: c.x, cy: c.y, startAngleDeg: s, endAngleDeg: en };
    }
    case 'dim_linear': {
      const p1 = m({ x: e.x1, y: e.y1 });
      const p2 = m({ x: e.x2, y: e.y2 });
      return { ...e, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }
    case 'dim_area':
      return { ...e, points: e.points.map(m) };
  }
}

export function offsetEntity(e: CadEntity, distanceMm: number): CadEntity | null {
  const id = makeCadId('off');
  if (e.kind === 'line') {
    const dx = e.x2 - e.x1;
    const dy = e.y2 - e.y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    const nx = (-dy / len) * distanceMm;
    const ny = (dx / len) * distanceMm;
    const out: CadLineEntity = {
      ...e,
      id,
      x1: Math.round(e.x1 + nx),
      y1: Math.round(e.y1 + ny),
      x2: Math.round(e.x2 + nx),
      y2: Math.round(e.y2 + ny),
    };
    return out;
  }
  if (e.kind === 'rect') {
    const w = e.width + distanceMm * 2;
    const h = e.height + distanceMm * 2;
    if (w < 50 || h < 50) return null;
    const out: CadRectEntity = {
      ...e,
      id,
      x: Math.round(e.x - distanceMm),
      y: Math.round(e.y - distanceMm),
      width: Math.round(w),
      height: Math.round(h),
    };
    return out;
  }
  if (e.kind === 'circle') {
    const r = e.radius + distanceMm;
    if (r < 25) return null;
    return { ...e, id, radius: Math.round(r) };
  }
  if (e.kind === 'polyline' && e.points.length >= 2) {
    const n = e.points.length;
    const shifted: Point[] = [];
    for (let i = 0; i < n; i++) {
      const prev = e.points[i === 0 ? (e.closed ? n - 1 : 0) : i - 1];
      const next = e.points[i === n - 1 ? (e.closed ? 0 : n - 1) : i + 1];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      shifted.push({
        x: Math.round(e.points[i].x + (-dy / len) * distanceMm),
        y: Math.round(e.points[i].y + (dx / len) * distanceMm),
      });
    }
    const out: CadPolylineEntity = { ...e, id, points: shifted };
    return out;
  }
  return null;
}

export function entityLengthMm(e: CadEntity): number {
  if (e.kind === 'line' || e.kind === 'dim_linear') {
    return Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
  }
  if (e.kind === 'polyline') {
    let sum = 0;
    for (let i = 0; i < e.points.length - 1; i++) sum += dist(e.points[i], e.points[i + 1]);
    if (e.closed && e.points.length >= 3) sum += dist(e.points[e.points.length - 1], e.points[0]);
    return sum;
  }
  if (e.kind === 'rect') return 2 * (e.width + e.height);
  if (e.kind === 'circle') return 2 * Math.PI * e.radius;
  if (e.kind === 'arc') {
    const sweep = ((e.endAngleDeg - e.startAngleDeg + 360) % 360) || 360;
    return (sweep / 360) * 2 * Math.PI * e.radius;
  }
  return 0;
}

export function entityAreaSqm(e: CadEntity): number | null {
  if (e.kind === 'rect') return (Math.abs(e.width * e.height)) / 1_000_000;
  if (e.kind === 'circle') return (Math.PI * e.radius * e.radius) / 1_000_000;
  if (e.kind === 'dim_area' || (e.kind === 'polyline' && e.closed && e.points.length >= 3)) {
    return polygonAreaSqmCad(e.points);
  }
  return null;
}

/** Converts a closed wall polyline or rectangle entity into a real Studio Room. */
export function cadEntityToStudioRoom(
  e: CadPolylineEntity | CadRectEntity,
  name: string,
  roomType: RoomType,
  ceilingHeightMm = 2700,
): Room | null {
  const absPts: Point[] =
    e.kind === 'rect'
      ? [
          { x: e.x, y: e.y },
          { x: e.x + e.width, y: e.y },
          { x: e.x + e.width, y: e.y + e.height },
          { x: e.x, y: e.y + e.height },
        ]
      : e.closed && e.points.length >= 3
        ? e.points
        : [];
  if (absPts.length < 3) return null;

  const minX = Math.min(...absPts.map((p) => p.x));
  const minY = Math.min(...absPts.map((p) => p.y));
  const relPts = absPts.map((p) => ({
    x: Math.round(p.x - minX),
    y: Math.round(p.y - minY),
  }));

  return {
    id: `cad-r-${Date.now().toString(36)}`,
    name: name.trim() || 'CAD Room',
    roomType,
    originXMm: Math.round(minX),
    originYMm: Math.round(minY),
    ceilingHeightMm,
    polygon: relPts,
    wallIsExterior: relPts.map(() => true),
    openings: [],
    fixtures: [],
  };
}

export type ParsedCadCommand =
  | { type: 'tool'; tool: CadToolId }
  | { type: 'action'; action: 'undo' | 'redo' | 'zoom_extents' | 'export_dxf' | 'import_dxf' | 'new_layer' | 'cancel' | 'finish' | 'clear_selection' }
  | { type: 'point'; point: Point }
  | { type: 'distance'; value: number }
  | { type: 'unknown'; raw: string };

const TOOL_ALIASES: Record<string, CadToolId> = {
  sel: 'select',
  select: 'select',
  esc: 'select',
  w: 'wall',
  wall: 'wall',
  pl: 'wall',
  polyline: 'wall',
  l: 'line',
  line: 'line',
  rec: 'rect',
  rect: 'rect',
  rectangle: 'rect',
  c: 'circle',
  circle: 'circle',
  a: 'arc',
  arc: 'arc',
  m: 'move',
  move: 'move',
  co: 'copy',
  cp: 'copy',
  copy: 'copy',
  ro: 'rotate',
  rot: 'rotate',
  rotate: 'rotate',
  mi: 'mirror',
  mirror: 'mirror',
  o: 'offset',
  offset: 'offset',
  e: 'delete',
  del: 'delete',
  erase: 'delete',
  delete: 'delete',
  d: 'dim_linear',
  dim: 'dim_linear',
  dl: 'dim_linear',
  da: 'dim_aligned',
  aligned: 'dim_aligned',
  area: 'dim_area',
  aa: 'dim_area',
};

export function parseCadCommandInput(rawInput: string, anchor: Point | null): ParsedCadCommand {
  const s = rawInput.trim();
  if (!s) return { type: 'action', action: 'finish' };

  const lower = s.toLowerCase();
  if (lower === 'u' || lower === 'undo') return { type: 'action', action: 'undo' };
  if (lower === 'redo') return { type: 'action', action: 'redo' };
  if (lower === 'z' || lower === 'ze' || lower === 'zoom') return { type: 'action', action: 'zoom_extents' };
  if (lower === 'dxf' || lower === 'export') return { type: 'action', action: 'export_dxf' };
  if (lower === 'import') return { type: 'action', action: 'import_dxf' };
  if (lower === 'la' || lower === 'layer') return { type: 'action', action: 'new_layer' };
  if (lower === 'done' || lower === 'close') return { type: 'action', action: 'finish' };

  if (lower in TOOL_ALIASES) {
    return { type: 'tool', tool: TOOL_ALIASES[lower] };
  }

  // Polar relative coordinate: @2400<90
  const polarMatch = s.match(/^@\s*(-?\d+(?:\.\d+)?)\s*<\s*(-?\d+(?:\.\d+)?)$/);
  if (polarMatch) {
    const base = anchor ?? { x: 0, y: 0 };
    const r = Number(polarMatch[1]);
    const deg = Number(polarMatch[2]);
    const rad = (deg * Math.PI) / 180;
    return {
      type: 'point',
      point: {
        x: Math.round(base.x + Math.cos(rad) * r),
        y: Math.round(base.y + Math.sin(rad) * r),
      },
    };
  }

  // Relative cartesian: @2400,0
  const relMatch = s.match(/^@\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (relMatch) {
    const base = anchor ?? { x: 0, y: 0 };
    return {
      type: 'point',
      point: {
        x: Math.round(base.x + Number(relMatch[1])),
        y: Math.round(base.y + Number(relMatch[2])),
      },
    };
  }

  // Absolute cartesian: 1200,800
  const absMatch = s.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (absMatch) {
    return {
      type: 'point',
      point: {
        x: Math.round(Number(absMatch[1])),
        y: Math.round(Number(absMatch[2])),
      },
    };
  }

  // Plain numeric distance / radius / angle
  const num = Number(s);
  if (Number.isFinite(num) && s.length > 0) {
    return { type: 'distance', value: num };
  }

  return { type: 'unknown', raw: s };
}
