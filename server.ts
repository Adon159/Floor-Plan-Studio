import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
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
  generateFullHouseOptions,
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

// --- Full-House User-Dimensioned Layout + Furniture Generator ---
app.post('/api/ai/generate-house', async (req: Request, res: Response) => {
  try {
    const houseSchema = z.object({
      widthMm: z.number().min(3000).max(30000),
      depthMm: z.number().min(3000).max(30000),
      ceilingHeightMm: z.number().min(2000).max(6000).default(2700),
      bedrooms: z.number().int().min(0).max(6).default(2),
      bathrooms: z.number().int().min(1).max(4).default(1),
      includeBalcony: z.boolean().default(true),
      includeDining: z.boolean().default(true),
      includeStudy: z.boolean().default(false),
      styleBrief: z.string().max(600).default('warm modern minimal'),
      exteriorWallMm: z.number().min(50).max(600).default(200),
      interiorWallMm: z.number().min(40).max(400).default(100),
      useModelGuidance: z.boolean().default(false),
      modelSummary: z
        .object({
          sourceLabel: z.string().max(80),
          planCount: z.number().int().min(0),
          modelValMacroF1: z.number().min(0).max(1),
          classes: z.array(z.string().max(40)).max(20),
        })
        .optional(),
      catalog: z.array(z.any()).optional(),
    });
    const parsed = houseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid house dimensions or room counts.', details: parsed.error.flatten() });
      return;
    }

    const activeCatalog: CatalogItemDef[] =
      Array.isArray(parsed.data.catalog) && parsed.data.catalog.length > 0
        ? (parsed.data.catalog as CatalogItemDef[])
        : DEFAULT_CATALOG;

    const options = await generateFullHouseOptions({
      widthMm: parsed.data.widthMm,
      depthMm: parsed.data.depthMm,
      ceilingHeightMm: parsed.data.ceilingHeightMm,
      bedrooms: parsed.data.bedrooms,
      bathrooms: parsed.data.bathrooms,
      includeBalcony: parsed.data.includeBalcony,
      includeDining: parsed.data.includeDining,
      includeStudy: parsed.data.includeStudy,
      styleBrief: parsed.data.styleBrief,
      exteriorWallMm: parsed.data.exteriorWallMm,
      interiorWallMm: parsed.data.interiorWallMm,
      useModelGuidance: parsed.data.useModelGuidance,
      modelSummary: parsed.data.modelSummary,
      catalog: activeCatalog,
    });

    res.json({ options });
  } catch (err) {
    console.error('Full-house generation failed:', err);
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

// --- ResPlan.pkl Safe Streaming & Chunked Upload (bypasses ~32 MB proxy limit) ---
let resplanTrainActive = false;
const MAX_PKL_BYTES = 600 * 1024 * 1024; // 600 MB total file limit
const CHUNK_LIMIT_BYTES = 16 * 1024 * 1024; // per-chunk safety cap (client sends 8 MB)
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface UploadSession {
  tmpPath: string;
  bytesWritten: number;
  nextIndex: number;
  writing: boolean;
  createdAt: number;
}
const uploadSessions = new Map<string, UploadSession>();

function getConfinedTmpPath(uploadId: string): string | null {
  if (!UPLOAD_ID_RE.test(uploadId)) return null;
  const tmpRoot = path.resolve(os.tmpdir());
  const tmpPath = path.resolve(tmpRoot, `flatplan-resplan-${uploadId}.pkl`);
  if (!tmpPath.startsWith(tmpRoot + path.sep)) return null;
  return tmpPath;
}

function purgeStaleSessions() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, sess] of uploadSessions.entries()) {
    if (sess.createdAt < cutoff && !sess.writing) {
      uploadSessions.delete(id);
      fs.unlink(sess.tmpPath, () => {});
    }
  }
}

