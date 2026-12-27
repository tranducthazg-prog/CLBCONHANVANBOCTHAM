import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import {
  adminEmails,
  matches,
  players,
  roundStandingsSnapshots,
  rounds,
  tournamentPlayers,
  tournaments,
  users,
} from './src/db/schema.ts';
import {
  getTournamentFullDetail,
  listTournamentsWithCounts,
  recomputeTournamentStandings,
} from './src/db/repository.ts';
import { buildPlayerHistory, generateSwissPairings, type SwissMatchInput, type SwissPlayerInput } from './src/lib/swiss.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  getPrimaryAdminEmail,
  requireAdmin,
  requireAuth,
  requirePrimaryAdmin,
  syncAppUser,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  DEFAULT_TIEBREAK_ORDER,
  type MatchResult,
  type Round1Seeding,
  type TournamentFormat,
} from './src/shared/types.ts';

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '5mb' }));

// Helper to optionally identify if caller is an Admin on public GET endpoints
async function isRequestAdmin(req: Request): Promise<boolean> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return false;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const synced = await syncAppUser(decoded);
    return synced.ok && synced.user.role === 'admin';
  } catch {
    return false;
  }
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

// Zod Schemas
const tiebreakEnum = z.enum([
  'buchholz',
  'buchholz_cut1',
  'sonneborn_berger',
  'direct_encounter',
  'wins',
]);

const playerCreateSchema = z.object({
  code: z.string().trim().max(40).optional().or(z.literal('')),
  fullName: z.string().trim().min(2, 'Vui lòng nhập họ và tên').max(120),
  email: z.string().trim().email('Vui lòng nhập đúng định dạng Gmail / Email').max(160),
  studentId: z.string().trim().min(1, 'Vui lòng nhập mã số sinh viên (MSSV)').max(40),
  faculty: z.string().trim().min(1, 'Vui lòng nhập Khoa').max(120),
  major: z.string().trim().min(1, 'Vui lòng nhập Ngành học').max(120),
  elo: z
    .union([z.number(), z.string(), z.null(), z.undefined()])
    .transform((val) => {
      if (val === null || val === undefined || val === '') return null;
      const num = Number(val);
      return Number.isFinite(num) && num >= 0 && num <= 4000 ? Math.round(num) : NaN;
    })
    .refine((val) => val === null || !Number.isNaN(val), 'Hệ số Elo không hợp lệ (0 - 4000)'),
});

const playerImportRowSchema = playerCreateSchema;

async function generateNextPlayerCode(reservedCodes: Set<string>): Promise<string> {
  const existing = await db.select({ code: players.code }).from(players);
  let maxNum = 0;
  for (const row of existing) {
    const m = /^USSH(\d+)$/i.exec(row.code.trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
    reservedCodes.add(row.code.trim().toUpperCase());
  }
  for (const c of reservedCodes) {
    const m = /^USSH(\d+)$/i.exec(c);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let candidate = '';
  do {
    maxNum += 1;
    candidate = `USSH${String(maxNum).padStart(3, '0')}`;
  } while (reservedCodes.has(candidate));
  reservedCodes.add(candidate);
  return candidate;
}

const tournamentCreateSchema = z.object({
  name: z.string().trim().min(2, 'Vui lòng nhập tên giải đấu').max(160),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày tổ chức phải theo định dạng YYYY-MM-DD'),
  expectedPlayers: z.coerce.number().int().min(2).max(512).default(16),
  totalRounds: z.coerce.number().int().min(1).max(15).default(5),
  format: z.enum(['swiss_dutch', 'swiss_standard']).default('swiss_dutch'),
  round1Seeding: z.enum(['elo', 'random']).default('elo'),
  tiebreakOrder: z.array(tiebreakEnum).min(1).max(5).default(DEFAULT_TIEBREAK_ORDER),
  byePoints: z.coerce.number().min(0).max(1).default(1),
  notes: z.string().max(1000).default(''),
});

const tournamentUpdateSchema = tournamentCreateSchema.partial();

const matchResultSchema = z.object({
  result: z.enum(['pending', '1-0', '0-1', '0.5-0.5', '1-0F', '0-1F', '0-0F', 'bye']),
  notes: z.string().max(300).optional(),
});

// ========================
// AUTH & ADMIN ROUTES
// ========================
app.get('/api/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.appUser });
});

app.get('/api/admin/emails', requirePrimaryAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const primaryEmail = getPrimaryAdminEmail();
    await db
      .insert(adminEmails)
      .values({ email: primaryEmail, role: 'admin' })
      .onConflictDoUpdate({
        target: adminEmails.email,
        set: { role: 'admin' },
      });
    const rows = await db.select().from(adminEmails).orderBy(asc(adminEmails.email));
    res.json({ admins: rows, primaryEmail });
  } catch (error) {
    console.error('Failed to load authorized emails:', error);
    res.status(500).json({ error: 'Không thể tải danh sách email được cấp quyền.' });
  }
});

