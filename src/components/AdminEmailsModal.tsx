import React, { useEffect, useState } from 'react';
import { X, Plus, Trash2, Shield } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { PRIMARY_ADMIN_EMAIL, type UserRole } from '../shared/types.ts';

interface AdminEmailsModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

interface AuthorizedEmailRow {
  id: number;
  email: string;
  role: UserRole;
  addedAt: string;
}

export function AdminEmailsModal({ open, onClose, onNotify }: AdminEmailsModalProps) {
  const [rows, setRows] = useState<AuthorizedEmailRow[]>([]);
  const [primaryEmail, setPrimaryEmail] = useState(PRIMARY_ADMIN_EMAIL);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('admin');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/emails');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải danh sách.');
      setRows(data.admins ?? []);
      if (data.primaryEmail) setPrimaryEmail(data.primaryEmail);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải danh sách phân quyền.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await authFetch('/api/admin/emails', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), role }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể cấp quyền.');
      setEmail('');
      onNotify(
        'success',
        `Đã cấp quyền ${role === 'admin' ? 'Admin' : 'Người xem'} cho ${email.trim()}.`,
      );
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi cấp quyền.');
    }
  };

  const handleRemove = async (row: AuthorizedEmailRow) => {
    try {
      const res = await authFetch(`/api/admin/emails/${row.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể thu hồi quyền.');
      onNotify('success', `Đã thu hồi quyền của ${row.email}.`);
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi thu hồi quyền.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
        <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#E5C678]" />
            <h2 className="text-lg font-bold text-[#F2DC9B]">Cấp quyền đăng nhập &amp; Admin</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-xs text-slate-500 leading-relaxed">
            Chỉ tài khoản chính{' '}
            <span className="font-mono font-semibold text-[#001427]">{primaryEmail}</span> mới có
            quyền thêm hoặc thu hồi email (Gmail hoặc @hcmussh.edu.vn) được phép đăng nhập.
          </p>

          <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-2">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ten@gmail.com hoặc @hcmussh.edu.vn"
              className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
            >
              <option value="admin">Admin</option>
              <option value="viewer">Người xem</option>
            </select>
            <button
              type="submit"
              className="px-3.5 py-2 bg-[#001427] text-white text-xs font-semibold rounded-lg hover:bg-[#0F2947] flex items-center justify-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Cấp quyền
            </button>
          </form>

          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto">
            {loading ? (
              <div className="p-4 text-center text-xs text-slate-400">Đang tải...</div>
            ) : (
              rows.map((a) => {
                const isMain = a.email.toLowerCase() === primaryEmail.toLowerCase();
                return (
                  <div key={a.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-mono text-slate-800 truncate">{a.email}</p>
                      <p className="text-[11px] text-slate-500">
                        {isMain
                          ? 'Admin chính (Không thể xóa)'
                          : a.role === 'admin'
                            ? 'Admin phụ'
                            : 'Người xem'}
                      </p>
                    </div>
                    {!isMain && (
                      <button
                        type="button"
                        onClick={() => void handleRemove(a)}
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer shrink-0"
                        title="Thu hồi quyền"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
