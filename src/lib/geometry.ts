import type {
  AreaMode,
  DisplayUnit,
  Fixture,
  FurnitureItem,
  GeometryDiagnostics,
  GeometryIssue,
  Opening,
  Point,
  Room,
} from '../types/plan.ts';

export function formatLength(mm: number, unit: DisplayUnit): string {
  if (unit === 'mm') return `${Math.round(mm).toLocaleString('en-US')} mm`;
  if (unit === 'm') return `${(mm / 1000).toFixed(2)} m`;
  const totalInches = mm / 25.4;
  const feet = Math.floor(totalInches / 12);
  const inches = Math.round(totalInches - feet * 12);
  if (inches === 12) return `${feet + 1}' 0"`;
  return `${feet}' ${inches}"`;
}

export function formatArea(sqm: number, unit: DisplayUnit): string {
  if (unit === 'ft_in') {
    return `${(sqm * 10.7639).toFixed(1)} ft²`;
  }
  return `${sqm.toFixed(2)} m²`;
}

export function formatLengthShort(mm: number, unit: DisplayUnit): string {
  if (unit === 'mm') return `${Math.round(mm)}`;
  if (unit === 'm') return `${(mm / 1000).toFixed(2)}`;
  const totalInches = mm / 25.4;
  const feet = Math.floor(totalInches / 12);
  const inches = Math.round(totalInches - feet * 12);
  if (inches === 12) return `${feet + 1}'0"`;
  return `${feet}'${inches}"`;
}

export function formatDimsWDH(
  widthMm: number,
  depthMm: number,
  heightMm: number,
  unit: DisplayUnit,
): string {
  if (unit === 'mm') return `${Math.round(widthMm)} × ${Math.round(depthMm)} × ${Math.round(heightMm)} mm`;
  if (unit === 'm') {
    return `${(widthMm / 1000).toFixed(2)} × ${(depthMm / 1000).toFixed(2)} × ${(heightMm / 1000).toFixed(2)} m`;
  }
  return `${formatLengthShort(widthMm, 'ft_in')} × ${formatLengthShort(depthMm, 'ft_in')} × ${formatLengthShort(heightMm, 'ft_in')}`;
}

export function getItemFootprintSqm(widthMm: number, depthMm: number): number {
  return (Math.max(0, widthMm) * Math.max(0, depthMm)) / 1_000_000;
}

export function computeFurnitureCoverage(items: FurnitureItem[], clearAreaSqm: number) {
  const footprintSqm = items
    .filter((it) => it.zLayer === 'base')
    .reduce((sum, it) => sum + getItemFootprintSqm(it.widthMm, it.depthMm), 0);
  const pct = clearAreaSqm > 0 ? Math.min(999, Math.round((footprintSqm / clearAreaSqm) * 100)) : 0;
  return { footprintSqm, pct };
}

export function parseInputLengthToMm(raw: string, unit: DisplayUnit): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (unit === 'mm') {
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }
  if (unit === 'm') {
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : null;
  }
  // ft_in: accept "12'6", "12' 6\"", "12.5"
  const match = s.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft)?\s*(\d+(?:\.\d+)?)?\s*(?:"|in)?$/i);
  if (!match) return null;
  const ft = Number(match[1]);
  const inch = match[2] ? Number(match[2]) : 0;
  return Math.round((ft * 12 + inch) * 25.4);
}

