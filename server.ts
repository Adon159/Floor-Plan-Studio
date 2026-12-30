import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  deleteFlat,
  deleteLayout,
  getApprovedFewShotLayouts,
  getFlatsForUser,
  getLayoutsForUser,
  getOrCreateUser,
  getSettingsForUser,
  saveLayout,
  saveLayoutReview,
  saveSettingsForUser,
  upsertFlat,
} from './src/db/repository.ts';
import {
  generateLayoutVariations,
  generateSingleRoomLayout,
  refineLayoutWithAI,
} from './src/lib/gemini-layout.ts';
import { extractFloorPlanFromImages } from './src/lib/gemini-scan.ts';
import { DEFAULT_CATALOG } from './src/lib/catalog.ts';
import type { CatalogItemDef, FlatProject, FurnitureItem, GeometryIssue, LayoutRecord, Room } from './src/types/plan.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '5mb' }));

const pointSchema = z.object({ x: z.number(), y: z.number() });
const openingSchema = z.object({
  id: z.string(),
  type: z.enum(['door_single', 'door_double', 'door_sliding', 'window']),
  wallIndex: z.number(),
  offsetRatio: z.number(),
  widthMm: z.number(),
  swingInward: z.boolean(),
  hingeSide: z.enum(['start', 'end']),
});
const fixtureSchema = z.object({
  id: z.string(),
  type: z.enum([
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
  ]),
  label: z.string(),
  xMm: z.number(),
  yMm: z.number(),
  widthMm: z.number(),
  depthMm: z.number(),
  rotationDeg: z.number(),
});
const roomSchema = z.object({
  id: z.string(),
  name: z.string(),
  roomType: z.enum([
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
  ]),
  originXMm: z.number(),
  originYMm: z.number(),
  ceilingHeightMm: z.number().min(1800).max(8000).optional(),
  polygon: z.array(pointSchema).min(3),
  wallIsExterior: z.array(z.boolean()),
  openings: z.array(openingSchema),
  fixtures: z.array(fixtureSchema),
});

const generateSchema = z.object({
  room: roomSchema,
  exteriorWallMm: z.number().min(50).max(600).default(200),
  interiorWallMm: z.number().min(40).max(400).default(100),
  styleBrief: z.string().max(600).default('modern minimal'),
  mustInclude: z.array(z.string()).default([]),
  excludeTypes: z.array(z.string()).default([]),
  useFewShot: z.boolean().default(false),
  catalog: z.array(z.any()).optional(),
  clientApprovedExamples: z.array(z.any()).optional(),
});

const refineSchema = z.object({
  room: roomSchema,
  exteriorWallMm: z.number().min(50).max(600).default(200),
  interiorWallMm: z.number().min(40).max(400).default(100),
  currentItems: z.array(z.any()),
  issues: z.array(z.any()),
  styleBrief: z.string().max(600).default('modern minimal'),
  userNote: z.string().max(400).optional(),
  catalog: z.array(z.any()).optional(),
});

function formatAiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : 'AI generation failed.';
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return {
      status: 403,
      message:
        'Gemini API key permission error. Please check your key in Settings > Secrets.',
    };
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return {
      status: 429,
      message: 'Rate limit reached on the Gemini API. Please wait a moment and try again.',
    };
  }
  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 500,
      message: 'GEMINI_API_KEY is not configured in Settings > Secrets.',
    };
  }
  return { status: 500, message: msg };
}

// Optional auth decoder helper for AI routes so guests can also generate layouts while
// signed-in users automatically draw approved few-shot examples from PostgreSQL.
async function getOptionalAuthUid(req: Request): Promise<string | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const { adminAuth } = await import('./src/lib/firebase-admin.ts');
    const decoded = await adminAuth.verifyIdToken(header.slice('Bearer '.length).trim());
    return decoded.uid;
  } catch {
    return null;
  }
}

// --- AI Layout Generation (3 raw variations, zero rule-based overrides) ---
app.post('/api/layout/generate', async (req: Request, res: Response) => {
  try {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid room payload.', details: parsed.error.flatten() });
      return;
    }
    const {
      room,
      exteriorWallMm,
      interiorWallMm,
      styleBrief,
      mustInclude,
      excludeTypes,
      useFewShot,
      catalog,
      clientApprovedExamples,
    } = parsed.data;

    let fewShotExamples: LayoutRecord[] = [];
    if (useFewShot) {
      const uid = await getOptionalAuthUid(req);
      if (uid) {
        try {
          const user = await getOrCreateUser(uid, '');
          fewShotExamples = await getApprovedFewShotLayouts(user.id, room.roomType, 3);
        } catch (dbErr) {
          console.warn('Could not load DB few-shot examples, using client list if present:', dbErr);
        }
      }
      if (fewShotExamples.length === 0 && Array.isArray(clientApprovedExamples)) {
        fewShotExamples = clientApprovedExamples.slice(0, 3) as LayoutRecord[];
      }
    }

    const activeCatalog: CatalogItemDef[] =
      Array.isArray(catalog) && catalog.length > 0
        ? (catalog as CatalogItemDef[])
        : DEFAULT_CATALOG;

    const variations = await generateLayoutVariations({
      room: room as Room,
      exteriorWallMm,
      interiorWallMm,
      catalog: activeCatalog,
      styleBrief,
      mustInclude,
      excludeTypes,
      fewShotExamples,
    });

    res.json({
      variations,
      usedFewShotCount: fewShotExamples.length,
    });
  } catch (err) {
    console.error('AI layout generation failed:', err);
    const { status, message } = formatAiError(err);
    res.status(status).json({ error: message });
  }
});