app.post('/api/admin/emails', requirePrimaryAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = z
    .object({
      email: z.string().trim().email('Gmail / Email không hợp lệ'),
      role: z.enum(['admin', 'viewer']).default('admin'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Email không hợp lệ' });
    return;
  }
  const primaryEmail = getPrimaryAdminEmail();
  const email = parsed.data.email.toLowerCase();
  const role = email === primaryEmail ? 'admin' : parsed.data.role;
  try {
    const [saved] = await db
      .insert(adminEmails)
      .values({ email, role })
      .onConflictDoUpdate({
        target: adminEmails.email,
        set: { role },
      })
      .returning();
    await db.update(users).set({ role }).where(eq(users.email, email));
    res.status(201).json({ admin: saved });
  } catch (error) {
    console.error('Failed to grant email access:', error);
    res.status(500).json({ error: 'Không thể cấp quyền cho email này.' });
  }
});

app.delete('/api/admin/emails/:id', requirePrimaryAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID không hợp lệ.' });
    return;
  }
  const primaryEmail = getPrimaryAdminEmail();
  try {
    const [target] = await db.select().from(adminEmails).where(eq(adminEmails.id, id)).limit(1);
    if (!target) {
      res.status(404).json({ error: 'Không tìm thấy email trong danh sách.' });
      return;
    }
    if (target.email.toLowerCase() === primaryEmail) {
      res.status(400).json({
        error: `Không thể xóa tài khoản chính (${primaryEmail}).`,
      });
      return;
    }
    await db.delete(adminEmails).where(eq(adminEmails.id, id));
    await db.delete(users).where(eq(users.email, target.email));
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to revoke email access:', error);
    res.status(500).json({ error: 'Không thể thu hồi quyền truy cập.' });
  }
});

