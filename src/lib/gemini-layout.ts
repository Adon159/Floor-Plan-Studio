import { GoogleGenAI } from '@google/genai';
import type {
  CatalogItemDef,
  FurnitureItem,
  GeometryIssue,
  LayoutRecord,
  Room,
} from '../types/plan.ts';
import { getClearInteriorPolygon, getOpeningGeometry, polygonAreaSqm } from './geometry.ts';
import { getDefaultHeightForType } from './catalog.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const FURNITURE_TYPES = [
  'sofa',
  'armchair',
  'coffee_table',
  'dining_table',
  'chair',
  'bed',
  'nightstand',
  'wardrobe',
  'desk',
  'desk_chair',
  'bookshelf',
  'tv_stand',
  'side_table',
  'rug',
  'lamp',
  'ottoman',
  'floor_plant',
];

function getAllowedTypes(catalog: CatalogItemDef[], extraItems?: FurnitureItem[]): string[] {
  const set = new Set<string>(FURNITURE_TYPES);
  for (const c of catalog) {
    if (c.type && c.type.trim()) set.add(c.type.trim());
  }
  if (extraItems) {
    for (const it of extraItems) {
      if (it.type && it.type.trim()) set.add(it.type.trim());
    }
  }
  return Array.from(set);
}

function buildVariationSchema(allowedTypes: string[]) {
  return {
    type: 'object',
    properties: {
      variationLabel: { type: 'string' },
      rationale: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: allowedTypes },
            label: { type: 'string' },
            variant: {
              type: 'string',
              enum: ['rect', 'oval', 'round', 'nested', 'l_shape', 'loveseat', 'standard'],
            },
            xMm: { type: 'number' },
            yMm: { type: 'number' },
            widthMm: { type: 'number' },
            depthMm: { type: 'number' },
            heightMm: { type: 'number' },
            rotationDeg: { type: 'number' },
            zLayer: { type: 'string', enum: ['floor_rug', 'base', 'tabletop'] },
            rationale: { type: 'string' },
          },
          required: [
            'type',
            'label',
            'xMm',
            'yMm',
            'widthMm',
            'depthMm',
            'heightMm',
            'rotationDeg',
            'zLayer',
          ],
        },
      },
    },
    required: ['variationLabel', 'rationale', 'items'],
  };
}

function buildThreeVariationsSchema(allowedTypes: string[]) {
  return {
    type: 'object',
    properties: {
      variations: {
        type: 'array',
        items: buildVariationSchema(allowedTypes),
        description: 'Exactly 3 distinct architectural furniture layout options.',
      },
    },
    required: ['variations'],
  };
}

function summarizeRoomContext(room: Room, exteriorWallMm: number, interiorWallMm: number) {
  const clearPoly = getClearInteriorPolygon(room, exteriorWallMm, interiorWallMm);
  const openingSummary = room.openings.map((op) => {
    const g = getOpeningGeometry(clearPoly, op);
    return {
      type: op.type,
      wallIndex: op.wallIndex,
      centerMm: { x: Math.round(g.center.x), y: Math.round(g.center.y) },
      widthMm: Math.round(g.widthMm),
      swingInward: op.swingInward,
      inwardNormal: {
        x: Number(g.nx.toFixed(2)),
        y: Number(g.ny.toFixed(2)),
      },
    };
  });

  return {
    roomName: room.name,
    roomType: room.roomType,
    ceilingHeightMm: Math.round(room.ceilingHeightMm ?? 2700),
    centrelinePolygonMm: room.polygon.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
    clearInteriorPolygonMm: clearPoly.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
    areaCentrelineSqm: Number(polygonAreaSqm(room.polygon).toFixed(2)),
    areaClearSqm: Number(polygonAreaSqm(clearPoly).toFixed(2)),
    openings: openingSummary,
    fixtures: room.fixtures,
  };
}

function summarizeCatalog(catalog: CatalogItemDef[]) {
  return catalog.map((c) => ({
    type: c.type,
    label: c.label,
    widthMm: c.defaultWidthMm,
    depthMm: c.defaultDepthMm,
    heightMm: c.defaultHeightMm,
    footprintSqm: Number(((c.defaultWidthMm * c.defaultDepthMm) / 1_000_000).toFixed(2)),
    zLayer: c.defaultLayer,
    variant: c.defaultVariant,
    isCustom: Boolean(c.isCustom),
  }));
}

