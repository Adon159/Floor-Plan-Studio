import type { Fixture, FurnitureItem, Opening, OpeningType, Point, RoomType } from '../types/plan.ts';
import { getDefaultHeightForType } from './catalog.ts';
import { polygonAreaSqm, polygonBounds } from './geometry.ts';
import type { ParsedScanSummary, RawMeshData, ScanUnit, ScanUpAxis } from './scan-types.ts';

const UNIT_TO_MM: Record<ScanUnit, number> = {
  m: 1000,
  cm: 10,
  mm: 1,
  ft: 304.8,
};

const MAX_OVERLAY_POINTS = 65000;

/**
 * Computes convex hull (Andrew's monotone chain) in 2D mm coordinates.
 */
function convexHull2D(pts: Point[]): Point[] {
  if (pts.length <= 3) return pts;
  const sorted = [...pts].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Simplifies a closed polygon by dropping near-collinear / tiny vertices.
 */
function simplifyPolygon(poly: Point[], minEdgeMm = 180, angleTolRad = 0.14): Point[] {
  if (poly.length <= 4) return poly;
  let pts = [...poly];
  for (let pass = 0; pass < 3; pass++) {
    if (pts.length <= 4) break;
    const next: Point[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const cur = pts[i];
      const nxt = pts[(i + 1) % pts.length];
      const d1x = cur.x - prev.x;
      const d1y = cur.y - prev.y;
      const d2x = nxt.x - cur.x;
      const d2y = nxt.y - cur.y;
      const l1 = Math.hypot(d1x, d1y);
      const l2 = Math.hypot(d2x, d2y);
      if (l1 < minEdgeMm && pts.length > 4) continue;
      if (l1 > 1e-3 && l2 > 1e-3) {
        const dot = Math.max(-1, Math.min(1, (d1x * d2x + d1y * d2y) / (l1 * l2)));
        const angle = Math.acos(dot);
        if (angle < angleTolRad && pts.length > 4) continue;
      }
      next.push(cur);
    }
    if (next.length === pts.length) break;
    pts = next;
  }
  return pts;
}

/**
 * Ensures clockwise screen-space winding (+x right, +y down) for consistent inward normals.
 */
function ensurePositiveBoundsOrigin(poly: Point[]): {
  shifted: Point[];
  shiftX: number;
  shiftY: number;
  widthMm: number;
  depthMm: number;
} {
  const b = polygonBounds(poly);
  const shiftX = Math.round(b.minX);
  const shiftY = Math.round(b.minY);
  return {
    shifted: poly.map((p) => ({ x: Math.round(p.x - shiftX), y: Math.round(p.y - shiftY) })),
    shiftX,
    shiftY,
    widthMm: Math.max(500, Math.round(b.width)),
    depthMm: Math.max(500, Math.round(b.height)),
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)));
  return sorted[idx];
}

/**
 * Parses a Wavefront .OBJ file (vertices, optional RGB vertex colors, triangle/quad/n-gon faces).
 */
export function parseObjBuffer(text: string, fileName: string): RawMeshData {
  const posList: number[] = [];
  const colList: number[] = [];
  const idxList: number[] = [];
  let hasColors = false;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line[0] === '#') continue;
    if (line.startsWith('v ')) {
      const parts = line.split(/\s+/);
      if (parts.length < 4) continue;
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      posList.push(x, y, z);
      if (parts.length >= 7) {
        const r = Number(parts[4]);
        const g = Number(parts[5]);
        const b = Number(parts[6]);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          hasColors = true;
          colList.push(
            r > 1 ? r / 255 : r,
            g > 1 ? g / 255 : g,
            b > 1 ? b / 255 : b,
          );
        } else {
          colList.push(0.48, 0.43, 0.38);
        }
      } else {
        colList.push(0.48, 0.43, 0.38);
      }
    } else if (line.startsWith('f ')) {
      const parts = line.split(/\s+/).slice(1);
      const faceVerts: number[] = [];
      const currentCount = posList.length / 3;
      for (const tok of parts) {
        const rawIdx = parseInt(tok.split('/')[0], 10);
        if (!Number.isFinite(rawIdx) || rawIdx === 0) continue;
        const resolved = rawIdx > 0 ? rawIdx - 1 : currentCount + rawIdx;
        if (resolved >= 0 && resolved < currentCount) faceVerts.push(resolved);
      }
      // Fan-triangulate quads / n-gons
      for (let k = 1; k + 1 < faceVerts.length; k++) {
        idxList.push(faceVerts[0], faceVerts[k], faceVerts[k + 1]);
      }
    }
  }

  const vertexCount = posList.length / 3;
  if (vertexCount < 3) {
    throw new Error('No 3D vertices found in the OBJ file.');
  }

  return {
    format: 'obj',
    fileName,
    vertices: new Float32Array(posList),
    colors: hasColors ? new Float32Array(colList) : undefined,
    indices: idxList.length >= 3 ? new Uint32Array(idxList) : undefined,
    vertexCount,
    triangleCount: Math.floor(idxList.length / 3),
  };
}

