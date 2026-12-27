import type { Request, Response, NextFunction } from 'express';
import { eq, or, sql } from 'drizzle-orm';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { adminEmails, users } from '../db/schema.ts';
import type { UserRole } from '../shared/types.ts';

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  appUser?: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    role: UserRole;
  };
}

function getEnvAdminEmails(): Set<string> {
  const raw = process.env['ADMIN_EMAILS'] ?? '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isUsshEmail(email: string): boolean {
  return email.toLowerCase().endsWith('@hcmussh.edu.vn');
}

export async function syncAppUser(decoded: DecodedIdToken): Promise<
  | {
      ok: true;
      user: { id: number; uid: string; email: string; displayName: string; role: UserRole };
    }
  | { ok: false; status: number; message: string }
> {
  const email = (decoded.email ?? '').trim().toLowerCase();
  if (!email) {
    return { ok: false, status: 400, message: 'Tài khoản Google không có địa chỉ email hợp lệ.' };
  }
  const displayName = (decoded.name ?? email.split('@')[0] ?? 'Người dùng').trim();
  const envAdmins = getEnvAdminEmails();
  const isEnvAdmin = envAdmins.has(email);

  return db.transaction(async (tx) => {
    // Serialize concurrent user sync calls so first-admin promotion & email uniqueness cannot race
    await tx.execute(sql`SELECT pg_advisory_xact_lock(884422)`);

    const [dbAdminEntry] = await tx
      .select()
      .from(adminEmails)
      .where(eq(adminEmails.email, email))
      .limit(1);

    const isListedAdmin = isEnvAdmin || Boolean(dbAdminEntry);

    const [{ count: adminCount }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.role, 'admin'));

    const existingRows = await tx
      .select()
      .from(users)
      .where(or(eq(users.uid, decoded.uid), eq(users.email, email)));

    const existingByUid = existingRows.find((r) => r.uid === decoded.uid);
    const existingByEmail = existingRows.find((r) => r.email === email);
    const existing = existingByUid ?? existingByEmail;

    const shouldAutoPromoteFirstAdmin = adminCount === 0 && envAdmins.size === 0;
    const resolvedRole: UserRole =
      isListedAdmin || existing?.role === 'admin' || shouldAutoPromoteFirstAdmin
        ? 'admin'
        : 'viewer';

    // Non-admin accounts must use @hcmussh.edu.vn email
    if (resolvedRole !== 'admin' && !isUsshEmail(email)) {
      return {
        ok: false as const,
        status: 403,
        message:
          'Chỉ email sinh viên/giảng viên có đuôi @hcmussh.edu.vn mới được đăng nhập với vai trò Người xem. Vui lòng đổi sang tài khoản @hcmussh.edu.vn hoặc liên hệ Ban tổ chức nếu bạn là Admin.',
      };
    }

    let saved: typeof users.$inferSelect;
    if (existing) {
      const [updated] = await tx
        .update(users)
        .set({
          uid: decoded.uid,
          email,
          displayName,
          role: resolvedRole,
        })
        .where(eq(users.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [inserted] = await tx
        .insert(users)
        .values({
          uid: decoded.uid,
          email,
          displayName,
          role: resolvedRole,
        })
        .returning();
      saved = inserted;
    }

    if (shouldAutoPromoteFirstAdmin) {
      await tx.insert(adminEmails).values({ email }).onConflictDoNothing();
    }

    return {
      ok: true as const,
      user: {
        id: saved.id,
        uid: saved.uid,
        email: saved.email,
        displayName: saved.displayName,
        role: saved.role === 'admin' ? 'admin' : 'viewer',
      },
    };
  });
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để thực hiện thao tác này.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error: unknown) {
    const err = error as { code?: string; message?: string };
    console.error('Error verifying Firebase ID token:', err.code, err.message);
    if (err.code === 'auth/id-token-expired') {
      res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
      return;
    }
    res.status(401).json({
      error: `Không thể xác thực phiên đăng nhập Google (${err.code ?? 'token-invalid'}). Vui lòng đăng nhập lại.`,
    });
    return;
  }

  try {
    req.firebaseUser = decoded;
    const synced = await syncAppUser(decoded);
    if (!synced.ok) {
      res.status(synced.status).json({ error: synced.message });
      return;
    }
    req.appUser = synced.user;
    next();
  } catch (error) {
    console.error('Error syncing authenticated user:', error);
    res.status(500).json({ error: 'Không thể đồng bộ thông tin tài khoản. Vui lòng thử lại.' });
  }
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  await requireAuth(req, res, () => {
    if (req.appUser?.role !== 'admin') {
      res.status(403).json({ error: 'Chỉ Admin Ban tổ chức mới có quyền thực hiện thao tác này.' });
      return;
    }
    next();
  });
};
