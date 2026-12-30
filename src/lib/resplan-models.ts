import type { FlatProject, Room, RoomType } from '../types/plan.ts';
import { polygonAreaSqm, polygonBounds } from './geometry.ts';
import { buildPassableGraph, classifyFlatWalls } from './resplan-checks.ts';

const STORAGE_KEY = 'flatplan_resplan_models_v1';
const HISTORY_STORAGE_KEY = 'flatplan_resplan_history_v1';

export const MODEL_B_DISCLAIMER = 'Detects synthetic damage, not design quality.';

export interface TrainingHistoryEntry {
  trainedAt: string;
  sourceLabel: string;
  planCount: number;
  roomCount: number;
  majorityValMacroF1: number;
  modelValMacroF1: number;
  modelValAccuracy: number;
  inFamilyAuc: number | null;
  heldOutAuc: number | null;
}

export interface ModelAResult {
  classes: RoomType[];
  featureNames: string[];
  /** Standardizer stats computed on training split only */
  means: number[];
  stds: number[];
  /** Weight matrix [numClasses][numFeatures] */
  weights: number[][];
  biases: number[];
  trainPlanCount: number;
  valPlanCount: number;
  trainRoomCount: number;
  valRoomCount: number;
  majorityClass: RoomType;
  majorityValMacroF1: number;
  modelValMacroF1: number;
  modelValAccuracy: number;
  perClassRecall: Record<string, number>;
  seedsAveraged: number;
}

export interface ModelBResult {
  featureNames: string[];
  means: number[];
  stds: number[];
  weights: number[];
  bias: number;
  trainSamples: number;
  valRealCount: number;
  heldOutFamily: 'rewired_doors';
  inFamilyAuc: number;
  heldOutAuc: number;
  disclaimer: string;
}

export interface TrainedResplanBundle {
  trainedAt: string;
  corpusPlanCount: number;
  corpusRoomCount: number;
  corpusNote: string;
  audit?: {
    totalPlansInFile: number;
    plansUsed: number;
    totalRooms: number;
    edgeCounts: Record<string, number>;
    globalsAllowedCount: number;
  };
  modelA: ModelAResult;
  modelB: ModelBResult | null;
}

export interface RoomTypePrediction {
  predicted: RoomType;
  probabilities: Array<{ roomType: RoomType; probability: number }>;
  note: string;
}

export interface PlausibilityPrediction {
  score: number; // 0..1 (higher = closer to real plans)
  label: 'looks_typical' | 'unusual_pattern';
  disclaimer: string;
}

/** Deterministic seeded PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(arr: T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function polygonPerimeterM(poly: Room['polygon']): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum / 1000;
}

function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

function softmax(logits: number[]): number[] {
  const m = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(Math.max(-40, v - m)));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => e / sum);
}

function computeRocAuc(yTrue: number[], yScore: number[]): number {
  const pos: number[] = [];
  const neg: number[] = [];
  for (let i = 0; i < yTrue.length; i++) {
    if (yTrue[i] === 1) pos.push(yScore[i]);
    else neg.push(yScore[i]);
  }
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return Number((wins / (pos.length * neg.length)).toFixed(3));
}

function macroF1AndRecall(
  yTrue: number[],
  yPred: number[],
  classes: RoomType[],
): { macroF1: number; accuracy: number; perClassRecall: Record<string, number> } {
  let correct = 0;
  for (let i = 0; i < yTrue.length; i++) if (yTrue[i] === yPred[i]) correct++;
  const accuracy = yTrue.length > 0 ? correct / yTrue.length : 0;

  let f1Sum = 0;
  let activeClasses = 0;
  const perClassRecall: Record<string, number> = {};

  for (let c = 0; c < classes.length; c++) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < yTrue.length; i++) {
      if (yTrue[i] === c && yPred[i] === c) tp++;
      else if (yTrue[i] !== c && yPred[i] === c) fp++;
      else if (yTrue[i] === c && yPred[i] !== c) fn++;
    }
    const support = tp + fn;
    if (support === 0) continue;
    const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
    const rec = tp / support;
    const f1 = prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0;
    f1Sum += f1;
    activeClasses++;
    perClassRecall[classes[c]] = Number(rec.toFixed(3));
  }

  return {
    macroF1: activeClasses > 0 ? Number((f1Sum / activeClasses).toFixed(3)) : 0,
    accuracy: Number(accuracy.toFixed(3)),
    perClassRecall,
  };
}

export const MODEL_A_FEATURE_NAMES = [
  'area_sqm',
  'perimeter_m',
  'compactness',
  'aspect_ratio',
  'vertex_count',
  'ext_open_len_share',
  'balc_len_share',
  'door_count',
  'window_count',
  'via_door_degree',
  'flat_room_count',
];

/**
 * Extracts strictly rotation/mirror/order-invariant features for Model A.
 * Intentionally HIDES room.type, room.name, room.id, and room.fixtures.
 */