// ========================
// PLAYERS ROUTES
// ========================
app.get('/api/players', async (req: Request, res: Response) => {
  try {
    const isAdmin = await isRequestAdmin(req);
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    const includeInactive = req.query['includeInactive'] !== 'false';

    const conditions = [];
    if (!includeInactive) {
      conditions.push(eq(players.isActive, true));
    }
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(players.fullName, pattern),
          ilike(players.code, pattern),
          ilike(players.studentId, pattern),
          ilike(players.faculty, pattern),
          ilike(players.major, pattern),
        ),
      );
    }

    const rows = await db
      .select()
      .from(players)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(asc(players.code));

    const tCounts = await db
      .select({
        playerId: tournamentPlayers.playerId,
        count: sql<number>`count(*)::int`,
      })
      .from(tournamentPlayers)
      .groupBy(tournamentPlayers.playerId);
    const countMap = new Map(tCounts.map((c) => [c.playerId, c.count]));

    res.json({
      players: rows.map((p) => ({
        id: p.id,
        code: p.code,
        fullName: p.fullName,
        email: isAdmin ? p.email : null,
        studentId: p.studentId,
        faculty: p.faculty,
        major: p.major,
        elo: p.elo,
        isActive: p.isActive,
        tournamentCount: countMap.get(p.id) ?? 0,
        createdAt: p.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    console.error('Failed to list players:', error);
    res.status(500).json({ error: 'Không thể tải danh sách kỳ thủ.' });
  }
});

app.get('/api/players/:id/tournaments', async (req: Request, res: Response) => {
  const playerId = parsePositiveInt(req.params['id']);
  if (!playerId) {
    res.status(400).json({ error: 'ID kỳ thủ không hợp lệ.' });
    return;
  }
  try {
    const rows = await db
      .select({
        tournamentId: tournaments.id,
        name: tournaments.name,
        date: tournaments.date,
        status: tournaments.status,
        totalRounds: tournaments.totalRounds,
        currentRound: tournaments.currentRound,
        withdrawn: tournamentPlayers.withdrawn,
      })
      .from(tournamentPlayers)
      .innerJoin(tournaments, eq(tournamentPlayers.tournamentId, tournaments.id))
      .where(eq(tournamentPlayers.playerId, playerId))
      .orderBy(desc(tournaments.date), desc(tournaments.id));

    const snaps = rows.length
      ? await db
          .select()
          .from(roundStandingsSnapshots)
          .where(inArray(roundStandingsSnapshots.tournamentId, rows.map((r) => r.tournamentId)))
      : [];

    const history = rows.map((r) => {
      const relevant = snaps
        .filter((s) => s.tournamentId === r.tournamentId)
        .sort((a, b) => b.roundNumber - a.roundNumber)[0];
      const standing = relevant?.standings.find((st) => st.playerId === playerId);
      return {
        ...r,
        rank: standing?.rank ?? null,
        score: standing?.score ?? null,
      };
    });

    res.json({ tournaments: history });
  } catch (error) {
    console.error('Failed to load player tournaments:', error);
    res.status(500).json({ error: 'Không thể tải lịch sử giải đấu của kỳ thủ.' });
  }
});

app.post('/api/players', requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = playerCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dữ liệu không hợp lệ.' });
    return;
  }
  const data = parsed.data;
  try {
    const reserved = new Set<string>();
    const resolvedCode = data.code?.trim()
      ? data.code.trim().toUpperCase()
      : await generateNextPlayerCode(reserved);

    const [created] = await db
      .insert(players)
      .values({
        code: resolvedCode,
        fullName: data.fullName,
        email: data.email.toLowerCase(),
        studentId: data.studentId,
        faculty: data.faculty,
        major: data.major,
        elo: data.elo,
        isActive: true,
      })
      .returning();
    res.status(201).json({ player: created });
  } catch (error: unknown) {
    const pgErr = error as { code?: string; cause?: { code?: string } };
    if (pgErr.code === '23505' || pgErr.cause?.code === '23505') {
      res.status(409).json({ error: `Mã kỳ thủ "${(data.code ?? '').toUpperCase()}" đã tồn tại.` });
      return;
    }
    console.error('Failed to create player:', error);
    res.status(500).json({ error: 'Không thể thêm kỳ thủ.' });
  }
});

app.post('/api/players/import', requireAdmin, async (req: AuthRequest, res: Response) => {
  const batchSchema = z.object({
    players: z.array(playerImportRowSchema).min(1).max(500),
  });
  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Danh sách nhập không hợp lệ.',
    });
    return;
  }

  let created = 0;
  let updated = 0;
  const errors: string[] = [];
  const reservedCodes = new Set<string>();

  try {
    for (const item of parsed.data.players) {
      const normalizedEmail = item.email.toLowerCase();
      const explicitCode = item.code?.trim().toUpperCase() || '';

      try {
        // Match existing player by explicit code, MSSV, or email so re-importing Google Forms updates cleanly
        let existing: typeof players.$inferSelect | undefined;
        if (explicitCode) {
          const [byCode] = await db
            .select()
            .from(players)
            .where(eq(players.code, explicitCode))
            .limit(1);
          existing = byCode;
        }
        if (!existing && item.studentId) {
          const [byMssv] = await db
            .select()
            .from(players)
            .where(eq(players.studentId, item.studentId))
            .limit(1);
          existing = byMssv;
        }
        if (!existing && normalizedEmail) {
          const [byEmail] = await db
            .select()
            .from(players)
            .where(ilike(players.email, normalizedEmail))
            .limit(1);
          existing = byEmail;
        }

        if (existing) {
          await db
            .update(players)
            .set({
              fullName: item.fullName,
              email: normalizedEmail,
              studentId: item.studentId,
              faculty: item.faculty,
              major: item.major,
              elo: item.elo !== null ? item.elo : existing.elo,
              updatedAt: new Date(),
            })
            .where(eq(players.id, existing.id));
          updated += 1;
        } else {
          const newCode = explicitCode || (await generateNextPlayerCode(reservedCodes));
          reservedCodes.add(newCode);
          await db.insert(players).values({
            code: newCode,
            fullName: item.fullName,
            email: normalizedEmail,
            studentId: item.studentId,
            faculty: item.faculty,
            major: item.major,
            elo: item.elo,
            isActive: true,
          });
          created += 1;
        }
      } catch (rowErr) {
        console.error('Import row error:', item.fullName, rowErr);
        errors.push(`Không thể xử lý kỳ thủ ${item.fullName}`);
      }
    }

    res.json({ created, updated, errors });
  } catch (error) {
    console.error('Failed to import players:', error);
    res.status(500).json({ error: 'Nhập danh sách Excel thất bại.' });
  }
});

