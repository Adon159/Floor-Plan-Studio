import type { FlatProject, FurnitureItem, Point } from '../types/plan.ts';
import type { CadDocument, CadEntity, CadLayer } from './cad-types.ts';
import { LAYER_SWATCHES } from './cad-types.ts';
import { makeCadId, polygonAreaSqmCad, polygonCentroidCad } from './cad-engine.ts';

const MAX_DXF_BYTES = 5 * 1024 * 1024;
const MAX_DXF_ENTITIES = 5000;

function hexToAci(hex: string): number {
  const c = hex.toLowerCase();
  if (c === '#2b2623' || c === '#000000') return 7; // white/black
  if (c === '#c25e2a') return 30; // orange/terracotta
  if (c === '#3d5c3a') return 3; // green
  if (c === '#8c3b31') return 1; // red
  if (c === '#7d531a') return 42; // amber/brown
  if (c === '#4a6074') return 5; // blue-slate
  return 8; // neutral gray
}

function aciToHex(aci: number): string {
  switch (aci) {
    case 1:
      return '#8C3B31';
    case 2:
      return '#7D531A';
    case 3:
      return '#3D5C3A';
    case 4:
      return '#4A6074';
    case 5:
      return '#4A6074';
    case 30:
      return '#C25E2A';
    case 7:
      return '#2B2623';
    default:
      return LAYER_SWATCHES[Math.abs(aci) % LAYER_SWATCHES.length];
  }
}

function sanitizeLayerName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
  return cleaned || 'IMPORTED';
}