export function extractRoomFeatures(flat: FlatProject, room: Room): number[] {
  const exterior = classifyFlatWalls(flat);
  const { edges } = buildPassableGraph(flat, exterior);
  const area = Math.max(0.2, polygonAreaSqm(room.polygon));
  const perim = Math.max(0.5, polygonPerimeterM(room.polygon));
  const compactness = Math.min(1, (4 * Math.PI * area) / (perim * perim));
  const b = polygonBounds(room.polygon);
  const minDim = Math.max(0.1, Math.min(b.width, b.height));
  const maxDim = Math.max(0.1, Math.max(b.width, b.height));
  const aspectRatio = Math.min(6, maxDim / minDim);

  const wallCls = exterior.classifications.filter((c) => c.roomId === room.id);
  const totalLen = wallCls.reduce((s, c) => s + c.lengthMm, 0) || 1;
  const openLen = wallCls
    .filter((c) => c.exposure === 'open_space')
    .reduce((s, c) => s + c.lengthMm, 0);
  const balcLen = wallCls
    .filter((c) => c.exposure === 'balcony')
    .reduce((s, c) => s + c.lengthMm, 0);

  const doorCount = room.openings.filter((o) => o.type !== 'window').length;
  const windowCount = room.openings.filter((o) => o.type === 'window').length;
  const degree = edges.filter((e) => e.fromRoomId === room.id || e.toRoomId === room.id).length;

  return [
    area,
    perim,
    compactness,
    aspectRatio,
    room.polygon.length,
    openLen / totalLen,
    balcLen / totalLen,
    doorCount,
    windowCount,
    degree,
    flat.rooms.length,
  ];
}

function fitStandardizer(X: number[][]): { means: number[]; stds: number[] } {
  const n = X.length || 1;
  const d = X[0]?.length ?? 0;
  const means = new Array<number>(d).fill(0);
  const stds = new Array<number>(d).fill(1);
  for (const row of X) {
    for (let j = 0; j < d; j++) means[j] += row[j];
  }
  for (let j = 0; j < d; j++) means[j] /= n;
  for (let j = 0; j < d; j++) {
    let varSum = 0;
    for (const row of X) {
      const diff = row[j] - means[j];
      varSum += diff * diff;
    }
    stds[j] = Math.sqrt(varSum / n) || 1;
  }
  return { means, stds };
}

function applyStandardizer(X: number[][], means: number[], stds: number[]): number[][] {
  return X.map((row) => row.map((v, j) => (v - means[j]) / stds[j]));
}

/**
 * Trains an L2-regularized multinomial logistic regression classifier with
 * inverse-frequency class weights via batch gradient descent.
 */
