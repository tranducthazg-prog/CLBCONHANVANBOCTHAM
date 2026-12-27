import type {
  MatchResult,
  PlayerMatchHistory,
  Round1Seeding,
  StandingRow,
  TiebreakCriterion,
  TournamentFormat,
} from '../shared/types.ts';

export interface SwissPlayerInput {
  playerId: number;
  code: string;
  fullName: string;
  elo: number | null;
  seedNumber: number | null;
  withdrawn: boolean;
  withdrawnAfterRound?: number | null;
}

export interface SwissMatchInput {
  roundNumber: number;
  boardNumber: number;
  whitePlayerId: number | null;
  blackPlayerId: number | null;
  isBye: boolean;
  result: MatchResult;
}

export interface ProposedPairing {
  boardNumber: number;
  whitePlayerId: number | null;
  blackPlayerId: number | null;
  isBye: boolean;
  result: MatchResult;
}

export interface PairingGenerationResult {
  pairings: ProposedPairing[];
  assignedSeeds: Array<{ playerId: number; seedNumber: number }>;
  warnings: string[];
  stats: {
    activeCount: number;
    byePlayerId: number | null;
    rematches: number;
    colorViolations: number;
  };
}

interface ColorState {
  whiteCount: number;
  blackCount: number;
  history: Array<'W' | 'B'>;
}

export function isPlayedResult(result: MatchResult): boolean {
  return result === '1-0' || result === '0-1' || result === '0.5-0.5';
}

export function isForfeitResult(result: MatchResult): boolean {
  return result === '1-0F' || result === '0-1F' || result === '0-0F';
}

export function getPlayerScoreFromMatch(
  match: SwissMatchInput,
  playerId: number,
  byePoints = 1,
): number {
  if (match.isBye || match.result === 'bye') {
    return match.whitePlayerId === playerId ? byePoints : 0;
  }
  if (match.result === 'pending' || match.result === '0-0F') return 0;
  if (match.result === '0.5-0.5') return 0.5;
  if (match.result === '1-0' || match.result === '1-0F') {
    return match.whitePlayerId === playerId ? 1 : 0;
  }
  if (match.result === '0-1' || match.result === '0-1F') {
    return match.blackPlayerId === playerId ? 1 : 0;
  }
  return 0;
}

function getColorPreference(state: ColorState): {
  preferred: 'W' | 'B' | null;
  strength: 0 | 1 | 2 | 3; // 0=none, 1=mild, 2=strong, 3=absolute
  diff: number;
} {
  const diff = state.whiteCount - state.blackCount;
  const len = state.history.length;
  const last = len >= 1 ? state.history[len - 1] : null;
  const secondLast = len >= 2 ? state.history[len - 2] : null;
  const lastTwoSame = last !== null && last === secondLast;

  if (diff >= 2 || (lastTwoSame && last === 'W')) {
    return { preferred: 'B', strength: 3, diff };
  }
  if (diff <= -2 || (lastTwoSame && last === 'B')) {
    return { preferred: 'W', strength: 3, diff };
  }
  if (diff === 1) {
    return { preferred: 'B', strength: 2, diff };
  }
  if (diff === -1) {
    return { preferred: 'W', strength: 2, diff };
  }
  if (last === 'W') {
    return { preferred: 'B', strength: 1, diff };
  }
  if (last === 'B') {
    return { preferred: 'W', strength: 1, diff };
  }
  return { preferred: null, strength: 0, diff };
}