function summarizeFewShots(examples: LayoutRecord[]) {
  return examples.map((ex) => ({
    roomType: ex.roomType,
    rating: ex.review?.rating ?? 5,
    notes: ex.review?.notes ?? '',
    areaClearSqm: Number(ex.areaClearSqm.toFixed(2)),
    items: ex.items.map((it) => ({
      type: it.type,
      xMm: Math.round(it.xMm),
      yMm: Math.round(it.yMm),
      widthMm: Math.round(it.widthMm),
      depthMm: Math.round(it.depthMm),
      heightMm: it.heightMm ? Math.round(it.heightMm) : undefined,
      rotationDeg: Math.round(it.rotationDeg),
      zLayer: it.zLayer,
    })),
  }));
}

function normalizeItems(
  rawItems: unknown[],
  prefix: string,
  allowedTypes: string[],
  catalog: CatalogItemDef[],
): FurnitureItem[] {
  if (!Array.isArray(rawItems)) return [];
  const allowedSet = new Set(allowedTypes);
  const catalogMap = new Map(catalog.map((c) => [c.type, c]));
  return rawItems.map((it, idx) => {
    const obj = (it ?? {}) as Record<string, unknown>;
    const rawType = String(obj.type ?? '').trim();
    const type = allowedSet.has(rawType) ? rawType : 'side_table';
    const def = catalogMap.get(type);
    const isCustom = def?.isCustom ?? !FURNITURE_TYPES.includes(type);
    const zLayer =
      obj.zLayer === 'floor_rug' || obj.zLayer === 'tabletop' || obj.zLayer === 'base'
        ? obj.zLayer
        : def?.defaultLayer ??
          (type === 'rug' ? 'floor_rug' : type === 'lamp' ? 'tabletop' : 'base');
    const variant =
      obj.variant === 'rect' ||
      obj.variant === 'oval' ||
      obj.variant === 'round' ||
      obj.variant === 'nested' ||
      obj.variant === 'l_shape' ||
      obj.variant === 'loveseat' ||
      obj.variant === 'standard'
        ? obj.variant
        : def?.defaultVariant ?? 'standard';
    const rawHeight = Number(obj.heightMm);
    const heightMm =
      Number.isFinite(rawHeight) && rawHeight > 0
        ? Math.round(rawHeight)
        : getDefaultHeightForType(type, catalog);
    return {
      id: `${prefix}-${idx + 1}`,
      type,
      label:
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : def?.label ?? type,
      variant,
      xMm: Number(obj.xMm ?? 0),
      yMm: Number(obj.yMm ?? 0),
      widthMm: Math.max(150, Number(obj.widthMm ?? def?.defaultWidthMm ?? 500)),
      depthMm: Math.max(150, Number(obj.depthMm ?? def?.defaultDepthMm ?? 500)),
      heightMm,
      rotationDeg: ((Number(obj.rotationDeg ?? 0) % 360) + 360) % 360,
      zLayer,
      isCustom: isCustom || undefined,
      rationale: typeof obj.rationale === 'string' ? obj.rationale : undefined,
    };
  });
}

const SYSTEM_INSTRUCTION = `You are a senior residential interior architect producing clean, modern minimal 2D CAD floor plan furniture layouts.
Coordinate convention:
- Top-left origin: +x goes right (mm), +y goes down (mm).
- xMm and yMm are the CENTER coordinates of each furniture item.
- rotationDeg = 0 means widthMm spans horizontally (along x) and depthMm spans vertically (along y).
- For directional pieces (sofa, armchair, bed, desk, dining chair, tv_stand):
  - At rotationDeg = 0, the BACK/HEADBOARD sits at -y (top/north) and the FRONT faces +y (down/south).
  - At rotationDeg = 90, the BACK sits at +x (right/east) and faces -x (left/west). Actually standard SVG clockwise rotation: +x goes to +y, so (0, -1) rotates to (1, 0) = east! Keep this exact right-handed screen rotation math in mind:
    - Back at NORTH (top) facing SOUTH: rotationDeg = 0
    - Back at EAST (right) facing WEST: rotationDeg = 90
    - Back at SOUTH (bottom) facing NORTH: rotationDeg = 180
    - Back at WEST (left) facing EAST: rotationDeg = 270
    - Angled corner armchair examples: 45, 135, 225, 315 degrees facing into the center of the room!
Architectural composition quality (inspired by classic published drafting sheets):
- Ground primary seating or bed groupings on an appropriately sized area rug (zLayer: "floor_rug").
- Place coffee tables on top of rugs in front of sofas, paired with occasional side tables, ottomans, lamps (zLayer: "tabletop" centered on nightstands/side tables), and corner floor plants for realism.
- Keep ALL non-rug, non-tabletop furniture centers and corners comfortably inside clearInteriorPolygonMm.
- Respect door swing arcs and window bays; keep sightlines toward windows airy.
- Tuck desk_chair partially under desk edge or dining chairs neatly around dining tables.
- Produce genuinely DISTINCT spatial strategies across variations (e.g., Variation A: classic symmetry, Variation B: open conversational flow with angled accents, Variation C: alternative focal wall / compact reading zone).`;

