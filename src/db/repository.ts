import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { flats, layoutReviews, layouts, userSettings, users } from './schema.ts';
import type {
  CatalogItemDef,
  CategoryMappingEntry,
  FlatProject,
  FurnitureItem,
  LayoutRecord,
  LayoutReview,
  Opening,
  Point,
  Fixture,
  RoomType,
  LayoutSource,
  DatasetSplit,
  SourceDataset,
} from '../types/plan.ts';
import { DEFAULT_CATALOG, DEFAULT_CATEGORY_MAPPINGS, DEFAULT_WALKWAY_WIDTH_MM } from '../lib/catalog.ts';

function wrapDbError(label: string, error: unknown): never {
  console.error(`${label}:`, error);
  throw new Error('Database operation failed. Please try again later.', { cause: error });
}

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const [row] = await db
      .insert(users)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email },
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('User upsert failed', error);
  }
}

export async function getFlatsForUser(userId: number): Promise<FlatProject[]> {
  try {
    const rows = await db
      .select()
      .from(flats)
      .where(eq(flats.userId, userId))
      .orderBy(desc(flats.updatedAt));
    return rows.map((r) => ({
      id: `flat-${r.id}`,
      dbId: r.id,
      title: r.title,
      scanMode: r.scanMode as FlatProject['scanMode'],
      sourceType: r.sourceType as FlatProject['sourceType'],
      exteriorWallMm: r.exteriorWallMm,
      interiorWallMm: r.interiorWallMm,
      areaMode: r.areaMode as FlatProject['areaMode'],
      displayUnit: r.displayUnit as FlatProject['displayUnit'],
      splitGroup: r.splitGroup,
      datasetSplit: (r.datasetSplit as DatasetSplit) || 'train',
      sourceDataset: (r.sourceDataset as SourceDataset) || 'preset',
      rooms: r.roomsJson as FlatProject['rooms'],
      updatedAt: (r.updatedAt ?? r.createdAt ?? new Date()).toISOString(),
    }));
  } catch (error) {
    wrapDbError('Failed to fetch flats', error);
  }
}

export async function upsertFlat(userId: number, flat: FlatProject): Promise<FlatProject> {
  try {
    if (flat.dbId) {
      const [updated] = await db
        .update(flats)
        .set({
          title: flat.title,
          scanMode: flat.scanMode,
          sourceType: flat.sourceType,
          exteriorWallMm: flat.exteriorWallMm,
          interiorWallMm: flat.interiorWallMm,
          areaMode: flat.areaMode,
          displayUnit: flat.displayUnit,
          splitGroup: flat.splitGroup,
          datasetSplit: flat.datasetSplit ?? 'train',
          sourceDataset: flat.sourceDataset ?? 'preset',
          roomsJson: flat.rooms,
          updatedAt: new Date(),
        })
        .where(and(eq(flats.id, flat.dbId), eq(flats.userId, userId)))
        .returning();
      if (updated) {
        return {
          ...flat,
          id: `flat-${updated.id}`,
          dbId: updated.id,
          updatedAt: (updated.updatedAt ?? new Date()).toISOString(),
        };
      }
    }

    const [inserted] = await db
      .insert(flats)
      .values({
        userId,
        title: flat.title,
        scanMode: flat.scanMode,
        sourceType: flat.sourceType,
        exteriorWallMm: flat.exteriorWallMm,
        interiorWallMm: flat.interiorWallMm,
        areaMode: flat.areaMode,
        displayUnit: flat.displayUnit,
        splitGroup: flat.splitGroup,
        datasetSplit: flat.datasetSplit ?? 'train',
        sourceDataset: flat.sourceDataset ?? 'preset',
        roomsJson: flat.rooms,
        updatedAt: new Date(),
      })
      .returning();

    return {
      ...flat,
      id: `flat-${inserted.id}`,
      dbId: inserted.id,
      updatedAt: (inserted.updatedAt ?? new Date()).toISOString(),
    };
  } catch (error) {
    wrapDbError('Failed to save flat', error);
  }
}

export async function deleteFlat(userId: number, flatId: number): Promise<boolean> {
  try {
    const deleted = await db
      .delete(flats)
      .where(and(eq(flats.id, flatId), eq(flats.userId, userId)))
      .returning({ id: flats.id });
    return deleted.length > 0;
  } catch (error) {
    wrapDbError('Failed to delete flat', error);
  }
}

