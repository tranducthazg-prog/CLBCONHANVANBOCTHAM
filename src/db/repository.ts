import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  matches,
  players,
  roundStandingsSnapshots,
  rounds,
  tournamentPlayers,
  tournaments,
} from './schema.ts';
import {
  calculateStandings,
  type SwissMatchInput,
  type SwissPlayerInput,
} from '../lib/swiss.ts';
import type {
  MatchDTO,
  MatchResult,
  RoundDTO,
  Round1Seeding,
  RoundStatus,
  StandingRow,
  TiebreakCriterion,
  TournamentDTO,
  TournamentFormat,
  TournamentPlayerDTO,
  TournamentStatus,
} from '../shared/types.ts';
import { DEFAULT_TIEBREAK_ORDER } from '../shared/types.ts';

function normalizeTiebreakOrder(input: unknown): TiebreakCriterion[] {
  const allowed: TiebreakCriterion[] = [
    'buchholz',
    'buchholz_cut1',
    'sonneborn_berger',
    'direct_encounter',
    'wins',
  ];
  if (!Array.isArray(input) || input.length === 0) return DEFAULT_TIEBREAK_ORDER;
  const filtered = input.filter((x): x is TiebreakCriterion =>
    allowed.includes(x as TiebreakCriterion),
  );
  const unique = Array.from(new Set(filtered));
  return unique.length > 0 ? unique : DEFAULT_TIEBREAK_ORDER;
}

export async function recomputeTournamentStandings(tournamentId: number): Promise<StandingRow[]> {
  try {
    const [tournament] = await db
      .select()
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1);
    if (!tournament) {
      throw new Error('Không tìm thấy giải đấu.');
    }

    const tpRows = await db
      .select({
        playerId: players.id,
        code: players.code,
        fullName: players.fullName,
        elo: players.elo,
        seedNumber: tournamentPlayers.seedNumber,
        withdrawn: tournamentPlayers.withdrawn,
        withdrawnAfterRound: tournamentPlayers.withdrawnAfterRound,
      })
      .from(tournamentPlayers)
      .innerJoin(players, eq(tournamentPlayers.playerId, players.id))
      .where(eq(tournamentPlayers.tournamentId, tournamentId));

    const publishedRounds = await db
      .select()
      .from(rounds)
      .where(and(eq(rounds.tournamentId, tournamentId), inArray(rounds.status, ['published', 'completed'])))
      .orderBy(asc(rounds.roundNumber));

    const allMatches = await db
      .select()
      .from(matches)
      .where(eq(matches.tournamentId, tournamentId))
      .orderBy(asc(matches.roundNumber), asc(matches.boardNumber));

    const swissPlayers: SwissPlayerInput[] = tpRows.map((r) => ({
      playerId: r.playerId,
      code: r.code,
      fullName: r.fullName,
      elo: r.elo,
      seedNumber: r.seedNumber,
      withdrawn: r.withdrawn,
      withdrawnAfterRound: r.withdrawnAfterRound,
    }));

    const tiebreakOrder = normalizeTiebreakOrder(tournament.tiebreakOrder);
    const byePoints = tournament.byePoints ?? 1;

    const publishedRoundNumbers = new Set(publishedRounds.map((r) => r.roundNumber));
    const swissMatches: SwissMatchInput[] = allMatches
      .filter((m) => publishedRoundNumbers.has(m.roundNumber))
      .map((m) => ({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        whitePlayerId: m.whitePlayerId,
        blackPlayerId: m.blackPlayerId,
        isBye: m.isBye,
        result: m.result as MatchResult,
      }));

    let latestStandings: StandingRow[] = [];

    // Update each published round status and snapshot
    for (const r of publishedRounds) {
      const roundMatches = swissMatches.filter((m) => m.roundNumber === r.roundNumber);
      const allDecided = roundMatches.length > 0 && roundMatches.every((m) => m.result !== 'pending');
      const nextStatus: RoundStatus = allDecided ? 'completed' : 'published';
      if (r.status !== nextStatus) {
        await db.update(rounds).set({ status: nextStatus }).where(eq(rounds.id, r.id));
      }

      const standingsForRound = calculateStandings(
        swissPlayers,
        swissMatches,
        tiebreakOrder,
        byePoints,
        r.roundNumber,
      );
      latestStandings = standingsForRound;

      await db
        .insert(roundStandingsSnapshots)
        .values({
          tournamentId,
          roundNumber: r.roundNumber,
          standings: standingsForRound,
          computedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [roundStandingsSnapshots.tournamentId, roundStandingsSnapshots.roundNumber],
          set: {
            standings: standingsForRound,
            computedAt: new Date(),
          },
        });
    }

    // Update tournament status
    const maxPublished = publishedRounds.length
      ? Math.max(...publishedRounds.map((r) => r.roundNumber))
      : 0;
    const allPublishedComplete =
      publishedRounds.length > 0 &&
      publishedRounds.every((r) => {
        const rm = swissMatches.filter((m) => m.roundNumber === r.roundNumber);
        return rm.length > 0 && rm.every((m) => m.result !== 'pending');
      });

    let tournamentStatus: TournamentStatus = 'draft';
    if (maxPublished > 0) {
      tournamentStatus =
        maxPublished >= tournament.totalRounds && allPublishedComplete ? 'completed' : 'ongoing';
    }

    await db
      .update(tournaments)
      .set({
        currentRound: maxPublished,
        status: tournamentStatus,
        updatedAt: new Date(),
      })
      .where(eq(tournaments.id, tournamentId));

    return latestStandings;
  } catch (error) {
    console.error('Failed to recompute tournament standings:', error);
    throw new Error('Không thể tính toán lại bảng xếp hạng. Vui lòng thử lại.', { cause: error });
  }
}

