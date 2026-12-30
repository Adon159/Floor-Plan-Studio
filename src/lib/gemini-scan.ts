import { GoogleGenAI } from '@google/genai';
import type { Fixture, FurnitureItem, Opening, Point, RoomType } from '../types/plan.ts';
import { getDefaultHeightForType } from './catalog.ts';
import { polygonBounds } from './geometry.ts';
import type { ExtractedPhotoScanRoom } from './scan-types.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ROOM_TYPES: RoomType[] = [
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
];

const OPENING_TYPES = ['door_single', 'door_double', 'door_sliding', 'window'] as const;
const FIXTURE_TYPES = [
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

const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    roomName: { type: 'string' },
    roomType: { type: 'string', enum: ROOM_TYPES },
    ceilingHeightMm: { type: 'number' },
    polygon: {
      type: 'array',
      description: 'Ordered closed room outline vertices in mm (+x right, +y down). Minimum 4 points.',
      items: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
        },
        required: ['x', 'y'],
      },
    },
    openings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: [...OPENING_TYPES] },
          wallIndex: { type: 'number' },
          offsetRatio: { type: 'number' },
          widthMm: { type: 'number' },
          swingInward: { type: 'boolean' },
          hingeSide: { type: 'string', enum: ['start', 'end'] },
        },
        required: ['type', 'wallIndex', 'offsetRatio', 'widthMm'],
      },
    },
    fixtures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: [...FIXTURE_TYPES] },
          label: { type: 'string' },
          xMm: { type: 'number' },
          yMm: { type: 'number' },
          widthMm: { type: 'number' },
          depthMm: { type: 'number' },
          rotationDeg: { type: 'number' },
        },
        required: ['type', 'label', 'xMm', 'yMm', 'widthMm', 'depthMm'],
      },
    },
    furniture: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          label: { type: 'string' },
          xMm: { type: 'number' },
          yMm: { type: 'number' },
          widthMm: { type: 'number' },
          depthMm: { type: 'number' },
          heightMm: { type: 'number' },
          rotationDeg: { type: 'number' },
          zLayer: { type: 'string', enum: ['floor_rug', 'base', 'tabletop'] },
        },
        required: ['type', 'label', 'xMm', 'yMm', 'widthMm', 'depthMm'],
      },
    },
    confidenceNote: { type: 'string' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
  required: ['roomName', 'roomType', 'ceilingHeightMm', 'polygon', 'openings', 'confidenceNote'],
};

const SYSTEM_INSTRUCTION = `You are a senior architectural surveyor reconstructing an accurate 2D metric CAD floor plan from room photographs or a hand-drawn floor plan sketch.

Coordinate convention:
- Top-left origin: +x goes right (mm), +y goes down (mm).
- Emit clean integer mm coordinates starting near (0, 0).
- polygon vertices trace the room perimeter in clockwise screen order (0=top wall, 1=right wall, 2=bottom wall, 3=left wall for rectangular rooms).
- Use standard architectural proportions if no exact scale anchor is supplied (e.g., standard interior door ~860mm wide, ceiling ~2600-2800mm, sofa ~2100x900mm, queen bed ~1600x2050mm).
- If knownWallMm is supplied, scale the primary longest wall to match it closely.
- For each door or window, assign wallIndex (0..polygon.length-1), offsetRatio (0.1..0.9 along that wall edge), and widthMm (500..3200).
- Capture fixed built-in fixtures (fireplace, kitchen counter, stove, fridge, sink, bath, toilet, shower, closet, stairs, radiator) separately from movable furniture.
- State clearly in confidenceNote and warnings which measurements were inferred vs directly visible so the user knows what to verify.`;

export interface ExtractScanImageInput {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string; // raw base64 (without data: prefix)
}