export interface GenerateVariationsInput {
  room: Room;
  exteriorWallMm: number;
  interiorWallMm: number;
  catalog: CatalogItemDef[];
  styleBrief: string;
  mustInclude: string[];
  excludeTypes: string[];
  fewShotExamples: LayoutRecord[];
}

export async function generateLayoutVariations(input: GenerateVariationsInput): Promise<
  Array<{
    variationLabel: string;
    rationale: string;
    items: FurnitureItem[];
  }>
> {
  const roomContext = summarizeRoomContext(
    input.room,
    input.exteriorWallMm,
    input.interiorWallMm,
  );
  const catalogContext = summarizeCatalog(input.catalog);
  const fewShots = summarizeFewShots(input.fewShotExamples);

  const promptPayload = {
    task: 'Generate exactly 3 distinct modern minimal architectural furniture layout variations for this room.',
    styleBrief: input.styleBrief || 'modern minimal',
    mustInclude: input.mustInclude,
    excludeTypes: input.excludeTypes,
    room: roomContext,
    referenceCatalogSizes: catalogContext,
    approvedExamplesForTasteReference: fewShots.length > 0 ? fewShots : undefined,
  };

  const allowedTypes = getAllowedTypes(input.catalog);
  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: SYSTEM_INSTRUCTION,
    input: JSON.stringify(promptPayload),
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: buildThreeVariationsSchema(allowedTypes),
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('The AI model returned an empty response. Please try generating again.');
  }

  const parsed = JSON.parse(text) as { variations?: Array<Record<string, unknown>> };
  const variations = Array.isArray(parsed.variations) ? parsed.variations : [];
  if (variations.length === 0) {
    throw new Error('The AI model did not return any layout variations.');
  }

  const stamp = Date.now().toString(36);
  return variations.slice(0, 3).map((v, idx) => ({
    variationLabel:
      typeof v.variationLabel === 'string' && v.variationLabel.trim()
        ? v.variationLabel.trim()
        : `Option ${String.fromCharCode(65 + idx)}`,
    rationale: typeof v.rationale === 'string' ? v.rationale.trim() : '',
    items: normalizeItems(
      Array.isArray(v.items) ? v.items : [],
      `ai-${stamp}-${idx}`,
      allowedTypes,
      input.catalog,
    ),
  }));
}

export async function generateSingleRoomLayout(input: {
  room: Room;
  exteriorWallMm: number;
  interiorWallMm: number;
  catalog: CatalogItemDef[];
  styleBrief: string;
}): Promise<{ variationLabel: string; rationale: string; items: FurnitureItem[] }> {
  const roomContext = summarizeRoomContext(
    input.room,
    input.exteriorWallMm,
    input.interiorWallMm,
  );
  const catalogContext = summarizeCatalog(input.catalog);

  const promptPayload = {
    task: 'Generate 1 cohesive, modern minimal furniture layout for this room as part of a multi-room flat. Keep empty circulation paths clear near doorways and around kitchen/bath fixtures.',
    styleBrief: input.styleBrief || 'modern minimal',
    room: roomContext,
    referenceCatalogSizes: catalogContext,
  };

  const allowedTypes = getAllowedTypes(input.catalog);
  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: SYSTEM_INSTRUCTION,
    input: JSON.stringify(promptPayload),
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: buildVariationSchema(allowedTypes),
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error(`Empty layout response for ${input.room.name}.`);
  }
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const stamp = Date.now().toString(36);
  return {
    variationLabel:
      typeof parsed.variationLabel === 'string' && parsed.variationLabel.trim()
        ? parsed.variationLabel.trim()
        : `${input.room.name} Layout`,
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale.trim() : '',
    items: normalizeItems(
      Array.isArray(parsed.items) ? parsed.items : [],
      `all-${stamp}`,
      allowedTypes,
      input.catalog,
    ),
  };
}