export function signedPolygonAreaMm2(poly: Point[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

export function polygonAreaSqm(poly: Point[]): number {
  if (poly.length < 3) return 0;
  return Math.abs(signedPolygonAreaMm2(poly)) / 1_000_000;
}

export function polygonBounds(poly: Point[]) {
  if (poly.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function polygonCentroid(poly: Point[]): Point {
  if (poly.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / poly.length, y: y / poly.length };
}

/**
 * Computes an offset polygon (positive inset shrinks inward to yield clear interior space).
 * Uses half wall thickness per edge from centreline.
 */
export function offsetPolygon(
  poly: Point[],
  edgeOffsets: number[],
): Point[] {
  const n = poly.length;
  if (n < 3) return poly;
  const ccw = signedPolygonAreaMm2(poly) > 0;
  const lines: { p: Point; d: Point }[] = [];

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Inward normal for CCW polygon is (-dy, dx)/len; for CW it is (dy, -dx)/len
    const nx = ccw ? -dy / len : dy / len;
    const ny = ccw ? dx / len : -dx / len;
    const off = edgeOffsets[i] ?? 0;
    lines.push({
      p: { x: a.x + nx * off, y: a.y + ny * off },
      d: { x: dx / len, y: dy / len },
    });
  }

  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prevIdx = (i - 1 + n) % n;
    const corner = poly[i];
    const l1 = lines[prevIdx];
    const l2 = lines[i];
    const offPrev = edgeOffsets[prevIdx] ?? 0;
    const offCur = edgeOffsets[i] ?? 0;
    const det = l1.d.x * l2.d.y - l1.d.y * l2.d.x;

    // Reference both lines at the shared corner vertex so t measures only miter distance from the corner
    const p1x = corner.x + (l1.p.x - poly[prevIdx].x);
    const p1y = corner.y + (l1.p.y - poly[prevIdx].y);
    const p2x = corner.x + (l2.p.x - poly[i].x);
    const p2y = corner.y + (l2.p.y - poly[i].y);

    if (Math.abs(det) < 1e-4) {
      out.push({ x: (p1x + p2x) / 2, y: (p1y + p2y) / 2 });
      continue;
    }

    const rx = p2x - p1x;
    const ry = p2y - p1y;
    const t = (rx * l2.d.y - ry * l2.d.x) / det;
    const maxMiter = Math.max(Math.abs(offPrev), Math.abs(offCur)) * 4 + 50;
    const clampedT = Math.max(-maxMiter, Math.min(maxMiter, t));
    out.push({
      x: p1x + l1.d.x * clampedT,
      y: p1y + l1.d.y * clampedT,
    });
  }
  return out;
}

export function getRoomWallHalfOffsets(
  room: Pick<Room, 'polygon' | 'wallIsExterior'>,
  exteriorWallMm: number,
  interiorWallMm: number,
): number[] {
  return room.polygon.map((_, i) =>
    (room.wallIsExterior[i] ?? true) ? exteriorWallMm / 2 : interiorWallMm / 2,
  );
}

export function getClearInteriorPolygon(
  room: Pick<Room, 'polygon' | 'wallIsExterior'>,
  exteriorWallMm: number,
  interiorWallMm: number,
): Point[] {
  return offsetPolygon(
    room.polygon,
    getRoomWallHalfOffsets(room, exteriorWallMm, interiorWallMm),
  );
}

export function getOuterWallPolygon(
  room: Pick<Room, 'polygon' | 'wallIsExterior'>,
  exteriorWallMm: number,
  interiorWallMm: number,
): Point[] {
  return offsetPolygon(
    room.polygon,
    getRoomWallHalfOffsets(room, exteriorWallMm, interiorWallMm).map((v) => -v),
  );
}

export function getRoomArea(
  room: Pick<Room, 'polygon' | 'wallIsExterior'>,
  exteriorWallMm: number,
  interiorWallMm: number,
  mode: AreaMode,
): number {
  if (mode === 'centreline') return polygonAreaSqm(room.polygon);
  return polygonAreaSqm(getClearInteriorPolygon(room, exteriorWallMm, interiorWallMm));
}

export function pointInPolygon(pt: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function getRectCorners(
  xMm: number,
  yMm: number,
  widthMm: number,
  depthMm: number,
  rotationDeg: number,
): Point[] {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = widthMm / 2;
  const hd = depthMm / 2;
  const local: Point[] = [
    { x: -hw, y: -hd },
    { x: hw, y: -hd },
    { x: hw, y: hd },
    { x: -hw, y: hd },
  ];
  return local.map((p) => ({
    x: xMm + p.x * cos - p.y * sin,
    y: yMm + p.x * sin + p.y * cos,
  }));
}

function projectPoly(poly: Point[], axis: Point): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const p of poly) {
    const proj = p.x * axis.x + p.y * axis.y;
    if (proj < min) min = proj;
    if (proj > max) max = proj;
  }
  return [min, max];
}

export function polygonsOverlap(a: Point[], b: Point[], marginMm = 15): boolean {
  const polys = [a, b];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const p1 = poly[i];
      const p2 = poly[(i + 1) % poly.length];
      const edgeX = p2.x - p1.x;
      const edgeY = p2.y - p1.y;
      const len = Math.hypot(edgeX, edgeY) || 1;
      const axis = { x: -edgeY / len, y: edgeX / len };
      const [minA, maxA] = projectPoly(a, axis);
      const [minB, maxB] = projectPoly(b, axis);
      if (maxA - marginMm <= minB || maxB - marginMm <= minA) {
        return false;
      }
    }
  }
  return true;
}