app.put('/api/players/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID kỳ thủ không hợp lệ.' });
    return;
  }
  const parsed = playerCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dữ liệu không hợp lệ.' });
    return;
  }
  const data = parsed.data;
  if (!data.code?.trim()) {
    res.status(400).json({ error: 'Vui lòng nhập mã kỳ thủ.' });
    return;
  }
  try {
    const [updated] = await db
      .update(players)
      .set({
        code: data.code.trim().toUpperCase(),
        fullName: data.fullName,
        email: data.email.toLowerCase(),
        studentId: data.studentId,
        faculty: data.faculty,
        major: data.major,
        elo: data.elo,
        updatedAt: new Date(),
      })
      .where(eq(players.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy kỳ thủ.' });
      return;
    }
    res.json({ player: updated });
  } catch (error: unknown) {
    const pgErr = error as { code?: string; cause?: { code?: string } };
    if (pgErr.code === '23505' || pgErr.cause?.code === '23505') {
      res.status(409).json({ error: `Mã kỳ thủ "${data.code.trim().toUpperCase()}" đã tồn tại.` });
      return;
    }
    console.error('Failed to update player:', error);
    res.status(500).json({ error: 'Không thể cập nhật thông tin kỳ thủ.' });
  }
});

app.patch('/api/players/:id/status', requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID kỳ thủ không hợp lệ.' });
    return;
  }
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Trạng thái không hợp lệ.' });
    return;
  }
  try {
    const [updated] = await db
      .update(players)
      .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
      .where(eq(players.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy kỳ thủ.' });
      return;
    }
    res.json({ player: updated });
  } catch (error) {
    console.error('Failed to toggle player status:', error);
    res.status(500).json({ error: 'Không thể cập nhật trạng thái kỳ thủ.' });
  }
});

app.delete('/api/players/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID kỳ thủ không hợp lệ.' });
    return;
  }
  try {
    const participated = await db
      .select({ id: tournamentPlayers.id })
      .from(tournamentPlayers)
      .where(eq(tournamentPlayers.playerId, id))
      .limit(1);

    if (participated.length > 0) {
      res.status(409).json({
        error:
          'Kỳ thủ đã có lịch sử tham gia giải đấu. Vui lòng sử dụng chức năng "Vô hiệu hóa" để bảo toàn lịch sử giải.',
      });
      return;
    }

    const [deleted] = await db.delete(players).where(eq(players.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Không tìm thấy kỳ thủ.' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to delete player:', error);
    res.status(500).json({ error: 'Không thể xóa kỳ thủ.' });
  }
});

// ========================
// TOURNAMENTS ROUTES
// ========================
app.get('/api/tournaments', async (_req: Request, res: Response) => {
  try {
    const list = await listTournamentsWithCounts();
    res.json({ tournaments: list });
  } catch (error) {
    console.error('Failed to load tournaments:', error);
    res.status(500).json({ error: 'Không thể tải danh sách giải đấu.' });
  }
});

app.get('/api/tournaments/:id', async (req: Request, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID giải đấu không hợp lệ.' });
    return;
  }
  try {
    const isAdmin = await isRequestAdmin(req);
    const detail = await getTournamentFullDetail(id, isAdmin, isAdmin);
    if (!detail) {
      res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
      return;
    }
    res.json(detail);
  } catch (error) {
    console.error('Failed to load tournament detail:', error);
    res.status(500).json({ error: 'Không thể tải chi tiết giải đấu.' });
  }
});

app.post('/api/tournaments', requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = tournamentCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Thông tin giải không hợp lệ.' });
    return;
  }
  const d = parsed.data;
  try {
    const [created] = await db
      .insert(tournaments)
      .values({
        name: d.name,
        date: d.date,
        expectedPlayers: d.expectedPlayers,
        totalRounds: d.totalRounds,
        currentRound: 0,
        format: d.format,
        round1Seeding: d.round1Seeding,
        tiebreakOrder: d.tiebreakOrder,
        byePoints: d.byePoints,
        notes: d.notes,
        status: 'draft',
        createdBy: req.appUser?.id ?? null,
      })
      .returning();
    res.status(201).json({ tournament: created });
  } catch (error) {
    console.error('Failed to create tournament:', error);
    res.status(500).json({ error: 'Không thể tạo giải đấu mới.' });
  }
});