export interface RefineLayoutInput {
  room: Room;
  exteriorWallMm: number;
  interiorWallMm: number;
  currentItems: FurnitureItem[];
  issues: GeometryIssue[];
  styleBrief: string;
  userNote?: string;
  catalog?: CatalogItemDef[];
}

export async function refineLayoutWithAI(input: RefineLayoutInput): Promise<{
  variationLabel: string;
  rationale: string;
  items: FurnitureItem[];
}> {
  const activeCatalog = input.catalog ?? [];
  const allowedTypes = getAllowedTypes(activeCatalog, input.currentItems);
  const roomContext = summarizeRoomContext(
    input.room,
    input.exteriorWallMm,
    input.interiorWallMm,
  );

  const promptPayload = {
    task: 'Refine the existing furniture layout to resolve the factual geometry conflicts reported below while preserving the design character and modern minimal architectural feel.',
    styleBrief: input.styleBrief || 'modern minimal',
    userRefinementNote: input.userNote || '',
    room: roomContext,
    currentItems: input.currentItems.map((it) => ({
      type: it.type,
      label: it.label,
      variant: it.variant ?? 'standard',
      xMm: Math.round(it.xMm),
      yMm: Math.round(it.yMm),
      widthMm: Math.round(it.widthMm),
      depthMm: Math.round(it.depthMm),
      heightMm: Math.round(it.heightMm ?? getDefaultHeightForType(it.type, activeCatalog)),
      rotationDeg: Math.round(it.rotationDeg),
      zLayer: it.zLayer,
    })),
    reportedConflicts: input.issues.map((i) => ({
      kind: i.kind,
      message: i.message,
    })),
  };

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: SYSTEM_INSTRUCTION,
    input: JSON.stringify(promptPayload),
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: buildVariationSchema(allowedTypes),
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('The AI model returned an empty refinement response.');
  }

  const parsed = JSON.parse(text) as Record<string, unknown>;
  const stamp = Date.now().toString(36);
  return {
    variationLabel:
      typeof parsed.variationLabel === 'string' && parsed.variationLabel.trim()
        ? parsed.variationLabel.trim()
        : 'AI Refined Layout',
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale.trim() : '',
    items: normalizeItems(
      Array.isArray(parsed.items) ? parsed.items : [],
      `ref-${stamp}`,
      allowedTypes,
      activeCatalog,
    ),
  };
}

// --- Full-House Multi-Room Layout + Furniture Generation (User Dimensions) ---

const ROOM_TYPES_LIST = [
  'living_room',
  'bedroom',
  'dining_room',
  'home_office',
  'studio',
  'corridor',
  'kitchen_living',
  'kitchen',
  'bathroom',
  'balcony',
  'foyer',
  'laundry',
] as const;

const FIXTURE_TYPES_LIST = [
  'kitchen_counter',
  'kitchen_island',
  'stove',
  'fridge',
  'sink',
  'toilet',
  'bathtub',
  'shower',
  'vanity',
  'fireplace',
  'stairs',
  'washer',
  'closet',
  'radiator',
] as const;

export interface FullHouseInput {
  widthMm: number;
  depthMm: number;
  ceilingHeightMm: number;
  bedrooms: number;
  bathrooms: number;
  includeBalcony: boolean;
  includeDining: boolean;
  includeStudy: boolean;
  styleBrief: string;
  exteriorWallMm: number;
  interiorWallMm: number;
  useModelGuidance: boolean;
  modelSummary?: {
    sourceLabel: string;
    planCount: number;
    modelValMacroF1: number;
    classes: string[];
  };
  catalog: CatalogItemDef[];
}

export interface GeneratedHouseOption {
  id: string;
  label: string;
  summary: string;
  rooms: Room[];
  itemsByRoom: Record<string, FurnitureItem[]>;
}