function decideColors(
  higher: SwissPlayerInput,
  lower: SwissPlayerInput,
  colorStates: Map<number, ColorState>,
  roundNumber: number,
): { white: SwissPlayerInput; black: SwissPlayerInput; violation: number } {
  const sh = colorStates.get(higher.playerId) ?? { whiteCount: 0, blackCount: 0, history: [] };
  const sl = colorStates.get(lower.playerId) ?? { whiteCount: 0, blackCount: 0, history: [] };

  const ph = getColorPreference(sh);
  const pl = getColorPreference(sl);

  const assign = (white: SwissPlayerInput, black: SwissPlayerInput) => {
    const ws = white.playerId === higher.playerId ? sh : sl;
    const bs = black.playerId === higher.playerId ? sh : sl;
    const wLast2 =
      ws.history.length >= 2 &&
      ws.history[ws.history.length - 1] === 'W' &&
      ws.history[ws.history.length - 2] === 'W';
    const bLast2 =
      bs.history.length >= 2 &&
      bs.history[bs.history.length - 1] === 'B' &&
      bs.history[bs.history.length - 2] === 'B';
    const wDiffAfter = ws.whiteCount + 1 - ws.blackCount;
    const bDiffAfter = bs.whiteCount - (bs.blackCount + 1);
    let violation = 0;
    if (wLast2 || bLast2) violation += 2;
    if (wDiffAfter >= 3 || bDiffAfter <= -3) violation += 2;
    else if (wDiffAfter === 2 || bDiffAfter === -2) violation += 0; // handled by strength
    return { white, black, violation };
  };

  // Both have no history
  if (ph.strength === 0 && pl.strength === 0) {
    return roundNumber % 2 === 1 ? assign(higher, lower) : assign(lower, higher);
  }

  // Opposite preferences: give each what they want
  if (ph.preferred && pl.preferred && ph.preferred !== pl.preferred) {
    return ph.preferred === 'W' ? assign(higher, lower) : assign(lower, higher);
  }

  // Higher has stronger preference
  if (ph.strength > pl.strength && ph.preferred) {
    return ph.preferred === 'W' ? assign(higher, lower) : assign(lower, higher);
  }
  // Lower has stronger preference
  if (pl.strength > ph.strength && pl.preferred) {
    return pl.preferred === 'W' ? assign(lower, higher) : assign(higher, lower);
  }

  // Same preference & same strength: check magnitude of |diff|
  if (Math.abs(ph.diff) > Math.abs(pl.diff) && ph.preferred) {
    return ph.preferred === 'W' ? assign(higher, lower) : assign(lower, higher);
  }
  if (Math.abs(pl.diff) > Math.abs(ph.diff) && pl.preferred) {
    return pl.preferred === 'W' ? assign(lower, higher) : assign(higher, lower);
  }

  // Compare recent color streaks to avoid 3 in a row
  const hLast = sh.history[sh.history.length - 1] ?? null;
  const lLast = sl.history[sl.history.length - 1] ?? null;
  if (hLast !== lLast && ph.preferred) {
    return ph.preferred === 'W' ? assign(higher, lower) : assign(lower, higher);
  }

  // Compare who had the higher preference deeper in history (FIDE alternation)
  for (let offset = 2; offset <= Math.max(sh.history.length, sl.history.length); offset++) {
    const hc = sh.history[sh.history.length - offset] ?? null;
    const lc = sl.history[sl.history.length - offset] ?? null;
    if (hc !== lc) {
      if (hc === 'B') return assign(higher, lower);
      if (hc === 'W') return assign(lower, higher);
      if (lc === 'B') return assign(lower, higher);
      if (lc === 'W') return assign(higher, lower);
    }
  }

  // Default: grant preference to higher-ranked player
  if (ph.preferred) {
    return ph.preferred === 'W' ? assign(higher, lower) : assign(lower, higher);
  }
  return assign(higher, lower);
}

function getPairColorCost(
  a: SwissPlayerInput,
  b: SwissPlayerInput,
  colorStates: Map<number, ColorState>,
  roundNumber: number,
): number {
  const decision = decideColors(a, b, colorStates, roundNumber);
  const sa = colorStates.get(a.playerId) ?? { whiteCount: 0, blackCount: 0, history: [] };
  const sb = colorStates.get(b.playerId) ?? { whiteCount: 0, blackCount: 0, history: [] };

  const pa = getColorPreference(sa);
  const pb = getColorPreference(sb);

  let cost = 0;
  const aGot: 'W' | 'B' = decision.white.playerId === a.playerId ? 'W' : 'B';
  const bGot: 'W' | 'B' = decision.white.playerId === b.playerId ? 'W' : 'B';

  const checkPlayer = (
    state: ColorState,
    pref: ReturnType<typeof getColorPreference>,
    got: 'W' | 'B',
  ) => {
    const len = state.history.length;
    const last2Same =
      len >= 2 && state.history[len - 1] === got && state.history[len - 2] === got;
    const diffAfter = state.whiteCount + (got === 'W' ? 1 : 0) - (state.blackCount + (got === 'B' ? 1 : 0));

    if (last2Same) cost += 25000;
    if (Math.abs(diffAfter) >= 3) cost += 30000;
    else if (Math.abs(diffAfter) >= 2 && Math.abs(state.whiteCount - state.blackCount) >= 1) {
      cost += 8000;
    }

    if (pref.preferred && pref.preferred !== got) {
      if (pref.strength === 3) cost += 12000;
      else if (pref.strength === 2) cost += 600;
      else if (pref.strength === 1) cost += 80;
    }
  };

  checkPlayer(sa, pa, aGot);
  checkPlayer(sb, pb, bGot);

  return cost;
}