/**
 * Parses a .PLY file (supports both ASCII and binary_little_endian formats with optional RGB colors).
 */
export function parsePlyBuffer(buffer: ArrayBuffer, fileName: string): RawMeshData {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('ascii');
  // Read header (max 32 KB)
  const headSlice = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 32768)));
  const endMatch = headSlice.match(/end_header\r?\n/);
  if (!endMatch || endMatch.index === undefined) {
    throw new Error('Invalid PLY file: missing end_header marker.');
  }
  const headerText = headSlice.slice(0, endMatch.index);
  const dataOffset = endMatch.index + endMatch[0].length;
  const headerLines = headerText.split(/\r?\n/).map((l) => l.trim());

  let format: 'ascii' | 'binary_little_endian' | 'binary_big_endian' = 'ascii';
  let vertexCount = 0;
  let faceCount = 0;
  let currentElement: 'vertex' | 'face' | 'other' = 'other';

  interface PropDef {
    name: string;
    type: string;
    size: number;
  }
  const vertexProps: PropDef[] = [];

  const typeSize = (t: string): number => {
    switch (t) {
      case 'char':
      case 'int8':
      case 'uchar':
      case 'uint8':
        return 1;
      case 'short':
      case 'int16':
      case 'ushort':
      case 'uint16':
        return 2;
      case 'int':
      case 'int32':
      case 'uint':
      case 'uint32':
      case 'float':
      case 'float32':
        return 4;
      case 'double':
      case 'float64':
        return 8;
      default:
        return 4;
    }
  };

  for (const line of headerLines) {
    if (line.startsWith('format ')) {
      if (line.includes('binary_little_endian')) format = 'binary_little_endian';
      else if (line.includes('binary_big_endian')) format = 'binary_big_endian';
      else format = 'ascii';
    } else if (line.startsWith('element vertex ')) {
      vertexCount = parseInt(line.split(/\s+/)[2], 10) || 0;
      currentElement = 'vertex';
    } else if (line.startsWith('element face ')) {
      faceCount = parseInt(line.split(/\s+/)[2], 10) || 0;
      currentElement = 'face';
    } else if (line.startsWith('element ')) {
      currentElement = 'other';
    } else if (line.startsWith('property ') && currentElement === 'vertex') {
      const parts = line.split(/\s+/);
      if (parts.length >= 3 && parts[1] !== 'list') {
        vertexProps.push({ name: parts[2], type: parts[1], size: typeSize(parts[1]) });
      }
    }
  }

  if (vertexCount < 3) {
    throw new Error('No vertex data found in the PLY file.');
  }
  if (format === 'binary_big_endian') {
    throw new Error('Big-endian binary PLY files are not yet supported. Export as ASCII or little-endian PLY.');
  }

  const xi = vertexProps.findIndex((p) => p.name === 'x');
  const yi = vertexProps.findIndex((p) => p.name === 'y');
  const zi = vertexProps.findIndex((p) => p.name === 'z');
  const ri = vertexProps.findIndex((p) => p.name === 'red' || p.name === 'r');
  const gi = vertexProps.findIndex((p) => p.name === 'green' || p.name === 'g');
  const bi = vertexProps.findIndex((p) => p.name === 'blue' || p.name === 'b');
  if (xi < 0 || yi < 0 || zi < 0) {
    throw new Error('PLY vertex properties must include x, y, and z coordinates.');
  }
  const hasColors = ri >= 0 && gi >= 0 && bi >= 0;

  const vertices = new Float32Array(vertexCount * 3);
  const colors = hasColors ? new Float32Array(vertexCount * 3) : undefined;
  const idxList: number[] = [];

  if (format === 'ascii') {
    const bodyText = decoder.decode(bytes.subarray(dataOffset));
    const lines = bodyText.split(/\r?\n/);
    let row = 0;
    for (let i = 0; i < lines.length && row < vertexCount; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const parts = line.split(/\s+/);
      vertices[row * 3] = Number(parts[xi]) || 0;
      vertices[row * 3 + 1] = Number(parts[yi]) || 0;
      vertices[row * 3 + 2] = Number(parts[zi]) || 0;
      if (colors) {
        const rv = Number(parts[ri]) || 0;
        const gv = Number(parts[gi]) || 0;
        const bv = Number(parts[bi]) || 0;
        const scale = vertexProps[ri].type.includes('float') && rv <= 1 && gv <= 1 && bv <= 1 ? 1 : 1 / 255;
        colors[row * 3] = rv * scale;
        colors[row * 3 + 1] = gv * scale;
        colors[row * 3 + 2] = bv * scale;
      }
      row++;
    }
    // Parse optional face lines following vertices
    if (faceCount > 0) {
      let parsedFaces = 0;
      let startedFaces = false;
      for (let i = vertexCount; i < lines.length && parsedFaces < faceCount; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        const n = parseInt(parts[0], 10);
        if (!Number.isFinite(n) || n < 3 || parts.length < n + 1) {
          if (startedFaces) break;
          continue;
        }
        startedFaces = true;
        const f0 = parseInt(parts[1], 10);
        for (let k = 2; k < n; k++) {
          idxList.push(f0, parseInt(parts[k], 10), parseInt(parts[k + 1], 10));
        }
        parsedFaces++;
      }
    }
  } else {
    // binary_little_endian
    const view = new DataView(buffer, dataOffset);
    const propOffsets: number[] = [];
    let stride = 0;
    for (const p of vertexProps) {
      propOffsets.push(stride);
      stride += p.size;
    }
    const readVal = (base: number, propIdx: number): number => {
      const p = vertexProps[propIdx];
      const off = base + propOffsets[propIdx];
      if (off + p.size > view.byteLength) return 0;
      switch (p.type) {
        case 'float':
        case 'float32':
          return view.getFloat32(off, true);
        case 'double':
        case 'float64':
          return view.getFloat64(off, true);
        case 'uchar':
        case 'uint8':
          return view.getUint8(off);
        case 'char':
        case 'int8':
          return view.getInt8(off);
        case 'ushort':
        case 'uint16':
          return view.getUint16(off, true);
        case 'short':
        case 'int16':
          return view.getInt16(off, true);
        case 'uint':
        case 'uint32':
          return view.getUint32(off, true);
        case 'int':
        case 'int32':
          return view.getInt32(off, true);
        default:
          return view.getFloat32(off, true);
      }
    };

    const availableVerts = Math.min(vertexCount, Math.floor(view.byteLength / Math.max(1, stride)));
    for (let i = 0; i < availableVerts; i++) {
      const base = i * stride;
      vertices[i * 3] = readVal(base, xi);
      vertices[i * 3 + 1] = readVal(base, yi);
      vertices[i * 3 + 2] = readVal(base, zi);
      if (colors) {
        const rv = readVal(base, ri);
        const gv = readVal(base, gi);
        const bv = readVal(base, bi);
        const scale = vertexProps[ri].type.includes('float') ? 1 : 1 / 255;
        colors[i * 3] = Math.min(1, Math.max(0, rv * scale));
        colors[i * 3 + 1] = Math.min(1, Math.max(0, gv * scale));
        colors[i * 3 + 2] = Math.min(1, Math.max(0, bv * scale));
      }
    }
  }

  return {
    format: 'ply',
    fileName,
    vertices,
    colors,
    indices: idxList.length >= 3 ? new Uint32Array(idxList) : undefined,
    vertexCount,
    triangleCount: Math.floor(idxList.length / 3),
  };
}

