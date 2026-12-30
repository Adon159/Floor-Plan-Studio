import type {
  Fixture,
  FlatProject,
  FurnitureItem,
  LayoutRecord,
  Opening,
  Point,
  Room,
  RoomType,
} from '../types/plan.ts';
import { polygonBounds, runGeometryDiagnostics } from './geometry.ts';

function normalizeRoomType(raw: string): RoomType {
  const s = raw.toLowerCase();
  if (s.includes('bed')) return 'bedroom';
  if (s.includes('bath') || s.includes('wc') || s.includes('toilet')) return 'bathroom';
  if (s.includes('kitchen') && s.includes('living')) return 'kitchen_living';
  if (s.includes('kitchen')) return 'kitchen';
  if (s.includes('dining')) return 'dining_room';
  if (s.includes('balcon') || s.includes('terrace') || s.includes('porch')) return 'balcony';
  if (s.includes('office') || s.includes('study')) return 'home_office';
  if (s.includes('laundry') || s.includes('util')) return 'laundry';
  if (s.includes('foyer') || s.includes('entry') || s.includes('hall')) return 'foyer';
  if (s.includes('corridor')) return 'corridor';
  return 'living_room';
}

function normalizePolygon(coords: unknown, scaleToMm = 1): Point[] {
  if (!Array.isArray(coords)) return [];
  const pts: Point[] = [];
  for (const pt of coords) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const x = Number(pt[0]) * scaleToMm;
      const y = Number(pt[1]) * scaleToMm;
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x: Math.round(x), y: Math.round(y) });
    } else if (pt && typeof pt === 'object') {
      const o = pt as Record<string, unknown>;
      const x = Number(o.x ?? 0) * scaleToMm;
      const y = Number(o.y ?? 0) * scaleToMm;
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x: Math.round(x), y: Math.round(y) });
    }
  }
  // Remove closing duplicate vertex if equal to first
  if (pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first.x - last.x) < 2 && Math.abs(first.y - last.y) < 2) {
      pts.pop();
    }
  }
  return pts;
}

/**
 * Parses a ResPlan-style JSON / GeoJSON vector floor plan (CC BY 4.0).
 * Accepts either:
 *  - GeoJSON FeatureCollection with polygon features tagged by room/type
 *  - Dict of { living: [[x,y],...], bedroom: [[[x,y],...]], door: [...], window: [...] }
 *  - Array of room objects with polygon coordinates
 * Automatically scales unit meters/cm/feet-like coords up to millimetres if needed.
 */
export function parseResPlanJson(
  rawText: string,
  fileName: string,
): { flat: FlatProject; layouts: LayoutRecord[]; summary: string } {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const stamp = Date.now().toString(36);
  const rawEntries: Array<{ name: string; type: RoomType; poly: Point[] }> = [];

  if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    for (const feat of parsed.features as Array<Record<string, unknown>>) {
      const geom = feat.geometry as Record<string, unknown> | undefined;
      const props = (feat.properties ?? {}) as Record<string, unknown>;
      const label = String(props.room_type ?? props.type ?? props.name ?? props.label ?? '');
      if (!geom || !label) continue;
      if (/wall|door|window/i.test(label)) continue;
      if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
        const ring = normalizePolygon(geom.coordinates[0], 1);
        if (ring.length >= 3) {
          rawEntries.push({ name: label, type: normalizeRoomType(label), poly: ring });
        }
      } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
        for (const mp of geom.coordinates as unknown[]) {
          if (Array.isArray(mp)) {
            const ring = normalizePolygon(mp[0], 1);
            if (ring.length >= 3) {
              rawEntries.push({ name: label, type: normalizeRoomType(label), poly: ring });
            }
          }
        }
      }
    }
  } else {
    // Handle ResPlan dict format: { bedroom: [...], living: [...], kitchen: [...], ... }
    const roomKeys = [
      'living',
      'living_room',
      'bedroom',
      'kitchen',
      'dining',
      'bathroom',
      'bath',
      'balcony',
      'corridor',
      'storage',
      'study',
    ];
    for (const [key, val] of Object.entries(parsed)) {
      if (!roomKeys.some((rk) => key.toLowerCase().includes(rk))) continue;
      if (!Array.isArray(val) || val.length === 0) continue;
      const first = val[0];
      if (Array.isArray(first) && Array.isArray(first[0])) {
        // array of polygons
        (val as unknown[]).forEach((polyArr, i) => {
          const ring = normalizePolygon(polyArr, 1);
          if (ring.length >= 3) {
            rawEntries.push({
              name: `${key.replace(/_/g, ' ')} ${i + 1}`,
              type: normalizeRoomType(key),
              poly: ring,
            });
          }
        });
      } else {
        const ring = normalizePolygon(val, 1);
        if (ring.length >= 3) {
          rawEntries.push({
            name: key.replace(/_/g, ' '),
            type: normalizeRoomType(key),
            poly: ring,
          });
        }
      }
    }
  }

  if (rawEntries.length === 0) {
    throw new Error(
      'No room polygons found. Upload a ResPlan GeoJSON FeatureCollection or room-polygon JSON dictionary.',
    );
  }

  // Detect scale: if overall extent < 40 assume meters (*1000); < 400 assume decimeters/feet (*100) or cm (*10)
  const allPts = rawEntries.flatMap((e) => e.poly);
  const overall = polygonBounds(allPts);
  const maxDim = Math.max(overall.width, overall.height);
  const scale = maxDim < 60 ? 1000 : maxDim < 260 ? 100 : maxDim < 1800 ? 10 : 1;

  const rooms: Room[] = rawEntries.map((entry, idx) => {
    const scaled = entry.poly.map((p) => ({
      x: Math.round((p.x - overall.minX) * scale),
      y: Math.round((p.y - overall.minY) * scale),
    }));
    const rb = polygonBounds(scaled);
    const local = scaled.map((p) => ({ x: p.x - rb.minX, y: p.y - rb.minY }));
    const openings: Opening[] = [
      {
        id: `rp-op-${stamp}-${idx}`,
        type: 'door_single',
        wallIndex: 0,
        offsetRatio: 0.72,
        widthMm: 860,
        swingInward: true,
        hingeSide: 'start',
      },
    ];
    return {
      id: `rp-room-${stamp}-${idx}`,
      name: entry.name.charAt(0).toUpperCase() + entry.name.slice(1),
      roomType: entry.type,
      originXMm: rb.minX,
      originYMm: rb.minY,
      polygon: local,
      wallIsExterior: local.map(() => true),
      openings,
      fixtures: [],
    };
  });

  const flat: FlatProject = {
    id: `resplan-${stamp}`,
    title: `ResPlan · ${fileName.replace(/\.(geo)?json$/i, '')}`,
    scanMode: rooms.length > 1 ? 'multi_room' : 'single_room',
    sourceType: 'imported',
    exteriorWallMm: 200,
    interiorWallMm: 100,
    areaMode: 'clear',
    displayUnit: 'mm',
    splitGroup: `resplan_test_${stamp}`,
    datasetSplit: 'test',
    sourceDataset: 'resplan',
    rooms,
    updatedAt: new Date().toISOString(),
  };

  return {
    flat,
    layouts: [],
    summary: `Imported ${rooms.length} unseen room polygon${rooms.length === 1 ? '' : 's'} from ResPlan (scale ×${scale}) — tagged as Test Split.`,
  };
}