export function getOpeningGeometry(poly: Point[], opening: Opening) {
  const n = poly.length;
  const idx = ((opening.wallIndex % n) + n) % n;
  const a = poly[idx];
  const b = poly[(idx + 1) % n];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const wallLen = Math.hypot(dx, dy) || 1;
  const tx = dx / wallLen;
  const ty = dy / wallLen;
  const ccw = signedPolygonAreaMm2(poly) > 0;
  // inward normal
  const nx = ccw ? -ty : ty;
  const ny = ccw ? tx : -tx;
  const cx = a.x + dx * opening.offsetRatio;
  const cy = a.y + dy * opening.offsetRatio;
  const hw = Math.min(opening.widthMm, wallLen * 0.92) / 2;
  const p1 = { x: cx - tx * hw, y: cy - ty * hw };
  const p2 = { x: cx + tx * hw, y: cy + ty * hw };
  const angleDeg = (Math.atan2(ty, tx) * 180) / Math.PI;
  return { p1, p2, center: { x: cx, y: cy }, tx, ty, nx, ny, angleDeg, widthMm: hw * 2 };
}

function getDoorSwingClearancePoly(poly: Point[], opening: Opening): Point[] | null {
  if (opening.type === 'window' || opening.type === 'door_sliding') return null;
  const geom = getOpeningGeometry(poly, opening);
  const dir = opening.swingInward ? 1 : -1;
  const depth = opening.type === 'door_double' ? geom.widthMm * 0.5 : geom.widthMm * 0.88;
  return [
    geom.p1,
    geom.p2,
    { x: geom.p2.x + geom.nx * dir * depth, y: geom.p2.y + geom.ny * dir * depth },
    { x: geom.p1.x + geom.nx * dir * depth, y: geom.p1.y + geom.ny * dir * depth },
  ];
}

function isAllowedLayerPair(a: FurnitureItem, b: FurnitureItem): string | null {
  if (a.zLayer === 'floor_rug' || b.zLayer === 'floor_rug') {
    return `${a.label} layered with ${b.label}`;
  }
  if (a.zLayer === 'tabletop' || b.zLayer === 'tabletop') {
    return `${a.label} placed on ${b.label}`;
  }
  const pair = new Set([a.type, b.type]);
  if (
    (pair.has('chair') && pair.has('dining_table')) ||
    (pair.has('desk_chair') && pair.has('desk'))
  ) {
    return `${a.label} tucked at ${b.label}`;
  }
  return null;
}