function buildFullHouseSchema(allowedFurnitureTypes: string[]) {
  return {
    type: 'object',
    properties: {
      options: {
        type: 'array',
        description: 'Exactly 2 distinct complete multi-room furnished house layout options fitting inside widthMm x depthMm.',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            summary: { type: 'string' },
            rooms: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  roomType: { type: 'string', enum: [...ROOM_TYPES_LIST] },
                  xMm: { type: 'number', description: 'Top-left X coordinate in mm inside house footprint.' },
                  yMm: { type: 'number', description: 'Top-left Y coordinate in mm inside house footprint.' },
                  widthMm: { type: 'number', description: 'Room width in mm.' },
                  depthMm: { type: 'number', description: 'Room depth in mm.' },
                  exteriorWalls: {
                    type: 'array',
                    items: { type: 'boolean' },
                    description: '4 booleans [top, right, bottom, left] indicating exterior walls.',
                  },
                  openings: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        type: { type: 'string', enum: ['door_single', 'door_double', 'door_sliding', 'window'] },
                        wallIndex: { type: 'number', description: '0=top, 1=right, 2=bottom, 3=left' },
                        offsetRatio: { type: 'number', description: '0.2 to 0.8 along wall' },
                        widthMm: { type: 'number' },
                        swingInward: { type: 'boolean' },
                        hingeSide: { type: 'string', enum: ['start', 'end'] },
                      },
                      required: ['type', 'wallIndex', 'offsetRatio', 'widthMm', 'swingInward', 'hingeSide'],
                    },
                  },
                  fixtures: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        type: { type: 'string', enum: [...FIXTURE_TYPES_LIST] },
                        label: { type: 'string' },
                        xMm: { type: 'number', description: 'Center X relative to room top-left.' },
                        yMm: { type: 'number', description: 'Center Y relative to room top-left.' },
                        widthMm: { type: 'number' },
                        depthMm: { type: 'number' },
                        rotationDeg: { type: 'number' },
                      },
                      required: ['type', 'label', 'xMm', 'yMm', 'widthMm', 'depthMm', 'rotationDeg'],
                    },
                  },
                  furniture: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        type: { type: 'string', enum: allowedFurnitureTypes },
                        label: { type: 'string' },
                        variant: {
                          type: 'string',
                          enum: ['rect', 'oval', 'round', 'nested', 'l_shape', 'loveseat', 'standard'],
                        },
                        xMm: { type: 'number', description: 'Center X relative to room top-left.' },
                        yMm: { type: 'number', description: 'Center Y relative to room top-left.' },
                        widthMm: { type: 'number' },
                        depthMm: { type: 'number' },
                        heightMm: { type: 'number' },
                        rotationDeg: { type: 'number' },
                        zLayer: { type: 'string', enum: ['floor_rug', 'base', 'tabletop'] },
                      },
                      required: ['type', 'label', 'xMm', 'yMm', 'widthMm', 'depthMm', 'heightMm', 'rotationDeg', 'zLayer'],
                    },
                  },
                },
                required: ['name', 'roomType', 'xMm', 'yMm', 'widthMm', 'depthMm', 'exteriorWalls', 'openings', 'fixtures', 'furniture'],
              },
            },
          },
          required: ['label', 'summary', 'rooms'],
        },
      },
    },
    required: ['options'],
  };
}

const FULL_HOUSE_SYSTEM_INSTRUCTION = `You are a principal residential architect designing complete, buildable multi-room apartment / house floor plans WITH full interior furniture layouts.
Strict geometry contract:
- Overall house bounding box is from (0, 0) to (widthMm, depthMm). +x goes right, +y goes down.
- Every room MUST be a crisp non-overlapping rectangle defined by (xMm, yMm, widthMm, depthMm) tiled tightly inside [0, widthMm] x [0, depthMm] with zero gaps and zero overlaps.
- Wall indices for each room rectangle: 0 = top (north), 1 = right (east), 2 = bottom (south), 3 = left (west).
- Mark exteriorWalls accurately: true where the room edge touches the outer house perimeter (x=0, y=0, x+w=widthMm, y+d=depthMm), false for interior shared partitions.
- Place doors on shared interior walls connecting rooms logically so EVERY habitable room is reachable via doors (no stranded rooms!). Add exterior windows on habitable rooms touching exterior walls (living room, bedrooms, kitchen, study).
- Add realistic fixed fixtures in wet/utility rooms (kitchen: kitchen_counter, stove, sink, fridge; bathroom: toilet, vanity, shower or bathtub).
- Add complete, comfortably spaced furniture inside EVERY habitable room (living room: rug, sofa, coffee_table, armchair/tv_stand, floor_plant; bedrooms: bed, nightstands, wardrobe, rug; dining room: dining_table + chairs; home office: desk + desk_chair + bookshelf).
- All fixture and furniture xMm, yMm are relative to the ROOM's own top-left corner (0..widthMm, 0..depthMm). Keep non-rug, non-tabletop items comfortably inside the room margins away from door swings!
- Generate 2 genuinely DISTINCT floor-plan zoning strategies (e.g., Option A: public-front / private-rear linear split, Option B: central social spine / corner bedrooms).`;