function roundToHalf(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calculateStandings(
  players: SwissPlayerInput[],
  matches: SwissMatchInput[],
  tiebreakOrder: TiebreakCriterion[],
  byePoints = 1,
  upToRound?: number,
): StandingRow[] {
  const filteredMatches =
    upToRound !== undefined ? matches.filter((m) => m.roundNumber <= upToRound) : matches;

  const statsMap = new Map<
    number,
    {
      player: SwissPlayerInput;
      score: number;
      wins: number;
      draws: number;
      losses: number;
      forfeits: number;
      byes: number;
      whiteCount: number;
      blackCount: number;
      playedOpponents: Array<{ opponentId: number; earned: number }>;
      unplayedVirtualScores: number[];
      headToHead: Map<number, number>;
    }
  >();

  for (const p of players) {
    statsMap.set(p.playerId, {
      player: p,
      score: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      forfeits: 0,
      byes: 0,
      whiteCount: 0,
      blackCount: 0,
      playedOpponents: [],
      unplayedVirtualScores: [],
      headToHead: new Map(),
    });
  }

  // Sort matches chronologically for accurate running score snapshots if needed
  const sortedMatches = [...filteredMatches].sort(
    (a, b) => a.roundNumber - b.roundNumber || a.boardNumber - b.boardNumber,
  );

  for (const m of sortedMatches) {
    if (m.result === 'pending') continue;

    if (m.isBye || m.result === 'bye') {
      if (m.whitePlayerId !== null) {
        const ws = statsMap.get(m.whitePlayerId);
        if (ws) {
          ws.unplayedVirtualScores.push(ws.score);
          ws.score = roundToHalf(ws.score + byePoints);
          ws.byes += 1;
        }
      }
      continue;
    }

    const ws = m.whitePlayerId !== null ? statsMap.get(m.whitePlayerId) : undefined;
    const bs = m.blackPlayerId !== null ? statsMap.get(m.blackPlayerId) : undefined;
    if (!ws || !bs) continue;

    if (m.result === '1-0') {
      ws.whiteCount += 1;
      bs.blackCount += 1;
      ws.score = roundToHalf(ws.score + 1);
      ws.wins += 1;
      bs.losses += 1;
      ws.playedOpponents.push({ opponentId: bs.player.playerId, earned: 1 });
      bs.playedOpponents.push({ opponentId: ws.player.playerId, earned: 0 });
      ws.headToHead.set(bs.player.playerId, (ws.headToHead.get(bs.player.playerId) ?? 0) + 1);
      bs.headToHead.set(ws.player.playerId, (bs.headToHead.get(ws.player.playerId) ?? 0) + 0);
    } else if (m.result === '0-1') {
      ws.whiteCount += 1;
      bs.blackCount += 1;
      bs.score = roundToHalf(bs.score + 1);
      bs.wins += 1;
      ws.losses += 1;
      ws.playedOpponents.push({ opponentId: bs.player.playerId, earned: 0 });
      bs.playedOpponents.push({ opponentId: ws.player.playerId, earned: 1 });
      ws.headToHead.set(bs.player.playerId, (ws.headToHead.get(bs.player.playerId) ?? 0) + 0);
      bs.headToHead.set(ws.player.playerId, (bs.headToHead.get(ws.player.playerId) ?? 0) + 1);
    } else if (m.result === '0.5-0.5') {
      ws.whiteCount += 1;
      bs.blackCount += 1;
      ws.score = roundToHalf(ws.score + 0.5);
      bs.score = roundToHalf(bs.score + 0.5);
      ws.draws += 1;
      bs.draws += 1;
      ws.playedOpponents.push({ opponentId: bs.player.playerId, earned: 0.5 });
      bs.playedOpponents.push({ opponentId: ws.player.playerId, earned: 0.5 });
      ws.headToHead.set(bs.player.playerId, (ws.headToHead.get(bs.player.playerId) ?? 0) + 0.5);
      bs.headToHead.set(ws.player.playerId, (bs.headToHead.get(ws.player.playerId) ?? 0) + 0.5);
    } else if (m.result === '1-0F') {
      // Forfeit games do NOT affect color balance per FIDE C.04.3
      ws.unplayedVirtualScores.push(ws.score);
      bs.unplayedVirtualScores.push(bs.score);
      ws.score = roundToHalf(ws.score + 1);
      ws.wins += 1;
      bs.losses += 1;
      bs.forfeits += 1;
      ws.headToHead.set(bs.player.playerId, (ws.headToHead.get(bs.player.playerId) ?? 0) + 1);
      bs.headToHead.set(ws.player.playerId, (bs.headToHead.get(ws.player.playerId) ?? 0) + 0);
    } else if (m.result === '0-1F') {
      ws.unplayedVirtualScores.push(ws.score);
      bs.unplayedVirtualScores.push(bs.score);
      bs.score = roundToHalf(bs.score + 1);
      bs.wins += 1;
      ws.losses += 1;
      ws.forfeits += 1;
      ws.headToHead.set(bs.player.playerId, (ws.headToHead.get(bs.player.playerId) ?? 0) + 0);
      bs.headToHead.set(ws.player.playerId, (bs.headToHead.get(ws.player.playerId) ?? 0) + 1);
    } else if (m.result === '0-0F') {
      ws.unplayedVirtualScores.push(ws.score);
      bs.unplayedVirtualScores.push(bs.score);
      ws.losses += 1;
      bs.losses += 1;
      ws.forfeits += 1;
      bs.forfeits += 1;
    }
  }

  // Group players by score for direct encounter calculation
  const scoreGroups = new Map<number, number[]>();
  for (const s of statsMap.values()) {
    const arr = scoreGroups.get(s.score) ?? [];
    arr.push(s.player.playerId);
    scoreGroups.set(s.score, arr);
  }

  const rows: StandingRow[] = [];
  for (const s of statsMap.values()) {
    const oppScores: number[] = [];
    let sb = 0;

    for (const po of s.playedOpponents) {
      const oppScore = statsMap.get(po.opponentId)?.score ?? 0;
      oppScores.push(oppScore);
      sb += oppScore * po.earned;
    }

    // Virtual opponent adjustment for unplayed rounds (bye/forfeit) keeps Buchholz fair
    for (const vScore of s.unplayedVirtualScores) {
      oppScores.push(vScore);
    }

    const buchholz = roundToHalf(oppScores.reduce((acc, v) => acc + v, 0));
    const minOpp = oppScores.length > 0 ? Math.min(...oppScores) : 0;
    const buchholzCut1 = roundToHalf(Math.max(0, buchholz - minOpp));
    const sonnebornBerger = roundToHalf(sb);

    // Direct encounter points against players in the exact same score group
    const peers = scoreGroups.get(s.score) ?? [];
    let directEncounter = 0;
    if (peers.length > 1) {
      for (const peerId of peers) {
        if (peerId === s.player.playerId) continue;
        directEncounter += s.headToHead.get(peerId) ?? 0;
      }
      directEncounter = roundToHalf(directEncounter);
    }

    rows.push({
      rank: 0,
      playerId: s.player.playerId,
      code: s.player.code,
      fullName: s.player.fullName,
      elo: s.player.elo,
      seedNumber: s.player.seedNumber,
      withdrawn: s.player.withdrawn,
      score: s.score,
      wins: s.wins,
      draws: s.draws,
      losses: s.losses,
      forfeits: s.forfeits,
      byes: s.byes,
      whiteCount: s.whiteCount,
      blackCount: s.blackCount,
      buchholz,
      buchholzCut1,
      sonnebornBerger,
      directEncounter,
      tiebreakValues: {
        buchholz,
        buchholz_cut1: buchholzCut1,
        sonneborn_berger: sonnebornBerger,
        direct_encounter: directEncounter,
        wins: s.wins,
      },
    });
  }

  // Sort using exact configured tiebreak order
  rows.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    for (const tb of tiebreakOrder) {
      const diff = b.tiebreakValues[tb] - a.tiebreakValues[tb];
      if (Math.abs(diff) > 0.0001) return diff;
    }
    const eloA = a.elo ?? 0;
    const eloB = b.elo ?? 0;
    if (eloB !== eloA) return eloB - eloA;
    const seedA = a.seedNumber ?? 999999;
    const seedB = b.seedNumber ?? 999999;
    if (seedA !== seedB) return seedA - seedB;
    return a.code.localeCompare(b.code, 'vi');
  });

  rows.forEach((row, index) => {
    row.rank = index + 1;
  });

  return rows;
}