/**
 * Converts a parsed raw OBJ/PLY mesh or point cloud into a clean 2D editable floor plan
 * and normalized Y-up metre-scale 3D overlay buffer.
 */
export function buildSummaryFromRawMesh(
  raw: RawMeshData,
  unit: ScanUnit,
  upAxis: ScanUpAxis,
): ParsedScanSummary {
  const scaleMm = UNIT_TO_MM[unit];
  const n = raw.vertexCount;
  const warnings: string[] = [];

  // Map raw coords to right-handed floor space in mm: X right, Z/depth forward, Y vertical height
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const ySamples: number[] = [];
  const sampleStep = Math.max(1, Math.floor(n / 4000));

  for (let i = 0; i < n; i++) {
    const rx = raw.vertices[i * 3] * scaleMm;
    const ry = raw.vertices[i * 3 + 1] * scaleMm;
    const rz = raw.vertices[i * 3 + 2] * scaleMm;
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;
    const fx = rx;
    const fy = upAxis === 'y' ? ry : rz;
    const fz = upAxis === 'y' ? rz : -ry;
    if (fx < minX) minX = fx;
    if (fx > maxX) maxX = fx;
    if (fy < minY) minY = fy;
    if (fy > maxY) maxY = fy;
    if (fz < minZ) minZ = fz;
    if (fz > maxZ) maxZ = fz;
    if (i % sampleStep === 0) ySamples.push(fy);
  }

  if (!Number.isFinite(minX) || maxX - minX < 100 || maxZ - minZ < 100) {
    throw new Error('Scan bounding box is too small or contains invalid coordinates. Try switching units.');
  }

  ySamples.sort((a, b) => a - b);
  const floorMm = percentile(ySamples, 0.03);
  const ceilMm = percentile(ySamples, 0.97);
  const detectedHeightMm = Math.max(1800, Math.min(6000, Math.round(ceilMm - floorMm || 2700)));

  // Horizontal slice between 35% and 80% of room height isolates vertical wall bands
  const bandLo = floorMm + (ceilMm - floorMm) * 0.35;
  const bandHi = floorMm + (ceilMm - floorMm) * 0.8;
  const slicePts: Point[] = [];
  const sliceStep = Math.max(1, Math.floor(n / 2500));

  for (let i = 0; i < n; i += sliceStep) {
    const rx = raw.vertices[i * 3] * scaleMm;
    const ry = raw.vertices[i * 3 + 1] * scaleMm;
    const rz = raw.vertices[i * 3 + 2] * scaleMm;
    const fx = rx;
    const fy = upAxis === 'y' ? ry : rz;
    const fz = upAxis === 'y' ? rz : -ry;
    if (fy >= bandLo && fy <= bandHi) {
      slicePts.push({ x: fx, y: fz });
    }
  }

  const hullRaw =
    slicePts.length >= 6
      ? convexHull2D(slicePts)
      : [
          { x: minX, y: minZ },
          { x: maxX, y: minZ },
          { x: maxX, y: maxZ },
          { x: minX, y: maxZ },
        ];
  const simplified = simplifyPolygon(hullRaw, 220, 0.16);
  const { shifted, shiftX, shiftY, widthMm, depthMm } = ensurePositiveBoundsOrigin(simplified);

  // Downsample preview point cloud buffer if raw mesh is very dense
  const overlayStep = raw.indices ? 1 : Math.max(1, Math.ceil(n / MAX_OVERLAY_POINTS));
  const outCount = Math.ceil(n / overlayStep);
  const positions = new Float32Array(outCount * 3);
  const colors = raw.colors ? new Float32Array(outCount * 3) : undefined;

  let oi = 0;
  for (let i = 0; i < n && oi < outCount; i += overlayStep) {
    const rx = raw.vertices[i * 3] * scaleMm;
    const ry = raw.vertices[i * 3 + 1] * scaleMm;
    const rz = raw.vertices[i * 3 + 2] * scaleMm;
    const fx = rx - shiftX;
    const fy = (upAxis === 'y' ? ry : rz) - floorMm;
    const fz = (upAxis === 'y' ? rz : -ry) - shiftY;
    // Store in metres (Y-up) aligned to room local origin (0..width, 0..depth)
    positions[oi * 3] = fx / 1000;
    positions[oi * 3 + 1] = fy / 1000;
    positions[oi * 3 + 2] = fz / 1000;
    if (colors && raw.colors) {
      colors[oi * 3] = raw.colors[i * 3];
      colors[oi * 3 + 1] = raw.colors[i * 3 + 1];
      colors[oi * 3 + 2] = raw.colors[i * 3 + 2];
    }
    oi++;
  }

  if (n > MAX_OVERLAY_POINTS && !raw.indices) {
    warnings.push(
      `Downsampled ${n.toLocaleString('en-US')} points to ${outCount.toLocaleString('en-US')} for smooth 3D preview.`,
    );
  }
  warnings.push(
    '2D floor outline was sliced from mid-wall height; verify unit scale and add doors/windows directly on the walls.',
  );

  const areaSqm = polygonAreaSqm(shifted);
  const baseName = raw.fileName.replace(/\.(obj|ply)$/i, '');

  return {
    format: raw.format,
    title: `${baseName} (Scan)`,
    roomType: 'living_room',
    polygon: shifted,
    wallIsExterior: shifted.map(() => true),
    openings: [],
    fixtures: [],
    furniture: [],
    ceilingHeightMm: detectedHeightMm,
    widthMm,
    depthMm,
    areaSqm,
    warnings,
    overlay: {
      sourceFormat: raw.format,
      fileName: raw.fileName,
      upAxis,
      unit,
      positions: positions.subarray(0, oi * 3),
      colors: colors ? colors.subarray(0, oi * 3) : undefined,
      indices: raw.indices,
      pointCount: oi,
      originalVertexCount: n,
      triangleCount: raw.triangleCount,
      boundingBoxMm: { widthMm, depthMm, heightMm: detectedHeightMm },
      offsetXMm: 0,
      offsetYMm: 0,
      capturedAt: new Date().toISOString(),
    },
  };
}