// --- One-Click Furnish All Rooms (Multi-Room Flat) ---
app.post('/api/flat/generate-all', async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      rooms: z.array(roomSchema).min(1).max(12),
      exteriorWallMm: z.number().min(50).max(600).default(200),
      interiorWallMm: z.number().min(40).max(400).default(100),
      styleBrief: z.string().max(600).default('modern minimal'),
      catalog: z.array(z.any()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid flat rooms payload.' });
      return;
    }

    const activeCatalog: CatalogItemDef[] =
      Array.isArray(parsed.data.catalog) && parsed.data.catalog.length > 0
        ? (parsed.data.catalog as CatalogItemDef[])
        : DEFAULT_CATALOG;

    // Skip pure wet/utility rooms that only hold immovable fixtures
    const furnishableRooms = parsed.data.rooms.filter(
      (r) => !['bathroom', 'laundry', 'corridor'].includes(r.roomType),
    );

    const targets = furnishableRooms.length > 0 ? furnishableRooms : [parsed.data.rooms[0]];
    const results = await Promise.all(
      targets.map(async (room) => {
        const layout = await generateSingleRoomLayout({
          room: room as Room,
          exteriorWallMm: parsed.data.exteriorWallMm,
          interiorWallMm: parsed.data.interiorWallMm,
          catalog: activeCatalog,
          styleBrief: parsed.data.styleBrief,
        });
        return {
          roomId: room.id,
          ...layout,
        };
      }),
    );

    res.json({ results });
  } catch (err) {
    console.error('Multi-room generate-all failed:', err);
    const { status, message } = formatAiError(err);
    res.status(status).json({ error: message });
  }
});

// --- One-Click AI Refine Pass ---
app.post('/api/layout/refine', async (req: Request, res: Response) => {
  try {
    const parsed = refineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid refine payload.' });
      return;
    }
    const activeCatalog: CatalogItemDef[] =
      Array.isArray(parsed.data.catalog) && parsed.data.catalog.length > 0
        ? (parsed.data.catalog as CatalogItemDef[])
        : DEFAULT_CATALOG;
    const refined = await refineLayoutWithAI({
      room: parsed.data.room as Room,
      exteriorWallMm: parsed.data.exteriorWallMm,
      interiorWallMm: parsed.data.interiorWallMm,
      currentItems: parsed.data.currentItems as FurnitureItem[],
      issues: parsed.data.issues as GeometryIssue[],
      styleBrief: parsed.data.styleBrief,
      userNote: parsed.data.userNote,
      catalog: activeCatalog,
    });
    res.json({ refined });
  } catch (err) {
    console.error('AI refine failed:', err);
    const { status, message } = formatAiError(err);
    res.status(status).json({ error: message });
  }
});

// --- AI Photo / Sketch Room Extraction (LiDAR alternative for browser uploads) ---
app.post(
  '/api/scan/extract',
  express.json({ limit: '16mb' }),
  async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        images: z
          .array(
            z.object({
              mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
              data: z.string().min(50),
            }),
          )
          .min(1)
          .max(4),
        knownWallMm: z.number().min(800).max(25000).optional(),
        ceilingHeightMm: z.number().min(1800).max(6000).optional(),
        roomHint: z.string().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid photo scan payload. Upload 1–4 PNG, JPEG, or WebP images.' });
        return;
      }
      const extracted = await extractFloorPlanFromImages(parsed.data);
      res.json({ room: extracted });
    } catch (err) {
      console.error('AI photo scan extraction failed:', err);
      const { status, message } = formatAiError(err);
      res.status(status).json({ error: message });
    }
  },
);

// --- Authenticated Cloud SQL Persistence API ---
app.get('/api/state', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const [flatsList, layoutsList, settings] = await Promise.all([
      getFlatsForUser(user.id),
      getLayoutsForUser(user.id),
      getSettingsForUser(user.id),
    ]);
    res.json({
      user: { uid: user.uid, email: user.email },
      flats: flatsList,
      layouts: layoutsList,
      settings,
    });
  } catch (err) {
    console.error('GET /api/state failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workspace.' });
  }
});

app.post('/api/flats', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const saved = await upsertFlat(user.id, req.body as FlatProject);
    res.json({ flat: saved });
  } catch (err) {
    console.error('POST /api/flats failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save flat.' });
  }
});

app.delete('/api/flats/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid flat ID.' });
      return;
    }
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    await deleteFlat(user.id, id);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/flats failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete flat.' });
  }
});

app.post('/api/layouts', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const saved = await saveLayout(user.id, req.body as LayoutRecord);
    res.json({ layout: saved });
  } catch (err) {
    console.error('POST /api/layouts failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save layout.' });
  }
});

app.put('/api/layouts/:id/review', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid layout ID.' });
      return;
    }
    const reviewSchema = z.object({
      decision: z.enum(['approved', 'needs_edit', 'rejected']),
      rating: z.number().int().min(1).max(5),
      notes: z.string().max(1500).default(''),
      isTrainingExample: z.boolean().optional(),
    });
    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid review data.' });
      return;
    }
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const saved = await saveLayoutReview(
      user.id,
      id,
      {
        decision: parsed.data.decision,
        rating: parsed.data.rating,
        notes: parsed.data.notes,
        reviewedAt: new Date().toISOString(),
      },
      parsed.data.isTrainingExample,
    );
    res.json({ review: saved });
  } catch (err) {
    console.error('PUT /api/layouts/:id/review failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save review.' });
  }
});

app.delete('/api/layouts/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid layout ID.' });
      return;
    }
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    await deleteLayout(user.id, id);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/layouts failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete layout.' });
  }
});

app.put('/api/settings', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const saved = await saveSettingsForUser(user.id, req.body);
    res.json({ settings: saved });
  } catch (err) {
    console.error('PUT /api/settings failed:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save settings.' });
  }
});

// --- Frontend Serving ---
const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FlatPlan Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