function trainSoftmax(
  X: number[][],
  y: number[],
  numClasses: number,
  seed: number,
  epochs = 260,
  lr = 0.16,
  l2 = 0.08,
): { weights: number[][]; biases: number[] } {
  const rng = mulberry32(seed);
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const counts = new Array<number>(numClasses).fill(0);
  for (const c of y) counts[c]++;
  const classWeights = counts.map((cnt) => (cnt > 0 ? n / (numClasses * cnt) : 1));

  const weights = Array.from({ length: numClasses }, () =>
    Array.from({ length: d }, () => (rng() - 0.5) * 0.04),
  );
  const biases = new Array<number>(numClasses).fill(0);

  for (let ep = 0; ep < epochs; ep++) {
    const gradW = Array.from({ length: numClasses }, () => new Array<number>(d).fill(0));
    const gradB = new Array<number>(numClasses).fill(0);
    let totalW = 0;

    for (let i = 0; i < n; i++) {
      const xi = X[i];
      const yi = y[i];
      const sw = classWeights[yi];
      totalW += sw;
      const logits = new Array<number>(numClasses);
      for (let c = 0; c < numClasses; c++) {
        let z = biases[c];
        const wc = weights[c];
        for (let j = 0; j < d; j++) z += wc[j] * xi[j];
        logits[c] = z;
      }
      const probs = softmax(logits);
      for (let c = 0; c < numClasses; c++) {
        const diff = (probs[c] - (c === yi ? 1 : 0)) * sw;
        gradB[c] += diff;
        const gwc = gradW[c];
        for (let j = 0; j < d; j++) gwc[j] += diff * xi[j];
      }
    }

    const denom = totalW || 1;
    const stepLr = lr / (1 + ep * 0.008);
    for (let c = 0; c < numClasses; c++) {
      biases[c] -= stepLr * (gradB[c] / denom);
      for (let j = 0; j < d; j++) {
        weights[c][j] -= stepLr * (gradW[c][j] / denom + l2 * weights[c][j]);
      }
    }
  }

  return { weights, biases };
}

export const MODEL_B_FEATURE_NAMES = [
  'room_count',
  'mean_room_area_sqm',
  'area_std_sqm',
  'bedroom_area_mean',
  'bath_area_mean',
  'bath_has_smaller_area_than_bed',
  'living_is_largest_ratio',
  'total_doors',
  'total_windows',
  'passable_edge_ratio',
];

/** Extracts rotation-invariant graph/plan features for Model B plausibility scoring. */
export function extractFlatPlausibilityFeatures(
  flat: FlatProject,
  overrideTypes?: Record<string, RoomType>,
  overrideEdgeCount?: number,
): number[] {
  const rooms = flat.rooms;
  const n = Math.max(1, rooms.length);
  const areas = rooms.map((r) => polygonAreaSqm(r.polygon));
  const meanArea = areas.reduce((a, b) => a + b, 0) / n;
  const varArea = areas.reduce((s, a) => s + (a - meanArea) ** 2, 0) / n;
  const maxArea = Math.max(...areas, 0.1);

  const bedAreas: number[] = [];
  const bathAreas: number[] = [];
  let livingMax = 0;

  rooms.forEach((r, idx) => {
    const t = overrideTypes?.[r.id] ?? r.roomType;
    const a = areas[idx];
    if (t === 'bedroom') bedAreas.push(a);
    else if (t === 'bathroom') bathAreas.push(a);
    else if (t === 'living_room' || t === 'kitchen_living') {
      if (a > livingMax) livingMax = a;
    }
  });

  const bedMean = bedAreas.length > 0 ? bedAreas.reduce((a, b) => a + b, 0) / bedAreas.length : meanArea;
  const bathMean = bathAreas.length > 0 ? bathAreas.reduce((a, b) => a + b, 0) / bathAreas.length : meanArea * 0.4;
  const bathSmaller = bathMean < bedMean ? 1 : 0;

  const totalDoors = rooms.reduce((s, r) => s + r.openings.filter((o) => o.type !== 'window').length, 0);
  const totalWins = rooms.reduce((s, r) => s + r.openings.filter((o) => o.type === 'window').length, 0);

  let edgeCount = overrideEdgeCount;
  if (edgeCount === undefined) {
    const ext = classifyFlatWalls(flat);
    edgeCount = buildPassableGraph(flat, ext).edges.length;
  }

  return [
    rooms.length,
    meanArea,
    Math.sqrt(varArea),
    bedMean,
    bathMean,
    bathSmaller,
    livingMax / maxArea,
    totalDoors,
    totalWins,
    edgeCount / n,
  ];
}

function trainBinaryLogistic(
  X: number[][],
  y: number[],
  seed: number,
  epochs = 220,
  lr = 0.2,
  l2 = 0.08,
): { weights: number[]; bias: number } {
  const rng = mulberry32(seed);
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const weights = Array.from({ length: d }, () => (rng() - 0.5) * 0.04);
  let bias = 0;

  for (let ep = 0; ep < epochs; ep++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const xi = X[i];
      let z = bias;
      for (let j = 0; j < d; j++) z += weights[j] * xi[j];
      const diff = sigmoid(z) - y[i];
      gb += diff;
      for (let j = 0; j < d; j++) gw[j] += diff * xi[j];
    }
    const stepLr = lr / (1 + ep * 0.008);
    bias -= stepLr * (gb / (n || 1));
    for (let j = 0; j < d; j++) {
      weights[j] -= stepLr * (gw[j] / (n || 1) + l2 * weights[j]);
    }
  }
  return { weights, bias };
}

