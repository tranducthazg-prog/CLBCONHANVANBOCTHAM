import {
  buildPlayerHistory,
  calculateStandings,
  generateSwissPairings,
  type SwissMatchInput,
  type SwissPlayerInput,
} from './swiss.ts';
import {
  DEFAULT_TIEBREAK_ORDER,
  PRIMARY_ADMIN_EMAIL,
  type MatchDTO,
  type MatchResult,
  type PlayerDTO,
  type RoundDTO,
  type Round1Seeding,
  type RoundStatus,
  type StandingRow,
  type TiebreakCriterion,
  type TournamentDTO,
  type TournamentFormat,
  type TournamentPlayerDTO,
  type TournamentStatus,
  type UserRole,
} from '../shared/types.ts';

const STORAGE_KEY = 'ussh_chess_club_local_db_v1';

interface LocalTournamentPlayer {
  id: number;
  tournamentId: number;
  playerId: number;
  seedNumber: number | null;
  withdrawn: boolean;
  withdrawnAfterRound: number | null;
}

interface LocalRound {
  id: number;
  tournamentId: number;
  roundNumber: number;
  status: RoundStatus;
  publishedAt: string | null;
}

interface LocalMatch {
  id: number;
  tournamentId: number;
  roundId: number;
  roundNumber: number;
  boardNumber: number;
  whitePlayerId: number | null;
  blackPlayerId: number | null;
  isBye: boolean;
  result: MatchResult;
  notes: string;
}

interface LocalTournament {
  id: number;
  name: string;
  date: string;
  expectedPlayers: number;
  totalRounds: number;
  currentRound: number;
  format: TournamentFormat;
  round1Seeding: Round1Seeding;
  tiebreakOrder: TiebreakCriterion[];
  status: TournamentStatus;
  notes: string;
  byePoints: number;
  createdAt: string;
}

interface LocalDB {
  nextId: number;
  players: PlayerDTO[];
  tournaments: LocalTournament[];
  tournamentPlayers: LocalTournamentPlayer[];
  rounds: LocalRound[];
  matches: LocalMatch[];
  standingsSnapshots: Record<string, StandingRow[]>; // `${tid}:${round}`
  adminEmails: Array<{ id: number; email: string; role: UserRole; addedAt: string }>;
}

function emptyDB(): LocalDB {
  return {
    nextId: 2,
    players: [],
    tournaments: [],
    tournamentPlayers: [],
    rounds: [],
    matches: [],
    standingsSnapshots: {},
    adminEmails: [
      {
        id: 1,
        email: PRIMARY_ADMIN_EMAIL.toLowerCase(),
        role: 'admin',
        addedAt: new Date().toISOString(),
      },
    ],
  };
}

function loadDB(): LocalDB {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyDB();
    const parsed = JSON.parse(raw) as Partial<LocalDB>;
    return {
      ...emptyDB(),
      ...parsed,
    };
  } catch {
    return emptyDB();
  }
}