app.put('/api/tournaments/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID giải đấu không hợp lệ.' });
    return;
  }
  const parsed = tournamentUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dữ liệu không hợp lệ.' });
    return;
  }
  try {
    const [existing] = await db.select().from(tournaments).where(eq(tournaments.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
      return;
    }

    const d = parsed.data;
    const [updated] = await db
      .update(tournaments)
      .set({
        name: d.name ?? existing.name,
        date: d.date ?? existing.date,
        expectedPlayers: d.expectedPlayers ?? existing.expectedPlayers,
        totalRounds: d.totalRounds ?? existing.totalRounds,
        format: d.format ?? existing.format,
        round1Seeding: d.round1Seeding ?? existing.round1Seeding,
        tiebreakOrder: d.tiebreakOrder ?? existing.tiebreakOrder,
        byePoints: d.byePoints ?? existing.byePoints,
        notes: d.notes ?? existing.notes,
        updatedAt: new Date(),
      })
      .where(eq(tournaments.id, id))
      .returning();

    // Recompute standings snapshots if tiebreak order or bye points changed
    await recomputeTournamentStandings(id);
    res.json({ tournament: updated });
  } catch (error) {
    console.error('Failed to update tournament:', error);
    res.status(500).json({ error: 'Không thể cập nhật giải đấu.' });
  }
});

