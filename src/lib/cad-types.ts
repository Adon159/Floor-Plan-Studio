import type { Point } from '../types/plan.ts';

export type CadToolId =
  | 'select'
  | 'wall'
  | 'line'
  | 'rect'
  | 'circle'
  | 'arc'
  | 'move'
  | 'copy'
  | 'rotate'
  | 'mirror'
  | 'offset'
  | 'delete'
  | 'dim_linear'
  | 'dim_aligned'
  | 'dim_area';

export type OsnapKind = 'endpoint' | 'midpoint' | 'intersection' | 'perpendicular' | 'grid';

export interface CadLayer {
  id: string;
  name: string;
  color: string;
  lineWeight: number; // px stroke hint at 1:1 display
  visible: boolean;
  locked: boolean;
  isSystem?: boolean;
}

interface CadEntityBase {
  id: string;
  layerId: string;
  colorOverride?: string;
}

export interface CadLineEntity extends CadEntityBase {
  kind: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CadPolylineEntity extends CadEntityBase {
  kind: 'polyline';
  points: Point[];
  closed: boolean;
  isWall?: boolean;
  thicknessMm?: number;
}

export interface CadRectEntity extends CadEntityBase {
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  isWall?: boolean;
  thicknessMm?: number;
}

export interface CadCircleEntity extends CadEntityBase {
  kind: 'circle';
  cx: number;
  cy: number;
  radius: number;
}

export interface CadArcEntity extends CadEntityBase {
  kind: 'arc';
  cx: number;
  cy: number;
  radius: number;
  startAngleDeg: number;
  endAngleDeg: number;
}

export interface CadDimLinearEntity extends CadEntityBase {
  kind: 'dim_linear';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  offsetPx: number; // offset in mm perpendicular/vertical from baseline
  orientation: 'horizontal' | 'vertical' | 'aligned';
}

export interface CadDimAreaEntity extends CadEntityBase {
  kind: 'dim_area';
  points: Point[];
  label?: string;
}

export type CadEntity =
  | CadLineEntity
  | CadPolylineEntity
  | CadRectEntity
  | CadCircleEntity
  | CadArcEntity
  | CadDimLinearEntity
  | CadDimAreaEntity;

export interface CadDocument {
  layers: CadLayer[];
  entities: CadEntity[];
  activeLayerId: string;
}

export interface CadSnapResult {
  point: Point;
  kind: OsnapKind | null;
}

export const DEFAULT_CAD_LAYERS: CadLayer[] = [
  { id: 'layer-wall', name: 'A-WALL', color: '#2B2623', lineWeight: 2.2, visible: true, locked: false, isSystem: true },
  { id: 'layer-door', name: 'A-DOOR', color: '#7D531A', lineWeight: 1.4, visible: true, locked: false, isSystem: true },
  { id: 'layer-win', name: 'A-WIN', color: '#3D5C3A', lineWeight: 1.4, visible: true, locked: false, isSystem: true },
  { id: 'layer-furn', name: 'A-FURN', color: '#6B6259', lineWeight: 1.1, visible: true, locked: false, isSystem: true },
  { id: 'layer-draft', name: 'A-DRAFT', color: '#C25E2A', lineWeight: 1.2, visible: true, locked: false, isSystem: true },
  { id: 'layer-dim', name: 'A-DIM', color: '#8C3B31', lineWeight: 1.0, visible: true, locked: false, isSystem: true },
];

export const LAYER_SWATCHES = [
  '#2B2623',
  '#C25E2A',
  '#3D5C3A',
  '#8C3B31',
  '#7D531A',
  '#4A6074',
  '#6B6259',
  '#9A5B72',
];

export function createDefaultCadDocument(): CadDocument {
  return {
    layers: DEFAULT_CAD_LAYERS.map((l) => ({ ...l })),
    entities: [],
    activeLayerId: 'layer-wall',
  };
}
