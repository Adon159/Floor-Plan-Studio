import type { CategoryMappingEntry, FurnitureItem, LayoutRecord } from '../types/plan.ts';
import { computeFurnitureCoverage, getItemFootprintSqm, polygonBounds } from './geometry.ts';
import { getDefaultHeightForType } from './catalog.ts';

function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Matches tokenizer.py sequence ordering:
 * room type, room size, then each furniture item ordered largest footprint first, then <END>.
 */
export function buildTokenizerPreview(layout: LayoutRecord): string[] {
  const bounds = polygonBounds(layout.roomPolygon);
  const sorted = [...layout.items].sort(
    (a, b) => b.widthMm * b.depthMm - a.widthMm * a.depthMm,
  );
  const tokens: string[] = [
    `<BOS>`,
    `ROOM:${layout.roomType}`,
    `W:${Math.round(bounds.width)}`,
    `D:${Math.round(bounds.height)}`,
  ];
  for (const item of sorted) {
    tokens.push(
      `ITEM:${item.type}`,
      `X:${Math.round(item.xMm)}`,
      `Y:${Math.round(item.yMm)}`,
      `ROT:${Math.round(item.rotationDeg)}`,
    );
  }
  tokens.push(`<END>`);
  return tokens;
}

export function layoutToTrainingJson(layout: LayoutRecord) {
  const bounds = polygonBounds(layout.roomPolygon);
  const coverage = computeFurnitureCoverage(layout.items, layout.areaClearSqm);
  const sortedItems = [...layout.items]
    .sort((a, b) => b.widthMm * b.depthMm - a.widthMm * a.depthMm)
    .map((item: FurnitureItem) => ({
      type: item.type,
      label: item.label,
      variant: item.variant ?? 'standard',
      x_mm: Math.round(item.xMm),
      y_mm: Math.round(item.yMm),
      width_mm: Math.round(item.widthMm),
      depth_mm: Math.round(item.depthMm),
      height_mm: Math.round(item.heightMm ?? getDefaultHeightForType(item.type)),
      footprint_sqm: Number(getItemFootprintSqm(item.widthMm, item.depthMm).toFixed(3)),
      rotation_deg: Math.round(item.rotationDeg),
      z_layer: item.zLayer,
      is_custom: Boolean(item.isCustom),
    }));

  return {
    schema_version: 'flatplan_room_v2',
    layout_id: layout.id,
    dataset_split: layout.datasetSplit ?? 'train',
    source_dataset: layout.sourceDataset ?? 'preset',
    split_group: layout.splitGroup,
    room_id: layout.roomId,
    room_name: layout.roomName,
    room_type: layout.roomType,
    source: layout.source,
    bounds_mm: {
      width: Math.round(bounds.width),
      depth: Math.round(bounds.height),
    },
    area_clear_sqm: Number(layout.areaClearSqm.toFixed(3)),
    area_centreline_sqm: Number(layout.areaCentrelineSqm.toFixed(3)),
    total_furniture_footprint_sqm: Number(coverage.footprintSqm.toFixed(3)),
    furniture_coverage_pct: coverage.pct,
    outline_polygon_mm: layout.roomPolygon.map((p) => [Math.round(p.x), Math.round(p.y)]),
    openings: layout.openings,
    fixtures: layout.fixtures,
    furniture: sortedItems,
    geometry_status: layout.geometryStatus,
    review: layout.review ?? null,
    sample_weight: layout.review ? Number((layout.review.rating / 5).toFixed(2)) : null,
    style_brief: layout.styleBrief,
  };
}

export function exportTrainingJsonBundle(layouts: LayoutRecord[]) {
  const bySplit = {
    train: layouts.filter((l) => (l.datasetSplit ?? 'train') === 'train').length,
    val: layouts.filter((l) => l.datasetSplit === 'val').length,
    test: layouts.filter((l) => l.datasetSplit === 'test').length,
  };
  const payload = {
    exported_at: new Date().toISOString(),
    count: layouts.length,
    split_counts: bySplit,
    note: 'Ordered largest-footprint-first to match tools/train/tokenizer.py. Join with exported CSV on layout_id for rating weights and DPO preference pairs.',
    rooms: layouts.map(layoutToTrainingJson),
  };
  downloadFile(
    JSON.stringify(payload, null, 2),
    `flatplan-training-bundle-${layouts.length}-rooms.json`,
    'application/json',
  );
}

/**
 * Exports Supervised Fine-Tuning (SFT) filtered JSON containing only high-quality approved
 * train-split layouts (rating >= 4) so validation and test splits remain strictly isolated.
 */
export function exportFilteredSftBundle(layouts: LayoutRecord[]) {
  const sft = layouts.filter(
    (l) =>
      (l.datasetSplit ?? 'train') === 'train' &&
      l.review?.decision === 'approved' &&
      (l.review?.rating ?? 0) >= 4,
  );
  const payload = {
    exported_at: new Date().toISOString(),
    filter: 'dataset_split=train AND review.decision=approved AND review.rating>=4',
    count: sft.length,
    rooms: sft.map(layoutToTrainingJson),
  };
  downloadFile(
    JSON.stringify(payload, null, 2),
    `flatplan-sft-approved-${sft.length}-rooms.json`,
    'application/json',
  );
}

/**
 * Builds DPO / preference-tuning JSONL pairs from rooms that have both a preferred
 * layout (approved / higher rating) and a dispreferred layout (rejected / lower rating / conflicts).
 */