app.delete('/api/tournaments/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveInt(req.params['id']);
  if (!id) {
    res.status(400).json({ error: 'ID giải đấu không hợp lệ.' });
    return;
  }
  try {
    const [deleted] = await db.delete(tournaments).where(eq(tournaments.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to delete tournament:', error);
    res.status(500).json({ error: 'Không thể xóa giải đấu.' });
  }
});

// ========================
// TOURNAMENT ROSTER ROUTES
// ========================
app.post('/api/tournaments/:id/players', requireAdmin, async (req: AuthRequest, res: Response) => {
  const tournamentId = parsePositiveInt(req.params['id']);
  if (!tournamentId) {
    res.status(400).json({ error: 'ID giải đấu không hợp lệ.' });
    return;
  }
  const parsed = z.object({ playerIds: z.array(z.number().int().positive()).min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 kỳ thủ.' });
    return;
  }
  try {
    const values = parsed.data.playerIds.map((playerId) => ({
      tournamentId,
      playerId,
      withdrawn: false,
    }));
    await db.insert(tournamentPlayers).values(values).onConflictDoNothing();
    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('Failed to add players to tournament:', error);
    res.status(500).json({ error: 'Không thể thêm kỳ thủ vào giải đấu.' });
  }
});

app.delete(
  '/api/tournaments/:id/players/:playerId',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const playerId = parsePositiveInt(req.params['playerId']);
    if (!tournamentId || !playerId) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    try {
      const existingMatch = await db
        .select({ id: matches.id })
        .from(matches)
        .where(
          and(
            eq(matches.tournamentId, tournamentId),
            or(eq(matches.whitePlayerId, playerId), eq(matches.blackPlayerId, playerId)),
          ),
        )
        .limit(1);

      if (existingMatch.length > 0) {
        res.status(409).json({
          error:
            'Kỳ thủ đã có cặp đấu trong giải này. Vui lòng chọn "Rút khỏi giải" để không ghép cặp ở các vòng tiếp theo.',
        });
        return;
      }

      await db
        .delete(tournamentPlayers)
        .where(
          and(
            eq(tournamentPlayers.tournamentId, tournamentId),
            eq(tournamentPlayers.playerId, playerId),
          ),
        );
      res.json({ ok: true });
    } catch (error) {
      console.error('Failed to remove player from tournament:', error);
      res.status(500).json({ error: 'Không thể xóa kỳ thủ khỏi giải đấu.' });
    }
  },
);

app.patch(
  '/api/tournaments/:id/players/:playerId/withdraw',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const playerId = parsePositiveInt(req.params['playerId']);
    if (!tournamentId || !playerId) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    const parsed = z.object({ withdrawn: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Trạng thái rút lui không hợp lệ.' });
      return;
    }
    try {
      const [t] = await db
        .select({ currentRound: tournaments.currentRound })
        .from(tournaments)
        .where(eq(tournaments.id, tournamentId))
        .limit(1);
      if (!t) {
        res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
        return;
      }
      await db
        .update(tournamentPlayers)
        .set({
          withdrawn: parsed.data.withdrawn,
          withdrawnAfterRound: parsed.data.withdrawn ? t.currentRound : null,
        })
        .where(
          and(
            eq(tournamentPlayers.tournamentId, tournamentId),
            eq(tournamentPlayers.playerId, playerId),
          ),
        );
      await recomputeTournamentStandings(tournamentId);
      res.json({ ok: true });
    } catch (error) {
      console.error('Failed to update withdraw status:', error);
      res.status(500).json({ error: 'Không thể cập nhật trạng thái rút lui.' });
    }
  },
);

// ========================
// PAIRING & ROUNDS ROUTES
// ========================
app.post(
  '/api/tournaments/:id/rounds/generate',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    if (!tournamentId) {
      res.status(400).json({ error: 'ID giải đấu không hợp lệ.' });
      return;
    }
    const opts = z
      .object({
        round1Seeding: z.enum(['elo', 'random']).optional(),
        format: z.enum(['swiss_dutch', 'swiss_standard']).optional(),
      })
      .safeParse(req.body ?? {});

    try {
      const [tournament] = await db
        .select()
        .from(tournaments)
        .where(eq(tournaments.id, tournamentId))
        .limit(1);
      if (!tournament) {
        res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
        return;
      }

      const nextRoundNumber = tournament.currentRound + 1;
      if (nextRoundNumber > tournament.totalRounds) {
        res.status(400).json({
          error: `Giải đấu đã đạt đủ tổng số vòng (${tournament.totalRounds} vòng).`,
        });
        return;
      }

      // Check previous published round is completed (no pending results)
      if (tournament.currentRound > 0) {
        const prevPending = await db
          .select({ id: matches.id })
          .from(matches)
          .where(
            and(
              eq(matches.tournamentId, tournamentId),
              eq(matches.roundNumber, tournament.currentRound),
              eq(matches.result, 'pending'),
            ),
          )
          .limit(1);

        if (prevPending.length > 0) {
          res.status(400).json({
            error: `Vòng ${tournament.currentRound} vẫn còn trận chưa nhập kết quả. Vui lòng hoàn tất kết quả trước khi bốc thăm vòng ${nextRoundNumber}.`,
          });
          return;
        }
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

      const activeCount = tpRows.filter((p) => !p.withdrawn).length;
      if (activeCount < 2) {
        res.status(400).json({
          error: 'Cần ít nhất 2 kỳ thủ đang hoạt động để tiến hành bốc thăm.',
        });
        return;
      }

      const prevMatchRows = await db
        .select()
        .from(matches)
        .where(
          and(
            eq(matches.tournamentId, tournamentId),
            sql`${matches.roundNumber} < ${nextRoundNumber}`,
          ),
        );

      const swissPlayers: SwissPlayerInput[] = tpRows.map((r) => ({
        playerId: r.playerId,
        code: r.code,
        fullName: r.fullName,
        elo: r.elo,
        seedNumber: r.seedNumber,
        withdrawn: r.withdrawn,
        withdrawnAfterRound: r.withdrawnAfterRound,
      }));

      const prevMatches: SwissMatchInput[] = prevMatchRows.map((m) => ({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        whitePlayerId: m.whitePlayerId,
        blackPlayerId: m.blackPlayerId,
        isBye: m.isBye,
        result: m.result as MatchResult,
      }));

      const chosenFormat = (opts.success && opts.data.format
        ? opts.data.format
        : tournament.format) as TournamentFormat;
      const chosenSeeding = (opts.success && opts.data.round1Seeding
        ? opts.data.round1Seeding
        : tournament.round1Seeding) as Round1Seeding;

      const result = generateSwissPairings({
        players: swissPlayers,
        previousMatches: prevMatches,
        roundNumber: nextRoundNumber,
        format: chosenFormat,
        round1Seeding: chosenSeeding,
        byePoints: tournament.byePoints ?? 1,
      });

      // Remove existing draft for this round if re-rolling preview
      await db
        .delete(rounds)
        .where(
          and(
            eq(rounds.tournamentId, tournamentId),
            eq(rounds.roundNumber, nextRoundNumber),
            eq(rounds.status, 'draft'),
          ),
        );

      const [draftRound] = await db
        .insert(rounds)
        .values({
          tournamentId,
          roundNumber: nextRoundNumber,
          status: 'draft',
        })
        .returning();

      if (result.pairings.length > 0) {
        await db.insert(matches).values(
          result.pairings.map((p) => ({
            tournamentId,
            roundId: draftRound.id,
            roundNumber: nextRoundNumber,
            boardNumber: p.boardNumber,
            whitePlayerId: p.whitePlayerId,
            blackPlayerId: p.blackPlayerId,
            isBye: p.isBye,
            result: p.result,
            notes: '',
          })),
        );
      }

      // Persist round 1 seeding order immediately if round 1 draft is created
      if (nextRoundNumber === 1 && result.assignedSeeds.length > 0) {
        for (const s of result.assignedSeeds) {
          await db
            .update(tournamentPlayers)
            .set({ seedNumber: s.seedNumber })
            .where(
              and(
                eq(tournamentPlayers.tournamentId, tournamentId),
                eq(tournamentPlayers.playerId, s.playerId),
              ),
            );
        }
        await db
          .update(tournaments)
          .set({ round1Seeding: chosenSeeding, format: chosenFormat, updatedAt: new Date() })
          .where(eq(tournaments.id, tournamentId));
      }

      res.status(201).json({
        roundNumber: nextRoundNumber,
        warnings: result.warnings,
        stats: result.stats,
      });
    } catch (error) {
      console.error('Failed to generate pairings:', error);
      res.status(500).json({ error: 'Không thể tạo cặp đấu. Vui lòng thử lại.' });
    }
  },
);

app.post(
  '/api/tournaments/:id/rounds/:roundNumber/swap-colors/:matchId',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const roundNumber = parsePositiveInt(req.params['roundNumber']);
    const matchId = parsePositiveInt(req.params['matchId']);
    if (!tournamentId || !roundNumber || !matchId) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    try {
      const [round] = await db
        .select()
        .from(rounds)
        .where(
          and(
            eq(rounds.tournamentId, tournamentId),
            eq(rounds.roundNumber, roundNumber),
          ),
        )
        .limit(1);
      if (!round || round.status !== 'draft') {
        res.status(400).json({ error: 'Chỉ có thể đổi màu quân khi vòng đấu đang ở chế độ xem trước.' });
        return;
      }
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
      if (!m || m.isBye || m.roundId !== round.id) {
        res.status(404).json({ error: 'Không tìm thấy bàn đấu hợp lệ.' });
        return;
      }
      await db
        .update(matches)
        .set({
          whitePlayerId: m.blackPlayerId,
          blackPlayerId: m.whitePlayerId,
          updatedAt: new Date(),
        })
        .where(eq(matches.id, m.id));
      res.json({ ok: true });
    } catch (error) {
      console.error('Failed to swap colors:', error);
      res.status(500).json({ error: 'Không thể đổi màu quân.' });
    }
  },
);

