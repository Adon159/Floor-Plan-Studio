import type { CatalogItemDef, CategoryMappingEntry, RoomType } from '../types/plan.ts';

export const ROOM_TYPE_LABELS: Record<RoomType, string> = {
  living_room: 'Living Room',
  bedroom: 'Bedroom',
  dining_room: 'Dining Room',
  home_office: 'Home Office',
  studio: 'Studio',
  corridor: 'Corridor',
  kitchen_living: 'Kitchen / Living',
  kitchen: 'Kitchen',
  bathroom: 'Bathroom',
  balcony: 'Balcony / Terrace',
  foyer: 'Foyer / Entry',
  laundry: 'Laundry / Utility',
};

// Placeholder catalog dimensions matching the handoff (section 6.4).
// All dimensions remain editable in the Catalog & Defaults view.
export const DEFAULT_CATALOG: CatalogItemDef[] = [
  {
    type: 'sofa',
    label: 'Sofa',
    category: 'Seating',
    defaultWidthMm: 2100,
    defaultDepthMm: 900,
    defaultHeightMm: 820,
    defaultLayer: 'base',
    defaultVariant: 'standard',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: '3-seat modern minimal sofa (placeholder)',
  },
  {
    type: 'armchair',
    label: 'Armchair',
    category: 'Seating',
    defaultWidthMm: 780,
    defaultDepthMm: 820,
    defaultHeightMm: 800,
    defaultLayer: 'base',
    defaultVariant: 'standard',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Accent lounge chair; works angled at 30–45° in corners',
  },
  {
    type: 'coffee_table',
    label: 'Coffee Table',
    category: 'Tables',
    defaultWidthMm: 1200,
    defaultDepthMm: 600,
    defaultHeightMm: 420,
    defaultLayer: 'base',
    defaultVariant: 'oval',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Rectangular, oval, or round low table (placeholder)',
  },
  {
    type: 'dining_table',
    label: 'Dining Table',
    category: 'Tables',
    defaultWidthMm: 1600,
    defaultDepthMm: 900,
    defaultHeightMm: 750,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: '4–6 seat dining table (placeholder)',
  },
  {
    type: 'chair',
    label: 'Dining Chair',
    category: 'Seating',
    defaultWidthMm: 460,
    defaultDepthMm: 500,
    defaultHeightMm: 840,
    defaultLayer: 'base',
    defaultVariant: 'standard',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'May tuck partially beneath dining table edge',
  },
  {
    type: 'bed',
    label: 'Bed',
    category: 'Bedroom',
    defaultWidthMm: 1600,
    defaultDepthMm: 2050,
    defaultHeightMm: 1100,
    defaultLayer: 'base',
    defaultVariant: 'standard',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Queen-size bed with headboard & pillows (placeholder)',
  },
  {
    type: 'nightstand',
    label: 'Nightstand',
    category: 'Bedroom',
    defaultWidthMm: 480,
    defaultDepthMm: 420,
    defaultHeightMm: 520,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Bedside table; supports tabletop lamp layer',
  },
  {
    type: 'wardrobe',
    label: 'Wardrobe',
    category: 'Storage',
    defaultWidthMm: 1500,
    defaultDepthMm: 600,
    defaultHeightMm: 2200,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Full-height freestanding closet (placeholder)',
  },
  {
    type: 'desk',
    label: 'Desk',
    category: 'Work',
    defaultWidthMm: 1300,
    defaultDepthMm: 650,
    defaultHeightMm: 750,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Study/work desk (placeholder)',
  },
  {
    type: 'desk_chair',
    label: 'Desk Chair',
    category: 'Work',
    defaultWidthMm: 540,
    defaultDepthMm: 540,
    defaultHeightMm: 950,
    defaultLayer: 'base',
    defaultVariant: 'standard',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'May tuck partially under desk edge',
  },
  {
    type: 'bookshelf',
    label: 'Bookshelf / Console',
    category: 'Storage',
    defaultWidthMm: 1200,
    defaultDepthMm: 360,
    defaultHeightMm: 1800,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Shallow wall storage or bookcase (placeholder)',
  },
  {
    type: 'tv_stand',
    label: 'TV Stand',
    category: 'Storage',
    defaultWidthMm: 1600,
    defaultDepthMm: 420,
    defaultHeightMm: 500,
    defaultLayer: 'base',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Low media credenza (placeholder)',
  },
  {
    type: 'side_table',
    label: 'Side Table',
    category: 'Tables',
    defaultWidthMm: 460,
    defaultDepthMm: 460,
    defaultHeightMm: 540,
    defaultLayer: 'base',
    defaultVariant: 'round',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Round or square end table; supports tabletop lamp',
  },
  {
    type: 'rug',
    label: 'Area Rug',
    category: 'Layering',
    defaultWidthMm: 2600,
    defaultDepthMm: 1900,
    defaultHeightMm: 15,
    defaultLayer: 'floor_rug',
    defaultVariant: 'rect',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Layered under seating or bed zone; excluded from hard overlap',
  },
  {
    type: 'lamp',
    label: 'Table Lamp',
    category: 'Layering',
    defaultWidthMm: 320,
    defaultDepthMm: 320,
    defaultHeightMm: 480,
    defaultLayer: 'tabletop',
    defaultVariant: 'round',
    isCoreCatalog: true,
    isPlaceholder: true,
    notes: 'Circular architectural lamp symbol on tabletop layer',
  },
  {
    type: 'ottoman',
    label: 'Ottoman',
    category: 'Seating',
    defaultWidthMm: 480,
    defaultDepthMm: 480,
    defaultHeightMm: 440,
    defaultLayer: 'base',
    defaultVariant: 'round',
    isCoreCatalog: false,
    isPlaceholder: true,
    notes: 'Optional accent symbol seen in CAD reference sheets',
  },
  {
    type: 'floor_plant',
    label: 'Floor Plant',
    category: 'Layering',
    defaultWidthMm: 460,
    defaultDepthMm: 460,
    defaultHeightMm: 1200,
    defaultLayer: 'base',
    defaultVariant: 'round',
    isCoreCatalog: false,
    isPlaceholder: true,
    notes: 'Optional corner greenery silhouette seen in CAD reference',
  },
];