export async function listTournamentsWithCounts(): Promise<TournamentDTO[]> {
  try {
    const rows = await db
      .select({
        id: tournaments.id,
        name: tournaments.name,
        date: tournaments.date,
        expectedPlayers: tournaments.expectedPlayers,
        totalRounds: tournaments.totalRounds,
        currentRound: tournaments.currentRound,
        format: tournaments.format,
        round1Seeding: tournaments.round1Seeding,
        tiebreakOrder: tournaments.tiebreakOrder,
        status: tournaments.status,
        notes: tournaments.notes,
        byePoints: tournaments.byePoints,
        createdAt: tournaments.createdAt,
      })
      .from(tournaments)
      .orderBy(desc(tournaments.date), desc(tournaments.id));

    const counts = await db
      .select({
        tournamentId: tournamentPlayers.tournamentId,
        count: sql<number>`count(*)::int`,
      })
      .from(tournamentPlayers)
      .groupBy(tournamentPlayers.tournamentId);

    const drafts = await db
      .select({
        tournamentId: rounds.tournamentId,
        roundNumber: rounds.roundNumber,
      })
      .from(rounds)
      .where(eq(rounds.status, 'draft'));

    const countMap = new Map(counts.map((c) => [c.tournamentId, c.count]));
    const draftMap = new Map(drafts.map((d) => [d.tournamentId, d.roundNumber]));

    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      date: t.date,
      expectedPlayers: t.expectedPlayers,
      totalRounds: t.totalRounds,
      currentRound: t.currentRound,
      format: (t.format === 'swiss_standard' ? 'swiss_standard' : 'swiss_dutch') as TournamentFormat,
      round1Seeding: (t.round1Seeding === 'random' ? 'random' : 'elo') as Round1Seeding,
      tiebreakOrder: normalizeTiebreakOrder(t.tiebreakOrder),
      status: t.status as TournamentStatus,
      notes: t.notes,
      byePoints: t.byePoints,
      participantCount: countMap.get(t.id) ?? 0,
      draftRoundNumber: draftMap.get(t.id) ?? null,
      createdAt: t.createdAt.toISOString(),
    }));
  } catch (error) {
    console.error('Failed to list tournaments:', error);
    throw new Error('Không thể tải danh sách giải đấu.', { cause: error });
  }
}