function runPklTrainer(
  tmpPath: string,
  maxPlans: number,
  onDone: (status: number, body: Record<string, unknown>) => void,
) {
  const scriptPath = path.resolve(__dirname, 'scripts', 'train_resplan_pkl.py');
  const args = maxPlans > 0 ? [scriptPath, tmpPath, String(maxPlans)] : [scriptPath, tmpPath];
  const py = spawn('python3', args, { shell: false });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let killedByTimeout = false;

  const timer = setTimeout(() => {
    killedByTimeout = true;
    py.kill('SIGKILL');
  }, 180_000);

  py.stdout.on('data', (d: Buffer) => stdoutChunks.push(d));
  py.stderr.on('data', (d: Buffer) => stderrChunks.push(d));

  py.on('error', (err) => {
    clearTimeout(timer);
    console.error('Failed to spawn python3:', err);
    onDone(500, { error: 'Python 3 runtime is not available on the server.' });
  });

  py.on('close', (code) => {
    clearTimeout(timer);
    if (killedByTimeout) {
      onDone(504, { error: 'Training timed out after 180s. Try capping plans (e.g. 5,000).' });
      return;
    }
    if (code !== 0) {
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      const lastLine = stderr.split(/\r?\n/).filter(Boolean).pop() ?? 'Failed to parse ResPlan.pkl.';
      const isSafetyBlock = lastLine.includes('Blocked disallowed pickle global');
      onDone(422, {
        error: isSafetyBlock
          ? `Rejected unsafe pickle contents: ${lastLine}`
          : `Could not train on ResPlan.pkl: ${lastLine}`,
      });
      return;
    }
    try {
      const rawJson = Buffer.concat(stdoutChunks).toString('utf8');
      const bundle = JSON.parse(rawJson);
      onDone(200, { bundle });
    } catch {
      onDone(500, { error: 'Trainer returned invalid JSON output.' });
    }
  });
}

app.post('/api/resplan/upload-init', (_req: Request, res: Response) => {
  purgeStaleSessions();
  if (resplanTrainActive) {
    res.status(409).json({ error: 'Another ResPlan.pkl training job is already running. Please wait.' });
    return;
  }
  const uploadId = crypto.randomUUID();
  const tmpPath = getConfinedTmpPath(uploadId);
  if (!tmpPath) {
    res.status(500).json({ error: 'Failed to initialize temporary upload file.' });
    return;
  }
  fs.writeFileSync(tmpPath, Buffer.alloc(0), { mode: 0o600 });
  uploadSessions.set(uploadId, {
    tmpPath,
    bytesWritten: 0,
    nextIndex: 0,
    writing: false,
    createdAt: Date.now(),
  });
  res.json({ uploadId, chunkSizeBytes: 8 * 1024 * 1024 });
});

app.post('/api/resplan/upload-chunk', (req: Request, res: Response) => {
  const uploadId = String(req.query.uploadId ?? '');
  const index = Number(req.query.index ?? -1);
  const sess = uploadSessions.get(uploadId);
  if (!sess) {
    res.status(404).json({ error: 'Upload session not found or expired. Please retry.' });
    return;
  }
  if (!Number.isInteger(index) || index !== sess.nextIndex) {
    res.status(409).json({ error: `Unexpected chunk index ${index}; expected ${sess.nextIndex}.` });
    return;
  }
  if (sess.writing) {
    res.status(409).json({ error: 'Chunk write already in progress.' });
    return;
  }

  sess.writing = true;
  let chunkBytes = 0;
  let failed = false;
  const outStream = fs.createWriteStream(sess.tmpPath, { flags: 'a', mode: 0o600 });

  const fail = (status: number, error: string) => {
    if (failed) return;
    failed = true;
    sess.writing = false;
    outStream.destroy();
    res.status(status).json({ error });
  };

  req.on('data', (chunk: Buffer) => {
    chunkBytes += chunk.length;
    if (chunkBytes > CHUNK_LIMIT_BYTES) {
      req.destroy();
      fail(413, 'Chunk exceeds the 16 MB per-chunk safety limit.');
      return;
    }
    if (sess.bytesWritten + chunkBytes > MAX_PKL_BYTES) {
      req.destroy();
      uploadSessions.delete(uploadId);
      fs.unlink(sess.tmpPath, () => {});
      fail(413, 'File exceeds the 600 MB upload limit.');
    }
  });

  req.on('aborted', () => fail(400, 'Chunk upload aborted.'));
  outStream.on('error', (err) => {
    console.error('Chunk write error:', err);
    fail(500, 'Failed to append upload chunk.');
  });

  req.pipe(outStream);

  outStream.on('finish', () => {
    if (failed) return;
    sess.bytesWritten += chunkBytes;
    sess.nextIndex += 1;
    sess.writing = false;
    res.json({ ok: true, bytesWritten: sess.bytesWritten, nextIndex: sess.nextIndex });
  });
});

