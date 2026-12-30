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