function predictBinaryProbs(X: number[][], weights: number[], bias: number): number[] {
  return X.map((xi) => {
    let z = bias;
    for (let j = 0; j < xi.length; j++) z += weights[j] * xi[j];
    return sigmoid(z);
  });
}

/**
 * Trains Model A (3-seed flat-grouped softmax vs majority baseline) and
 * Model B (synthetic-damage plausibility scorer with held-out `rewired_doors` family AUC).
 */
export function trainResplanModels(flats: FlatProject[]): TrainedResplanBundle {
  const validFlats = flats.filter((f) => f.rooms.length > 0);
  if (validFlats.length < 3) {
    throw new Error('Need at least 3 plans in the workspace to train Model A and Model B.');
  }

  // Group rooms by flat ID so a flat's rooms never leak between train and val
  const records = validFlats.flatMap((flat) =>
    flat.rooms.map((room) => ({
      flatId: flat.id,
      roomType: room.roomType,
      features: extractRoomFeatures(flat, room),
    })),
  );

  // Only keep room types with >= 2 examples so macro-F1 is well-defined
  const typeCounts = new Map<RoomType, number>();
  for (const r of records) typeCounts.set(r.roomType, (typeCounts.get(r.roomType) ?? 0) + 1);
  const classes = [...typeCounts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .map(([t]) => t)
    .sort();
  if (classes.length < 2) {
    throw new Error('Need at least 2 room types with 2+ examples each to train Model A.');
  }
  const classIndex = new Map(classes.map((c, idx) => [c, idx]));
  const filtered = records.filter((r) => classIndex.has(r.roomType));
  const flatIds = [...new Set(filtered.map((r) => r.flatId))];

  const seeds = [17, 42, 99];
  let bestBundle: {
    means: number[];
    stds: number[];
    weights: number[][];
    biases: number[];
    trainPlanCount: number;
    valPlanCount: number;
    trainRoomCount: number;
    valRoomCount: number;
    majorityClass: RoomType;
  } | null = null;

  let macroSum = 0;
  let majMacroSum = 0;
  let accSum = 0;
  const recallAccum: Record<string, number[]> = {};

  for (const seed of seeds) {
    const rng = mulberry32(seed);
    const perm = shuffled(flatIds, rng);
    const valSize = Math.max(1, Math.round(perm.length * 0.25));
    const valSet = new Set(perm.slice(0, valSize));
    const trainRows = filtered.filter((r) => !valSet.has(r.flatId));
    const valRows = filtered.filter((r) => valSet.has(r.flatId));
    if (trainRows.length === 0 || valRows.length === 0) continue;

    const XtrRaw = trainRows.map((r) => r.features);
    const yTr = trainRows.map((r) => classIndex.get(r.roomType)!);
    const XvaRaw = valRows.map((r) => r.features);
    const yVa = valRows.map((r) => classIndex.get(r.roomType)!);

    const { means, stds } = fitStandardizer(XtrRaw);
    const Xtr = applyStandardizer(XtrRaw, means, stds);
    const Xva = applyStandardizer(XvaRaw, means, stds);

    const fitted = trainSoftmax(Xtr, yTr, classes.length, seed);
    const yPred = Xva.map((xi) => {
      const logits = fitted.weights.map((wc, c) =>
        wc.reduce((s, w, j) => s + w * xi[j], fitted.biases[c]),
      );
      let best = 0;
      for (let c = 1; c < logits.length; c++) if (logits[c] > logits[best]) best = c;
      return best;
    });

    // Majority baseline on train split
    const trCounts = new Array<number>(classes.length).fill(0);
    for (const c of yTr) trCounts[c]++;
    let majIdx = 0;
    for (let c = 1; c < trCounts.length; c++) if (trCounts[c] > trCounts[majIdx]) majIdx = c;
    const majMetrics = macroF1AndRecall(
      yVa,
      yVa.map(() => majIdx),
      classes,
    );
    const metrics = macroF1AndRecall(yVa, yPred, classes);

    macroSum += metrics.macroF1;
    majMacroSum += majMetrics.macroF1;
    accSum += metrics.accuracy;
    for (const [cls, rec] of Object.entries(metrics.perClassRecall)) {
      if (!recallAccum[cls]) recallAccum[cls] = [];
      recallAccum[cls].push(rec);
    }

    if (!bestBundle || seed === seeds[0]) {
      bestBundle = {
        means,
        stds,
        weights: fitted.weights,
        biases: fitted.biases,
        trainPlanCount: perm.length - valSet.size,
        valPlanCount: valSet.size,
        trainRoomCount: trainRows.length,
        valRoomCount: valRows.length,
        majorityClass: classes[majIdx],
      };
    }
  }

  // Final Model A trained on full workspace set for live inference after validation
  const XallRaw = filtered.map((r) => r.features);
  const yAll = filtered.map((r) => classIndex.get(r.roomType)!);
  const fullStd = fitStandardizer(XallRaw);
  const fullFit = trainSoftmax(applyStandardizer(XallRaw, fullStd.means, fullStd.stds), yAll, classes.length, 42);

  const perClassRecall: Record<string, number> = {};
  for (const [cls, vals] of Object.entries(recallAccum)) {
    perClassRecall[cls] = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3));
  }

  const modelA: ModelAResult = {
    classes,
    featureNames: MODEL_A_FEATURE_NAMES,
    means: fullStd.means,
    stds: fullStd.stds,
    weights: fullFit.weights,
    biases: fullFit.biases,
    trainPlanCount: bestBundle?.trainPlanCount ?? validFlats.length,
    valPlanCount: bestBundle?.valPlanCount ?? 0,
    trainRoomCount: bestBundle?.trainRoomCount ?? filtered.length,
    valRoomCount: bestBundle?.valRoomCount ?? 0,
    majorityClass: bestBundle?.majorityClass ?? classes[0],
    majorityValMacroF1: Number((majMacroSum / seeds.length).toFixed(3)),
    modelValMacroF1: Number((macroSum / seeds.length).toFixed(3)),
    modelValAccuracy: Number((accSum / seeds.length).toFixed(3)),
    perClassRecall,
    seedsAveraged: seeds.length,
  };

  // --- Model B: Plausibility scorer (real vs swapped room types; holds out rewired_doors) ---
  const multiFlats = validFlats.filter((f) => f.rooms.length >= 2);
  let modelB: ModelBResult | null = null;
  if (multiFlats.length >= 2) {
    const XbReal: number[][] = [];
    const XbSwap: number[][] = [];
    const XbRewired: number[][] = [];
    const rngB = mulberry32(2026);

    for (const flat of multiFlats) {
      const realFeat = extractFlatPlausibilityFeatures(flat);
      XbReal.push(realFeat);

      // Corruption family 1 (in-family): swap room types (keeping geometry & graph untouched)
      const swapMap: Record<string, RoomType> = {};
      const sortedByArea = [...flat.rooms].sort(
        (a, b) => polygonAreaSqm(a.polygon) - polygonAreaSqm(b.polygon),
      );
      if (sortedByArea.length >= 2) {
        const smallest = sortedByArea[0];
        const largest = sortedByArea[sortedByArea.length - 1];
        swapMap[smallest.id] = largest.roomType;
        swapMap[largest.id] = smallest.roomType;
      }
      XbSwap.push(extractFlatPlausibilityFeatures(flat, swapMap));

      // Corruption family 2 (held-out): rewired door count / connectivity anomaly
      const perturbedEdges = Math.max(0, Math.round(flat.rooms.length * (rngB() > 0.5 ? 2.4 : 0.2)));
      XbRewired.push(extractFlatPlausibilityFeatures(flat, undefined, perturbedEdges));
    }

    const XbTrainRaw = [...XbReal, ...XbSwap];
    const ybTrain = [...XbReal.map(() => 1), ...XbSwap.map(() => 0)];
    const stdB = fitStandardizer(XbTrainRaw);
    const fitB = trainBinaryLogistic(
      applyStandardizer(XbTrainRaw, stdB.means, stdB.stds),
      ybTrain,
      101,
    );

    const pIn = predictBinaryProbs(
      applyStandardizer(XbTrainRaw, stdB.means, stdB.stds),
      fitB.weights,
      fitB.bias,
    );
    const XbHoldRaw = [...XbReal, ...XbRewired];
    const ybHold = [...XbReal.map(() => 1), ...XbRewired.map(() => 0)];
    const pHold = predictBinaryProbs(
      applyStandardizer(XbHoldRaw, stdB.means, stdB.stds),
      fitB.weights,
      fitB.bias,
    );

    modelB = {
      featureNames: MODEL_B_FEATURE_NAMES,
      means: stdB.means,
      stds: stdB.stds,
      weights: fitB.weights,
      bias: fitB.bias,
      trainSamples: XbTrainRaw.length,
      valRealCount: XbReal.length,
      heldOutFamily: 'rewired_doors',
      inFamilyAuc: computeRocAuc(ybTrain, pIn),
      heldOutAuc: computeRocAuc(ybHold, pHold),
      disclaimer: MODEL_B_DISCLAIMER,
    };
  }

  const bundle: TrainedResplanBundle = {
    trainedAt: new Date().toISOString(),
    corpusPlanCount: validFlats.length,
    corpusRoomCount: records.length,
    corpusNote:
      validFlats.length < 100
        ? `Trained on ${validFlats.length} workspace plans (${records.length} rooms). Import ResPlan JSON files to scale up (external ResPlan.pkl not bundled).`
        : `Trained on ${validFlats.length} loaded plans (${records.length} rooms).`,
    modelA,
    modelB,
  };

  saveTrainedBundle(bundle);
  return bundle;
}

