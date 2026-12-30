export type DisplayUnit = 'mm' | 'm' | 'ft_in';
export type AreaMode = 'clear' | 'centreline';
export type ScanMode = 'single_room' | 'multi_room';
export type ZLayer = 'floor_rug' | 'base' | 'tabletop';
export type DatasetSplit = 'train' | 'val' | 'test';
export type SourceDataset = 'preset' | 'manual' | 'ai' | 'tianchi_3dfront' | 'resplan' | 'cubicasa5k' | 'lidar_scan' | 'json_import';
export type RoomType =
  | 'living_room'
  | 'bedroom'
  | 'dining_room'
  | 'home_office'
  | 'studio'
  | 'corridor'
  | 'kitchen_living'
  | 'kitchen'
  | 'bathroom'
  | 'balcony'
  | 'foyer'
  | 'laundry';

export type BuiltinFurnitureType =
  | 'sofa'
  | 'armchair'
  | 'coffee_table'
  | 'dining_table'
  | 'chair'
  | 'bed'
  | 'nightstand'
  | 'wardrobe'
  | 'desk'
  | 'desk_chair'
  | 'bookshelf'
  | 'tv_stand'
  | 'side_table'
  | 'rug'
  | 'lamp'
  | 'ottoman'
  | 'floor_plant';

export type FurnitureType = BuiltinFurnitureType | (string & {});

export type FurnitureVariant =
  | 'rect'
  | 'oval'
  | 'round'
  | 'nested'
  | 'l_shape'
  | 'loveseat'
  | 'standard';

export type OpeningType = 'door_single' | 'door_double' | 'door_sliding' | 'window';
export type FixtureType =
  | 'kitchen_counter'
  | 'kitchen_island'
  | 'stove'
  | 'fridge'
  | 'sink'
  | 'toilet'
  | 'bathtub'
  | 'shower'
  | 'vanity'
  | 'fireplace'
  | 'stairs'
  | 'washer'
  | 'closet'
  | 'radiator';

export interface Point {
  x: number; // integer mm
  y: number; // integer mm
}

export interface Opening {
  id: string;
  type: OpeningType;
  wallIndex: number; // edge from polygon[wallIndex] -> polygon[(wallIndex + 1) % n]
  offsetRatio: number; // 0..1 position of center along wall segment
  widthMm: number;
  swingInward: boolean;
  hingeSide: 'start' | 'end';
}

export interface Fixture {
  id: string;
  type: FixtureType;
  label: string;
  xMm: number; // center relative to room origin
  yMm: number;
  widthMm: number;
  depthMm: number;
  rotationDeg: number;
}

export interface Room {
  id: string;
  name: string;
  roomType: RoomType;
  originXMm: number;
  originYMm: number;
  ceilingHeightMm?: number; // default 2700 mm
  polygon: Point[]; // closed polygon vertices in mm relative to room origin (clockwise/CCW)
  wallIsExterior: boolean[]; // parallel to edges
  openings: Opening[];
  fixtures: Fixture[];
}

export interface FlatProject {
  id: string;
  dbId?: number;
  title: string;
  scanMode: ScanMode;
  sourceType: 'preset' | 'drawn' | 'imported';
  exteriorWallMm: number;
  interiorWallMm: number;
  areaMode: AreaMode;
  displayUnit: DisplayUnit;
  splitGroup: string;
  datasetSplit?: DatasetSplit;
  sourceDataset?: SourceDataset;
  rooms: Room[];
  updatedAt: string;
}

export interface FurnitureItem {
  id: string;
  type: FurnitureType;
  label: string;
  variant?: FurnitureVariant;
  xMm: number; // center relative to room origin
  yMm: number;
  widthMm: number;
  depthMm: number;
  heightMm?: number; // vertical height in mm
  rotationDeg: number; // 0..359
  zLayer: ZLayer;
  isCustom?: boolean;
  rationale?: string;
}

export type LayoutSource = 'ai' | 'ai_refined' | 'manual' | 'imported';
export type ReviewDecision = 'approved' | 'needs_edit' | 'rejected';

export interface LayoutReview {
  decision: ReviewDecision;
  rating: number; // 1..5
  notes: string;
  reviewedAt: string;
}

export interface LayoutRecord {
  id: string;
  dbId?: number;
  flatId?: string;
  flatDbId?: number;
  roomId: string;
  roomName: string;
  roomType: RoomType;
  roomPolygon: Point[];
  openings: Opening[];
  fixtures: Fixture[];
  variationGroupId: string;
  variationLabel: string;
  source: LayoutSource;
  styleBrief: string;
  usedFewShotCount: number;
  modelRationale: string;
  items: FurnitureItem[];
  geometryStatus: 'passed' | 'failed';
  overlapCount: number;
  outOfBoundsCount: number;
  doorBlockedCount: number;
  areaClearSqm: number;
  areaCentrelineSqm: number;
  isTrainingExample: boolean;
  splitGroup: string;
  datasetSplit?: DatasetSplit;
  sourceDataset?: SourceDataset;
  review?: LayoutReview;
  createdAt: string;
}

export interface CatalogItemDef {
  type: FurnitureType;
  label: string;
  category: 'Seating' | 'Tables' | 'Bedroom' | 'Storage' | 'Work' | 'Layering' | 'Custom';
  defaultWidthMm: number;
  defaultDepthMm: number;
  defaultHeightMm: number;
  defaultLayer: ZLayer;
  defaultVariant: FurnitureVariant;
  isCoreCatalog: boolean; // true for the 15 handoff core movable types
  isPlaceholder: boolean;
  isCustom?: boolean;
  notes: string;
}

export interface GeometryIssue {
  id: string;
  kind: 'out_of_bounds' | 'overlap' | 'door_blocked' | 'fixture_overlap' | 'height_exceeds_ceiling';
  severity: 'error' | 'warning';
  itemIds: string[];
  message: string;
}

export interface GeometryDiagnostics {
  status: 'passed' | 'failed';
  label: 'Geometry checks passed' | 'Geometry checks failed';
  areaCentrelineSqm: number;
  areaClearSqm: number;
  outOfBoundsCount: number;
  overlapCount: number;
  doorBlockedCount: number;
  fixtureOverlapCount: number;
  heightWarningCount: number;
  allowedLayerInteractions: string[];
  issues: GeometryIssue[];
}

export interface CategoryMappingEntry {
  sourceCategory: string;
  targetType: FurnitureType | 'fixture' | 'ignore';
  verified: boolean;
}