app.post(
  '/api/tournaments/:id/rounds/:roundNumber/confirm',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const roundNumber = parsePositiveInt(req.params['roundNumber']);
    if (!tournamentId || !roundNumber) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    try {
      const [round] = await db
        .select()
        .from(rounds)
        .where(
          and(
            eq(rounds.tournamentId, tournamentId),
            eq(rounds.roundNumber, roundNumber),
            eq(rounds.status, 'draft'),
          ),
        )
        .limit(1);
      if (!round) {
        res.status(404).json({ error: 'Không tìm thấy bản nháp cặp đấu cho vòng này.' });
        return;
      }

      await db
        .update(rounds)
        .set({ status: 'published', publishedAt: new Date() })
        .where(eq(rounds.id, round.id));

      await recomputeTournamentStandings(tournamentId);
      res.json({ ok: true });
    } catch (error) {
      console.error('Failed to confirm round:', error);
      res.status(500).json({ error: 'Không thể công bố cặp đấu.' });
    }
  },
);

app.delete(
  '/api/tournaments/:id/rounds/:roundNumber/draft',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const roundNumber = parsePositiveInt(req.params['roundNumber']);
    if (!tournamentId || !roundNumber) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    try {
      await db
        .delete(rounds)
        .where(
          and(
            eq(rounds.tournamentId, tournamentId),
            eq(rounds.roundNumber, roundNumber),
            eq(rounds.status, 'draft'),
          ),
        );
      res.json({ ok: true });
    } catch (error) {
      console.error('Failed to discard draft round:', error);
      res.status(500).json({ error: 'Không thể hủy bản nháp.' });
    }
  },
);