function saveDB(db: LocalDB): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function nextCode(db: LocalDB): string {
  let maxNum = 0;
  for (const p of db.players) {
    const m = /^USSH(\d+)$/i.exec(p.code.trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  const existing = new Set(db.players.map((p) => p.code.toUpperCase()));
  let candidate = '';
  do {
    maxNum += 1;
    candidate = `USSH${String(maxNum).padStart(3, '0')}`;
  } while (existing.has(candidate));
  return candidate;
}

function recomputeLocalStandings(db: LocalDB, tournamentId: number): StandingRow[] {
  const t = db.tournaments.find((x) => x.id === tournamentId);
  if (!t) return [];

  const playerMap = new Map(db.players.map((p) => [p.id, p]));
  const tpRows = db.tournamentPlayers.filter((tp) => tp.tournamentId === tournamentId);
  const swissPlayers: SwissPlayerInput[] = [];
  for (const tp of tpRows) {
    const p = playerMap.get(tp.playerId);
    if (!p) continue;
    swissPlayers.push({
      playerId: p.id,
      code: p.code,
      fullName: p.fullName,
      elo: p.elo,
      seedNumber: tp.seedNumber,
      withdrawn: tp.withdrawn,
      withdrawnAfterRound: tp.withdrawnAfterRound,
    });
  }

  const pubRounds = db.rounds
    .filter((r) => r.tournamentId === tournamentId && r.status !== 'draft')
    .sort((a, b) => a.roundNumber - b.roundNumber);
  const pubSet = new Set(pubRounds.map((r) => r.roundNumber));

  const swissMatches: SwissMatchInput[] = db.matches
    .filter((m) => m.tournamentId === tournamentId && pubSet.has(m.roundNumber))
    .map((m) => ({
      roundNumber: m.roundNumber,
      boardNumber: m.boardNumber,
      whitePlayerId: m.whitePlayerId,
      blackPlayerId: m.blackPlayerId,
      isBye: m.isBye,
      result: m.result,
    }));

  // Clear old snapshots for this tournament
  for (const key of Object.keys(db.standingsSnapshots)) {
    if (key.startsWith(`${tournamentId}:`)) delete db.standingsSnapshots[key];
  }

  let latest: StandingRow[] = [];
  for (const r of pubRounds) {
    const rm = swissMatches.filter((m) => m.roundNumber === r.roundNumber);
    r.status = rm.length > 0 && rm.every((m) => m.result !== 'pending') ? 'completed' : 'published';
    const standings = calculateStandings(
      swissPlayers,
      swissMatches,
      t.tiebreakOrder,
      t.byePoints,
      r.roundNumber,
    );
    db.standingsSnapshots[`${tournamentId}:${r.roundNumber}`] = standings;
    latest = standings;
  }

  const maxPub = pubRounds.length ? Math.max(...pubRounds.map((r) => r.roundNumber)) : 0;
  const allComplete =
    pubRounds.length > 0 && pubRounds.every((r) => r.status === 'completed');
  t.currentRound = maxPub;
  t.status =
    maxPub === 0 ? 'draft' : maxPub >= t.totalRounds && allComplete ? 'completed' : 'ongoing';

  return latest;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function parseBody<T>(init?: RequestInit): T {
  if (typeof init?.body === 'string' && init.body) {
    return JSON.parse(init.body) as T;
  }
  return {} as T;
}

export function isStaticGitHubPages(): boolean {
  if (import.meta.env.VITE_STATIC_MODE === 'true') return true;
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) return true;
  return false;
}

export async function handleLocalApiRequest(
  input: string,
  init: RequestInit = {},
  clientAuthUser?: { uid: string; email: string | null; displayName: string | null } | null,
): Promise<Response> {
  const url = new URL(input, window.location.origin);
  const path = url.pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  const db = loadDB();
  const primaryEmail = PRIMARY_ADMIN_EMAIL.toLowerCase();

  // Ensure primary admin always exists in whitelist
  if (!db.adminEmails.some((a) => a.email.toLowerCase() === primaryEmail)) {
    db.adminEmails.unshift({
      id: db.nextId++,
      email: primaryEmail,
      role: 'admin',
      addedAt: new Date().toISOString(),
    });
    saveDB(db);
  }

  const callerEmail = (clientAuthUser?.email ?? '').trim().toLowerCase();
  const callerIsPrimary = callerEmail === primaryEmail;
  const callerEntry = db.adminEmails.find((a) => a.email.toLowerCase() === callerEmail);
  const callerRole: UserRole | null = callerIsPrimary
    ? 'admin'
    : callerEntry
      ? callerEntry.role === 'admin'
        ? 'admin'
        : 'viewer'
      : null;

  // AUTH
  if (path === '/api/auth/me' && method === 'GET') {
    if (!callerEmail) {
      return jsonRes({ error: 'Vui lòng đăng nhập bằng tài khoản Google / Gmail.' }, 401);
    }
    if (!callerRole) {
      return jsonRes(
        {
          error: `Email "${callerEmail}" chưa được tài khoản chính (${primaryEmail}) cấp quyền đăng nhập.`,
        },
        403,
      );
    }
    return jsonRes({
      user: {
        id: 1,
        uid: clientAuthUser!.uid,
        email: callerEmail,
        displayName: clientAuthUser?.displayName || callerEmail.split('@')[0],
        role: callerRole,
        isPrimaryAdmin: callerIsPrimary,
      },
    });
  }

  if (path === '/api/admin/emails') {
    if (!callerIsPrimary) {
      return jsonRes(
        { error: `Chỉ tài khoản chính (${primaryEmail}) mới có quyền quản lý danh sách này.` },
        403,
      );
    }
    if (method === 'GET') return jsonRes({ admins: db.adminEmails, primaryEmail });
    if (method === 'POST') {
      const { email, role } = parseBody<{ email: string; role?: UserRole }>(init);
      const normalized = (email || '').trim().toLowerCase();
      if (!normalized || !normalized.includes('@')) {
        return jsonRes({ error: 'Gmail / Email không hợp lệ.' }, 400);
      }
      const nextRole: UserRole = normalized === primaryEmail ? 'admin' : role === 'viewer' ? 'viewer' : 'admin';
      const existing = db.adminEmails.find((a) => a.email.toLowerCase() === normalized);
      if (existing) {
        existing.role = nextRole;
        saveDB(db);
        return jsonRes({ admin: existing }, 201);
      }
      const item = { id: db.nextId++, email: normalized, role: nextRole, addedAt: new Date().toISOString() };
      db.adminEmails.push(item);
      saveDB(db);
      return jsonRes({ admin: item }, 201);
    }
  }
  const adminDelMatch = /^\/api\/admin\/emails\/(\d+)$/.exec(path);
  if (adminDelMatch && method === 'DELETE') {
    if (!callerIsPrimary) {
      return jsonRes(
        { error: `Chỉ tài khoản chính (${primaryEmail}) mới có quyền thu hồi quyền.` },
        403,
      );
    }
    const id = Number(adminDelMatch[1]);
    const target = db.adminEmails.find((a) => a.id === id);
    if (target && target.email.toLowerCase() === primaryEmail) {
      return jsonRes({ error: `Không thể xóa tài khoản chính (${primaryEmail}).` }, 400);
    }
    db.adminEmails = db.adminEmails.filter((a) => a.id !== id);
    saveDB(db);
    return jsonRes({ ok: true });
  }

  // PLAYERS
  if (path === '/api/players' && method === 'GET') {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const includeInactive = url.searchParams.get('includeInactive') !== 'false';
    const filtered = db.players
      .filter((p) => (includeInactive ? true : p.isActive))
      .filter((p) => {
        if (!q) return true;
        return (
          p.fullName.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          (p.studentId ?? '').toLowerCase().includes(q) ||
          (p.faculty ?? '').toLowerCase().includes(q) ||
          (p.major ?? '').toLowerCase().includes(q)
        );
      })
      .map((p) => ({
        ...p,
        tournamentCount: db.tournamentPlayers.filter((tp) => tp.playerId === p.id).length,
      }))
      .sort((a, b) => a.code.localeCompare(b.code));
    return jsonRes({ players: filtered });
  }

  if (path === '/api/players' && method === 'POST') {
    const body = parseBody<Partial<PlayerDTO>>(init);
    const code = body.code?.trim() ? body.code.trim().toUpperCase() : nextCode(db);
    if (db.players.some((p) => p.code.toUpperCase() === code)) {
      return jsonRes({ error: `Mã kỳ thủ "${code}" đã tồn tại.` }, 409);
    }
    if (!body.fullName?.trim() || !body.email?.trim() || !body.studentId?.trim() || !body.faculty?.trim() || !body.major?.trim()) {
      return jsonRes({ error: 'Vui lòng nhập đầy đủ Họ tên, Gmail/Email, MSSV, Khoa và Ngành.' }, 400);
    }
    const created: PlayerDTO = {
      id: db.nextId++,
      code,
      fullName: body.fullName.trim(),
      email: body.email.trim().toLowerCase(),
      studentId: body.studentId.trim(),
      faculty: body.faculty.trim(),
      major: body.major.trim(),
      elo: body.elo !== null && body.elo !== undefined ? Math.round(Number(body.elo)) : null,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    db.players.push(created);
    saveDB(db);
    return jsonRes({ player: created }, 201);
  }

  if (path === '/api/players/import' && method === 'POST') {
    const body = parseBody<{ players: Array<Partial<PlayerDTO>> }>(init);
    let created = 0;
    let updated = 0;
    for (const item of body.players ?? []) {
      const email = (item.email ?? '').trim().toLowerCase();
      const studentId = (item.studentId ?? '').trim();
      const explicitCode = (item.code ?? '').trim().toUpperCase();
      const existing = db.players.find(
        (p) =>
          (explicitCode && p.code.toUpperCase() === explicitCode) ||
          (studentId && p.studentId === studentId) ||
          (email && (p.email ?? '').toLowerCase() === email),
      );
      if (existing) {
        existing.fullName = (item.fullName ?? existing.fullName).trim();
        existing.email = email || existing.email;
        existing.studentId = studentId || existing.studentId;
        existing.faculty = (item.faculty ?? existing.faculty ?? '').trim();
        existing.major = (item.major ?? existing.major ?? '').trim();
        if (item.elo !== null && item.elo !== undefined) existing.elo = Math.round(Number(item.elo));
        updated += 1;
      } else {
        db.players.push({
          id: db.nextId++,
          code: explicitCode || nextCode(db),
          fullName: (item.fullName ?? '').trim(),
          email,
          studentId,
          faculty: (item.faculty ?? '').trim(),
          major: (item.major ?? '').trim(),
          elo: item.elo !== null && item.elo !== undefined ? Math.round(Number(item.elo)) : null,
          isActive: true,
          createdAt: new Date().toISOString(),
        });
        created += 1;
      }
    }
    saveDB(db);
    return jsonRes({ created, updated, errors: [] });
  }

  const playerTournMatch = /^\/api\/players\/(\d+)\/tournaments$/.exec(path);
  if (playerTournMatch && method === 'GET') {
    const pid = Number(playerTournMatch[1]);
    const list = db.tournamentPlayers
      .filter((tp) => tp.playerId === pid)
      .map((tp) => {
        const t = db.tournaments.find((x) => x.id === tp.tournamentId);
        if (!t) return null;
        const snap = db.standingsSnapshots[`${t.id}:${t.currentRound}`];
        const row = snap?.find((s) => s.playerId === pid);
        return {
          tournamentId: t.id,
          name: t.name,
          date: t.date,
          status: t.status,
          totalRounds: t.totalRounds,
          currentRound: t.currentRound,
          withdrawn: tp.withdrawn,
          rank: row?.rank ?? null,
          score: row?.score ?? null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return jsonRes({ tournaments: list });
  }

  const playerStatusMatch = /^\/api\/players\/(\d+)\/status$/.exec(path);
  if (playerStatusMatch && method === 'PATCH') {
    const pid = Number(playerStatusMatch[1]);
    const { isActive } = parseBody<{ isActive: boolean }>(init);
    const p = db.players.find((x) => x.id === pid);
    if (!p) return jsonRes({ error: 'Không tìm thấy kỳ thủ.' }, 404);
    p.isActive = Boolean(isActive);
    saveDB(db);
    return jsonRes({ player: p });
  }

  const playerByIdMatch = /^\/api\/players\/(\d+)$/.exec(path);
  if (playerByIdMatch) {
    const pid = Number(playerByIdMatch[1]);
    if (method === 'PUT') {
      const p = db.players.find((x) => x.id === pid);
      if (!p) return jsonRes({ error: 'Không tìm thấy kỳ thủ.' }, 404);
      const body = parseBody<Partial<PlayerDTO>>(init);
      const nextC = (body.code ?? p.code).trim().toUpperCase();
      if (db.players.some((x) => x.id !== pid && x.code.toUpperCase() === nextC)) {
        return jsonRes({ error: `Mã kỳ thủ "${nextC}" đã tồn tại.` }, 409);
      }
      p.code = nextC;
      p.fullName = (body.fullName ?? p.fullName).trim();
      p.email = (body.email ?? p.email ?? '').trim().toLowerCase();
      p.studentId = (body.studentId ?? p.studentId ?? '').trim();
      p.faculty = (body.faculty ?? p.faculty ?? '').trim();
      p.major = (body.major ?? p.major ?? '').trim();
      p.elo = body.elo !== null && body.elo !== undefined ? Math.round(Number(body.elo)) : null;
      saveDB(db);
      return jsonRes({ player: p });
    }
    if (method === 'DELETE') {
      if (db.tournamentPlayers.some((tp) => tp.playerId === pid)) {
        return jsonRes(
          { error: 'Kỳ thủ đã có lịch sử giải đấu. Vui lòng dùng nút "Vô hiệu hóa".' },
          409,
        );
      }
      db.players = db.players.filter((x) => x.id !== pid);
      saveDB(db);
      return jsonRes({ ok: true });
    }
  }

  // TOURNAMENTS
  if (path === '/api/tournaments' && method === 'GET') {
    const list: TournamentDTO[] = [...db.tournaments]
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      .map((t) => ({
        ...t,
        participantCount: db.tournamentPlayers.filter((tp) => tp.tournamentId === t.id).length,
        draftRoundNumber:
          db.rounds.find((r) => r.tournamentId === t.id && r.status === 'draft')?.roundNumber ??
          null,
      }));
    return jsonRes({ tournaments: list });
  }

  if (path === '/api/tournaments' && method === 'POST') {
    const body = parseBody<Partial<LocalTournament>>(init);
    const created: LocalTournament = {
      id: db.nextId++,
      name: (body.name ?? 'Giải đấu mới').trim(),
      date: body.date ?? new Date().toISOString().slice(0, 10),
      expectedPlayers: Number(body.expectedPlayers ?? 16),
      totalRounds: Number(body.totalRounds ?? 5),
      currentRound: 0,
      format: body.format === 'swiss_standard' ? 'swiss_standard' : 'swiss_dutch',
      round1Seeding: body.round1Seeding === 'random' ? 'random' : 'elo',
      tiebreakOrder:
        Array.isArray(body.tiebreakOrder) && body.tiebreakOrder.length > 0
          ? body.tiebreakOrder
          : [...DEFAULT_TIEBREAK_ORDER],
      status: 'draft',
      notes: body.notes ?? '',
      byePoints: Number(body.byePoints ?? 1),
      createdAt: new Date().toISOString(),
    };
    db.tournaments.push(created);
    saveDB(db);
    return jsonRes({ tournament: created }, 201);
  }

  const tDetailMatch = /^\/api\/tournaments\/(\d+)$/.exec(path);
  if (tDetailMatch) {
    const tid = Number(tDetailMatch[1]);
    const t = db.tournaments.find((x) => x.id === tid);
    if (!t) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);

    if (method === 'GET') {
      const playerMap = new Map(db.players.map((p) => [p.id, p]));
      const participants: TournamentPlayerDTO[] = db.tournamentPlayers
        .filter((tp) => tp.tournamentId === tid)
        .map((tp) => {
          const p = playerMap.get(tp.playerId);
          if (!p) return null;
          return {
            id: tp.id,
            tournamentId: tid,
            playerId: p.id,
            code: p.code,
            fullName: p.fullName,
            email: p.email,
            studentId: p.studentId,
            faculty: p.faculty,
            major: p.major,
            elo: p.elo,
            isActive: p.isActive,
            seedNumber: tp.seedNumber,
            withdrawn: tp.withdrawn,
            withdrawnAfterRound: tp.withdrawnAfterRound,
          };
        })
        .filter((x): x is TournamentPlayerDTO => x !== null)
        .sort(
          (a, b) =>
            (a.seedNumber ?? 9999) - (b.seedNumber ?? 9999) ||
            (b.elo ?? 0) - (a.elo ?? 0) ||
            a.fullName.localeCompare(b.fullName, 'vi'),
        );

      const tRounds: RoundDTO[] = db.rounds
        .filter((r) => r.tournamentId === tid)
        .sort((a, b) => a.roundNumber - b.roundNumber)
        .map((r) => {
          const rMatches: MatchDTO[] = db.matches
            .filter((m) => m.roundId === r.id)
            .sort((a, b) => a.boardNumber - b.boardNumber)
            .map((m) => {
              const w = m.whitePlayerId !== null ? playerMap.get(m.whitePlayerId) : undefined;
              const b = m.blackPlayerId !== null ? playerMap.get(m.blackPlayerId) : undefined;
              return {
                id: m.id,
                tournamentId: tid,
                roundId: r.id,
                roundNumber: r.roundNumber,
                boardNumber: m.boardNumber,
                whitePlayerId: m.whitePlayerId,
                whiteCode: w?.code ?? null,
                whiteName: w?.fullName ?? null,
                whiteElo: w?.elo ?? null,
                blackPlayerId: m.blackPlayerId,
                blackCode: b?.code ?? null,
                blackName: b?.fullName ?? null,
                blackElo: b?.elo ?? null,
                isBye: m.isBye,
                result: m.result,
                notes: m.notes,
              };
            });
          return {
            id: r.id,
            tournamentId: tid,
            roundNumber: r.roundNumber,
            status: r.status,
            publishedAt: r.publishedAt,
            matches: rMatches,
          };
        });

      const standingsByRound: Record<number, StandingRow[]> = {};
      for (const r of tRounds) {
        const snap = db.standingsSnapshots[`${tid}:${r.roundNumber}`];
        if (snap) standingsByRound[r.roundNumber] = snap;
      }

      const standings =
        t.currentRound > 0 && standingsByRound[t.currentRound]
          ? standingsByRound[t.currentRound]
          : calculateStandings(
              participants.map((p) => ({
                playerId: p.playerId,
                code: p.code,
                fullName: p.fullName,
                elo: p.elo,
                seedNumber: p.seedNumber,
                withdrawn: p.withdrawn,
              })),
              [],
              t.tiebreakOrder,
              t.byePoints,
            );

      return jsonRes({
        tournament: {
          ...t,
          participantCount: participants.length,
          draftRoundNumber: tRounds.find((r) => r.status === 'draft')?.roundNumber ?? null,
        },
        participants,
        rounds: tRounds,
        standings,
        standingsByRound,
      });
    }

    if (method === 'PUT') {
      const body = parseBody<Partial<LocalTournament>>(init);
      Object.assign(t, body, { id: tid });
      recomputeLocalStandings(db, tid);
      saveDB(db);
      return jsonRes({ tournament: t });
    }

    if (method === 'DELETE') {
      db.tournaments = db.tournaments.filter((x) => x.id !== tid);
      db.tournamentPlayers = db.tournamentPlayers.filter((x) => x.tournamentId !== tid);
      db.rounds = db.rounds.filter((x) => x.tournamentId !== tid);
      db.matches = db.matches.filter((x) => x.tournamentId !== tid);
      saveDB(db);
      return jsonRes({ ok: true });
    }
  }

  // ROSTER
  const tPlayersAddMatch = /^\/api\/tournaments\/(\d+)\/players$/.exec(path);
  if (tPlayersAddMatch && method === 'POST') {
    const tid = Number(tPlayersAddMatch[1]);
    const { playerIds } = parseBody<{ playerIds: number[] }>(init);
    for (const pid of playerIds ?? []) {
      if (!db.tournamentPlayers.some((tp) => tp.tournamentId === tid && tp.playerId === pid)) {
        db.tournamentPlayers.push({
          id: db.nextId++,
          tournamentId: tid,
          playerId: pid,
          seedNumber: null,
          withdrawn: false,
          withdrawnAfterRound: null,
        });
      }
    }
    saveDB(db);
    return jsonRes({ ok: true }, 201);
  }

  const tWithdrawMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)\/withdraw$/.exec(path);
  if (tWithdrawMatch && method === 'PATCH') {
    const tid = Number(tWithdrawMatch[1]);
    const pid = Number(tWithdrawMatch[2]);
    const { withdrawn } = parseBody<{ withdrawn: boolean }>(init);
    const tp = db.tournamentPlayers.find((x) => x.tournamentId === tid && x.playerId === pid);
    const t = db.tournaments.find((x) => x.id === tid);
    if (tp && t) {
      tp.withdrawn = Boolean(withdrawn);
      tp.withdrawnAfterRound = tp.withdrawn ? t.currentRound : null;
      recomputeLocalStandings(db, tid);
      saveDB(db);
    }
    return jsonRes({ ok: true });
  }

  const tPlayerDelMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)$/.exec(path);
  if (tPlayerDelMatch && method === 'DELETE') {
    const tid = Number(tPlayerDelMatch[1]);
    const pid = Number(tPlayerDelMatch[2]);
    db.tournamentPlayers = db.tournamentPlayers.filter(
      (x) => !(x.tournamentId === tid && x.playerId === pid),
    );
    saveDB(db);
    return jsonRes({ ok: true });
  }

  // GENERATE ROUND
  const genMatch = /^\/api\/tournaments\/(\d+)\/rounds\/generate$/.exec(path);
  if (genMatch && method === 'POST') {
    const tid = Number(genMatch[1]);
    const t = db.tournaments.find((x) => x.id === tid);
    if (!t) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
    const body = parseBody<{ round1Seeding?: Round1Seeding; format?: TournamentFormat }>(init);
    const nextRound = t.currentRound + 1;

    const playerMap = new Map(db.players.map((p) => [p.id, p]));
    const tpRows = db.tournamentPlayers.filter((tp) => tp.tournamentId === tid);
    const swissPlayers: SwissPlayerInput[] = tpRows
      .map((tp) => {
        const p = playerMap.get(tp.playerId);
        if (!p) return null;
        return {
          playerId: p.id,
          code: p.code,
          fullName: p.fullName,
          elo: p.elo,
          seedNumber: tp.seedNumber,
          withdrawn: tp.withdrawn,
        };
      })
      .filter((x): x is SwissPlayerInput => x !== null);

    const prevMatches: SwissMatchInput[] = db.matches
      .filter((m) => m.tournamentId === tid && m.roundNumber < nextRound)
      .map((m) => ({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        whitePlayerId: m.whitePlayerId,
        blackPlayerId: m.blackPlayerId,
        isBye: m.isBye,
        result: m.result,
      }));

    const result = generateSwissPairings({
      players: swissPlayers,
      previousMatches: prevMatches,
      roundNumber: nextRound,
      format: body.format ?? t.format,
      round1Seeding: body.round1Seeding ?? t.round1Seeding,
      byePoints: t.byePoints,
    });

    // Replace existing draft
    const oldDraftIds = new Set(
      db.rounds
        .filter((r) => r.tournamentId === tid && r.roundNumber === nextRound && r.status === 'draft')
        .map((r) => r.id),
    );
    db.rounds = db.rounds.filter((r) => !oldDraftIds.has(r.id));
    db.matches = db.matches.filter((m) => !oldDraftIds.has(m.roundId));

    const roundId = db.nextId++;
    db.rounds.push({
      id: roundId,
      tournamentId: tid,
      roundNumber: nextRound,
      status: 'draft',
      publishedAt: null,
    });

    for (const p of result.pairings) {
      db.matches.push({
        id: db.nextId++,
        tournamentId: tid,
        roundId,
        roundNumber: nextRound,
        boardNumber: p.boardNumber,
        whitePlayerId: p.whitePlayerId,
        blackPlayerId: p.blackPlayerId,
        isBye: p.isBye,
        result: p.result,
        notes: '',
      });
    }

    if (nextRound === 1) {
      for (const s of result.assignedSeeds) {
        const tp = db.tournamentPlayers.find(
          (x) => x.tournamentId === tid && x.playerId === s.playerId,
        );
        if (tp) tp.seedNumber = s.seedNumber;
      }
      if (body.round1Seeding) t.round1Seeding = body.round1Seeding;
    }

    saveDB(db);
    return jsonRes({ roundNumber: nextRound, warnings: result.warnings, stats: result.stats }, 201);
  }

  // SWAP COLORS
  const swapMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/swap-colors\/(\d+)$/.exec(path);
  if (swapMatch && method === 'POST') {
    const mid = Number(swapMatch[3]);
    const m = db.matches.find((x) => x.id === mid);
    if (m && !m.isBye) {
      [m.whitePlayerId, m.blackPlayerId] = [m.blackPlayerId, m.whitePlayerId];
      saveDB(db);
    }
    return jsonRes({ ok: true });
  }

  // CONFIRM ROUND
  const confirmMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/confirm$/.exec(path);
  if (confirmMatch && method === 'POST') {
    const tid = Number(confirmMatch[1]);
    const rn = Number(confirmMatch[2]);
    const r = db.rounds.find(
      (x) => x.tournamentId === tid && x.roundNumber === rn && x.status === 'draft',
    );
    if (!r) return jsonRes({ error: 'Không tìm thấy bản nháp.' }, 404);
    r.status = 'published';
    r.publishedAt = new Date().toISOString();
    recomputeLocalStandings(db, tid);
    saveDB(db);
    return jsonRes({ ok: true });
  }

  // DISCARD DRAFT
  const draftDelMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/draft$/.exec(path);
  if (draftDelMatch && method === 'DELETE') {
    const tid = Number(draftDelMatch[1]);
    const rn = Number(draftDelMatch[2]);
    const ids = new Set(
      db.rounds
        .filter((x) => x.tournamentId === tid && x.roundNumber === rn && x.status === 'draft')
        .map((x) => x.id),
    );
    db.rounds = db.rounds.filter((x) => !ids.has(x.id));
    db.matches = db.matches.filter((x) => !ids.has(x.roundId));
    saveDB(db);
    return jsonRes({ ok: true });
  }

  // UPDATE MATCH RESULT
  const matchPatch = /^\/api\/tournaments\/(\d+)\/matches\/(\d+)$/.exec(path);
  if (matchPatch && method === 'PATCH') {
    const tid = Number(matchPatch[1]);
    const mid = Number(matchPatch[2]);
    const body = parseBody<{ result: MatchResult; notes?: string }>(init);
    const m = db.matches.find((x) => x.tournamentId === tid && x.id === mid);
    if (!m) return jsonRes({ error: 'Không tìm thấy trận đấu.' }, 404);
    m.result = body.result;
    if (body.notes !== undefined) m.notes = body.notes;
    const standings = recomputeLocalStandings(db, tid);
    saveDB(db);
    return jsonRes({ ok: true, standings });
  }

  // PLAYER MATCH HISTORY IN TOURNAMENT
  const historyMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)\/history$/.exec(path);
  if (historyMatch && method === 'GET') {
    const tid = Number(historyMatch[1]);
    const pid = Number(historyMatch[2]);
    const t = db.tournaments.find((x) => x.id === tid);
    if (!t) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
    const playerMap = new Map<number, SwissPlayerInput>(
      db.players.map((p) => [
        p.id,
        {
          playerId: p.id,
          code: p.code,
          fullName: p.fullName,
          elo: p.elo,
          seedNumber: null,
          withdrawn: false,
        },
      ]),
    );
    const pubSet = new Set(
      db.rounds
        .filter((r) => r.tournamentId === tid && r.status !== 'draft')
        .map((r) => r.roundNumber),
    );
    const filtered: SwissMatchInput[] = db.matches
      .filter((m) => m.tournamentId === tid && pubSet.has(m.roundNumber))
      .map((m) => ({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        whitePlayerId: m.whitePlayerId,
        blackPlayerId: m.blackPlayerId,
        isBye: m.isBye,
        result: m.result,
      }));
    return jsonRes({ history: buildPlayerHistory(pid, filtered, playerMap, t.byePoints) });
  }

  return jsonRes({ error: 'Không tìm thấy đường dẫn.' }, 404);
}