export function buildPlayerHistory(
  playerId: number,
  matches: SwissMatchInput[],
  playerMap: Map<number, SwissPlayerInput>,
  byePoints = 1,
): PlayerMatchHistory[] {
  const history: PlayerMatchHistory[] = [];
  const sorted = [...matches].sort(
    (a, b) => a.roundNumber - b.roundNumber || a.boardNumber - b.boardNumber,
  );

  for (const m of sorted) {
    if (m.whitePlayerId !== playerId && m.blackPlayerId !== playerId) continue;

    if (m.isBye || m.result === 'bye') {
      history.push({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        color: 'bye',
        opponentId: null,
        opponentCode: null,
        opponentName: 'Miễn đấu (Bye)',
        opponentElo: null,
        result: m.result,
        scoreEarned: byePoints,
        isForfeit: false,
      });
      continue;
    }

    const isWhite = m.whitePlayerId === playerId;
    const oppId = isWhite ? m.blackPlayerId : m.whitePlayerId;
    const opp = oppId !== null ? playerMap.get(oppId) : undefined;

    history.push({
      roundNumber: m.roundNumber,
      boardNumber: m.boardNumber,
      color: isWhite ? 'white' : 'black',
      opponentId: oppId,
      opponentCode: opp?.code ?? null,
      opponentName: opp?.fullName ?? 'Không rõ',
      opponentElo: opp?.elo ?? null,
      result: m.result,
      scoreEarned: getPlayerScoreFromMatch(m, playerId, byePoints),
      isForfeit: isForfeitResult(m.result),
    });
  }

  return history;
}