// ========================
// MATCH RESULTS ROUTES
// ========================
app.patch(
  '/api/tournaments/:id/matches/:matchId',
  requireAdmin,
  async (req: AuthRequest, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const matchId = parsePositiveInt(req.params['matchId']);
    if (!tournamentId || !matchId) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    const parsed = matchResultSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Kết quả không hợp lệ.' });
      return;
    }
    try {
      const [m] = await db
        .select()
        .from(matches)
        .where(and(eq(matches.id, matchId), eq(matches.tournamentId, tournamentId)))
        .limit(1);
      if (!m) {
        res.status(404).json({ error: 'Không tìm thấy trận đấu.' });
        return;
      }
      if (m.isBye && parsed.data.result !== 'bye') {
        res.status(400).json({ error: 'Không thể thay đổi kết quả lượt miễn đấu (Bye).' });
        return;
      }

      await db
        .update(matches)
        .set({
          result: parsed.data.result,
          notes: parsed.data.notes ?? m.notes,
          updatedAt: new Date(),
        })
        .where(eq(matches.id, m.id));

      const standings = await recomputeTournamentStandings(tournamentId);
      res.json({ ok: true, standings });
    } catch (error) {
      console.error('Failed to update match result:', error);
      res.status(500).json({ error: 'Không thể cập nhật kết quả trận đấu.' });
    }
  },
);

app.get(
  '/api/tournaments/:id/players/:playerId/history',
  async (req: Request, res: Response) => {
    const tournamentId = parsePositiveInt(req.params['id']);
    const playerId = parsePositiveInt(req.params['playerId']);
    if (!tournamentId || !playerId) {
      res.status(400).json({ error: 'Tham số không hợp lệ.' });
      return;
    }
    try {
      const [t] = await db
        .select({ byePoints: tournaments.byePoints })
        .from(tournaments)
        .where(eq(tournaments.id, tournamentId))
        .limit(1);
      if (!t) {
        res.status(404).json({ error: 'Không tìm thấy giải đấu.' });
        return;
      }
      const tpRows = await db
        .select({
          playerId: players.id,
          code: players.code,
          fullName: players.fullName,
          elo: players.elo,
          seedNumber: tournamentPlayers.seedNumber,
          withdrawn: tournamentPlayers.withdrawn,
        })
        .from(tournamentPlayers)
        .innerJoin(players, eq(tournamentPlayers.playerId, players.id))
        .where(eq(tournamentPlayers.tournamentId, tournamentId));

      const playerMap = new Map<number, SwissPlayerInput>(tpRows.map((p) => [p.playerId, p]));

      const publishedRounds = await db
        .select({ roundNumber: rounds.roundNumber })
        .from(rounds)
        .where(and(eq(rounds.tournamentId, tournamentId), inArray(rounds.status, ['published', 'completed'])));
      const pubSet = new Set(publishedRounds.map((r) => r.roundNumber));

      const matchRows = await db
        .select()
        .from(matches)
        .where(eq(matches.tournamentId, tournamentId));

      const filtered: SwissMatchInput[] = matchRows
        .filter((m) => pubSet.has(m.roundNumber))
        .map((m) => ({
          roundNumber: m.roundNumber,
          boardNumber: m.boardNumber,
          whitePlayerId: m.whitePlayerId,
          blackPlayerId: m.blackPlayerId,
          isBye: m.isBye,
          result: m.result as MatchResult,
        }));

      const history = buildPlayerHistory(playerId, filtered, playerMap, t.byePoints ?? 1);
      res.json({ history });
    } catch (error) {
      console.error('Failed to load player match history:', error);
      res.status(500).json({ error: 'Không thể tải lịch sử thi đấu.' });
    }
  },
);

// ========================
// VITE MIDDLEWARE & STATIC
// ========================
const isProduction = process.env['NODE_ENV'] === 'production';
const PORT = Number(process.env['PORT'] ?? 3000);

async function startServer() {
  if (isProduction) {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`USSH CHESS CLUB server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