export async function generateFullHouseOptions(
  input: FullHouseInput,
): Promise<GeneratedHouseOption[]> {
  const allowedTypes = getAllowedTypes(input.catalog);
  const promptPayload = {
    task: 'Design exactly 2 complete, furnished multi-room residential floor-plan options that fit tightly inside the exact house footprint below.',
    houseFootprintMm: {
      widthMm: Math.round(input.widthMm),
      depthMm: Math.round(input.depthMm),
      totalAreaSqm: Number(((input.widthMm * input.depthMm) / 1_000_000).toFixed(2)),
      ceilingHeightMm: Math.round(input.ceilingHeightMm),
      exteriorWallMm: Math.round(input.exteriorWallMm),
      interiorWallMm: Math.round(input.interiorWallMm),
    },
    program: {
      bedrooms: input.bedrooms,
      bathrooms: input.bathrooms,
      includeLivingRoom: true,
      includeKitchen: true,
      includeDining: input.includeDining,
      includeBalcony: input.includeBalcony,
      includeStudy: input.includeStudy,
    },
    styleBrief: input.styleBrief || 'warm modern minimal residential',
    modelGuidanceContext:
      input.useModelGuidance && input.modelSummary
        ? {
            note: 'Prioritize canonical residential proportions, clear door-connected circulation, and exterior window exposure consistent with the trained ResPlan corpus.',
            source: input.modelSummary.sourceLabel,
            plansTrained: input.modelSummary.planCount,
            valMacroF1: input.modelSummary.modelValMacroF1,
            typicalRoomTypes: input.modelSummary.classes,
          }
        : undefined,
    referenceCatalogSizes: summarizeCatalog(input.catalog),
  };

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: FULL_HOUSE_SYSTEM_INSTRUCTION,
    input: JSON.stringify(promptPayload),
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: buildFullHouseSchema(allowedTypes),
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('The layout generator returned an empty response. Please try again.');
  }

  const parsed = JSON.parse(text) as { options?: Array<Record<string, unknown>> };
  const rawOptions = Array.isArray(parsed.options) ? parsed.options : [];
  if (rawOptions.length === 0) {
    throw new Error('No full-house layout options were returned.');
  }

  const stamp = Date.now().toString(36);
  const validRoomTypes = new Set<string>(ROOM_TYPES_LIST);
  const validFixtureTypes = new Set<string>(FIXTURE_TYPES_LIST);

  return rawOptions.slice(0, 2).map((opt, optIdx) => {
    const rawRooms = Array.isArray(opt.rooms) ? (opt.rooms as Array<Record<string, unknown>>) : [];
    const rooms: Room[] = [];
    const itemsByRoom: Record<string, FurnitureItem[]> = {};

    rawRooms.forEach((rr, rIdx) => {
      const rx = Math.max(0, Math.min(input.widthMm - 600, Math.round(Number(rr.xMm ?? 0))));
      const ry = Math.max(0, Math.min(input.depthMm - 600, Math.round(Number(rr.yMm ?? 0))));
      const rw = Math.max(900, Math.min(input.widthMm - rx, Math.round(Number(rr.widthMm ?? 3000))));
      const rd = Math.max(900, Math.min(input.depthMm - ry, Math.round(Number(rr.depthMm ?? 3000))));

      const roomId = `house-${stamp}-${optIdx}-r${rIdx}`;
      const rawRt = String(rr.roomType ?? 'living_room');
      const roomType = (validRoomTypes.has(rawRt) ? rawRt : 'living_room') as Room['roomType'];

      // Compute reliable exterior wall flags directly against house footprint as safeguard
      const tol = 120;
      const computedExt = [
        ry <= tol,
        rx + rw >= input.widthMm - tol,
        ry + rd >= input.depthMm - tol,
        rx <= tol,
      ];
      const rawExt = Array.isArray(rr.exteriorWalls) ? rr.exteriorWalls : [];
      const wallIsExterior = [0, 1, 2, 3].map((wi) =>
        typeof rawExt[wi] === 'boolean' ? Boolean(rawExt[wi]) || computedExt[wi] : computedExt[wi],
      );

      const rawOps = Array.isArray(rr.openings) ? (rr.openings as Array<Record<string, unknown>>) : [];
      const openings: Room['openings'] = rawOps.map((op, oi) => {
        const opType =
          op.type === 'door_double' || op.type === 'door_sliding' || op.type === 'window'
            ? op.type
            : 'door_single';
        const wi = Math.max(0, Math.min(3, Math.round(Number(op.wallIndex ?? 0))));
        const wallLen = wi === 0 || wi === 2 ? rw : rd;
        const rawW = Number(op.widthMm ?? (opType === 'window' ? 1400 : 860));
        const widthMm = Math.max(500, Math.min(Math.max(550, wallLen - 250), Math.round(rawW)));
        return {
          id: `${roomId}-op${oi}`,
          type: opType,
          wallIndex: wi,
          offsetRatio: Math.max(0.18, Math.min(0.82, Number(op.offsetRatio ?? 0.5))),
          widthMm,
          swingInward: op.swingInward !== false,
          hingeSide: op.hingeSide === 'end' ? 'end' : 'start',
        };
      });

      const rawFixes = Array.isArray(rr.fixtures) ? (rr.fixtures as Array<Record<string, unknown>>) : [];
      const fixtures: Room['fixtures'] = rawFixes
        .filter((fx) => validFixtureTypes.has(String(fx.type ?? '')))
        .map((fx, fi) => ({
          id: `${roomId}-fx${fi}`,
          type: String(fx.type) as Room['fixtures'][number]['type'],
          label: typeof fx.label === 'string' && fx.label.trim() ? fx.label.trim() : String(fx.type),
          xMm: Math.max(150, Math.min(rw - 150, Math.round(Number(fx.xMm ?? rw / 2)))),
          yMm: Math.max(150, Math.min(rd - 150, Math.round(Number(fx.yMm ?? rd / 2)))),
          widthMm: Math.max(250, Math.min(rw, Math.round(Number(fx.widthMm ?? 600)))),
          depthMm: Math.max(250, Math.min(rd, Math.round(Number(fx.depthMm ?? 600)))),
          rotationDeg: ((Number(fx.rotationDeg ?? 0) % 360) + 360) % 360,
        }));

      const room: Room = {
        id: roomId,
        name:
          typeof rr.name === 'string' && rr.name.trim()
            ? rr.name.trim()
            : `Room ${rIdx + 1}`,
        roomType,
        originXMm: rx,
        originYMm: ry,
        ceilingHeightMm: Math.round(input.ceilingHeightMm),
        polygon: [
          { x: 0, y: 0 },
          { x: rw, y: 0 },
          { x: rw, y: rd },
          { x: 0, y: rd },
        ],
        wallIsExterior,
        openings,
        fixtures,
      };
      rooms.push(room);

      const rawFurn = Array.isArray(rr.furniture) ? rr.furniture : [];
      const normalized = normalizeItems(rawFurn, `${roomId}-it`, allowedTypes, input.catalog).map(
        (it) => ({
          ...it,
          xMm: Math.max(100, Math.min(rw - 100, Math.round(it.xMm))),
          yMm: Math.max(100, Math.min(rd - 100, Math.round(it.yMm))),
        }),
      );
      itemsByRoom[roomId] = normalized;
    });

    return {
      id: `house-opt-${stamp}-${optIdx}`,
      label:
        typeof opt.label === 'string' && opt.label.trim()
          ? opt.label.trim()
          : `House Option ${String.fromCharCode(65 + optIdx)}`,
      summary: typeof opt.summary === 'string' ? opt.summary.trim() : '',
      rooms,
      itemsByRoom,
    };
  });
}