export async function getTournamentFullDetail(tournamentId: number, includeEmails: boolean, includeDrafts: boolean) {
  try {
    const [t] = await db
      .select()
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1);
    if (!t) return null;

    const tpRows = await db
      .select({
        id: tournamentPlayers.id,
        tournamentId: tournamentPlayers.tournamentId,
        playerId: players.id,
        code: players.code,
        fullName: players.fullName,
        email: players.email,
        studentId: players.studentId,
        faculty: players.faculty,
        major: players.major,
        elo: players.elo,
        isActive: players.isActive,
        seedNumber: tournamentPlayers.seedNumber,
        withdrawn: tournamentPlayers.withdrawn,
        withdrawnAfterRound: tournamentPlayers.withdrawnAfterRound,
      })
      .from(tournamentPlayers)
      .innerJoin(players, eq(tournamentPlayers.playerId, players.id))
      .where(eq(tournamentPlayers.tournamentId, tournamentId))
      .orderBy(asc(tournamentPlayers.seedNumber), desc(players.elo), asc(players.fullName));

    const playerMap = new Map(tpRows.map((p) => [p.playerId, p]));

    const roundRows = await db
      .select()
      .from(rounds)
      .where(eq(rounds.tournamentId, tournamentId))
      .orderBy(asc(rounds.roundNumber));

    const visibleRounds = includeDrafts ? roundRows : roundRows.filter((r) => r.status !== 'draft');

    const matchRows = await db
      .select()
      .from(matches)
      .where(eq(matches.tournamentId, tournamentId))
      .orderBy(asc(matches.roundNumber), asc(matches.boardNumber));

    const roundDtos: RoundDTO[] = visibleRounds.map((r) => {
      const rMatches: MatchDTO[] = matchRows
        .filter((m) => m.roundId === r.id)
        .map((m) => {
          const white = m.whitePlayerId !== null ? playerMap.get(m.whitePlayerId) : undefined;
          const black = m.blackPlayerId !== null ? playerMap.get(m.blackPlayerId) : undefined;
          return {
            id: m.id,
            tournamentId: m.tournamentId,
            roundId: m.roundId,
            roundNumber: m.roundNumber,
            boardNumber: m.boardNumber,
            whitePlayerId: m.whitePlayerId,
            whiteCode: white?.code ?? null,
            whiteName: white?.fullName ?? null,
            whiteElo: white?.elo ?? null,
            blackPlayerId: m.blackPlayerId,
            blackCode: black?.code ?? null,
            blackName: black?.fullName ?? null,
            blackElo: black?.elo ?? null,
            isBye: m.isBye,
            result: m.result as MatchResult,
            notes: m.notes,
          };
        });

      return {
        id: r.id,
        tournamentId: r.tournamentId,
        roundNumber: r.roundNumber,
        status: r.status as RoundStatus,
        publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
        matches: rMatches,
      };
    });

    const snapshots = await db
      .select()
      .from(roundStandingsSnapshots)
      .where(eq(roundStandingsSnapshots.tournamentId, tournamentId))
      .orderBy(asc(roundStandingsSnapshots.roundNumber));

    const standingsByRound: Record<number, StandingRow[]> = {};
    for (const snap of snapshots) {
      standingsByRound[snap.roundNumber] = snap.standings;
    }

    const latestRoundNum = snapshots.length ? snapshots[snapshots.length - 1].roundNumber : 0;
    const tiebreakOrder = normalizeTiebreakOrder(t.tiebreakOrder);

    const latestStandings =
      latestRoundNum > 0
        ? standingsByRound[latestRoundNum]
        : calculateStandings(
            tpRows.map((r) => ({
              playerId: r.playerId,
              code: r.code,
              fullName: r.fullName,
              elo: r.elo,
              seedNumber: r.seedNumber,
              withdrawn: r.withdrawn,
              withdrawnAfterRound: r.withdrawnAfterRound,
            })),
            [],
            tiebreakOrder,
            t.byePoints,
          );

    const participants: TournamentPlayerDTO[] = tpRows.map((r) => ({
      ...r,
      email: includeEmails ? r.email : null,
    }));

    const draftRound = roundRows.find((r) => r.status === 'draft');

    return {
      tournament: {
        id: t.id,
        name: t.name,
        date: t.date,
        expectedPlayers: t.expectedPlayers,
        totalRounds: t.totalRounds,
        currentRound: t.currentRound,
        format: (t.format === 'swiss_standard' ? 'swiss_standard' : 'swiss_dutch') as TournamentFormat,
        round1Seeding: (t.round1Seeding === 'random' ? 'random' : 'elo') as Round1Seeding,
        tiebreakOrder,
        status: t.status as TournamentStatus,
        notes: t.notes,
        byePoints: t.byePoints,
        participantCount: participants.length,
        draftRoundNumber: draftRound?.roundNumber ?? null,
        createdAt: t.createdAt.toISOString(),
      } satisfies TournamentDTO,
      participants,
      rounds: roundDtos,
      standings: latestStandings,
      standingsByRound,
    };
  } catch (error) {
    console.error('Failed to get tournament detail:', error);
    throw new Error('Không thể tải chi tiết giải đấu.', { cause: error });
  }
}