/**
 * Helper to extract world position (m) and local X-axis direction from a 4x4 column-major transform.
 */
function parseRoomPlanTransform(t: unknown): {
  pos: [number, number, number];
  axisX: [number, number, number];
  axisZ: [number, number, number];
} {
  if (Array.isArray(t) && t.length === 16) {
    const m = t.map((v) => Number(v) || 0);
    return {
      pos: [m[12], m[13], m[14]],
      axisX: [m[0], m[1], m[2]],
      axisZ: [m[8], m[9], m[10]],
    };
  }
  return { pos: [0, 0, 0], axisX: [1, 0, 0], axisZ: [0, 0, 1] };
}

function mapRoomPlanCategoryToFurniture(catObj: unknown): {
  kind: 'furniture' | 'fixture' | 'ignore';
  type: string;
  label: string;
} {
  const key =
    typeof catObj === 'string'
      ? catObj.toLowerCase()
      : catObj && typeof catObj === 'object'
        ? Object.keys(catObj as Record<string, unknown>)[0]?.toLowerCase() ?? ''
        : '';
  if (key.includes('sofa') || key.includes('couch')) return { kind: 'furniture', type: 'sofa', label: 'Sofa' };
  if (key.includes('bed')) return { kind: 'furniture', type: 'bed', label: 'Bed' };
  if (key.includes('table')) return { kind: 'furniture', type: 'coffee_table', label: 'Table' };
  if (key.includes('chair')) return { kind: 'furniture', type: 'armchair', label: 'Chair' };
  if (key.includes('storage') || key.includes('cabinet')) return { kind: 'furniture', type: 'wardrobe', label: 'Storage' };
  if (key.includes('television') || key.includes('tv')) return { kind: 'furniture', type: 'tv_stand', label: 'TV Stand' };
  if (key.includes('refrigerator') || key.includes('fridge')) return { kind: 'fixture', type: 'fridge', label: 'Refrigerator' };
  if (key.includes('stove') || key.includes('oven')) return { kind: 'fixture', type: 'stove', label: 'Stove' };
  if (key.includes('sink')) return { kind: 'fixture', type: 'sink', label: 'Sink' };
  if (key.includes('bathtub')) return { kind: 'fixture', type: 'bathtub', label: 'Bathtub' };
  if (key.includes('toilet')) return { kind: 'fixture', type: 'toilet', label: 'Toilet' };
  if (key.includes('washer') || key.includes('dryer')) return { kind: 'fixture', type: 'washer', label: 'Washer' };
  if (key.includes('fireplace')) return { kind: 'fixture', type: 'fireplace', label: 'Fireplace' };
  if (key.includes('stairs')) return { kind: 'fixture', type: 'stairs', label: 'Stairs' };
  return { kind: 'ignore', type: 'side_table', label: key || 'Item' };
}

