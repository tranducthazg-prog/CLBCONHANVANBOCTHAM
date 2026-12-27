import { getApps, getApp, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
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
  type Round1Seeding,
  type RoundDTO,
  type RoundStatus,
  type StandingRow,
  type TiebreakCriterion,
  type TournamentDTO,
  type TournamentFormat,
  type TournamentPlayerDTO,
  type TournamentStatus,
  type UserRole,
} from '../shared/types.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const firestoreDb: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const authInstance = getAuth(app);

let connectionTested = false;
async function testConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: authInstance.currentUser?.uid,
      email: authInstance.currentUser?.email,
      emailVerified: authInstance.currentUser?.emailVerified,
      isAnonymous: authInstance.currentUser?.isAnonymous,
      tenantId: authInstance.currentUser?.tenantId,
      providerInfo:
        authInstance.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isStaticGitHubPages(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    import.meta.env.VITE_STATIC_MODE === 'true' ||
    window.location.hostname.endsWith('.github.io')
  );
}

/** Deterministic, collision-free bijection matching firestore.rules `emailToDocId`. */
export function emailToDocId(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/_/g, '_u')
    .replace(/@/g, '_a')
    .replace(/\./g, '_d')
    .replace(/\+/g, '_p')
    .replace(/-/g, '_h');
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function parseBody<T>(init?: RequestInit): T {
  if (!init?.body || typeof init.body !== 'string') return {} as T;
  return JSON.parse(init.body) as T;
}

function tsToIso(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function tsToNullableIso(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function sanitizeCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 40);
}

function clampStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function stripUndefined<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (obj !== null && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return obj;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function formatErrorForResponse(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('permission-denied') || raw.includes('Missing or insufficient permissions')) {
    return {
      status: 403,
      message: 'Tài khoản của bạn không có quyền thực hiện thao tác này trên dữ liệu chung.',
    };
  }
  if (raw.includes('Quota exceeded')) {
    return {
      status: 429,
      message: 'Đã chạm hạn mức truy cập dữ liệu miễn phí trong ngày. Vui lòng thử lại vào ngày mai.',
    };
  }
  return {
    status: 500,
    message: 'Không thể đồng bộ dữ liệu Firebase Firestore. Vui lòng thử lại.',
  };
}

interface AuthEmailRecord {
  id: number;
  email: string;
  role: UserRole;
  addedAt: string;
}

interface FirestoreTournamentDoc {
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
  createdAt: Timestamp | string;
  updatedAt: Timestamp | string;
}

interface FirestorePlayerPublicDoc {
  id: number;
  code: string;
  fullName: string;
  faculty: string | null;
  major: string | null;
  elo: number | null;
  isActive: boolean;
  createdAt: Timestamp | string;
  updatedAt: Timestamp | string;
}

interface FirestorePlayerContactDoc {
  playerId: number;
  email: string | null;
  studentId: string | null;
  updatedAt: Timestamp | string;
}

interface FirestoreParticipantDoc {
  id: number;
  tournamentId: number;
  playerId: number;
  seedNumber: number | null;
  withdrawn: boolean;
  withdrawnAfterRound: number | null;
}

interface FirestoreRoundDoc {
  id: number;
  tournamentId: number;
  roundNumber: number;
  status: RoundStatus;
  publishedAt: Timestamp | string | null;
}

interface FirestoreMatchDoc {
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
  isPublished: boolean;
}

async function allocateIds(count: number): Promise<number[]> {
  if (count <= 0) return [];
  const counterRef = doc(firestoreDb, 'meta', 'counters');
  try {
    const startId = await runTransaction(firestoreDb, async (tx) => {
      const snap = await tx.get(counterRef);
      if (!snap.exists()) {
        tx.set(counterRef, {
          nextId: 1 + count,
          updatedAt: serverTimestamp(),
        });
        return 1;
      }
      const current = Number(snap.data().nextId ?? 1);
      const next = current + count;
      tx.update(counterRef, {
        nextId: next,
        updatedAt: serverTimestamp(),
      });
      return current;
    });
    return Array.from({ length: count }, (_, i) => startId + i);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'meta/counters');
  }
}

async function resolveCallerRole(
  clientAuthUser?: { uid: string; email: string | null; displayName: string | null } | null,
): Promise<{
  email: string;
  isPrimaryAdmin: boolean;
  role: UserRole | null;
}> {
  const email = (clientAuthUser?.email ?? '').trim().toLowerCase();
  const primaryEmail = PRIMARY_ADMIN_EMAIL.toLowerCase();
  if (!email) return { email: '', isPrimaryAdmin: false, role: null };
  if (email === primaryEmail) {
    return { email, isPrimaryAdmin: true, role: 'admin' };
  }
  const key = emailToDocId(email);
  const path = `authorizedEmails/${key}`;
  try {
    const snap = await getDoc(doc(firestoreDb, 'authorizedEmails', key));
    if (!snap.exists()) {
      return { email, isPrimaryAdmin: false, role: null };
    }
    const data = snap.data() as { role?: unknown };
    return {
      email,
      isPrimaryAdmin: false,
      role: data.role === 'admin' ? 'admin' : 'viewer',
    };
  } catch (error) {
    console.warn('Failed to verify role from Firestore:', path, error);
    return { email, isPrimaryAdmin: false, role: null };
  }
}

async function ensurePrimaryAdminDoc(): Promise<void> {
  const primaryEmail = PRIMARY_ADMIN_EMAIL.toLowerCase();
  const key = emailToDocId(primaryEmail);
  const ref = doc(firestoreDb, 'authorizedEmails', key);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      id: 1,
      email: primaryEmail,
      role: 'admin',
      addedAt: serverTimestamp(),
    });
  }
}

