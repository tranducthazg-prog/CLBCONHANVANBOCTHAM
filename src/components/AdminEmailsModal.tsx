import React, { useEffect, useState } from 'react';
import { X, Plus, Trash2, Shield } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

interface AdminEmailsModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

interface AdminEmailRow {
  id: number;
  email: string;
  addedAt: string;
}

export function AdminEmailsModal({ open, onClose, onNotify }: AdminEmailsModalProps) {
  const [admins, setAdmins] = useState<AdminEmailRow[]>([]);
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/emails');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải danh sách.');
      setAdmins(data.admins ?? []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải danh sách Admin.');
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
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể thêm Admin.');
      setEmail('');
      onNotify('success', 'Đã cấp quyền Admin.');
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi thêm Admin.');
    }
  };

  const handleRemove = async (id: number) => {
    try {
      const res = await authFetch(`/api/admin/emails/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể thu hồi quyền.');
      onNotify('success', 'Đã thu hồi quyền Admin.');
      void load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi xóa Admin.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
        <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#E5C678]" />
            <h2 className="text-lg font-bold text-[#F2DC9B]">Phân quyền Admin</h2>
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
          <form onSubmit={handleAdd} className="flex gap-2">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@hcmussh.edu.vn"
              className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
            />
            <button
              type="submit"
              className="px-3 py-2 bg-[#001427] text-white text-xs font-medium rounded-lg hover:bg-[#0F2947] flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Thêm
            </button>
          </form>

          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-60 overflow-y-auto">
            {loading ? (
              <div className="p-4 text-center text-xs text-slate-400">Đang tải...</div>
            ) : (
              admins.map((a) => (
                <div key={a.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-mono text-slate-700 truncate">{a.email}</span>
                  <button
                    type="button"
                    onClick={() => void handleRemove(a.id)}
                    className="p-1 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                    title="Gỡ quyền Admin"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
