import type { Request, Response, NextFunction } from 'express';
import { eq, or, sql } from 'drizzle-orm';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { adminEmails, users } from '../db/schema.ts';
import { PRIMARY_ADMIN_EMAIL, type UserRole } from '../shared/types.ts';

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  appUser?: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    role: UserRole;
    isPrimaryAdmin: boolean;
  };
}

export function getPrimaryAdminEmail(): string {
  const envVal = (process.env['PRIMARY_ADMIN_EMAIL'] ?? '').trim().toLowerCase();
  return envVal || PRIMARY_ADMIN_EMAIL.toLowerCase();
}

export async function syncAppUser(decoded: DecodedIdToken): Promise<
  | {
      ok: true;
      user: {
        id: number;
        uid: string;
        email: string;
        displayName: string;
        role: UserRole;
        isPrimaryAdmin: boolean;
      };
    }
  | { ok: false; status: number; message: string }
> {
  const email = (decoded.email ?? '').trim().toLowerCase();
  if (!email) {
    return { ok: false, status: 400, message: 'Tài khoản Google không có địa chỉ email hợp lệ.' };
  }
  const displayName = (decoded.name ?? email.split('@')[0] ?? 'Người dùng').trim();
  const primaryEmail = getPrimaryAdminEmail();
  const isPrimaryAdmin = email === primaryEmail;

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(884422)`);

    // Always ensure primary admin record exists in whitelist
    await tx
      .insert(adminEmails)
      .values({ email: primaryEmail, role: 'admin' })
      .onConflictDoUpdate({
        target: adminEmails.email,
        set: { role: 'admin' },
      });

    let resolvedRole: UserRole | null = null;
    if (isPrimaryAdmin) {
      resolvedRole = 'admin';
    } else {
      const [listed] = await tx
        .select()
        .from(adminEmails)
        .where(eq(adminEmails.email, email))
        .limit(1);

      if (listed) {
        resolvedRole = listed.role === 'admin' ? 'admin' : 'viewer';
      }
    }

    if (!resolvedRole) {
      return {
        ok: false as const,
        status: 403,
        message: `Email "${email}" chưa được tài khoản chính (${primaryEmail}) cấp quyền đăng nhập. Vui lòng liên hệ Ban tổ chức để được thêm vào danh sách.`,
      };
    }

    const existingRows = await tx
      .select()
      .from(users)
      .where(or(eq(users.uid, decoded.uid), eq(users.email, email)));

    const existing = existingRows.find((r) => r.uid === decoded.uid) ?? existingRows[0];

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

    return {
      ok: true as const,
      user: {
        id: saved.id,
        uid: saved.uid,
        email: saved.email,
        displayName: saved.displayName,
        role: saved.role === 'admin' ? 'admin' : 'viewer',
        isPrimaryAdmin,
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

export const requirePrimaryAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  await requireAuth(req, res, () => {
    if (!req.appUser?.isPrimaryAdmin) {
      res.status(403).json({
        error: `Chỉ tài khoản chính (${getPrimaryAdminEmail()}) mới có quyền cấp hoặc thu hồi quyền truy cập cho email khác.`,
      });
      return;
    }
    next();
  });
};