function fnum(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function exportLine(out: string[], layer: string, x1: number, y1: number, x2: number, y2: number) {
  // Invert Y for standard CAD math-up coordinate convention
  out.push(
    '0', 'LINE',
    '8', layer,
    '10', fnum(x1), '20', fnum(-y1), '30', '0.0',
    '11', fnum(x2), '21', fnum(-y2), '31', '0.0',
  );
}

function exportLwPolyline(out: string[], layer: string, pts: Point[], closed: boolean) {
  if (pts.length < 2) return;
  out.push(
    '0', 'LWPOLYLINE',
    '8', layer,
    '90', String(pts.length),
    '70', closed ? '1' : '0',
  );
  for (const p of pts) {
    out.push('10', fnum(p.x), '20', fnum(-p.y));
  }
}

function exportText(out: string[], layer: string, x: number, y: number, height: number, text: string) {
  const safe = text.replace(/[\r\n]/g, ' ').slice(0, 80);
  out.push(
    '0', 'TEXT',
    '8', layer,
    '10', fnum(x), '20', fnum(-y), '30', '0.0',
    '40', fnum(height),
    '1', safe,
  );
}

export function exportCadToDxf(
  doc: CadDocument,
  flat?: FlatProject,
  itemsByRoom?: Record<string, FurnitureItem[]>,
  includePlanUnderlay = true,
): string {
  const out: string[] = [];
  out.push(
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4', // millimeters
    '0', 'ENDSEC',
  );

  // Tables: Layers
  out.push('0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', String(doc.layers.length));
  const layerMap = new Map(doc.layers.map((l) => [l.id, l]));
  for (const l of doc.layers) {
    out.push(
      '0', 'LAYER',
      '2', sanitizeLayerName(l.name),
      '70', l.locked ? '4' : '0',
      '62', String(l.visible ? hexToAci(l.color) : -hexToAci(l.color)),
      '6', 'CONTINUOUS',
    );
  }
  out.push('0', 'ENDTAB', '0', 'ENDSEC');

  // Entities
  out.push('0', 'SECTION', '2', 'ENTITIES');

  if (includePlanUnderlay && flat) {
    for (const room of flat.rooms) {
      const ox = room.originXMm;
      const oy = room.originYMm;
      const pts = room.polygon.map((p) => ({ x: p.x + ox, y: p.y + oy }));
      exportLwPolyline(out, 'A-WALL', pts, true);

      const cx = pts.reduce((s, p) => s + p.x, 0) / (pts.length || 1);
      const cy = pts.reduce((s, p) => s + p.y, 0) / (pts.length || 1);
      exportText(out, 'A-DIM', cx, cy, 160, room.name);

      const items = itemsByRoom?.[room.id] ?? [];
      for (const it of items) {
        const hw = it.widthMm / 2;
        const hd = it.depthMm / 2;
        const rad = (it.rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const corners = [
          { x: -hw, y: -hd },
          { x: hw, y: -hd },
          { x: hw, y: hd },
          { x: -hw, y: hd },
        ].map((lp) => ({
          x: ox + it.xMm + lp.x * c - lp.y * s,
          y: oy + it.yMm + lp.x * s + lp.y * c,
        }));
        exportLwPolyline(out, 'A-FURN', corners, true);
      }
    }
  }

  for (const e of doc.entities) {
    const layerName = sanitizeLayerName(layerMap.get(e.layerId)?.name ?? 'A-DRAFT');
    if (e.kind === 'line') {
      exportLine(out, layerName, e.x1, e.y1, e.x2, e.y2);
    } else if (e.kind === 'polyline') {
      exportLwPolyline(out, layerName, e.points, e.closed);
    } else if (e.kind === 'rect') {
      exportLwPolyline(
        out,
        layerName,
        [
          { x: e.x, y: e.y },
          { x: e.x + e.width, y: e.y },
          { x: e.x + e.width, y: e.y + e.height },
          { x: e.x, y: e.y + e.height },
        ],
        true,
      );
    } else if (e.kind === 'circle') {
      out.push(
        '0', 'CIRCLE',
        '8', layerName,
        '10', fnum(e.cx), '20', fnum(-e.cy), '30', '0.0',
        '40', fnum(e.radius),
      );
    } else if (e.kind === 'arc') {
      out.push(
        '0', 'ARC',
        '8', layerName,
        '10', fnum(e.cx), '20', fnum(-e.cy), '30', '0.0',
        '40', fnum(e.radius),
        '50', fnum((360 - e.endAngleDeg) % 360),
        '51', fnum((360 - e.startAngleDeg) % 360),
      );
    } else if (e.kind === 'dim_linear') {
      exportLine(out, layerName, e.x1, e.y1, e.x2, e.y2);
      const len = Math.round(Math.hypot(e.x2 - e.x1, e.y2 - e.y1));
      exportText(out, layerName, (e.x1 + e.x2) / 2, (e.y1 + e.y2) / 2 - 120, 120, `${len} mm`);
    } else if (e.kind === 'dim_area') {
      exportLwPolyline(out, layerName, e.points, true);
      const c = polygonCentroidCad(e.points);
      exportText(out, layerName, c.x, c.y, 140, `${polygonAreaSqmCad(e.points).toFixed(2)} m2`);
    }
  }

  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

export interface DxfImportPreview {
  layers: CadLayer[];
  entities: CadEntity[];
  warnings: string[];
  skippedCount: number;
}

export function parseDxfSafely(rawText: string, existingLayers: CadLayer[]): DxfImportPreview {
  if (rawText.length > MAX_DXF_BYTES) {
    throw new Error('DXF file exceeds the 5 MB safety limit.');
  }
  const lines = rawText.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    const val = lines[i + 1].trim();
    if (Number.isInteger(code)) {
      pairs.push([code, val]);
    }
  }

  if (pairs.length < 4) {
    throw new Error('File does not contain valid ASCII DXF group-code pairs.');
  }

  const layersByName = new Map<string, CadLayer>();
  for (const l of existingLayers) layersByName.set(l.name.toUpperCase(), l);
  const newLayers: CadLayer[] = [];
  const entities: CadEntity[] = [];
  const warnings: string[] = [];
  let skippedCount = 0;

  function ensureLayer(rawName: string, aci = 7): CadLayer {
    const clean = sanitizeLayerName(rawName || 'A-DRAFT');
    const key = clean.toUpperCase();
    const existing = layersByName.get(key);
    if (existing) return existing;
    const created: CadLayer = {
      id: makeCadId('dxf-l'),
      name: clean,
      color: aciToHex(Math.abs(aci)),
      lineWeight: 1.2,
      visible: aci >= 0,
      locked: false,
    };
    layersByName.set(key, created);
    newLayers.push(created);
    return created;
  }

  let section = '';
  let i = 0;
  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 0 && val === 'SECTION' && i + 1 < pairs.length && pairs[i + 1][0] === 2) {
      section = pairs[i + 1][1].toUpperCase();
      i += 2;
      continue;
    }
    if (code === 0 && val === 'ENDSEC') {
      section = '';
      i += 1;
      continue;
    }

    if (section === 'TABLES' && code === 0 && val === 'LAYER') {
      let name = '';
      let aci = 7;
      i += 1;
      while (i < pairs.length && pairs[i][0] !== 0) {
        if (pairs[i][0] === 2) name = pairs[i][1];
        if (pairs[i][0] === 62) aci = Number(pairs[i][1]) || 7;
        i += 1;
      }
      if (name && name !== '0') ensureLayer(name, aci);
      continue;
    }

    if (section === 'ENTITIES' && code === 0) {
      if (entities.length >= MAX_DXF_ENTITIES) {
        warnings.push(`Stopped after ${MAX_DXF_ENTITIES} entities to keep the canvas responsive.`);
        break;
      }
      const kind = val.toUpperCase();
      const props: Array<[number, string]> = [];
      i += 1;
      while (i < pairs.length && pairs[i][0] !== 0) {
        props.push(pairs[i]);
        i += 1;
      }

      const layerProp = props.find((p) => p[0] === 8)?.[1] ?? 'A-DRAFT';
      const layer = ensureLayer(layerProp);
      const getNum = (c: number, fallback = 0) => {
        const hit = props.find((p) => p[0] === c);
        const n = hit ? Number(hit[1]) : fallback;
        return Number.isFinite(n) ? n : fallback;
      };

      if (kind === 'LINE') {
        entities.push({
          id: makeCadId('dxf-ln'),
          layerId: layer.id,
          kind: 'line',
          x1: Math.round(getNum(10)),
          y1: Math.round(-getNum(20)),
          x2: Math.round(getNum(11)),
          y2: Math.round(-getNum(21)),
        });
      } else if (kind === 'LWPOLYLINE') {
        const pts: Point[] = [];
        let pendingX: number | null = null;
        for (const [pc, pv] of props) {
          if (pc === 10) pendingX = Number(pv) || 0;
          else if (pc === 20 && pendingX !== null) {
            pts.push({ x: Math.round(pendingX), y: Math.round(-(Number(pv) || 0)) });
            pendingX = null;
          }
        }
        const flags = getNum(70, 0);
        if (pts.length >= 2) {
          entities.push({
            id: makeCadId('dxf-pl'),
            layerId: layer.id,
            kind: 'polyline',
            points: pts,
            closed: (flags & 1) === 1,
            isWall: layer.name.toUpperCase().includes('WALL'),
            thicknessMm: layer.name.toUpperCase().includes('WALL') ? 150 : undefined,
          });
        }
      } else if (kind === 'CIRCLE') {
        const r = Math.max(10, getNum(40, 100));
        entities.push({
          id: makeCadId('dxf-ci'),
          layerId: layer.id,
          kind: 'circle',
          cx: Math.round(getNum(10)),
          cy: Math.round(-getNum(20)),
          radius: Math.round(r),
        });
      } else if (kind === 'ARC') {
        const r = Math.max(10, getNum(40, 100));
        const sDeg = getNum(50, 0);
        const eDeg = getNum(51, 90);
        entities.push({
          id: makeCadId('dxf-ar'),
          layerId: layer.id,
          kind: 'arc',
          cx: Math.round(getNum(10)),
          cy: Math.round(-getNum(20)),
          radius: Math.round(r),
          startAngleDeg: (360 - eDeg + 360) % 360,
          endAngleDeg: (360 - sDeg + 360) % 360,
        });
      } else {
        skippedCount += 1;
      }
      continue;
    }

    i += 1;
  }

  if (skippedCount > 0) {
    warnings.push(`Skipped ${skippedCount} unsupported DXF entity record${skippedCount === 1 ? '' : 's'} (only LINE, LWPOLYLINE, CIRCLE, ARC imported).`);
  }

  return { layers: newLayers, entities, warnings, skippedCount };
}

export function triggerDxfDownload(content: string, filename: string): void {
  const safeName = filename.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-|-$/g, '') || 'flatplan';
  const blob = new Blob([content], { type: 'application/dxf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}.dxf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