// Seed keywords from handoff — explicitly unverified until checked against real Tianchi JSON.
export const DEFAULT_CATEGORY_MAPPINGS: CategoryMappingEntry[] = [
  { sourceCategory: 'Multi-Seat Sofa', targetType: 'sofa', verified: false },
  { sourceCategory: 'Armchair', targetType: 'armchair', verified: false },
  { sourceCategory: 'Coffee Table', targetType: 'coffee_table', verified: false },
  { sourceCategory: 'Dining Table', targetType: 'dining_table', verified: false },
  { sourceCategory: 'Dining Chair', targetType: 'chair', verified: false },
  { sourceCategory: 'King-size Bed', targetType: 'bed', verified: false },
  { sourceCategory: 'Nightstand', targetType: 'nightstand', verified: false },
  { sourceCategory: 'Wardrobe', targetType: 'wardrobe', verified: false },
  { sourceCategory: 'Desk', targetType: 'desk', verified: false },
  { sourceCategory: 'Office Chair', targetType: 'desk_chair', verified: false },
  { sourceCategory: 'Bookcase / jewelry Armoire', targetType: 'bookshelf', verified: false },
  { sourceCategory: 'TV Stand', targetType: 'tv_stand', verified: false },
  { sourceCategory: 'Corner/Side Table', targetType: 'side_table', verified: false },
  { sourceCategory: 'Carpet / Rug', targetType: 'rug', verified: false },
  { sourceCategory: 'Table Lamp', targetType: 'lamp', verified: false },
];

export const DEFAULT_EXTERIOR_WALL_MM = 200;
export const DEFAULT_INTERIOR_WALL_MM = 100;
export const DEFAULT_WALKWAY_WIDTH_MM = 900;
export const DEFAULT_CEILING_HEIGHT_MM = 2700;

export function getDefaultHeightForType(type: string, catalog?: CatalogItemDef[]): number {
  const fromActive = catalog?.find((c) => c.type === type);
  if (fromActive && Number.isFinite(fromActive.defaultHeightMm) && fromActive.defaultHeightMm > 0) {
    return fromActive.defaultHeightMm;
  }
  const fromBuiltIn = DEFAULT_CATALOG.find((c) => c.type === type);
  if (fromBuiltIn) return fromBuiltIn.defaultHeightMm;
  return 750;
}

export function hydrateCatalogWithDefaults(saved: CatalogItemDef[]): CatalogItemDef[] {
  if (!Array.isArray(saved) || saved.length === 0) return DEFAULT_CATALOG;
  const builtInMap = new Map(DEFAULT_CATALOG.map((c) => [c.type, c]));
  return saved.map((entry) => {
    const fallback = builtInMap.get(entry.type);
    return {
      ...entry,
      defaultHeightMm:
        typeof entry.defaultHeightMm === 'number' && entry.defaultHeightMm > 0
          ? entry.defaultHeightMm
          : fallback?.defaultHeightMm ?? 750,
    };
  });
}

export function slugifyFurnitureType(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `custom_${Date.now().toString(36)}`;
}