export function exportDpoPairsJsonl(layouts: LayoutRecord[]): number {
  const byRoom = new Map<string, LayoutRecord[]>();
  for (const l of layouts) {
    const key = `${l.splitGroup}::${l.roomId}`;
    const arr = byRoom.get(key) ?? [];
    arr.push(l);
    byRoom.set(key, arr);
  }

  const lines: string[] = [];
  for (const group of byRoom.values()) {
    if (group.length < 2) continue;
    const scored = [...group].sort((a, b) => {
      const sa = (a.review?.rating ?? 0) * 10 + (a.review?.decision === 'approved' ? 20 : a.review?.decision === 'rejected' ? -20 : 0) + (a.geometryStatus === 'passed' ? 5 : -5);
      const sb = (b.review?.rating ?? 0) * 10 + (b.review?.decision === 'approved' ? 20 : b.review?.decision === 'rejected' ? -20 : 0) + (b.geometryStatus === 'passed' ? 5 : -5);
      return sb - sa;
    });
    const best = scored[0];
    const worst = scored[scored.length - 1];
    if (best.id === worst.id) continue;
    const pair = {
      dataset_split: best.datasetSplit ?? 'train',
      split_group: best.splitGroup,
      room_type: best.roomType,
      prompt: {
        room_name: best.roomName,
        outline_polygon_mm: best.roomPolygon.map((p) => [Math.round(p.x), Math.round(p.y)]),
        openings: best.openings,
        fixtures: best.fixtures,
        style_brief: best.styleBrief,
      },
      chosen: {
        layout_id: best.id,
        rating: best.review?.rating ?? null,
        geometry_status: best.geometryStatus,
        furniture: best.items,
      },
      rejected: {
        layout_id: worst.id,
        rating: worst.review?.rating ?? null,
        geometry_status: worst.geometryStatus,
        furniture: worst.items,
      },
    };
    lines.push(JSON.stringify(pair));
  }

  if (lines.length === 0) return 0;
  downloadFile(
    lines.join('\n'),
    `flatplan-dpo-pairs-${lines.length}.jsonl`,
    'application/jsonl',
  );
  return lines.length;
}

export function exportSingleRoomJson(layout: LayoutRecord) {
  const payload = layoutToTrainingJson(layout);
  const safeName = layout.roomName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  downloadFile(
    JSON.stringify(payload, null, 2),
    `${safeName}-${layout.id.slice(0, 8)}.json`,
    'application/json',
  );
}

function csvEscape(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportMetricsCsv(layouts: LayoutRecord[]) {
  const headers = [
    'layout_id',
    'dataset_split',
    'source_dataset',
    'split_group',
    'variation_group_id',
    'room_id',
    'room_name',
    'room_type',
    'source',
    'variation_label',
    'used_few_shot_count',
    'item_count',
    'total_furniture_footprint_sqm',
    'furniture_coverage_pct',
    'area_clear_sqm',
    'area_centreline_sqm',
    'geometry_status',
    'overlap_count',
    'out_of_bounds_count',
    'door_blocked_count',
    'review_decision',
    'review_rating_1_to_5',
    'sample_weight',
    'review_notes',
    'is_training_example',
    'style_brief',
    'created_at',
  ];

  const rows = layouts.map((l) => {
    const cov = computeFurnitureCoverage(l.items, l.areaClearSqm);
    return [
      l.id,
      l.datasetSplit ?? 'train',
      l.sourceDataset ?? 'preset',
      l.splitGroup,
      l.variationGroupId,
      l.roomId,
      l.roomName,
      l.roomType,
      l.source,
      l.variationLabel,
      l.usedFewShotCount,
      l.items.length,
      cov.footprintSqm.toFixed(2),
      cov.pct,
      l.areaClearSqm.toFixed(2),
      l.areaCentrelineSqm.toFixed(2),
      l.geometryStatus,
      l.overlapCount,
      l.outOfBoundsCount,
      l.doorBlockedCount,
      l.review?.decision ?? '',
      l.review?.rating ?? '',
      l.review ? (l.review.rating / 5).toFixed(2) : '',
      l.review?.notes ?? '',
      l.isTrainingExample,
      l.styleBrief,
      l.createdAt,
    ];
  });

  const csv = [
    headers.map(csvEscape).join(','),
    ...rows.map((r) => r.map(csvEscape).join(',')),
  ].join('\n');

  downloadFile(
    csv,
    `flatplan-ai-vs-human-metrics-${new Date().toISOString().slice(0, 10)}.csv`,
    'text/csv;charset=utf-8',
  );
}

export function exportCategoryMappingPython(mappings: CategoryMappingEntry[]) {
  const grouped: Record<string, string[]> = {};
  for (const m of mappings) {
    if (m.targetType === 'ignore' || m.targetType === 'fixture') continue;
    if (!grouped[m.targetType]) grouped[m.targetType] = [];
    grouped[m.targetType].push(m.sourceCategory.toLowerCase());
  }
  const lines = [
    '# Generated from FlatPlan Studio 3D-FRONT Inspector',
    '# Verify every entry against real Tianchi 3D-FRONT scene files.',
    'CATEGORY_KEYWORDS = {',
    ...Object.entries(grouped).map(
      ([k, vals]) => `    "${k}": [${vals.map((v) => JSON.stringify(v)).join(', ')}],`,
    ),
    '}',
  ];
  downloadFile(lines.join('\n'), 'category_keywords_verified.py', 'text/x-python');
}

export function exportSvgElement(svgEl: SVGSVGElement, filename: string) {
  const serializer = new XMLSerializer();
  let source = serializer.serializeToString(svgEl);
  if (!source.includes('xmlns="http://www.w3.org/2000/svg"')) {
    source = source.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  downloadFile(source, filename.endsWith('.svg') ? filename : `${filename}.svg`, 'image/svg+xml');
}