function parseSvgPoints(attr: string | null): Point[] {
  if (!attr) return [];
  const pairs = attr
    .trim()
    .split(/\s+/)
    .map((p) => p.split(',').map(Number))
    .filter((pair) => pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
  return pairs.map(([x, y]) => ({ x, y }));
}

/**
 * Parses a CubiCasa5k `model.svg` vector floor plan (CC BY-NC-SA 3.0 IGO).
 * Extracts `<g class="Space ...">` room polygons and `<g class="FixedFurniture ...">` fixtures/furniture.
 * Tagged automatically as `datasetSplit: 'test'` so real Finnish plans evaluate generalization cleanly.
 */
export function parseCubiCasaSvg(
  svgText: string,
  fileName: string,
): { flat: FlatProject; layouts: LayoutRecord[]; summary: string } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('Could not parse SVG file. Make sure it is a valid CubiCasa5k model.svg.');
  }

  const stamp = Date.now().toString(36);
  const spaceNodes = Array.from(doc.querySelectorAll('g')).filter((g) => {
    const cls = g.getAttribute('class') ?? '';
    return /\bSpace\b/i.test(cls);
  });

  if (spaceNodes.length === 0) {
    throw new Error(
      'No CubiCasa5k <g class="Space"> room elements found in this SVG file.',
    );
  }

  // CubiCasa5k SVG coordinates are typically in ~10px = 100mm (or pixels up to ~1500)
  const rawSpaces: Array<{ name: string; type: RoomType; poly: Point[] }> = [];
  for (let i = 0; i < spaceNodes.length; i++) {
    const g = spaceNodes[i];
    const cls = g.getAttribute('class') ?? 'Room';
    if (/outdoor|undefined|wall/i.test(cls)) continue;
    const polyEl = g.querySelector('polygon');
    if (!polyEl) continue;
    const pts = parseSvgPoints(polyEl.getAttribute('points'));
    if (pts.length < 3) continue;
    const cleanName = cls.replace(/Space/gi, '').trim() || `Room ${i + 1}`;
    rawSpaces.push({
      name: cleanName,
      type: normalizeRoomType(cleanName),
      poly: pts,
    });
  }

  if (rawSpaces.length === 0) {
    throw new Error('No interior Space polygons found in this CubiCasa5k SVG.');
  }

  const overall = polygonBounds(rawSpaces.flatMap((s) => s.poly));
  const maxDim = Math.max(overall.width, overall.height);
  const scale = maxDim < 80 ? 1000 : maxDim < 400 ? 50 : 10;

  const rooms: Room[] = rawSpaces.map((s, idx) => {
    const scaled = s.poly.map((p) => ({
      x: Math.round((p.x - overall.minX) * scale),
      y: Math.round((p.y - overall.minY) * scale),
    }));
    const rb = polygonBounds(scaled);
    const local = scaled.map((p) => ({ x: p.x - rb.minX, y: p.y - rb.minY }));
    return {
      id: `cc-room-${stamp}-${idx}`,
      name: s.name,
      roomType: s.type,
      originXMm: rb.minX,
      originYMm: rb.minY,
      polygon: local,
      wallIsExterior: local.map(() => true),
      openings: [],
      fixtures: [],
    };
  });

  // Extract FixedFurniture boxes if present and assign to containing room
  const furnNodes = Array.from(doc.querySelectorAll('g')).filter((g) =>
    /FixedFurniture/i.test(g.getAttribute('class') ?? ''),
  );
  let fixtureCount = 0;
  for (let i = 0; i < furnNodes.length; i++) {
    const g = furnNodes[i];
    const cls = (g.getAttribute('class') ?? '').toLowerCase();
    const polyEl = g.querySelector('polygon');
    if (!polyEl) continue;
    const pts = parseSvgPoints(polyEl.getAttribute('points'));
    if (pts.length < 3) continue;
    const b = polygonBounds(pts);
    const cx = Math.round(((b.minX + b.maxX) / 2 - overall.minX) * scale);
    const cy = Math.round(((b.minY + b.maxY) / 2 - overall.minY) * scale);
    const w = Math.max(250, Math.round(b.width * scale));
    const d = Math.max(250, Math.round(b.height * scale));
    const hostRoom = rooms.find((r) => {
      const rb = polygonBounds(r.polygon);
      return (
        cx >= r.originXMm + rb.minX - 150 &&
        cx <= r.originXMm + rb.maxX + 150 &&
        cy >= r.originYMm + rb.minY - 150 &&
        cy <= r.originYMm + rb.maxY + 150
      );
    });
    if (!hostRoom) continue;
    const fixType: Fixture['type'] = cls.includes('toilet')
      ? 'toilet'
      : cls.includes('sink')
        ? 'sink'
        : cls.includes('bath')
          ? 'bathtub'
          : cls.includes('shower')
            ? 'shower'
            : cls.includes('stove')
              ? 'stove'
              : cls.includes('fridge') || cls.includes('refrigerator')
                ? 'fridge'
                : 'kitchen_counter';
    hostRoom.fixtures.push({
      id: `cc-fix-${stamp}-${i}`,
      type: fixType,
      label: fixType.replace(/_/g, ' '),
      xMm: cx - hostRoom.originXMm,
      yMm: cy - hostRoom.originYMm,
      widthMm: w,
      depthMm: d,
      rotationDeg: 0,
    });
    fixtureCount++;
  }

  const layouts: LayoutRecord[] = rooms
    .filter((r) => r.fixtures.length > 0)
    .map((r) => {
      const emptyItems: FurnitureItem[] = [];
      const diag = runGeometryDiagnostics(r, emptyItems, 200, 100);
      return {
        id: `cc-layout-${r.id}`,
        roomId: r.id,
        roomName: r.name,
        roomType: r.roomType,
        roomPolygon: r.polygon,
        openings: r.openings,
        fixtures: r.fixtures,
        variationGroupId: `cc-grp-${stamp}`,
        variationLabel: `${r.name} (CubiCasa5k Test)`,
        source: 'imported',
        styleBrief: 'CubiCasa5k held-out test room',
        usedFewShotCount: 0,
        modelRationale: 'Imported real floor plan geometry from CubiCasa5k SVG for unseen testing.',
        items: emptyItems,
        geometryStatus: diag.status,
        overlapCount: diag.overlapCount,
        outOfBoundsCount: diag.outOfBoundsCount,
        doorBlockedCount: diag.doorBlockedCount,
        areaClearSqm: diag.areaClearSqm,
        areaCentrelineSqm: diag.areaCentrelineSqm,
        isTrainingExample: false,
        splitGroup: `cubicasa5k_test_${stamp}`,
        datasetSplit: 'test',
        sourceDataset: 'cubicasa5k',
        createdAt: new Date().toISOString(),
      };
    });

  const flat: FlatProject = {
    id: `cubicasa-${stamp}`,
    title: `CubiCasa5k · ${fileName.replace(/\.svg$/i, '')}`,
    scanMode: rooms.length > 1 ? 'multi_room' : 'single_room',
    sourceType: 'imported',
    exteriorWallMm: 200,
    interiorWallMm: 100,
    areaMode: 'clear',
    displayUnit: 'mm',
    splitGroup: `cubicasa5k_test_${stamp}`,
    datasetSplit: 'test',
    sourceDataset: 'cubicasa5k',
    rooms,
    updatedAt: new Date().toISOString(),
  };

  return {
    flat,
    layouts,
    summary: `Imported ${rooms.length} room${rooms.length === 1 ? '' : 's'} and ${fixtureCount} fixture${fixtureCount === 1 ? '' : 's'} from CubiCasa5k SVG — tagged as Test Split.`,
  };
}