export async function extractFloorPlanFromImages(input: {
  images: ExtractScanImageInput[];
  knownWallMm?: number;
  ceilingHeightMm?: number;
  roomHint?: string;
}): Promise<ExtractedPhotoScanRoom> {
  const promptText = JSON.stringify({
    task: 'Analyze the attached room photo(s) or floor sketch and reconstruct an editable 2D metric floor plan.',
    knownLongestWallMm: input.knownWallMm || undefined,
    knownCeilingHeightMm: input.ceilingHeightMm || undefined,
    userRoomHint: input.roomHint || undefined,
  });

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: SYSTEM_INSTRUCTION,
    input: [
      ...input.images.map((img) => ({
        type: 'image' as const,
        mime_type: img.mimeType,
        data: img.data,
      })),
      {
        type: 'text' as const,
        text: promptText,
      },
    ],
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: EXTRACT_SCHEMA,
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('The AI model returned an empty response while analyzing the images.');
  }

  const raw = JSON.parse(text) as Record<string, unknown>;
  const rawPoly = Array.isArray(raw.polygon) ? (raw.polygon as Array<{ x: number; y: number }>) : [];
  if (rawPoly.length < 3) {
    throw new Error('Could not detect a valid room outline from the provided image(s).');
  }

  const bounds = polygonBounds(rawPoly.map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 })));
  const shiftX = Math.round(bounds.minX);
  const shiftY = Math.round(bounds.minY);
  const polygon: Point[] = rawPoly.map((p) => ({
    x: Math.round((Number(p.x) || 0) - shiftX),
    y: Math.round((Number(p.y) || 0) - shiftY),
  }));

  const normBounds = polygonBounds(polygon);
  const stamp = Date.now().toString(36);

  const openings: Opening[] = Array.isArray(raw.openings)
    ? (raw.openings as Array<Record<string, unknown>>).map((o, idx) => {
        const typeStr = String(o.type ?? 'door_single');
        const type: Opening['type'] = OPENING_TYPES.includes(typeStr as (typeof OPENING_TYPES)[number])
          ? (typeStr as Opening['type'])
          : 'door_single';
        const wallIndex = Math.max(0, Math.min(polygon.length - 1, Math.round(Number(o.wallIndex) || 0)));
        const offsetRatio = Math.max(0.1, Math.min(0.9, Number(o.offsetRatio) || 0.5));
        const widthMm = Math.max(500, Math.min(3500, Math.round(Number(o.widthMm) || (type === 'window' ? 1400 : 860))));
        return {
          id: `ai-op-${stamp}-${idx}`,
          type,
          wallIndex,
          offsetRatio: Number(offsetRatio.toFixed(3)),
          widthMm,
          swingInward: o.swingInward !== false,
          hingeSide: o.hingeSide === 'end' ? 'end' : 'start',
        };
      })
    : [];

  const fixtures: Fixture[] = Array.isArray(raw.fixtures)
    ? (raw.fixtures as Array<Record<string, unknown>>).map((f, idx) => {
        const rawType = String(f.type ?? 'closet');
        const type: Fixture['type'] = FIXTURE_TYPES.includes(rawType as (typeof FIXTURE_TYPES)[number])
          ? (rawType as Fixture['type'])
          : 'closet';
        return {
          id: `ai-fix-${stamp}-${idx}`,
          type,
          label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : type,
          xMm: Math.round((Number(f.xMm) || 0) - shiftX),
          yMm: Math.round((Number(f.yMm) || 0) - shiftY),
          widthMm: Math.max(250, Math.round(Number(f.widthMm) || 800)),
          depthMm: Math.max(150, Math.round(Number(f.depthMm) || 500)),
          rotationDeg: ((Number(f.rotationDeg) || 0) % 360 + 360) % 360,
        };
      })
    : [];

  const furniture: FurnitureItem[] = Array.isArray(raw.furniture)
    ? (raw.furniture as Array<Record<string, unknown>>).map((it, idx) => {
        const type = String(it.type ?? 'side_table').trim() || 'side_table';
        const zLayer =
          it.zLayer === 'floor_rug' || it.zLayer === 'tabletop' || it.zLayer === 'base'
            ? it.zLayer
            : type === 'rug'
              ? 'floor_rug'
              : type === 'lamp'
                ? 'tabletop'
                : 'base';
        return {
          id: `ai-item-${stamp}-${idx}`,
          type,
          label: typeof it.label === 'string' && it.label.trim() ? it.label.trim() : type,
          variant: 'standard',
          xMm: Math.round((Number(it.xMm) || 0) - shiftX),
          yMm: Math.round((Number(it.yMm) || 0) - shiftY),
          widthMm: Math.max(200, Math.round(Number(it.widthMm) || 800)),
          depthMm: Math.max(200, Math.round(Number(it.depthMm) || 600)),
          heightMm: Math.max(50, Math.round(Number(it.heightMm) || getDefaultHeightForType(type))),
          rotationDeg: ((Number(it.rotationDeg) || 0) % 360 + 360) % 360,
          zLayer,
        };
      })
    : [];

  const rawRoomType = String(raw.roomType ?? 'living_room') as RoomType;
  const roomType: RoomType = ROOM_TYPES.includes(rawRoomType) ? rawRoomType : 'living_room';
  const ceilingHeightMm = Math.max(
    1800,
    Math.min(6000, Math.round(input.ceilingHeightMm || Number(raw.ceilingHeightMm) || 2700)),
  );

  return {
    roomName:
      typeof raw.roomName === 'string' && raw.roomName.trim()
        ? raw.roomName.trim()
        : 'Scanned Room',
    roomType,
    widthMm: Math.max(1200, Math.round(normBounds.width)),
    depthMm: Math.max(1200, Math.round(normBounds.height)),
    ceilingHeightMm,
    polygon,
    openings,
    fixtures,
    furniture,
    confidenceNote:
      typeof raw.confidenceNote === 'string' && raw.confidenceNote.trim()
        ? raw.confidenceNote.trim()
        : 'Dimensions estimated from image perspective; confirm wall lengths before furnishing.',
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map((w) => String(w)) : [],
  };
}
