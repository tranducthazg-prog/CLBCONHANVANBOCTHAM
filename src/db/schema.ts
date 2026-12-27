import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { StandingRow, TiebreakCriterion } from '../shared/types.ts';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull().default(''),
  role: text('role').notNull().default('viewer'), // 'admin' | 'viewer'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const adminEmails = pgTable('admin_emails', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  role: text('role').notNull().default('admin'), // 'admin' | 'viewer'
  addedAt: timestamp('added_at').defaultNow().notNull(),
});

export const players = pgTable('players', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  fullName: text('full_name').notNull(),
  email: text('email'),
  studentId: text('student_id'),
  faculty: text('faculty'),
  major: text('major'),
  elo: integer('elo'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tournaments = pgTable('tournaments', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  date: text('date').notNull(), // YYYY-MM-DD
  expectedPlayers: integer('expected_players').notNull().default(8),
  totalRounds: integer('total_rounds').notNull().default(5),
  currentRound: integer('current_round').notNull().default(0),
  format: text('format').notNull().default('swiss_dutch'), // 'swiss_dutch' | 'swiss_standard'
  round1Seeding: text('round1_seeding').notNull().default('elo'), // 'elo' | 'random'
  tiebreakOrder: jsonb('tiebreak_order').$type<TiebreakCriterion[]>().notNull(),
  status: text('status').notNull().default('draft'), // 'draft' | 'ongoing' | 'completed'
  notes: text('notes').notNull().default(''),
  byePoints: real('bye_points').notNull().default(1),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tournamentPlayers = pgTable(
  'tournament_players',
  {
    id: serial('id').primaryKey(),
    tournamentId: integer('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'restrict' }),
    seedNumber: integer('seed_number'),
    withdrawn: boolean('withdrawn').notNull().default(false),
    withdrawnAfterRound: integer('withdrawn_after_round'),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('tournament_players_tournament_player_idx').on(table.tournamentId, table.playerId),
  ],
);

export const rounds = pgTable(
  'rounds',
  {
    id: serial('id').primaryKey(),
    tournamentId: integer('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    roundNumber: integer('round_number').notNull(),
    status: text('status').notNull().default('draft'), // 'draft' | 'published' | 'completed'
    publishedAt: timestamp('published_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('rounds_tournament_round_idx').on(table.tournamentId, table.roundNumber)],
);

export const matches = pgTable(
  'matches',
  {
    id: serial('id').primaryKey(),
    tournamentId: integer('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    roundId: integer('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    roundNumber: integer('round_number').notNull(),
    boardNumber: integer('board_number').notNull(),
    whitePlayerId: integer('white_player_id').references(() => players.id, { onDelete: 'restrict' }),
    blackPlayerId: integer('black_player_id').references(() => players.id, { onDelete: 'restrict' }),
    isBye: boolean('is_bye').notNull().default(false),
    result: text('result').notNull().default('pending'),
    notes: text('notes').notNull().default(''),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('matches_round_board_idx').on(table.roundId, table.boardNumber)],
);

export const roundStandingsSnapshots = pgTable(
  'round_standings_snapshots',
  {
    id: serial('id').primaryKey(),
    tournamentId: integer('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    roundNumber: integer('round_number').notNull(),
    standings: jsonb('standings').$type<StandingRow[]>().notNull(),
    computedAt: timestamp('computed_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('standings_tournament_round_idx').on(table.tournamentId, table.roundNumber),
  ],
);