function fisherYatesShuffle<T>(items: T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function generateSwissPairings(params: {
  players: SwissPlayerInput[];
  previousMatches: SwissMatchInput[];
  roundNumber: number;
  format: TournamentFormat;
  round1Seeding: Round1Seeding;
  byePoints?: number;
  rng?: () => number;
}): PairingGenerationResult {
  const {
    players,
    previousMatches,
    roundNumber,
    format,
    round1Seeding,
    byePoints = 1,
    rng = Math.random,
  } = params;

  const warnings: string[] = [];
  const activePlayers = players.filter((p) => !p.withdrawn);

  if (activePlayers.length === 0) {
    return {
      pairings: [],
      assignedSeeds: [],
      warnings: ['Không có kỳ thủ nào đang hoạt động để bốc thăm.'],
      stats: { activeCount: 0, byePlayerId: null, rematches: 0, colorViolations: 0 },
    };
  }

  // Round 1 Pairing
  if (roundNumber === 1) {
    let ordered: SwissPlayerInput[];
    if (round1Seeding === 'random') {
      ordered = fisherYatesShuffle(activePlayers, rng);
    } else {
      ordered = [...activePlayers].sort((a, b) => {
        const eloA = a.elo ?? 0;
        const eloB = b.elo ?? 0;
        if (eloB !== eloA) return eloB - eloA;
        const nameCmp = a.fullName.localeCompare(b.fullName, 'vi');
        if (nameCmp !== 0) return nameCmp;
        return a.code.localeCompare(b.code, 'vi');
      });
    }

    const assignedSeeds = ordered.map((p, idx) => ({ playerId: p.playerId, seedNumber: idx + 1 }));
    let byePlayer: SwissPlayerInput | null = null;
    const pool = [...ordered];
    if (pool.length % 2 === 1) {
      byePlayer = pool.pop()!;
    }

    const half = pool.length / 2;
    const pairings: ProposedPairing[] = [];
    for (let i = 0; i < half; i++) {
      const top = pool[i];
      const bottom = pool[i + half];
      const isTopWhite = i % 2 === 0;
      pairings.push({
        boardNumber: i + 1,
        whitePlayerId: isTopWhite ? top.playerId : bottom.playerId,
        blackPlayerId: isTopWhite ? bottom.playerId : top.playerId,
        isBye: false,
        result: 'pending',
      });
    }

    if (byePlayer) {
      pairings.push({
        boardNumber: pairings.length + 1,
        whitePlayerId: byePlayer.playerId,
        blackPlayerId: null,
        isBye: true,
        result: 'bye',
      });
      warnings.push(
        `Số kỳ thủ lẻ (${activePlayers.length}): ${byePlayer.fullName} (${byePlayer.code}) nhận lượt nghỉ (Bye) +${byePoints} điểm.`,
      );
    }

    return {
      pairings,
      assignedSeeds,
      warnings,
      stats: {
        activeCount: activePlayers.length,
        byePlayerId: byePlayer?.playerId ?? null,
        rematches: 0,
        colorViolations: 0,
      },
    };
  }

  // Round 2+ Pairing
  const prevRounds = previousMatches.filter((m) => m.roundNumber < roundNumber);

  // Build score map, opponents map, bye count map, and color state map
  const scores = new Map<number, number>();
  const opponents = new Map<number, Set<number>>();
  const byeCounts = new Map<number, number>();
  const colorStates = new Map<number, ColorState>();

  for (const p of players) {
    scores.set(p.playerId, 0);
    opponents.set(p.playerId, new Set());
    byeCounts.set(p.playerId, 0);
    colorStates.set(p.playerId, { whiteCount: 0, blackCount: 0, history: [] });
  }

  const orderedPrev = [...prevRounds].sort(
    (a, b) => a.roundNumber - b.roundNumber || a.boardNumber - b.boardNumber,
  );

  for (const m of orderedPrev) {
    if (m.result === 'pending') continue;
    if (m.isBye || m.result === 'bye') {
      if (m.whitePlayerId !== null) {
        scores.set(m.whitePlayerId, roundToHalf((scores.get(m.whitePlayerId) ?? 0) + byePoints));
        byeCounts.set(m.whitePlayerId, (byeCounts.get(m.whitePlayerId) ?? 0) + 1);
      }
      continue;
    }

    if (m.whitePlayerId !== null && m.blackPlayerId !== null) {
      opponents.get(m.whitePlayerId)?.add(m.blackPlayerId);
      opponents.get(m.blackPlayerId)?.add(m.whitePlayerId);

      const ws = getPlayerScoreFromMatch(m, m.whitePlayerId, byePoints);
      const bs = getPlayerScoreFromMatch(m, m.blackPlayerId, byePoints);
      scores.set(m.whitePlayerId, roundToHalf((scores.get(m.whitePlayerId) ?? 0) + ws));
      scores.set(m.blackPlayerId, roundToHalf((scores.get(m.blackPlayerId) ?? 0) + bs));

      // Color history counts only played games per FIDE rules
      if (isPlayedResult(m.result)) {
        const wState = colorStates.get(m.whitePlayerId);
        const bState = colorStates.get(m.blackPlayerId);
        if (wState) {
          wState.whiteCount += 1;
          wState.history.push('W');
        }
        if (bState) {
          bState.blackCount += 1;
          bState.history.push('B');
        }
      }
    }
  }

  // Sort active players by (score DESC, seedNumber ASC, elo DESC, code ASC)
  const rankedActive = [...activePlayers].sort((a, b) => {
    const sa = scores.get(a.playerId) ?? 0;
    const sb = scores.get(b.playerId) ?? 0;
    if (sb !== sa) return sb - sa;
    const seedA = a.seedNumber ?? 999999;
    const seedB = b.seedNumber ?? 999999;
    if (seedA !== seedB) return seedA - seedB;
    const eloA = a.elo ?? 0;
    const eloB = b.elo ?? 0;
    if (eloB !== eloA) return eloB - eloA;
    return a.code.localeCompare(b.code, 'vi');
  });

  const hasPlayed = (a: number, b: number) => opponents.get(a)?.has(b) ?? false;

  const pairCost = (a: SwissPlayerInput, b: SwissPlayerInput, rankIdxA: number, rankIdxB: number) => {
    let cost = 0;
    if (hasPlayed(a.playerId, b.playerId)) {
      cost += 10000000;
    }
    const sa = scores.get(a.playerId) ?? 0;
    const sb = scores.get(b.playerId) ?? 0;
    const scoreGap = Math.abs(sa - sb);
    cost += scoreGap * scoreGap * 15000 + scoreGap * 2500;

    // Color balance penalty
    cost += getPairColorCost(a, b, colorStates, roundNumber);

    // Subtle preference for Dutch S1 vs S2 pairing inside same scoregroup
    if (format === 'swiss_dutch' && Math.abs(scoreGap) < 0.001) {
      cost += Math.abs(rankIdxA - rankIdxB) * 0.5;
    } else if (Math.abs(scoreGap) < 0.001) {
      // Standard Swiss pairs adjacent ranks slightly closer
      cost += Math.abs(rankIdxA - rankIdxB) * 5;
    }

    return cost;
  };

  // Backtracking solver for strict Dutch/rematch-free pairing
  const tryStrictPairing = (
    pool: SwissPlayerInput[],
    maxNodes = 25000,
    allowColorRelaxation = false,
  ): Array<[SwissPlayerInput, SwissPlayerInput]> | null => {
    let nodes = 0;
    const used = new Array<boolean>(pool.length).fill(false);
    const result: Array<[SwissPlayerInput, SwissPlayerInput]> = [];

    const orderCandidates = (firstIdx: number): number[] => {
      const first = pool[firstIdx];
      const firstScore = scores.get(first.playerId) ?? 0;
      const sameScoreUnused: number[] = [];
      const diffScoreUnused: number[] = [];

      for (let j = firstIdx + 1; j < pool.length; j++) {
        if (used[j]) continue;
        if (hasPlayed(first.playerId, pool[j].playerId)) continue;
        const jScore = scores.get(pool[j].playerId) ?? 0;
        if (Math.abs(jScore - firstScore) < 0.001) sameScoreUnused.push(j);
        else diffScoreUnused.push(j);
      }

      // Dutch System: inside same scoregroup, pair top half with bottom half (start at midpoint)
      if (format === 'swiss_dutch' && sameScoreUnused.length > 0) {
        const totalInGroup = sameScoreUnused.length + 1;
        const targetOffset = Math.max(0, Math.floor(totalInGroup / 2) - 1);
        const reordered: number[] = [];
        for (let k = targetOffset; k < sameScoreUnused.length; k++) reordered.push(sameScoreUnused[k]);
        for (let k = targetOffset - 1; k >= 0; k--) reordered.push(sameScoreUnused[k]);
        sameScoreUnused.length = 0;
        sameScoreUnused.push(...reordered);
      }

      const candidates = [...sameScoreUnused, ...diffScoreUnused];

      if (!allowColorRelaxation) {
        return candidates.filter((j) => {
          const decision = decideColors(first, pool[j], colorStates, roundNumber);
          return decision.violation === 0;
        });
      }

      // Sort by lowest color violation + score gap
      candidates.sort((ja, jb) => {
        const sa = Math.abs((scores.get(pool[ja].playerId) ?? 0) - firstScore);
        const sb = Math.abs((scores.get(pool[jb].playerId) ?? 0) - firstScore);
        if (Math.abs(sa - sb) > 0.001) return sa - sb;
        const ca = getPairColorCost(first, pool[ja], colorStates, roundNumber);
        const cb = getPairColorCost(first, pool[jb], colorStates, roundNumber);
        return ca - cb;
      });
      return candidates;
    };

    const dfs = (): boolean => {
      if (++nodes > maxNodes) return false;
      let firstIdx = -1;
      for (let i = 0; i < pool.length; i++) {
        if (!used[i]) {
          firstIdx = i;
          break;
        }
      }
      if (firstIdx === -1) return true;

      used[firstIdx] = true;
      const candidates = orderCandidates(firstIdx);
      for (const j of candidates) {
        used[j] = true;
        result.push([pool[firstIdx], pool[j]]);
        if (dfs()) return true;
        result.pop();
        used[j] = false;
      }
      used[firstIdx] = false;
      return false;
    };

    return dfs() ? result : null;
  };

  // Greedy + 2-opt fallback optimizer for extreme cases (e.g. too many rounds for small N)
  const runHeuristicOptimizer = (pool: SwissPlayerInput[]): Array<[SwissPlayerInput, SwissPlayerInput]> => {
    const rankIndex = new Map<number, number>();
    pool.forEach((p, idx) => rankIndex.set(p.playerId, idx));

    const used = new Array<boolean>(pool.length).fill(false);
    const pairs: Array<[SwissPlayerInput, SwissPlayerInput]> = [];

    for (let i = 0; i < pool.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      let bestJ = -1;
      let bestCost = Infinity;
      for (let j = i + 1; j < pool.length; j++) {
        if (used[j]) continue;
        const c = pairCost(pool[i], pool[j], i, j);
        if (c < bestCost) {
          bestCost = c;
          bestJ = j;
        }
      }
      if (bestJ !== -1) {
        used[bestJ] = true;
        pairs.push([pool[i], pool[bestJ]]);
      }
    }

    // 2-opt pairwise swap improvement
    let improved = true;
    let passes = 0;
    while (improved && passes < 40) {
      improved = false;
      passes += 1;
      for (let i = 0; i < pairs.length; i++) {
        for (let j = i + 1; j < pairs.length; j++) {
          const [a, b] = pairs[i];
          const [c, d] = pairs[j];
          const cur =
            pairCost(a, b, rankIndex.get(a.playerId)!, rankIndex.get(b.playerId)!) +
            pairCost(c, d, rankIndex.get(c.playerId)!, rankIndex.get(d.playerId)!);

          const opt1 =
            pairCost(a, c, rankIndex.get(a.playerId)!, rankIndex.get(c.playerId)!) +
            pairCost(b, d, rankIndex.get(b.playerId)!, rankIndex.get(d.playerId)!);
          const opt2 =
            pairCost(a, d, rankIndex.get(a.playerId)!, rankIndex.get(d.playerId)!) +
            pairCost(b, c, rankIndex.get(b.playerId)!, rankIndex.get(c.playerId)!);

          if (opt1 + 0.01 < cur && opt1 <= opt2) {
            pairs[i] = [a, c];
            pairs[j] = [b, d];
            improved = true;
          } else if (opt2 + 0.01 < cur) {
            pairs[i] = [a, d];
            pairs[j] = [b, c];
            improved = true;
          }
        }
      }
    }

    return pairs;
  };

  // Select Bye candidate if odd number of active players
  let byePlayer: SwissPlayerInput | null = null;
  let finalPairs: Array<[SwissPlayerInput, SwissPlayerInput]> | null = null;

  if (rankedActive.length % 2 === 1) {
    // Candidate ordering: fewest prior byes first, then lowest score, then lowest rank
    const byeCandidates = [...rankedActive].sort((a, b) => {
      const ba = byeCounts.get(a.playerId) ?? 0;
      const bb = byeCounts.get(b.playerId) ?? 0;
      if (ba !== bb) return ba - bb;
      const sa = scores.get(a.playerId) ?? 0;
      const sb = scores.get(b.playerId) ?? 0;
      if (sa !== sb) return sa - sb;
      const seedA = a.seedNumber ?? 0;
      const seedB = b.seedNumber ?? 0;
      return seedB - seedA;
    });

    // Try finding a bye candidate that allows strict rematch-free + color-clean pairing
    for (const cand of byeCandidates) {
      const remaining = rankedActive.filter((p) => p.playerId !== cand.playerId);
      const strict = tryStrictPairing(remaining, 12000, false);
      if (strict) {
        byePlayer = cand;
        finalPairs = strict;
        break;
      }
    }

    // Relax strict color constraint, keep rematch-free
    if (!finalPairs) {
      for (const cand of byeCandidates) {
        const remaining = rankedActive.filter((p) => p.playerId !== cand.playerId);
        const relaxed = tryStrictPairing(remaining, 15000, true);
        if (relaxed) {
          byePlayer = cand;
          finalPairs = relaxed;
          break;
        }
      }
    }

    // Fallback optimizer if mathematically no rematch-free pairing exists
    if (!finalPairs) {
      byePlayer = byeCandidates[0];
      const remaining = rankedActive.filter((p) => p.playerId !== byePlayer!.playerId);
      finalPairs = runHeuristicOptimizer(remaining);
      warnings.push(
        'Không tìm được cách ghép cặp thỏa mãn tuyệt đối mọi ràng buộc thông thường; hệ thống đã tự động tối ưu hóa để giảm thiểu tối đa tái đấu và chênh lệch điểm.',
      );
    }
  } else {
    finalPairs = tryStrictPairing(rankedActive, 25000, false);
    if (!finalPairs) {
      finalPairs = tryStrictPairing(rankedActive, 35000, true);
    }
    if (!finalPairs) {
      finalPairs = runHeuristicOptimizer(rankedActive);
      warnings.push(
        'Không tìm được cách ghép cặp thỏa mãn tuyệt đối mọi ràng buộc thông thường; hệ thống đã tự động tối ưu hóa để giảm thiểu tối đa tái đấu và chênh lệch điểm.',
      );
    }
  }

  // Decide colors & count violations / rematches
  let rematches = 0;
  let colorViolations = 0;
  const pairedMatches: Array<{
    white: SwissPlayerInput;
    black: SwissPlayerInput;
    topScore: number;
    sumScore: number;
    topSeed: number;
  }> = [];

  for (const [a, b] of finalPairs) {
    const sa = scores.get(a.playerId) ?? 0;
    const sb = scores.get(b.playerId) ?? 0;
    const higher = sa > sb || (sa === sb && (a.seedNumber ?? 999) <= (b.seedNumber ?? 999)) ? a : b;
    const lower = higher === a ? b : a;

    if (hasPlayed(a.playerId, b.playerId)) {
      rematches += 1;
    }

    const decision = decideColors(higher, lower, colorStates, roundNumber);
    if (decision.violation > 0) {
      colorViolations += 1;
    }

    pairedMatches.push({
      white: decision.white,
      black: decision.black,
      topScore: Math.max(sa, sb),
      sumScore: sa + sb,
      topSeed: Math.min(a.seedNumber ?? 9999, b.seedNumber ?? 9999),
    });
  }

  // Sort boards: highest score group first, then highest combined score, then lowest seed
  pairedMatches.sort((a, b) => {
    if (b.topScore !== a.topScore) return b.topScore - a.topScore;
    if (b.sumScore !== a.sumScore) return b.sumScore - a.sumScore;
    return a.topSeed - b.topSeed;
  });

  const pairings: ProposedPairing[] = pairedMatches.map((pm, idx) => ({
    boardNumber: idx + 1,
    whitePlayerId: pm.white.playerId,
    blackPlayerId: pm.black.playerId,
    isBye: false,
    result: 'pending',
  }));

  if (byePlayer) {
    pairings.push({
      boardNumber: pairings.length + 1,
      whitePlayerId: byePlayer.playerId,
      blackPlayerId: null,
      isBye: true,
      result: 'bye',
    });
    warnings.push(
      `Kỳ thủ ${byePlayer.fullName} (${byePlayer.code}) nhận lượt nghỉ (Bye) +${byePoints} điểm.`,
    );
  }

  if (rematches > 0) {
    warnings.push(`Lưu ý: Có ${rematches} cặp buộc phải tái đấu do số lượng kỳ thủ / vòng đấu.`);
  }
  if (colorViolations > 0) {
    warnings.push(`Lưu ý: Có ${colorViolations} bàn buộc phải giữ màu quân liên tiếp để tránh tái đấu.`);
  }

  return {
    pairings,
    assignedSeeds: [],
    warnings,
    stats: {
      activeCount: activePlayers.length,
      byePlayerId: byePlayer?.playerId ?? null,
      rematches,
      colorViolations,
    },
  };
}