function mapLayoutRow(
  r: typeof layouts.$inferSelect,
  reviewRow?: typeof layoutReviews.$inferSelect | null,
): LayoutRecord {
  const review: LayoutReview | undefined = reviewRow
    ? {
        decision: reviewRow.decision as LayoutReview['decision'],
        rating: reviewRow.rating,
        notes: reviewRow.notes,
        reviewedAt: (reviewRow.reviewedAt ?? new Date()).toISOString(),
      }
    : undefined;

  return {
    id: `layout-${r.id}`,
    dbId: r.id,
    flatDbId: r.flatId ?? undefined,
    flatId: r.flatId ? `flat-${r.flatId}` : undefined,
    roomId: r.roomId,
    roomName: r.roomName,
    roomType: r.roomType as RoomType,
    roomPolygon: r.roomPolygonJson as Point[],
    openings: r.openingsJson as Opening[],
    fixtures: r.fixturesJson as Fixture[],
    variationGroupId: r.variationGroupId,
    variationLabel: r.variationLabel,
    source: r.source as LayoutSource,
    styleBrief: r.styleBrief,
    usedFewShotCount: r.usedFewShotCount,
    modelRationale: r.modelRationale,
    items: r.itemsJson as FurnitureItem[],
    geometryStatus: r.geometryStatus as 'passed' | 'failed',
    overlapCount: r.overlapCount,
    outOfBoundsCount: r.outOfBoundsCount,
    doorBlockedCount: r.doorBlockedCount,
    areaClearSqm: r.areaClearSqm,
    areaCentrelineSqm: r.areaCentrelineSqm,
    isTrainingExample: r.isTrainingExample,
    splitGroup: r.splitGroup,
    datasetSplit: (r.datasetSplit as DatasetSplit) || 'train',
    sourceDataset: (r.sourceDataset as SourceDataset) || 'ai',
    review,
    createdAt: (r.createdAt ?? new Date()).toISOString(),
  };
}

export async function getLayoutsForUser(userId: number): Promise<LayoutRecord[]> {
  try {
    const rows = await db
      .select({ layout: layouts, review: layoutReviews })
      .from(layouts)
      .leftJoin(layoutReviews, eq(layoutReviews.layoutId, layouts.id))
      .where(eq(layouts.userId, userId))
      .orderBy(desc(layouts.createdAt));

    return rows.map((row) => mapLayoutRow(row.layout, row.review));
  } catch (error) {
    wrapDbError('Failed to fetch layouts', error);
  }
}

export async function getApprovedFewShotLayouts(
  userId: number,
  roomType: RoomType,
  limit = 3,
): Promise<LayoutRecord[]> {
  try {
    const rows = await db
      .select({ layout: layouts, review: layoutReviews })
      .from(layouts)
      .innerJoin(layoutReviews, eq(layoutReviews.layoutId, layouts.id))
      .where(and(eq(layouts.userId, userId), eq(layoutReviews.decision, 'approved')))
      .orderBy(desc(layoutReviews.rating), desc(layouts.createdAt));

    const matching = rows.filter((r) => r.layout.roomType === roomType);
    const chosen = (matching.length > 0 ? matching : rows).slice(0, limit);
    return chosen.map((row) => mapLayoutRow(row.layout, row.review));
  } catch (error) {
    wrapDbError('Failed to query few-shot layouts', error);
  }
}

export async function saveLayout(userId: number, layout: LayoutRecord): Promise<LayoutRecord> {
  try {
    if (layout.dbId) {
      const [updated] = await db
        .update(layouts)
        .set({
          flatId: layout.flatDbId ?? null,
          roomId: layout.roomId,
          roomName: layout.roomName,
          roomType: layout.roomType,
          roomPolygonJson: layout.roomPolygon,
          openingsJson: layout.openings,
          fixturesJson: layout.fixtures,
          variationGroupId: layout.variationGroupId,
          variationLabel: layout.variationLabel,
          source: layout.source,
          styleBrief: layout.styleBrief,
          usedFewShotCount: layout.usedFewShotCount,
          modelRationale: layout.modelRationale,
          itemsJson: layout.items,
          geometryStatus: layout.geometryStatus,
          overlapCount: layout.overlapCount,
          outOfBoundsCount: layout.outOfBoundsCount,
          doorBlockedCount: layout.doorBlockedCount,
          areaClearSqm: layout.areaClearSqm,
          areaCentrelineSqm: layout.areaCentrelineSqm,
          isTrainingExample: layout.isTrainingExample,
          splitGroup: layout.splitGroup,
          datasetSplit: layout.datasetSplit ?? 'train',
          sourceDataset: layout.sourceDataset ?? 'ai',
        })
        .where(and(eq(layouts.id, layout.dbId), eq(layouts.userId, userId)))
        .returning();

      if (updated) {
        const [reviewRow] = await db
          .select()
          .from(layoutReviews)
          .where(eq(layoutReviews.layoutId, updated.id));
        return mapLayoutRow(updated, reviewRow ?? null);
      }
    }

    const [inserted] = await db
      .insert(layouts)
      .values({
        userId,
        flatId: layout.flatDbId ?? null,
        roomId: layout.roomId,
        roomName: layout.roomName,
        roomType: layout.roomType,
        roomPolygonJson: layout.roomPolygon,
        openingsJson: layout.openings,
        fixturesJson: layout.fixtures,
        variationGroupId: layout.variationGroupId,
        variationLabel: layout.variationLabel,
        source: layout.source,
        styleBrief: layout.styleBrief,
        usedFewShotCount: layout.usedFewShotCount,
        modelRationale: layout.modelRationale,
        itemsJson: layout.items,
        geometryStatus: layout.geometryStatus,
        overlapCount: layout.overlapCount,
        outOfBoundsCount: layout.outOfBoundsCount,
        doorBlockedCount: layout.doorBlockedCount,
        areaClearSqm: layout.areaClearSqm,
        areaCentrelineSqm: layout.areaCentrelineSqm,
        isTrainingExample: layout.isTrainingExample,
        splitGroup: layout.splitGroup,
        datasetSplit: layout.datasetSplit ?? 'train',
        sourceDataset: layout.sourceDataset ?? 'ai',
      })
      .returning();

    let savedReview: typeof layoutReviews.$inferSelect | null = null;
    if (layout.review) {
      const [r] = await db
        .insert(layoutReviews)
        .values({
          userId,
          layoutId: inserted.id,
          decision: layout.review.decision,
          rating: layout.review.rating,
          notes: layout.review.notes,
          reviewedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: layoutReviews.layoutId,
          set: {
            decision: layout.review.decision,
            rating: layout.review.rating,
            notes: layout.review.notes,
            reviewedAt: new Date(),
          },
        })
        .returning();
      savedReview = r;
    }

    return mapLayoutRow(inserted, savedReview);
  } catch (error) {
    wrapDbError('Failed to save layout', error);
  }
}

