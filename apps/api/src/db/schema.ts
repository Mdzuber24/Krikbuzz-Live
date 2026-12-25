import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['fan', 'admin']);
export const matchStatusEnum = pgEnum('match_status', ['live', 'completed']);
export const extraTypeEnum = pgEnum('extra_type', [
  'none',
  'wide',
  'noball',
  'bye',
  'legbye',
]);
export const predictionBucketEnum = pgEnum('prediction_bucket', [
  '0-5',
  '6-10',
  '11+',
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  role: userRoleEnum('role').notNull().default('fan'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const matches = pgTable('matches', {
  id: text('id').primaryKey(),
  teamA: text('team_a').notNull(),
  teamB: text('team_b').notNull(),
  oversLimit: integer('overs_limit').notNull().default(20),
  cycleId: integer('cycle_id').notNull().default(1),
  status: matchStatusEnum('status').notNull().default('live'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const balls = pgTable(
  'balls',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleId: integer('cycle_id').notNull(),
    seq: integer('seq').notNull(),
    innings: integer('innings').notNull(),
    overNum: integer('over_num').notNull(),
    legalBallInOver: integer('legal_ball_in_over').notNull(),
    isLegal: boolean('is_legal').notNull(),
    runsBatter: integer('runs_batter').notNull().default(0),
    runsExtras: integer('runs_extras').notNull().default(0),
    extraType: extraTypeEnum('extra_type').notNull().default('none'),
    isWicket: boolean('is_wicket').notNull().default(false),
    wicketType: text('wicket_type'),
    striker: text('striker').notNull(),
    nonStriker: text('non_striker').notNull(),
    bowler: text('bowler').notNull(),
    commentary: text('commentary'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('balls_match_id_seq_unique').on(table.matchId, table.seq),
    index('balls_match_id_seq_idx').on(table.matchId, table.seq),
    check('balls_innings_check', sql`${table.innings} IN (1, 2)`),
    check(
      'balls_legal_ball_in_over_check',
      sql`${table.legalBallInOver} BETWEEN 0 AND 6`,
    ),
  ],
);

export const predictions = pgTable(
  'predictions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleId: integer('cycle_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    overNum: integer('over_num').notNull(),
    bucket: predictionBucketEnum('bucket').notNull(),
    pointsAwarded: integer('points_awarded'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('predictions_match_cycle_user_innings_over_unique').on(
      table.matchId,
      table.cycleId,
      table.userId,
      table.innings,
      table.overNum,
    ),
    check('predictions_innings_check', sql`${table.innings} IN (1, 2)`),
  ],
);

export const chatMessages = pgTable('chat_messages', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  matchId: text('match_id')
    .notNull()
    .references(() => matches.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Match = typeof matches.$inferSelect;
export type NewMatch = typeof matches.$inferInsert;
export type Ball = typeof balls.$inferSelect;
export type NewBall = typeof balls.$inferInsert;
export type Prediction = typeof predictions.$inferSelect;
export type NewPrediction = typeof predictions.$inferInsert;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type NewChatMessage = typeof chatMessages.$inferInsert;