export function runGeometryDiagnostics(
  room: Pick<Room, 'polygon' | 'wallIsExterior' | 'openings' | 'fixtures' | 'ceilingHeightMm'>,
  items: FurnitureItem[],
  exteriorWallMm: number,
  interiorWallMm: number,
): GeometryDiagnostics {
  const clearPoly = getClearInteriorPolygon(room, exteriorWallMm, interiorWallMm);
  const areaCentrelineSqm = polygonAreaSqm(room.polygon);
  const areaClearSqm = polygonAreaSqm(clearPoly);
  const issues: GeometryIssue[] = [];
  const allowedLayerInteractions: string[] = [];

  let outOfBoundsCount = 0;
  let overlapCount = 0;
  let doorBlockedCount = 0;
  let fixtureOverlapCount = 0;
  let heightWarningCount = 0;

  // 1. Bounds check (exclude tabletop lamps since they sit on tables checked below)
  for (const item of items) {
    const corners = getRectCorners(item.xMm, item.yMm, item.widthMm, item.depthMm, item.rotationDeg);
    const outCorners = corners.filter((c) => !pointInPolygon(c, clearPoly));
    // Allow minor rounding tolerance (if all corners slightly touch centreline polygon when clear fails)
    if (outCorners.length > 0 && corners.some((c) => !pointInPolygon(c, room.polygon) || outCorners.length >= 1)) {
      // Double-check against slight inward tolerance by testing point shrunk 35mm toward center
      const severelyOut = corners.some((c) => {
        const vx = c.x - item.xMm;
        const vy = c.y - item.yMm;
        const len = Math.hypot(vx, vy) || 1;
        const test = { x: c.x - (vx / len) * 35, y: c.y - (vy / len) * 35 };
        return !pointInPolygon(test, clearPoly);
      });
      if (severelyOut) {
        outOfBoundsCount++;
        issues.push({
          id: `oob-${item.id}`,
          kind: 'out_of_bounds',
          severity: 'error',
          itemIds: [item.id],
          message: `${item.label} extends outside the clear interior walls.`,
        });
      }
    }
  }

  // 2. Layer-aware furniture-to-furniture overlap check
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    const polyA = getRectCorners(a.xMm, a.yMm, a.widthMm, a.depthMm, a.rotationDeg);
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      const polyB = getRectCorners(b.xMm, b.yMm, b.widthMm, b.depthMm, b.rotationDeg);
      if (!polygonsOverlap(polyA, polyB, 25)) continue;
      const allowed = isAllowedLayerPair(a, b);
      if (allowed) {
        allowedLayerInteractions.push(allowed);
      } else {
        overlapCount++;
        issues.push({
          id: `ov-${a.id}-${b.id}`,
          kind: 'overlap',
          severity: 'error',
          itemIds: [a.id, b.id],
          message: `${a.label} overlaps ${b.label}.`,
        });
      }
    }
  }

  // 3. Doorway swing obstruction (ignore rugs)
  for (const opening of room.openings) {
    const swingPoly = getDoorSwingClearancePoly(clearPoly, opening);
    if (!swingPoly) continue;
    for (const item of items) {
      if (item.zLayer === 'floor_rug' || item.zLayer === 'tabletop') continue;
      const itemPoly = getRectCorners(item.xMm, item.yMm, item.widthMm, item.depthMm, item.rotationDeg);
      if (polygonsOverlap(itemPoly, swingPoly, 35)) {
        doorBlockedCount++;
        issues.push({
          id: `door-${opening.id}-${item.id}`,
          kind: 'door_blocked',
          severity: 'warning',
          itemIds: [item.id],
          message: `${item.label} enters the ${opening.type === 'door_double' ? 'double door' : 'door'} swing arc.`,
        });
      }
    }
  }

  // 4. Fixture overlap check (ignore rugs & tabletop items)
  for (const fixture of room.fixtures as Fixture[]) {
    const fixPoly = getRectCorners(
      fixture.xMm,
      fixture.yMm,
      fixture.widthMm,
      fixture.depthMm,
      fixture.rotationDeg,
    );
    for (const item of items) {
      if (item.zLayer === 'floor_rug' || item.zLayer === 'tabletop') continue;
      const itemPoly = getRectCorners(item.xMm, item.yMm, item.widthMm, item.depthMm, item.rotationDeg);
      if (polygonsOverlap(itemPoly, fixPoly, 20)) {
        fixtureOverlapCount++;
        issues.push({
          id: `fix-${fixture.id}-${item.id}`,
          kind: 'fixture_overlap',
          severity: 'error',
          itemIds: [item.id],
          message: `${item.label} collides with fixed fixture "${fixture.label}".`,
        });
      }
    }
  }

  // 5. Ceiling clearance warning check when heightMm is present
  const ceilingMm = room.ceilingHeightMm ?? 2700;
  for (const item of items) {
    if (typeof item.heightMm === 'number' && item.heightMm > ceilingMm) {
      heightWarningCount++;
      issues.push({
        id: `ceil-${item.id}`,
        kind: 'height_exceeds_ceiling',
        severity: 'warning',
        itemIds: [item.id],
        message: `${item.label} height (${Math.round(item.heightMm)} mm) exceeds room ceiling (${Math.round(ceilingMm)} mm).`,
      });
    }
  }

  const hasHardFailure =
    outOfBoundsCount > 0 || overlapCount > 0 || doorBlockedCount > 0 || fixtureOverlapCount > 0;
  return {
    status: hasHardFailure ? 'failed' : 'passed',
    label: hasHardFailure ? 'Geometry checks failed' : 'Geometry checks passed',
    areaCentrelineSqm,
    areaClearSqm,
    outOfBoundsCount,
    overlapCount,
    doorBlockedCount,
    fixtureOverlapCount,
    heightWarningCount,
    allowedLayerInteractions,
    issues,
  };
}