export async function saveLayoutReview(
  userId: number,
  layoutDbId: number,
  review: LayoutReview,
  isTrainingExample?: boolean,
) {
  try {
    const [existing] = await db
      .select({ id: layouts.id })
      .from(layouts)
      .where(and(eq(layouts.id, layoutDbId), eq(layouts.userId, userId)));
    if (!existing) {
      throw new Error('Layout not found.');
    }

    const [saved] = await db
      .insert(layoutReviews)
      .values({
        userId,
        layoutId: layoutDbId,
        decision: review.decision,
        rating: review.rating,
        notes: review.notes,
        reviewedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: layoutReviews.layoutId,
        set: {
          decision: review.decision,
          rating: review.rating,
          notes: review.notes,
          reviewedAt: new Date(),
        },
      })
      .returning();

    if (typeof isTrainingExample === 'boolean') {
      await db
        .update(layouts)
        .set({ isTrainingExample })
        .where(and(eq(layouts.id, layoutDbId), eq(layouts.userId, userId)));
    }

    return {
      decision: saved.decision as LayoutReview['decision'],
      rating: saved.rating,
      notes: saved.notes,
      reviewedAt: (saved.reviewedAt ?? new Date()).toISOString(),
    };
  } catch (error) {
    wrapDbError('Failed to save review', error);
  }
}

export async function deleteLayout(userId: number, layoutDbId: number): Promise<boolean> {
  try {
    const deleted = await db
      .delete(layouts)
      .where(and(eq(layouts.id, layoutDbId), eq(layouts.userId, userId)))
      .returning({ id: layouts.id });
    return deleted.length > 0;
  } catch (error) {
    wrapDbError('Failed to delete layout', error);
  }
}

export async function getSettingsForUser(userId: number): Promise<{
  catalog: CatalogItemDef[];
  categoryMappings: CategoryMappingEntry[];
  walkwayWidthMm: number;
}> {
  try {
    const [row] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    if (!row) {
      return {
        catalog: DEFAULT_CATALOG,
        categoryMappings: DEFAULT_CATEGORY_MAPPINGS,
        walkwayWidthMm: DEFAULT_WALKWAY_WIDTH_MM,
      };
    }
    return {
      catalog: row.catalogJson as CatalogItemDef[],
      categoryMappings: row.categoryMappingsJson as CategoryMappingEntry[],
      walkwayWidthMm: row.walkwayWidthMm,
    };
  } catch (error) {
    wrapDbError('Failed to load settings', error);
  }
}

export async function saveSettingsForUser(
  userId: number,
  payload: {
    catalog: CatalogItemDef[];
    categoryMappings: CategoryMappingEntry[];
    walkwayWidthMm: number;
  },
) {
  try {
    const [row] = await db
      .insert(userSettings)
      .values({
        userId,
        catalogJson: payload.catalog,
        categoryMappingsJson: payload.categoryMappings,
        walkwayWidthMm: payload.walkwayWidthMm,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userSettings.userId,
        set: {
          catalogJson: payload.catalog,
          categoryMappingsJson: payload.categoryMappings,
          walkwayWidthMm: payload.walkwayWidthMm,
          updatedAt: new Date(),
        },
      })
      .returning();

    return {
      catalog: row.catalogJson as CatalogItemDef[],
      categoryMappings: row.categoryMappingsJson as CategoryMappingEntry[],
      walkwayWidthMm: row.walkwayWidthMm,
    };
  } catch (error) {
    wrapDbError('Failed to save settings', error);
  }
}