async function fetchPublicPlayers(): Promise<FirestorePlayerPublicDoc[]> {
  const path = 'players';
  try {
    const snap = await getDocs(query(collection(firestoreDb, path), limit(1000)));
    return snap.docs.map((d) => d.data() as FirestorePlayerPublicDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchPlayerContactsMap(): Promise<Map<number, FirestorePlayerContactDoc>> {
  const path = 'playerContacts';
  try {
    const snap = await getDocs(query(collection(firestoreDb, path), limit(1000)));
    const map = new Map<number, FirestorePlayerContactDoc>();
    for (const d of snap.docs) {
      const row = d.data() as FirestorePlayerContactDoc;
      map.set(row.playerId, row);
    }
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchTournamentsRaw(): Promise<FirestoreTournamentDoc[]> {
  const path = 'tournaments';
  try {
    const snap = await getDocs(query(collection(firestoreDb, path), limit(200)));
    return snap.docs.map((d) => d.data() as FirestoreTournamentDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchParticipantsRaw(tid: number): Promise<FirestoreParticipantDoc[]> {
  const path = `tournaments/${tid}/participants`;
  try {
    const snap = await getDocs(query(collection(firestoreDb, path), limit(1000)));
    return snap.docs.map((d) => d.data() as FirestoreParticipantDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchRoundsRaw(tid: number, isAdmin: boolean): Promise<FirestoreRoundDoc[]> {
  const path = `tournaments/${tid}/rounds`;
  try {
    const q = isAdmin
      ? query(collection(firestoreDb, path), limit(30))
      : query(
          collection(firestoreDb, path),
          where('status', 'in', ['published', 'completed']),
          limit(30),
        );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as FirestoreRoundDoc)
      .sort((a, b) => a.roundNumber - b.roundNumber);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchMatchesRaw(tid: number, isAdmin: boolean): Promise<FirestoreMatchDoc[]> {
  const path = `tournaments/${tid}/matches`;
  try {
    const q = isAdmin
      ? query(collection(firestoreDb, path), limit(2000))
      : query(collection(firestoreDb, path), where('isPublished', '==', true), limit(2000));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as FirestoreMatchDoc)
      .sort((a, b) => a.roundNumber - b.roundNumber || a.boardNumber - b.boardNumber);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function nextPlayerCodeFromExisting(existingCodes: Set<string>): string {
  let maxNum = 0;
  for (const raw of existingCodes) {
    const m = /^USSH(\d+)$/i.exec(raw.trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let candidate = '';
  do {
    maxNum += 1;
    candidate = `USSH${String(maxNum).padStart(3, '0')}`;
  } while (existingCodes.has(candidate));
  existingCodes.add(candidate);
  return candidate;
}

async function recomputeFirestoreStandings(tid: number): Promise<StandingRow[]> {
  const tRef = doc(firestoreDb, 'tournaments', String(tid));
  const tSnap = await getDoc(tRef);
  if (!tSnap.exists()) return [];
  const t = tSnap.data() as FirestoreTournamentDoc;

  const [playersList, participants, roundsList, matchesList] = await Promise.all([
    fetchPublicPlayers(),
    fetchParticipantsRaw(tid),
    fetchRoundsRaw(tid, true),
    fetchMatchesRaw(tid, true),
  ]);

  const playerMap = new Map(playersList.map((p) => [p.id, p]));
  const swissPlayers: SwissPlayerInput[] = [];
  for (const tp of participants) {
    const p = playerMap.get(tp.playerId);
    if (!p) continue;
    swissPlayers.push({
      playerId: p.id,
      code: p.code,
      fullName: p.fullName,
      elo: p.elo,
      seedNumber: tp.seedNumber,
      withdrawn: tp.withdrawn,
      withdrawnAfterRound: tp.withdrawnAfterRound ?? null,
    });
  }

  const publishedRounds = roundsList
    .filter((r) => r.status !== 'draft')
    .sort((a, b) => a.roundNumber - b.roundNumber);

  const batch = writeBatch(firestoreDb);
  let latest: StandingRow[] = [];
  const maxRound = publishedRounds.length > 0 ? Math.max(...publishedRounds.map((r) => r.roundNumber)) : 0;

  for (const r of publishedRounds) {
    const upToRound: SwissMatchInput[] = matchesList
      .filter((m) => m.roundNumber <= r.roundNumber && m.isPublished)
      .map((m) => ({
        roundNumber: m.roundNumber,
        boardNumber: m.boardNumber,
        whitePlayerId: m.whitePlayerId,
        blackPlayerId: m.blackPlayerId,
        isBye: m.isBye,
        result: m.result,
      }));
    const rows = stripUndefined(
      calculateStandings(swissPlayers, upToRound, t.tiebreakOrder, t.byePoints),
    );
    batch.set(doc(firestoreDb, 'tournaments', String(tid), 'standings', String(r.roundNumber)), {
      tournamentId: tid,
      roundNumber: r.roundNumber,
      rows,
      computedAt: serverTimestamp(),
    });

    const roundMatches = matchesList.filter((m) => m.roundNumber === r.roundNumber);
    const roundDone =
      roundMatches.length > 0 && roundMatches.every((m) => m.isBye || m.result !== 'pending');
    const desiredStatus: RoundStatus = roundDone ? 'completed' : 'published';
    if (r.status !== desiredStatus) {
      batch.update(doc(firestoreDb, 'tournaments', String(tid), 'rounds', String(r.roundNumber)), {
        status: desiredStatus,
      });
    }

    if (r.roundNumber === maxRound) latest = rows;
  }

  const allCompleted =
    maxRound >= t.totalRounds &&
    publishedRounds.every((r) => {
      const rMatches = matchesList.filter((m) => m.roundNumber === r.roundNumber);
      return rMatches.length > 0 && rMatches.every((m) => m.isBye || m.result !== 'pending');
    });

  const nextStatus: TournamentStatus =
    maxRound === 0 ? 'draft' : allCompleted ? 'completed' : 'ongoing';

  batch.update(tRef, {
    currentRound: maxRound,
    status: nextStatus,
    updatedAt: serverTimestamp(),
  });

  await batch.commit();
  return latest;
}

export async function handleFirestoreApiRequest(
  input: string,
  init: RequestInit = {},
  clientAuthUser?: { uid: string; email: string | null; displayName: string | null } | null,
): Promise<Response> {
  void testConnection();

  try {
    const url = new URL(input, window.location.origin);
    const path = url.pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    const primaryEmail = PRIMARY_ADMIN_EMAIL.toLowerCase();

    const caller = await resolveCallerRole(clientAuthUser);
    const isAdmin = caller.role === 'admin';

    // ========================
    // AUTH
    // ========================
    if (path === '/api/auth/me' && method === 'GET') {
      if (!caller.email) {
        return jsonRes({ error: 'Vui lòng đăng nhập bằng tài khoản Google / Gmail.' }, 401);
      }
      if (!caller.role) {
        return jsonRes(
          {
            error: `Email "${caller.email}" chưa được tài khoản chính (${primaryEmail}) cấp quyền đăng nhập. Vui lòng liên hệ Ban tổ chức để được thêm vào danh sách.`,
          },
          403,
        );
      }
      if (caller.isPrimaryAdmin) {
        void ensurePrimaryAdminDoc().catch(() => {});
      }
      return jsonRes({
        user: {
          id: 1,
          uid: clientAuthUser!.uid,
          email: caller.email,
          displayName: clientAuthUser?.displayName || caller.email.split('@')[0],
          role: caller.role,
          isPrimaryAdmin: caller.isPrimaryAdmin,
        },
      });
    }

    // ========================
    // AUTHORIZED EMAILS (Primary Admin only)
    // ========================
    if (path === '/api/admin/emails') {
      if (!caller.isPrimaryAdmin) {
        return jsonRes(
          { error: `Chỉ tài khoản chính (${primaryEmail}) mới có quyền quản lý danh sách này.` },
          403,
        );
      }
      if (method === 'GET') {
        await ensurePrimaryAdminDoc();
        const snap = await getDocs(query(collection(firestoreDb, 'authorizedEmails'), limit(500)));
        const admins: AuthEmailRecord[] = snap.docs
          .map((d) => {
            const data = d.data();
            const role: UserRole = data.role === 'viewer' ? 'viewer' : 'admin';
            return {
              id: Number(data.id),
              email: String(data.email),
              role,
              addedAt: tsToIso(data.addedAt),
            };
          })
          .sort((a, b) => a.email.localeCompare(b.email));
        return jsonRes({ admins, primaryEmail });
      }
      if (method === 'POST') {
        const { email, role } = parseBody<{ email: string; role?: UserRole }>(init);
        const normalized = (email || '').trim().toLowerCase();
        if (
          !normalized ||
          normalized.length > 160 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
        ) {
          return jsonRes({ error: 'Gmail / Email không hợp lệ.' }, 400);
        }
        const nextRole: UserRole =
          normalized === primaryEmail ? 'admin' : role === 'viewer' ? 'viewer' : 'admin';
        const key = emailToDocId(normalized);
        const ref = doc(firestoreDb, 'authorizedEmails', key);
        const existing = await getDoc(ref);
        if (existing.exists()) {
          await updateDoc(ref, { role: nextRole });
          const data = existing.data();
          return jsonRes(
            {
              admin: {
                id: Number(data.id),
                email: normalized,
                role: nextRole,
                addedAt: tsToIso(data.addedAt),
              },
            },
            201,
          );
        }
        const [newId] = await allocateIds(1);
        const numericId = newId === 1 ? (await allocateIds(1))[0] : newId;
        await setDoc(ref, {
          id: numericId,
          email: normalized,
          role: nextRole,
          addedAt: serverTimestamp(),
        });
        return jsonRes(
          {
            admin: {
              id: numericId,
              email: normalized,
              role: nextRole,
              addedAt: new Date().toISOString(),
            },
          },
          201,
        );
      }
    }

    const adminDelMatch = /^\/api\/admin\/emails\/(\d+)$/.exec(path);
    if (adminDelMatch && method === 'DELETE') {
      if (!caller.isPrimaryAdmin) {
        return jsonRes(
          { error: `Chỉ tài khoản chính (${primaryEmail}) mới có quyền thu hồi quyền.` },
          403,
        );
      }
      const targetId = Number(adminDelMatch[1]);
      const snap = await getDocs(
        query(collection(firestoreDb, 'authorizedEmails'), where('id', '==', targetId), limit(1)),
      );
      if (snap.empty) {
        return jsonRes({ ok: true });
      }
      const targetDoc = snap.docs[0];
      if (String(targetDoc.data().email ?? '').toLowerCase() === primaryEmail) {
        return jsonRes({ error: `Không thể xóa tài khoản chính (${primaryEmail}).` }, 400);
      }
      await deleteDoc(targetDoc.ref);
      return jsonRes({ ok: true });
    }

    // ========================
    // PLAYERS
    // ========================
    if (path === '/api/players' && method === 'GET') {
      const qText = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const includeInactive = url.searchParams.get('includeInactive') !== 'false';
      const [publicPlayers, contactsMap, tournamentsList] = await Promise.all([
        fetchPublicPlayers(),
        isAdmin ? fetchPlayerContactsMap() : Promise.resolve(new Map<number, FirestorePlayerContactDoc>()),
        fetchTournamentsRaw(),
      ]);

      // Count tournament participation per player (bounded read)
      const countMap = new Map<number, number>();
      await Promise.all(
        tournamentsList.map(async (t) => {
          const pRows = await fetchParticipantsRaw(t.id);
          for (const tp of pRows) {
            countMap.set(tp.playerId, (countMap.get(tp.playerId) ?? 0) + 1);
          }
        }),
      );

      const players: Array<PlayerDTO & { tournamentCount: number }> = publicPlayers
        .filter((p) => (includeInactive ? true : p.isActive))
        .map((p) => {
          const contact = contactsMap.get(p.id);
          return {
            id: p.id,
            code: p.code,
            fullName: p.fullName,
            email: isAdmin ? (contact?.email ?? null) : null,
            studentId: isAdmin ? (contact?.studentId ?? null) : null,
            faculty: p.faculty ?? null,
            major: p.major ?? null,
            elo: p.elo ?? null,
            isActive: p.isActive,
            createdAt: tsToIso(p.createdAt),
            tournamentCount: countMap.get(p.id) ?? 0,
          };
        })
        .filter((p) => {
          if (!qText) return true;
          return (
            p.fullName.toLowerCase().includes(qText) ||
            p.code.toLowerCase().includes(qText) ||
            (p.studentId ?? '').toLowerCase().includes(qText) ||
            (p.faculty ?? '').toLowerCase().includes(qText) ||
            (p.major ?? '').toLowerCase().includes(qText)
          );
        })
        .sort((a, b) => a.code.localeCompare(b.code));

      return jsonRes({ players });
    }

    if (path === '/api/players' && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền thêm kỳ thủ.' }, 403);
      const body = parseBody<Partial<PlayerDTO>>(init);
      const fullName = clampStr(body.fullName, 120);
      const email = clampStr(body.email, 160).toLowerCase();
      const studentId = clampStr(body.studentId, 40);
      const faculty = clampStr(body.faculty, 120);
      const major = clampStr(body.major, 120);
      if (fullName.length < 2 || !email || !studentId || !faculty || !major) {
        return jsonRes(
          { error: 'Vui lòng nhập đầy đủ Họ tên, Gmail/Email, MSSV, Khoa và Ngành.' },
          400,
        );
      }

      const existing = await fetchPublicPlayers();
      const codeSet = new Set(existing.map((p) => p.code.toUpperCase()));
      const requestedCode = body.code ? sanitizeCode(body.code) : '';
      const code = requestedCode || nextPlayerCodeFromExisting(codeSet);
      if (existing.some((p) => p.code.toUpperCase() === code)) {
        return jsonRes({ error: `Mã kỳ thủ "${code}" đã tồn tại.` }, 409);
      }
      const elo =
        body.elo !== null && body.elo !== undefined && String(body.elo) !== ''
          ? Math.min(4000, Math.max(0, Math.round(Number(body.elo))))
          : null;
      if (elo !== null && Number.isNaN(elo)) {
        return jsonRes({ error: 'Hệ số Elo không hợp lệ (0 - 4000).' }, 400);
      }

      const [id] = await allocateIds(1);
      const batch = writeBatch(firestoreDb);
      batch.set(doc(firestoreDb, 'players', String(id)), {
        id,
        code,
        fullName,
        faculty,
        major,
        elo,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(firestoreDb, 'playerContacts', String(id)), {
        playerId: id,
        email,
        studentId,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();

      return jsonRes(
        {
          player: {
            id,
            code,
            fullName,
            email,
            studentId,
            faculty,
            major,
            elo,
            isActive: true,
            createdAt: new Date().toISOString(),
          },
        },
        201,
      );
    }

    if (path === '/api/players/import' && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền nhập danh sách.' }, 403);
      const body = parseBody<{ players: Array<Partial<PlayerDTO>> }>(init);
      const rows = body.players ?? [];
      if (rows.length === 0) return jsonRes({ created: 0, updated: 0, errors: [] });

      const [existingPublic, contactsMap] = await Promise.all([
        fetchPublicPlayers(),
        fetchPlayerContactsMap(),
      ]);
      const codeSet = new Set(existingPublic.map((p) => p.code.toUpperCase()));
      const byCode = new Map(existingPublic.map((p) => [p.code.toUpperCase(), p]));
      const byStudentId = new Map<string, FirestorePlayerPublicDoc>();
      const byEmail = new Map<string, FirestorePlayerPublicDoc>();
      for (const p of existingPublic) {
        const c = contactsMap.get(p.id);
        if (c?.studentId) byStudentId.set(c.studentId.trim(), p);
        if (c?.email) byEmail.set(c.email.trim().toLowerCase(), p);
      }

      const toCreate: Array<{
        code: string;
        fullName: string;
        email: string;
        studentId: string;
        faculty: string;
        major: string;
        elo: number | null;
      }> = [];
      const toUpdate: Array<{
        id: number;
        code: string;
        fullName: string;
        email: string;
        studentId: string;
        faculty: string;
        major: string;
        elo: number | null;
        isActive: boolean;
      }> = [];

      for (const item of rows) {
        const fullName = clampStr(item.fullName, 120);
        const email = clampStr(item.email, 160).toLowerCase();
        const studentId = clampStr(item.studentId, 40);
        const faculty = clampStr(item.faculty, 120);
        const major = clampStr(item.major, 120);
        if (fullName.length < 2 || !email || !studentId || !faculty || !major) continue;

        const explicitCode = item.code ? sanitizeCode(item.code) : '';
        const elo =
          item.elo !== null && item.elo !== undefined && String(item.elo) !== ''
            ? Math.min(4000, Math.max(0, Math.round(Number(item.elo))))
            : null;
        const safeElo = elo !== null && Number.isNaN(elo) ? null : elo;

        const existingMatch =
          (explicitCode ? byCode.get(explicitCode) : undefined) ??
          byStudentId.get(studentId) ??
          byEmail.get(email);

        if (existingMatch) {
          toUpdate.push({
            id: existingMatch.id,
            code: explicitCode || existingMatch.code,
            fullName,
            email,
            studentId,
            faculty,
            major,
            elo: safeElo !== null ? safeElo : existingMatch.elo,
            isActive: existingMatch.isActive,
          });
        } else {
          const code = explicitCode || nextPlayerCodeFromExisting(codeSet);
          toCreate.push({ code, fullName, email, studentId, faculty, major, elo: safeElo });
          // Track within batch to prevent duplicates inside same Excel file
          const placeholder: FirestorePlayerPublicDoc = {
            id: -1,
            code,
            fullName,
            faculty,
            major,
            elo: safeElo,
            isActive: true,
            createdAt: '',
            updatedAt: '',
          };
          byCode.set(code, placeholder);
          byStudentId.set(studentId, placeholder);
          byEmail.set(email, placeholder);
        }
      }

      const newIds = await allocateIds(toCreate.length);
      type BatchOp = (batch: ReturnType<typeof writeBatch>) => void;
      const ops: BatchOp[] = [];

      toCreate.forEach((item, idx) => {
        const id = newIds[idx];
        ops.push((b) => {
          b.set(doc(firestoreDb, 'players', String(id)), {
            id,
            code: item.code,
            fullName: item.fullName,
            faculty: item.faculty,
            major: item.major,
            elo: item.elo,
            isActive: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          b.set(doc(firestoreDb, 'playerContacts', String(id)), {
            playerId: id,
            email: item.email,
            studentId: item.studentId,
            updatedAt: serverTimestamp(),
          });
        });
      });

      for (const item of toUpdate) {
        if (item.id <= 0) continue;
        ops.push((b) => {
          b.update(doc(firestoreDb, 'players', String(item.id)), {
            code: item.code,
            fullName: item.fullName,
            faculty: item.faculty,
            major: item.major,
            elo: item.elo,
            isActive: item.isActive,
            updatedAt: serverTimestamp(),
          });
          b.set(doc(firestoreDb, 'playerContacts', String(item.id)), {
            playerId: item.id,
            email: item.email,
            studentId: item.studentId,
            updatedAt: serverTimestamp(),
          });
        });
      }

      for (const chunk of chunkArray(ops, 180)) {
        const b = writeBatch(firestoreDb);
        for (const fn of chunk) fn(b);
        await b.commit();
      }

      return jsonRes({ created: toCreate.length, updated: toUpdate.length, errors: [] });
    }

    const playerTournMatch = /^\/api\/players\/(\d+)\/tournaments$/.exec(path);
    if (playerTournMatch && method === 'GET') {
      const pid = Number(playerTournMatch[1]);
      const tournamentsList = await fetchTournamentsRaw();
      const list: Array<{
        tournamentId: number;
        name: string;
        date: string;
        status: TournamentStatus;
        totalRounds: number;
        currentRound: number;
        withdrawn: boolean;
        rank: number | null;
        score: number | null;
      }> = [];
      await Promise.all(
        tournamentsList.map(async (t) => {
          const tpSnap = await getDoc(
            doc(firestoreDb, 'tournaments', String(t.id), 'participants', String(pid)),
          );
          if (!tpSnap.exists()) return;
          const tp = tpSnap.data() as FirestoreParticipantDoc;
          let rank: number | null = null;
          let score: number | null = null;
          if (t.currentRound > 0) {
            const stSnap = await getDoc(
              doc(firestoreDb, 'tournaments', String(t.id), 'standings', String(t.currentRound)),
            );
            if (stSnap.exists()) {
              const rows = (stSnap.data().rows ?? []) as StandingRow[];
              const row = rows.find((s) => s.playerId === pid);
              if (row) {
                rank = row.rank;
                score = row.score;
              }
            }
          }
          list.push({
            tournamentId: t.id,
            name: t.name,
            date: t.date,
            status: t.status,
            totalRounds: t.totalRounds,
            currentRound: t.currentRound,
            withdrawn: tp.withdrawn,
            rank,
            score,
          });
        }),
      );
      list.sort((a, b) => b.date.localeCompare(a.date));
      return jsonRes({ tournaments: list });
    }

    const playerStatusMatch = /^\/api\/players\/(\d+)\/status$/.exec(path);
    if (playerStatusMatch && method === 'PATCH') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền cập nhật trạng thái.' }, 403);
      const pid = Number(playerStatusMatch[1]);
      const { isActive } = parseBody<{ isActive: boolean }>(init);
      const ref = doc(firestoreDb, 'players', String(pid));
      const snap = await getDoc(ref);
      if (!snap.exists()) return jsonRes({ error: 'Không tìm thấy kỳ thủ.' }, 404);
      await updateDoc(ref, {
        isActive: Boolean(isActive),
        updatedAt: serverTimestamp(),
      });
      const data = snap.data() as FirestorePlayerPublicDoc;
      return jsonRes({
        player: {
          ...data,
          isActive: Boolean(isActive),
          email: null,
          studentId: null,
          createdAt: tsToIso(data.createdAt),
        },
      });
    }

    const playerByIdMatch = /^\/api\/players\/(\d+)$/.exec(path);
    if (playerByIdMatch) {
      const pid = Number(playerByIdMatch[1]);
      const ref = doc(firestoreDb, 'players', String(pid));
      if (method === 'PUT') {
        if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền sửa kỳ thủ.' }, 403);
        const snap = await getDoc(ref);
        if (!snap.exists()) return jsonRes({ error: 'Không tìm thấy kỳ thủ.' }, 404);
        const current = snap.data() as FirestorePlayerPublicDoc;
        const body = parseBody<Partial<PlayerDTO>>(init);
        const nextCodeVal = body.code ? sanitizeCode(body.code) : current.code;
        const existingAll = await fetchPublicPlayers();
        if (existingAll.some((x) => x.id !== pid && x.code.toUpperCase() === nextCodeVal)) {
          return jsonRes({ error: `Mã kỳ thủ "${nextCodeVal}" đã tồn tại.` }, 409);
        }
        const fullName = clampStr(body.fullName ?? current.fullName, 120);
        const faculty = clampStr(body.faculty ?? current.faculty ?? '', 120);
        const major = clampStr(body.major ?? current.major ?? '', 120);
        const email = clampStr(body.email ?? '', 160).toLowerCase();
        const studentId = clampStr(body.studentId ?? '', 40);
        const elo =
          body.elo !== null && body.elo !== undefined && String(body.elo) !== ''
            ? Math.min(4000, Math.max(0, Math.round(Number(body.elo))))
            : null;
        const batch = writeBatch(firestoreDb);
        batch.update(ref, {
          code: nextCodeVal,
          fullName,
          faculty,
          major,
          elo: elo !== null && Number.isNaN(elo) ? null : elo,
          updatedAt: serverTimestamp(),
        });
        if (email || studentId) {
          batch.set(doc(firestoreDb, 'playerContacts', String(pid)), {
            playerId: pid,
            email,
            studentId,
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        return jsonRes({
          player: {
            id: pid,
            code: nextCodeVal,
            fullName,
            email: email || null,
            studentId: studentId || null,
            faculty,
            major,
            elo,
            isActive: current.isActive,
            createdAt: tsToIso(current.createdAt),
          },
        });
      }
      if (method === 'DELETE') {
        if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền xóa kỳ thủ.' }, 403);
        const tournamentsList = await fetchTournamentsRaw();
        for (const t of tournamentsList) {
          const tpSnap = await getDoc(
            doc(firestoreDb, 'tournaments', String(t.id), 'participants', String(pid)),
          );
          if (tpSnap.exists()) {
            return jsonRes(
              { error: 'Kỳ thủ đã có lịch sử giải đấu. Vui lòng dùng nút "Vô hiệu hóa".' },
              409,
            );
          }
        }
        const batch = writeBatch(firestoreDb);
        batch.delete(ref);
        batch.delete(doc(firestoreDb, 'playerContacts', String(pid)));
        await batch.commit();
        return jsonRes({ ok: true });
      }
    }

    // ========================
    // TOURNAMENTS
    // ========================
    if (path === '/api/tournaments' && method === 'GET') {
      const tournamentsList = await fetchTournamentsRaw();
      const sorted = tournamentsList.sort(
        (a, b) => b.date.localeCompare(a.date) || b.id - a.id,
      );
      const result: TournamentDTO[] = await Promise.all(
        sorted.map(async (t) => {
          const [participants, roundsList] = await Promise.all([
            fetchParticipantsRaw(t.id),
            fetchRoundsRaw(t.id, isAdmin),
          ]);
          return {
            id: t.id,
            name: t.name,
            date: t.date,
            expectedPlayers: t.expectedPlayers,
            totalRounds: t.totalRounds,
            currentRound: t.currentRound,
            format: t.format,
            round1Seeding: t.round1Seeding,
            tiebreakOrder: t.tiebreakOrder,
            status: t.status,
            notes: t.notes,
            byePoints: t.byePoints,
            createdAt: tsToIso(t.createdAt),
            participantCount: participants.length,
            draftRoundNumber:
              roundsList.find((r) => r.status === 'draft')?.roundNumber ?? null,
          };
        }),
      );
      return jsonRes({ tournaments: result });
    }

    if (path === '/api/tournaments' && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền tạo giải đấu.' }, 403);
      const body = parseBody<Partial<TournamentDTO>>(init);
      const name = clampStr(body.name || 'Giải đấu mới', 160);
      if (name.length < 2) return jsonRes({ error: 'Vui lòng nhập tên giải đấu.' }, 400);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date ?? ''))
        ? String(body.date)
        : new Date().toISOString().slice(0, 10);
      const expectedPlayers = Math.min(512, Math.max(2, Math.round(Number(body.expectedPlayers ?? 16))));
      const totalRounds = Math.min(15, Math.max(1, Math.round(Number(body.totalRounds ?? 5))));
      const format: TournamentFormat = body.format === 'swiss_standard' ? 'swiss_standard' : 'swiss_dutch';
      const round1Seeding: Round1Seeding = body.round1Seeding === 'random' ? 'random' : 'elo';
      const tiebreakOrder =
        Array.isArray(body.tiebreakOrder) && body.tiebreakOrder.length > 0
          ? body.tiebreakOrder.slice(0, 5)
          : [...DEFAULT_TIEBREAK_ORDER];
      const byePoints = Math.min(1, Math.max(0, Number(body.byePoints ?? 1)));
      const notes = clampStr(body.notes ?? '', 1000);

      const [id] = await allocateIds(1);
      await setDoc(doc(firestoreDb, 'tournaments', String(id)), {
        id,
        name,
        date,
        expectedPlayers,
        totalRounds,
        currentRound: 0,
        format,
        round1Seeding,
        tiebreakOrder,
        status: 'draft',
        notes,
        byePoints,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return jsonRes(
        {
          tournament: {
            id,
            name,
            date,
            expectedPlayers,
            totalRounds,
            currentRound: 0,
            format,
            round1Seeding,
            tiebreakOrder,
            status: 'draft',
            notes,
            byePoints,
            createdAt: new Date().toISOString(),
            participantCount: 0,
            draftRoundNumber: null,
          },
        },
        201,
      );
    }

    const tDetailMatch = /^\/api\/tournaments\/(\d+)$/.exec(path);
    if (tDetailMatch) {
      const tid = Number(tDetailMatch[1]);
      const tRef = doc(firestoreDb, 'tournaments', String(tid));
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
      const t = tSnap.data() as FirestoreTournamentDoc;

      if (method === 'GET') {
        const [publicPlayers, contactsMap, tpRows, roundsRaw, matchesRaw, standingsSnap] =
          await Promise.all([
            fetchPublicPlayers(),
            isAdmin ? fetchPlayerContactsMap() : Promise.resolve(new Map<number, FirestorePlayerContactDoc>()),
            fetchParticipantsRaw(tid),
            fetchRoundsRaw(tid, isAdmin),
            fetchMatchesRaw(tid, isAdmin),
            getDocs(query(collection(firestoreDb, `tournaments/${tid}/standings`), limit(30))),
          ]);

        const playerMap = new Map(publicPlayers.map((p) => [p.id, p]));
        const participants: TournamentPlayerDTO[] = tpRows
          .map((tp) => {
            const p = playerMap.get(tp.playerId);
            if (!p) return null;
            const c = contactsMap.get(p.id);
            return {
              id: tp.id,
              tournamentId: tid,
              playerId: p.id,
              code: p.code,
              fullName: p.fullName,
              email: isAdmin ? (c?.email ?? null) : null,
              studentId: isAdmin ? (c?.studentId ?? null) : null,
              faculty: p.faculty ?? null,
              major: p.major ?? null,
              elo: p.elo ?? null,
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

        const rounds: RoundDTO[] = roundsRaw.map((r) => {
          const rMatches: MatchDTO[] = matchesRaw
            .filter((m) => m.roundNumber === r.roundNumber)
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
            publishedAt: tsToNullableIso(r.publishedAt),
            matches: rMatches,
          };
        });

        const standingsByRound: Record<number, StandingRow[]> = {};
        for (const d of standingsSnap.docs) {
          const data = d.data() as { roundNumber: number; rows: StandingRow[] };
          standingsByRound[data.roundNumber] = data.rows;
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
            id: t.id,
            name: t.name,
            date: t.date,
            expectedPlayers: t.expectedPlayers,
            totalRounds: t.totalRounds,
            currentRound: t.currentRound,
            format: t.format,
            round1Seeding: t.round1Seeding,
            tiebreakOrder: t.tiebreakOrder,
            status: t.status,
            notes: t.notes,
            byePoints: t.byePoints,
            createdAt: tsToIso(t.createdAt),
            participantCount: participants.length,
            draftRoundNumber: rounds.find((r) => r.status === 'draft')?.roundNumber ?? null,
          },
          participants,
          rounds,
          standings,
          standingsByRound,
        });
      }

      if (method === 'PUT') {
        if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền sửa giải đấu.' }, 403);
        const body = parseBody<Partial<TournamentDTO>>(init);
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (body.name !== undefined) patch.name = clampStr(body.name, 160);
        if (body.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(body.date)) patch.date = body.date;
        if (body.expectedPlayers !== undefined) {
          patch.expectedPlayers = Math.min(512, Math.max(2, Math.round(Number(body.expectedPlayers))));
        }
        if (body.totalRounds !== undefined) {
          patch.totalRounds = Math.min(15, Math.max(1, Math.round(Number(body.totalRounds))));
        }
        if (body.format !== undefined) {
          patch.format = body.format === 'swiss_standard' ? 'swiss_standard' : 'swiss_dutch';
        }
        if (body.round1Seeding !== undefined) {
          patch.round1Seeding = body.round1Seeding === 'random' ? 'random' : 'elo';
        }
        if (Array.isArray(body.tiebreakOrder) && body.tiebreakOrder.length > 0) {
          patch.tiebreakOrder = body.tiebreakOrder.slice(0, 5);
        }
        if (body.notes !== undefined) patch.notes = clampStr(body.notes, 1000);
        if (body.byePoints !== undefined) {
          patch.byePoints = Math.min(1, Math.max(0, Number(body.byePoints)));
        }
        await updateDoc(tRef, patch);
        await recomputeFirestoreStandings(tid);
        const updated = (await getDoc(tRef)).data() as FirestoreTournamentDoc;
        return jsonRes({
          tournament: {
            ...updated,
            createdAt: tsToIso(updated.createdAt),
          },
        });
      }

      if (method === 'DELETE') {
        if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền xóa giải đấu.' }, 403);
        const subCollections = ['participants', 'rounds', 'matches', 'standings'];
        const refsToDelete = [tRef];
        for (const sub of subCollections) {
          const snap = await getDocs(query(collection(firestoreDb, `tournaments/${tid}/${sub}`), limit(2000)));
          for (const d of snap.docs) refsToDelete.push(d.ref);
        }
        for (const chunk of chunkArray(refsToDelete.slice(1), 400)) {
          const b = writeBatch(firestoreDb);
          for (const r of chunk) b.delete(r);
          await b.commit();
        }
        await deleteDoc(tRef);
        return jsonRes({ ok: true });
      }
    }

    // ========================
    // ROSTER
    // ========================
    const tPlayersAddMatch = /^\/api\/tournaments\/(\d+)\/players$/.exec(path);
    if (tPlayersAddMatch && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền thêm kỳ thủ vào giải.' }, 403);
      const tid = Number(tPlayersAddMatch[1]);
      const { playerIds } = parseBody<{ playerIds: number[] }>(init);
      const uniqueIds = Array.from(new Set(playerIds ?? [])).filter((n) => Number.isInteger(n) && n > 0);
      const existing = await fetchParticipantsRaw(tid);
      const existingSet = new Set(existing.map((tp) => tp.playerId));
      const missing = uniqueIds.filter((pid) => !existingSet.has(pid));
      if (missing.length === 0) return jsonRes({ ok: true }, 201);
      const newIds = await allocateIds(missing.length);
      for (const chunk of chunkArray(missing.map((pid, i) => ({ pid, tpId: newIds[i] })), 400)) {
        const b = writeBatch(firestoreDb);
        for (const item of chunk) {
          b.set(doc(firestoreDb, 'tournaments', String(tid), 'participants', String(item.pid)), {
            id: item.tpId,
            tournamentId: tid,
            playerId: item.pid,
            seedNumber: null,
            withdrawn: false,
            withdrawnAfterRound: null,
          });
        }
        await b.commit();
      }
      return jsonRes({ ok: true }, 201);
    }

    const tWithdrawMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)\/withdraw$/.exec(path);
    if (tWithdrawMatch && method === 'PATCH') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền cập nhật.' }, 403);
      const tid = Number(tWithdrawMatch[1]);
      const pid = Number(tWithdrawMatch[2]);
      const { withdrawn } = parseBody<{ withdrawn: boolean }>(init);
      const tSnap = await getDoc(doc(firestoreDb, 'tournaments', String(tid)));
      if (!tSnap.exists()) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
      const t = tSnap.data() as FirestoreTournamentDoc;
      await updateDoc(doc(firestoreDb, 'tournaments', String(tid), 'participants', String(pid)), {
        withdrawn: Boolean(withdrawn),
        withdrawnAfterRound: withdrawn ? t.currentRound : null,
      });
      await recomputeFirestoreStandings(tid);
      return jsonRes({ ok: true });
    }

    const tPlayerDelMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)$/.exec(path);
    if (tPlayerDelMatch && method === 'DELETE') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền xóa kỳ thủ khỏi giải.' }, 403);
      const tid = Number(tPlayerDelMatch[1]);
      const pid = Number(tPlayerDelMatch[2]);
      await deleteDoc(doc(firestoreDb, 'tournaments', String(tid), 'participants', String(pid)));
      return jsonRes({ ok: true });
    }

    // ========================
    // SWISS PAIRING & ROUNDS
    // ========================
    const genMatch = /^\/api\/tournaments\/(\d+)\/rounds\/generate$/.exec(path);
    if (genMatch && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền bốc thăm.' }, 403);
      const tid = Number(genMatch[1]);
      const tRef = doc(firestoreDb, 'tournaments', String(tid));
      const tSnap = await getDoc(tRef);
      if (!tSnap.exists()) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
      const t = tSnap.data() as FirestoreTournamentDoc;
      const body = parseBody<{ round1Seeding?: Round1Seeding; format?: TournamentFormat }>(init);
      const nextRound = t.currentRound + 1;

      const [playersList, tpRows, matchesList] = await Promise.all([
        fetchPublicPlayers(),
        fetchParticipantsRaw(tid),
        fetchMatchesRaw(tid, true),
      ]);

      const playerMap = new Map(playersList.map((p) => [p.id, p]));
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
        });
      }

      const prevMatches: SwissMatchInput[] = matchesList
        .filter((m) => m.roundNumber < nextRound && m.isPublished)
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

      // Remove old draft matches for this roundNumber
      const oldDraftMatches = matchesList.filter(
        (m) => m.roundNumber === nextRound && !m.isPublished,
      );
      const [roundId, ...matchIds] = await allocateIds(1 + result.pairings.length);

      const b = writeBatch(firestoreDb);
      for (const om of oldDraftMatches) {
        b.delete(doc(firestoreDb, 'tournaments', String(tid), 'matches', String(om.id)));
      }
      b.set(doc(firestoreDb, 'tournaments', String(tid), 'rounds', String(nextRound)), {
        id: roundId,
        tournamentId: tid,
        roundNumber: nextRound,
        status: 'draft',
        publishedAt: null,
      });
      result.pairings.forEach((p, idx) => {
        const mid = matchIds[idx];
        b.set(doc(firestoreDb, 'tournaments', String(tid), 'matches', String(mid)), {
          id: mid,
          tournamentId: tid,
          roundId,
          roundNumber: nextRound,
          boardNumber: p.boardNumber,
          whitePlayerId: p.whitePlayerId,
          blackPlayerId: p.blackPlayerId,
          isBye: p.isBye,
          result: p.result,
          notes: '',
          isPublished: false,
        });
      });

      if (nextRound === 1) {
        for (const s of result.assignedSeeds) {
          b.update(
            doc(firestoreDb, 'tournaments', String(tid), 'participants', String(s.playerId)),
            { seedNumber: s.seedNumber },
          );
        }
        if (body.round1Seeding) {
          b.update(tRef, {
            round1Seeding: body.round1Seeding,
            updatedAt: serverTimestamp(),
          });
        }
      }

      await b.commit();
      return jsonRes({ roundNumber: nextRound, warnings: result.warnings, stats: result.stats }, 201);
    }

    const swapMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/swap-colors\/(\d+)$/.exec(path);
    if (swapMatch && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền đổi màu quân.' }, 403);
      const tid = Number(swapMatch[1]);
      const mid = Number(swapMatch[3]);
      const mRef = doc(firestoreDb, 'tournaments', String(tid), 'matches', String(mid));
      const snap = await getDoc(mRef);
      if (snap.exists()) {
        const m = snap.data() as FirestoreMatchDoc;
        if (!m.isBye) {
          await updateDoc(mRef, {
            whitePlayerId: m.blackPlayerId,
            blackPlayerId: m.whitePlayerId,
          });
        }
      }
      return jsonRes({ ok: true });
    }

    const confirmMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/confirm$/.exec(path);
    if (confirmMatch && method === 'POST') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền công bố cặp đấu.' }, 403);
      const tid = Number(confirmMatch[1]);
      const rn = Number(confirmMatch[2]);
      const rRef = doc(firestoreDb, 'tournaments', String(tid), 'rounds', String(rn));
      const rSnap = await getDoc(rRef);
      if (!rSnap.exists() || (rSnap.data() as FirestoreRoundDoc).status !== 'draft') {
        return jsonRes({ error: 'Không tìm thấy bản nháp.' }, 404);
      }
      const matchesList = await fetchMatchesRaw(tid, true);
      const roundMatches = matchesList.filter((m) => m.roundNumber === rn);
      const b = writeBatch(firestoreDb);
      b.update(rRef, { status: 'published', publishedAt: serverTimestamp() });
      for (const m of roundMatches) {
        b.update(doc(firestoreDb, 'tournaments', String(tid), 'matches', String(m.id)), {
          isPublished: true,
        });
      }
      await b.commit();
      await recomputeFirestoreStandings(tid);
      return jsonRes({ ok: true });
    }

    const draftDelMatch = /^\/api\/tournaments\/(\d+)\/rounds\/(\d+)\/draft$/.exec(path);
    if (draftDelMatch && method === 'DELETE') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền hủy bản nháp.' }, 403);
      const tid = Number(draftDelMatch[1]);
      const rn = Number(draftDelMatch[2]);
      const matchesList = await fetchMatchesRaw(tid, true);
      const draftMatches = matchesList.filter((m) => m.roundNumber === rn && !m.isPublished);
      const b = writeBatch(firestoreDb);
      b.delete(doc(firestoreDb, 'tournaments', String(tid), 'rounds', String(rn)));
      for (const m of draftMatches) {
        b.delete(doc(firestoreDb, 'tournaments', String(tid), 'matches', String(m.id)));
      }
      await b.commit();
      return jsonRes({ ok: true });
    }

    const matchPatch = /^\/api\/tournaments\/(\d+)\/matches\/(\d+)$/.exec(path);
    if (matchPatch && method === 'PATCH') {
      if (!isAdmin) return jsonRes({ error: 'Chỉ Admin mới có quyền nhập kết quả.' }, 403);
      const tid = Number(matchPatch[1]);
      const mid = Number(matchPatch[2]);
      const body = parseBody<{ result: MatchResult; notes?: string }>(init);
      const mRef = doc(firestoreDb, 'tournaments', String(tid), 'matches', String(mid));
      const snap = await getDoc(mRef);
      if (!snap.exists()) return jsonRes({ error: 'Không tìm thấy trận đấu.' }, 404);
      const patch: Record<string, unknown> = { result: body.result };
      if (body.notes !== undefined) patch.notes = clampStr(body.notes, 300);
      await updateDoc(mRef, patch);
      const standings = await recomputeFirestoreStandings(tid);
      return jsonRes({ ok: true, standings });
    }

    const historyMatch = /^\/api\/tournaments\/(\d+)\/players\/(\d+)\/history$/.exec(path);
    if (historyMatch && method === 'GET') {
      const tid = Number(historyMatch[1]);
      const pid = Number(historyMatch[2]);
      const tSnap = await getDoc(doc(firestoreDb, 'tournaments', String(tid)));
      if (!tSnap.exists()) return jsonRes({ error: 'Không tìm thấy giải đấu.' }, 404);
      const t = tSnap.data() as FirestoreTournamentDoc;
      const [playersList, matchesList] = await Promise.all([
        fetchPublicPlayers(),
        fetchMatchesRaw(tid, isAdmin),
      ]);
      const playerMap = new Map<number, SwissPlayerInput>(
        playersList.map((p) => [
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
      const publishedMatches: SwissMatchInput[] = matchesList
        .filter((m) => m.isPublished)
        .map((m) => ({
          roundNumber: m.roundNumber,
          boardNumber: m.boardNumber,
          whitePlayerId: m.whitePlayerId,
          blackPlayerId: m.blackPlayerId,
          isBye: m.isBye,
          result: m.result,
        }));
      return jsonRes({ history: buildPlayerHistory(pid, publishedMatches, playerMap, t.byePoints) });
    }

    return jsonRes({ error: 'Không tìm thấy đường dẫn.' }, 404);
  } catch (err) {
    const formatted = formatErrorForResponse(err);
    return jsonRes({ error: formatted.message }, formatted.status);
  }
}