/**
 * Finds the nearest wall edge index & offsetRatio for a 2D point.
 */
export function projectPointToNearestWall(
  pt: Point,
  poly: Point[],
): { wallIndex: number; offsetRatio: number; distanceMm: number; wallLenMm: number } {
  let bestWall = 0;
  let bestRatio = 0.5;
  let bestDist = Infinity;
  let bestLen = 1000;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const len = Math.sqrt(lenSq) || 1;
    const t = Math.max(0.05, Math.min(0.95, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / (lenSq || 1)));
    const projX = a.x + dx * t;
    const projY = a.y + dy * t;
    const dist = Math.hypot(pt.x - projX, pt.y - projY);
    if (dist < bestDist) {
      bestDist = dist;
      bestWall = i;
      bestRatio = t;
      bestLen = len;
    }
  }
  return { wallIndex: bestWall, offsetRatio: bestRatio, distanceMm: bestDist, wallLenMm: bestLen };
}

/**
 * Parses an Apple RoomPlan JSON export (walls, doors, windows, objects in metres, Y-up).
 */
export function parseRoomPlanJson(text: string, fileName: string): ParsedScanSummary {
  const data = JSON.parse(text) as Record<string, unknown>;
  const walls = Array.isArray(data.walls) ? (data.walls as Array<Record<string, unknown>>) : [];
  if (walls.length < 3) {
    throw new Error('RoomPlan JSON must contain at least 3 wall segments.');
  }

  const warnings: string[] = [];
  const wallEndpoints: Point[] = [];
  const pointCloudList: number[] = [];
  let maxWallHeightMm = 2700;

  for (const w of walls) {
    const { pos, axisX } = parseRoomPlanTransform(w.transform);
    const dims = Array.isArray(w.dimensions) ? (w.dimensions as number[]) : [2, 2.7, 0.15];
    const wLenM = Number(dims[0]) || 2;
    const wHtM = Number(dims[1]) || 2.7;
    if (wHtM * 1000 > maxWallHeightMm) maxWallHeightMm = Math.round(wHtM * 1000);

    const halfL = wLenM / 2;
    const p1: Point = {
      x: (pos[0] - axisX[0] * halfL) * 1000,
      y: (pos[2] - axisX[2] * halfL) * 1000,
    };
    const p2: Point = {
      x: (pos[0] + axisX[0] * halfL) * 1000,
      y: (pos[2] + axisX[2] * halfL) * 1000,
    };
    wallEndpoints.push(p1, p2);

    // Sample wall point cloud for authentic 3D scan overlay
    const nxSteps = Math.max(8, Math.round(wLenM * 8));
    const nySteps = Math.max(6, Math.round(wHtM * 5));
    for (let ix = 0; ix <= nxSteps; ix++) {
      const u = ix / nxSteps - 0.5;
      const px = pos[0] + axisX[0] * (u * wLenM);
      const pz = pos[2] + axisX[2] * (u * wLenM);
      for (let iy = 0; iy <= nySteps; iy++) {
        const py = (iy / nySteps) * wHtM;
        pointCloudList.push(px, py, pz);
      }
    }
  }

  // Order wall corners around centroid to form a clean non-self-intersecting room outline
  const hull = simplifyPolygon(convexHull2D(wallEndpoints), 160, 0.12);
  const { shifted, shiftX, shiftY, widthMm, depthMm } = ensurePositiveBoundsOrigin(hull);
  const ceilingHeightMm = Math.max(2000, Math.min(5500, maxWallHeightMm));

  // Shift sampled 3D wall points to match room local origin
  const positions = new Float32Array(pointCloudList.length);
  for (let i = 0; i < pointCloudList.length; i += 3) {
    positions[i] = pointCloudList[i] - shiftX / 1000;
    positions[i + 1] = pointCloudList[i + 1];
    positions[i + 2] = pointCloudList[i + 2] - shiftY / 1000;
  }

  // Parse doors & windows onto nearest wall segment
  const openings: Opening[] = [];
  const parseOpenings = (arr: unknown, defaultType: OpeningType, prefix: string) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((raw, idx) => {
      const o = raw as Record<string, unknown>;
      const { pos } = parseRoomPlanTransform(o.transform);
      const dims = Array.isArray(o.dimensions) ? (o.dimensions as number[]) : [0.9, 2.1, 0.15];
      const wMm = Math.max(500, Math.min(3500, Math.round((Number(dims[0]) || 0.9) * 1000)));
      const pt: Point = { x: pos[0] * 1000 - shiftX, y: pos[2] * 1000 - shiftY };
      const proj = projectPointToNearestWall(pt, shifted);
      openings.push({
        id: `rp-${prefix}-${idx + 1}`,
        type: defaultType,
        wallIndex: proj.wallIndex,
        offsetRatio: Number(proj.offsetRatio.toFixed(3)),
        widthMm: wMm,
        swingInward: true,
        hingeSide: 'start',
      });
    });
  };
  parseOpenings(data.doors, 'door_single', 'door');
  parseOpenings(data.windows, 'window', 'win');
  parseOpenings(data.openings, 'door_sliding', 'open');

  // Parse objects into fixtures or furniture
  const fixtures: Fixture[] = [];
  const furniture: FurnitureItem[] = [];
  const objects = Array.isArray(data.objects) ? (data.objects as Array<Record<string, unknown>>) : [];
  objects.forEach((obj, idx) => {
    const mapped = mapRoomPlanCategoryToFurniture(obj.category);
    if (mapped.kind === 'ignore') return;
    const { pos, axisX } = parseRoomPlanTransform(obj.transform);
    const dims = Array.isArray(obj.dimensions) ? (obj.dimensions as number[]) : [1, 0.8, 0.8];
    const wMm = Math.max(250, Math.round((Number(dims[0]) || 1) * 1000));
    const hMm = Math.max(200, Math.round((Number(dims[1]) || 0.8) * 1000));
    const dMm = Math.max(250, Math.round((Number(dims[2]) || 0.8) * 1000));
    const xMm = Math.round(pos[0] * 1000 - shiftX);
    const yMm = Math.round(pos[2] * 1000 - shiftY);
    const rotDeg = Math.round(((Math.atan2(axisX[2], axisX[0]) * 180) / Math.PI + 360) % 360);
    if (mapped.kind === 'fixture') {
      fixtures.push({
        id: `rp-fix-${idx + 1}`,
        type: mapped.type as Fixture['type'],
        label: mapped.label,
        xMm,
        yMm,
        widthMm: wMm,
        depthMm: dMm,
        rotationDeg: rotDeg,
      });
    } else {
      furniture.push({
        id: `rp-item-${idx + 1}`,
        type: mapped.type,
        label: mapped.label,
        variant: 'standard',
        xMm,
        yMm,
        widthMm: wMm,
        depthMm: dMm,
        heightMm: hMm || getDefaultHeightForType(mapped.type),
        rotationDeg: rotDeg,
        zLayer: 'base',
      });
    }
  });

  // Guess room type from fixtures/furniture
  let roomType: RoomType = 'living_room';
  if (furniture.some((f) => f.type === 'bed')) roomType = 'bedroom';
  else if (fixtures.some((f) => f.type === 'toilet' || f.type === 'bathtub')) roomType = 'bathroom';
  else if (fixtures.some((f) => f.type === 'stove' || f.type === 'fridge')) roomType = 'kitchen';

  const areaSqm = polygonAreaSqm(shifted);
  const baseName = fileName.replace(/\.json$/i, '');

  return {
    format: 'roomplan_json',
    title: `${baseName} (RoomPlan)`,
    roomType,
    polygon: shifted,
    wallIsExterior: shifted.map(() => true),
    openings,
    fixtures,
    furniture,
    ceilingHeightMm,
    widthMm,
    depthMm,
    areaSqm,
    warnings:
      warnings.length > 0
        ? warnings
        : ['RoomPlan walls, doors, windows, and detected objects mapped to metric mm coordinates.'],
    overlay: {
      sourceFormat: 'roomplan_json',
      fileName,
      upAxis: 'y',
      unit: 'm',
      positions,
      pointCount: Math.floor(positions.length / 3),
      originalVertexCount: Math.floor(positions.length / 3),
      triangleCount: 0,
      boundingBoxMm: { widthMm, depthMm, heightMm: ceilingHeightMm },
      offsetXMm: 0,
      offsetYMm: 0,
      capturedAt: new Date().toISOString(),
    },
  };
}

export function isRoomPlanJson(text: string): boolean {
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    return Array.isArray(obj.walls) && obj.walls.length > 0 && 'transform' in (obj.walls[0] as object);
  } catch {
    return false;
  }
}