app.post('/api/resplan/upload-finish', (req: Request, res: Response) => {
  const uploadId = String(req.query.uploadId ?? '');
  const sess = uploadSessions.get(uploadId);
  if (!sess) {
    res.status(404).json({ error: 'Upload session not found or expired. Please retry.' });
    return;
  }
  if (sess.writing) {
    res.status(409).json({ error: 'Final chunk is still finishing. Please wait.' });
    return;
  }
  if (resplanTrainActive) {
    res.status(409).json({ error: 'Another ResPlan.pkl training job is already running. Please wait.' });
    return;
  }
  if (sess.bytesWritten < 16) {
    uploadSessions.delete(uploadId);
    fs.unlink(sess.tmpPath, () => {});
    res.status(400).json({ error: 'Uploaded file is empty or too small to be a valid ResPlan.pkl.' });
    return;
  }

  const rawMaxPlans = Number(req.query.maxPlans ?? 0);
  const maxPlans =
    Number.isInteger(rawMaxPlans) && rawMaxPlans > 0 ? Math.min(50000, rawMaxPlans) : 0;

  uploadSessions.delete(uploadId);
  resplanTrainActive = true;
  const tmpPath = sess.tmpPath;

  runPklTrainer(tmpPath, maxPlans, (status, body) => {
    resplanTrainActive = false;
    fs.unlink(tmpPath, () => {});
    res.status(status).json(body);
  });
});

app.post('/api/resplan/upload-abort', (req: Request, res: Response) => {
  const uploadId = String(req.query.uploadId ?? '');
  const sess = uploadSessions.get(uploadId);
  if (sess) {
    uploadSessions.delete(uploadId);
    fs.unlink(sess.tmpPath, () => {});
  }
  res.json({ ok: true });
});

app.post('/api/resplan/train-pkl', (req: Request, res: Response) => {
  if (resplanTrainActive) {
    res.status(409).json({ error: 'Another ResPlan.pkl training job is already running. Please wait.' });
    return;
  }

  const rawContentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (rawContentType.includes('application/json') || rawContentType.includes('text/')) {
    res.status(400).json({ error: 'Upload ResPlan.pkl as raw binary (application/octet-stream).' });
    return;
  }

  const contentLenHeader = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(contentLenHeader) && contentLenHeader > MAX_PKL_BYTES) {
    res.status(413).json({ error: 'File exceeds the 600 MB upload limit.' });
    return;
  }

  const rawMaxPlans = Number(req.query.maxPlans ?? 0);
  const maxPlans =
    Number.isInteger(rawMaxPlans) && rawMaxPlans > 0 ? Math.min(50000, rawMaxPlans) : 0;

  const tmpPath = getConfinedTmpPath(crypto.randomUUID());
  if (!tmpPath) {
    res.status(400).json({ error: 'Invalid temporary file path.' });
    return;
  }

  resplanTrainActive = true;
  let responded = false;
  let cleaned = false;
  let totalBytes = 0;

  const finish = (status: number, body: Record<string, unknown>) => {
    if (responded) return;
    responded = true;
    resplanTrainActive = false;
    if (!cleaned) {
      cleaned = true;
      fs.unlink(tmpPath, () => {});
    }
    res.status(status).json(body);
  };

  const outStream = fs.createWriteStream(tmpPath, { mode: 0o600 });

  req.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_PKL_BYTES) {
      outStream.destroy();
      req.destroy();
      finish(413, { error: 'File exceeds the 600 MB upload limit.' });
    }
  });

  req.on('aborted', () => {
    outStream.destroy();
    finish(400, { error: 'Upload aborted before completion.' });
  });

  outStream.on('error', (err) => {
    console.error('ResPlan.pkl write error:', err);
    finish(500, { error: 'Failed to store temporary upload file.' });
  });

  req.pipe(outStream);

  outStream.on('finish', () => {
    if (responded) return;
    if (totalBytes < 16) {
      finish(400, { error: 'Uploaded file is empty or too small to be a valid ResPlan.pkl.' });
      return;
    }
    runPklTrainer(tmpPath, maxPlans, finish);
  });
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
