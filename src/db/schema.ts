import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const flats = pgTable('flats', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  scanMode: text('scan_mode').notNull().default('single_room'),
  sourceType: text('source_type').notNull().default('preset'),
  exteriorWallMm: integer('exterior_wall_mm').notNull().default(200),
  interiorWallMm: integer('interior_wall_mm').notNull().default(100),
  areaMode: text('area_mode').notNull().default('clear'),
  displayUnit: text('display_unit').notNull().default('mm'),
  splitGroup: text('split_group').notNull(),
  datasetSplit: text('dataset_split').notNull().default('train'),
  sourceDataset: text('source_dataset').notNull().default('preset'),
  roomsJson: jsonb('rooms_json').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const layouts = pgTable('layouts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  flatId: integer('flat_id').references(() => flats.id, { onDelete: 'set null' }),
  roomId: text('room_id').notNull(),
  roomName: text('room_name').notNull(),
  roomType: text('room_type').notNull(),
  roomPolygonJson: jsonb('room_polygon_json').notNull(),
  openingsJson: jsonb('openings_json').notNull(),
  fixturesJson: jsonb('fixtures_json').notNull(),
  variationGroupId: text('variation_group_id').notNull(),
  variationLabel: text('variation_label').notNull(),
  source: text('source').notNull().default('ai'),
  styleBrief: text('style_brief').notNull().default('modern minimal'),
  usedFewShotCount: integer('used_few_shot_count').notNull().default(0),
  modelRationale: text('model_rationale').notNull().default(''),
  itemsJson: jsonb('items_json').notNull(),
  geometryStatus: text('geometry_status').notNull().default('failed'),
  overlapCount: integer('overlap_count').notNull().default(0),
  outOfBoundsCount: integer('out_of_bounds_count').notNull().default(0),
  doorBlockedCount: integer('door_blocked_count').notNull().default(0),
  areaClearSqm: doublePrecision('area_clear_sqm').notNull().default(0),
  areaCentrelineSqm: doublePrecision('area_centreline_sqm').notNull().default(0),
  isTrainingExample: boolean('is_training_example').notNull().default(false),
  splitGroup: text('split_group').notNull(),
  datasetSplit: text('dataset_split').notNull().default('train'),
  sourceDataset: text('source_dataset').notNull().default('ai'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const layoutReviews = pgTable('layout_reviews', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  layoutId: integer('layout_id')
    .references(() => layouts.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  decision: text('decision').notNull().default('needs_edit'),
  rating: integer('rating').notNull().default(3),
  notes: text('notes').notNull().default(''),
  reviewedAt: timestamp('reviewed_at').defaultNow(),
});

export const userSettings = pgTable('user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  catalogJson: jsonb('catalog_json').notNull(),
  categoryMappingsJson: jsonb('category_mappings_json').notNull(),
  walkwayWidthMm: integer('walkway_width_mm').notNull().default(900),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many, one }) => ({
  flats: many(flats),
  layouts: many(layouts),
  reviews: many(layoutReviews),
  settings: one(userSettings, {
    fields: [users.id],
    references: [userSettings.userId],
  }),
}));

export const flatsRelations = relations(flats, ({ one, many }) => ({
  owner: one(users, {
    fields: [flats.userId],
    references: [users.id],
  }),
  layouts: many(layouts),
}));

export const layoutsRelations = relations(layouts, ({ one }) => ({
  owner: one(users, {
    fields: [layouts.userId],
    references: [users.id],
  }),
  flat: one(flats, {
    fields: [layouts.flatId],
    references: [flats.id],
  }),
  review: one(layoutReviews, {
    fields: [layouts.id],
    references: [layoutReviews.layoutId],
  }),
}));

export const layoutReviewsRelations = relations(layoutReviews, ({ one }) => ({
  layout: one(layouts, {
    fields: [layoutReviews.layoutId],
    references: [layouts.id],
  }),
  reviewer: one(users, {
    fields: [layoutReviews.userId],
    references: [users.id],
  }),
}));