export function predictRoomType(
  bundle: TrainedResplanBundle,
  flat: FlatProject,
  room: Room,
): RoomTypePrediction {
  const raw = extractRoomFeatures(flat, room);
  const { classes, means, stds, weights, biases } = bundle.modelA;
  const x = raw.map((v, j) => (v - means[j]) / stds[j]);
  const logits = weights.map((wc, c) => wc.reduce((s, w, j) => s + w * x[j], biases[c]));
  const probs = softmax(logits);
  const ranked = classes
    .map((roomType, i) => ({ roomType, probability: Number(probs[i].toFixed(3)) }))
    .sort((a, b) => b.probability - a.probability);
  return {
    predicted: ranked[0].roomType,
    probabilities: ranked.slice(0, 3),
    note: 'Hidden room name, ID, and fixtures. Advisory prediction only.',
  };
}

export function scoreFlatPlausibility(
  bundle: TrainedResplanBundle,
  flat: FlatProject,
): PlausibilityPrediction | null {
  if (!bundle.modelB || flat.rooms.length < 2) return null;
  const raw = extractFlatPlausibilityFeatures(flat);
  const { means, stds, weights, bias, disclaimer } = bundle.modelB;
  const x = raw.map((v, j) => (v - means[j]) / stds[j]);
  const z = x.reduce((s, v, j) => s + v * weights[j], bias);
  const score = Number(sigmoid(z).toFixed(3));
  return {
    score,
    label: score >= 0.5 ? 'looks_typical' : 'unusual_pattern',
    disclaimer,
  };
}

export function loadTrainedBundle(): TrainedResplanBundle | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as TrainedResplanBundle;
  } catch {
    return null;
  }
}

export function loadTrainingHistory(): TrainingHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TrainingHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function clearTrainingHistory(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function saveTrainedBundle(bundle: TrainedResplanBundle): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bundle));
    const entry: TrainingHistoryEntry = {
      trainedAt: bundle.trainedAt,
      sourceLabel: bundle.audit ? 'ResPlan.pkl' : 'Workspace',
      planCount: bundle.corpusPlanCount,
      roomCount: bundle.corpusRoomCount,
      majorityValMacroF1: bundle.modelA.majorityValMacroF1,
      modelValMacroF1: bundle.modelA.modelValMacroF1,
      modelValAccuracy: bundle.modelA.modelValAccuracy,
      inFamilyAuc: bundle.modelB ? bundle.modelB.inFamilyAuc : null,
      heldOutAuc: bundle.modelB ? bundle.modelB.heldOutAuc : null,
    };
    const prev = loadTrainingHistory().filter((h) => h.trainedAt !== entry.trainedAt);
    const next = [entry, ...prev].slice(0, 10);
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}
