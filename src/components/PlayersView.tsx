import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Upload,
  Download,
  Pencil,
  UserX,
  UserCheck,
  Trash2,
  X,
  History,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  autoDetectColumnMapping,
  downloadPlayersTemplateExcel,
  mapExcelRowsWithMapping,
  readExcelForMapping,
  type ExcelColumnMapping,
  type RawExcelSheet,
} from '../lib/export.ts';
import type { PlayerDTO } from '../shared/types.ts';

interface PlayersViewProps {
  isAdmin: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

interface PlayerTournamentHistoryItem {
  tournamentId: number;
  name: string;
  date: string;
  status: string;
  totalRounds: number;
  currentRound: number;
  withdrawn: boolean;
  rank: number | null;
  score: number | null;
}

const emptyForm = {
  code: '',
  fullName: '',
  email: '',
  studentId: '',
  faculty: '',
  major: '',
  elo: '',
};

const MAPPING_FIELDS: Array<{ key: keyof ExcelColumnMapping; label: string; required: boolean }> = [
  { key: 'fullName', label: 'Họ và tên', required: true },
  { key: 'email', label: 'Gmail / Email', required: true },
  { key: 'studentId', label: 'MSSV', required: true },
  { key: 'faculty', label: 'Khoa', required: true },
  { key: 'major', label: 'Ngành', required: true },
  { key: 'elo', label: 'Hệ số Elo', required: false },
  { key: 'code', label: 'Mã kỳ thủ (để trống tự tạo)', required: false },
];

export function PlayersView({ isAdmin, onNotify }: PlayersViewProps) {
  const [players, setPlayers] = useState<PlayerDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editingPlayer, setEditingPlayer] = useState<PlayerDTO | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [submitting, setSubmitting] = useState(false);

  // Smart Google Form Excel Import state
  const [importOpen, setImportOpen] = useState(false);
  const [rawSheet, setRawSheet] = useState<RawExcelSheet | null>(null);
  const [mapping, setMapping] = useState<ExcelColumnMapping>({
    code: '',
    fullName: '',
    email: '',
    studentId: '',
    faculty: '',
    major: '',
    elo: '',
  });
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [historyPlayer, setHistoryPlayer] = useState<PlayerDTO | null>(null);
  const [historyRows, setHistoryRows] = useState<PlayerTournamentHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadPlayers = async (query = search, incInactive = showInactive) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      params.set('includeInactive', String(incInactive));
      const res = await authFetch(`/api/players?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải danh sách kỳ thủ.');
      setPlayers(data.players ?? []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải danh sách kỳ thủ.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      void loadPlayers(search, showInactive);
    }, 180);
    return () => clearTimeout(t);
  }, [search, showInactive, isAdmin]);

  const mappedPreviews = useMemo(() => {
    if (!rawSheet) return [];
    return mapExcelRowsWithMapping(rawSheet.rows, mapping);
  }, [rawSheet, mapping]);

  const validPreviews = useMemo(
    () => mappedPreviews.filter((r) => r.isValid),
    [mappedPreviews],
  );
  const invalidCount = mappedPreviews.length - validPreviews.length;

  const openAdd = () => {
    setEditingPlayer(null);
    setForm(emptyForm);
    setFormOpen(true);
  };

  const openEdit = (p: PlayerDTO) => {
    setEditingPlayer(p);
    setForm({
      code: p.code,
      fullName: p.fullName,
      email: p.email ?? '',
      studentId: p.studentId ?? '',
      faculty: p.faculty ?? '',
      major: p.major ?? '',
      elo: p.elo !== null ? String(p.elo) : '',
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        code: form.code.trim(),
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        studentId: form.studentId.trim(),
        faculty: form.faculty.trim(),
        major: form.major.trim(),
        elo: form.elo.trim() === '' ? null : Number(form.elo),
      };
      const url = editingPlayer ? `/api/players/${editingPlayer.id}` : '/api/players';
      const method = editingPlayer ? 'PUT' : 'POST';
      const res = await authFetch(url, { method, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể lưu kỳ thủ.');
      onNotify(
        'success',
        editingPlayer
          ? 'Đã cập nhật thông tin kỳ thủ.'
          : `Đã thêm kỳ thủ mới (${data.player?.code ?? ''}).`,
      );
      setFormOpen(false);
      void loadPlayers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi lưu kỳ thủ.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (p: PlayerDTO) => {
    try {
      const res = await authFetch(`/api/players/${p.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !p.isActive }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể cập nhật trạng thái.');
      onNotify(
        'success',
        p.isActive ? `Đã vô hiệu hóa kỳ thủ ${p.fullName}.` : `Đã kích hoạt lại kỳ thủ ${p.fullName}.`,
      );
      void loadPlayers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi cập nhật trạng thái.');
    }
  };

  const handleDelete = async (p: PlayerDTO) => {
    try {
      const res = await authFetch(`/api/players/${p.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể xóa kỳ thủ.');
      onNotify('success', `Đã xóa kỳ thủ ${p.fullName}.`);
      void loadPlayers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi xóa kỳ thủ.');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const sheet = await readExcelForMapping(file);
      setRawSheet(sheet);
      setMapping(autoDetectColumnMapping(sheet.headers));
      setImportOpen(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Không đọc được file Excel.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (validPreviews.length === 0) {
      onNotify('error', 'Không có dòng dữ liệu hợp lệ nào để nhập.');
      return;
    }
    setImporting(true);
    try {
      const res = await authFetch('/api/players/import', {
        method: 'POST',
        body: JSON.stringify({ players: validPreviews.map((r) => r.data) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Nhập danh sách thất bại.');
      const skippedText = invalidCount > 0 ? `, bỏ qua ${invalidCount} dòng thiếu thông tin` : '';
      onNotify(
        'success',
        `Đã nhập Google Form / Excel: ${data.created} thêm mới, ${data.updated} cập nhật${skippedText}.`,
      );
      setImportOpen(false);
      setRawSheet(null);
      void loadPlayers();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi nhập Excel.');
    } finally {
      setImporting(false);
    }
  };

  const openHistory = async (p: PlayerDTO) => {
    setHistoryPlayer(p);
    setHistoryLoading(true);
    try {
      const res = await authFetch(`/api/players/${p.id}/tournaments`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải lịch sử.');
      setHistoryRows(data.tournaments ?? []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải lịch sử.');
    } finally {
      setHistoryLoading(false);
    }
  };

  const activeCount = players.filter((p) => p.isActive).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-3xl font-bold text-[#001427] tracking-tight">Cơ sở dữ liệu kỳ thủ</h1>
          <p className="text-sm text-slate-500 mt-1 tabular-nums">
            {players.length} hồ sơ lưu trữ · {activeCount} đang hoạt động · Bắt buộc Gmail, MSSV, Khoa và Ngành
          </p>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={downloadPlayersTemplateExcel}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 btn-transition whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>File mẫu Excel</span>
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="px-3 py-2 text-xs font-medium text-[#001427] bg-white border border-[#001427]/25 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 btn-transition whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Nhập Excel / Google Form</span>
            </button>
            <button
              type="button"
              onClick={openAdd}
              className="px-4 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg flex items-center gap-1.5 btn-transition whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm kỳ thủ</span>
            </button>
          </div>
        )}
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm theo tên, mã KT, MSSV, khoa hoặc ngành..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0F2947]"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setShowInactive(true)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md btn-transition whitespace-nowrap cursor-pointer ${
              showInactive ? 'bg-white text-[#001427] shadow-sm' : 'text-slate-600 hover:text-[#001427]'
            }`}
          >
            Tất cả
          </button>
          <button
            type="button"
            onClick={() => setShowInactive(false)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md btn-transition whitespace-nowrap cursor-pointer ${
              !showInactive ? 'bg-white text-[#001427] shadow-sm' : 'text-slate-600 hover:text-[#001427]'
            }`}
          >
            Đang hoạt động
          </button>
        </div>
      </div>

      {/* Players Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-[#071B33] text-white text-xs text-left">
                <th className="py-3 px-4 font-semibold whitespace-nowrap">Mã KT</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">Họ và tên</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">MSSV</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">Khoa</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">Ngành</th>
                {isAdmin && <th className="py-3 px-4 font-semibold whitespace-nowrap">Gmail / Email</th>}
                <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Elo</th>
                <th className="py-3 px-4 font-semibold text-center whitespace-nowrap">Giải</th>
                <th className="py-3 px-4 font-semibold whitespace-nowrap">Trạng thái</th>
                <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="h-11">
                    <td colSpan={isAdmin ? 10 : 9} className="px-4 py-3">
                      <div className="h-4 bg-slate-100 rounded animate-pulse w-full" />
                    </td>
                  </tr>
                ))
              ) : players.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 10 : 9} className="py-12 px-4 text-center text-slate-500">
                    <p className="text-sm font-medium text-slate-700">Chưa có kỳ thủ nào trong cơ sở dữ liệu.</p>
                    <p className="text-xs text-slate-400 mt-1">
                      {isAdmin
                        ? 'Nhấn "Nhập Excel / Google Form" để đưa danh sách đăng ký vào tự động hoặc nhấn "Thêm kỳ thủ".'
                        : 'Vui lòng chờ Ban tổ chức cập nhật danh sách kỳ thủ.'}
                    </p>
                  </td>
                </tr>
              ) : (
                players.map((p) => (
                  <tr
                    key={p.id}
                    className={`hover:bg-slate-50/90 btn-transition ${!p.isActive ? 'opacity-60' : ''}`}
                  >
                    <td className="py-2.5 px-4 font-mono text-xs font-medium text-[#0F2947] whitespace-nowrap">
                      {p.code}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-[#001427] whitespace-nowrap">
                      {p.fullName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {p.studentId || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600 max-w-[160px] truncate">
                      {p.faculty || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600 max-w-[160px] truncate">
                      {p.major || '—'}
                    </td>
                    {isAdmin && (
                      <td className="py-2.5 px-4 text-xs text-slate-500 max-w-[190px] truncate">
                        {p.email || '—'}
                      </td>
                    )}
                    <td className="py-2.5 px-4 font-mono text-xs font-semibold text-right text-[#001427] tabular-nums whitespace-nowrap">
                      {p.elo !== null ? p.elo : '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-center text-slate-600 tabular-nums">
                      {p.tournamentCount ?? 0}
                    </td>
                    <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                      <span className={p.isActive ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                        {p.isActive ? 'Hoạt động' : 'Vô hiệu hóa'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void openHistory(p)}
                          className="p-1.5 text-slate-500 hover:text-[#001427] rounded-md hover:bg-slate-200/70 btn-transition cursor-pointer"
                          title="Lịch sử giải đấu"
                        >
                          <History className="w-3.5 h-3.5" />
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(p)}
                              className="p-1.5 text-slate-500 hover:text-[#001427] rounded-md hover:bg-slate-200/70 btn-transition cursor-pointer"
                              title="Chỉnh sửa"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleActive(p)}
                              className="p-1.5 text-slate-500 hover:text-[#8F6B22] rounded-md hover:bg-amber-50 btn-transition cursor-pointer"
                              title={p.isActive ? 'Vô hiệu hóa' : 'Kích hoạt lại'}
                            >
                              {p.isActive ? (
                                <UserX className="w-3.5 h-3.5" />
                              ) : (
                                <UserCheck className="w-3.5 h-3.5" />
                              )}
                            </button>
                            {(p.tournamentCount ?? 0) === 0 && (
                              <button
                                type="button"
                                onClick={() => void handleDelete(p)}
                                className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 btn-transition cursor-pointer"
                                title="Xóa vĩnh viễn"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Edit Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/50 p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between">
              <h2 className="text-xl font-bold text-[#F2DC9B]">
                {editingPlayer ? 'Cập nhật thông tin kỳ thủ' : 'Thêm kỳ thủ mới'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mã kỳ thủ {editingPlayer ? <span className="text-red-600">*</span> : '(để trống tự cấp)'}
                  </label>
                  <input
                    required={Boolean(editingPlayer)}
                    type="text"
                    value={form.code}
                    onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                    placeholder="Tự động: USSH001..."
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hệ số Elo (không bắt buộc)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={4000}
                    value={form.elo}
                    onChange={(e) => setForm((f) => ({ ...f, elo: e.target.value }))}
                    placeholder="VD: 1500"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Họ và tên <span className="text-red-600">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={form.fullName}
                  onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                  placeholder="VD: Nguyễn Minh Khôi"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Gmail / Email <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="ten@gmail.com"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mã số sinh viên (MSSV) <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={form.studentId}
                    onChange={(e) => setForm((f) => ({ ...f, studentId: e.target.value }))}
                    placeholder="VD: 2256010012"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Khoa <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={form.faculty}
                    onChange={(e) => setForm((f) => ({ ...f, faculty: e.target.value }))}
                    placeholder="VD: Quan hệ Quốc tế"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ngành học <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={form.major}
                    onChange={(e) => setForm((f) => ({ ...f, major: e.target.value }))}
                    placeholder="VD: Quan hệ Quốc tế"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 text-xs font-semibold text-white bg-[#001427] hover:bg-[#0F2947] rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Đang lưu...' : editingPlayer ? 'Lưu thay đổi' : 'Thêm kỳ thủ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Smart Google Form / Excel Mapping & Preview Modal */}
      {importOpen && rawSheet && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
          <div className="w-full max-w-5xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <FileSpreadsheet className="w-5 h-5 text-[#E5C678]" />
                <div>
                  <h2 className="text-xl font-bold text-[#F2DC9B] leading-tight">
                    Nhập tự động từ Google Form / Excel ({rawSheet.rows.length} dòng)
                  </h2>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    Trang tính: {rawSheet.sheetName} · Tự động nhận diện cột &amp; cấp mã USSH khi để trống
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-5">
              {/* Column Mapping Controls */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                <p className="text-xs font-semibold text-[#001427]">
                  Bước 1: Kiểm tra ghép cột từ file Google Form / Excel
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {MAPPING_FIELDS.map((field) => (
                    <div key={field.key}>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        {field.label}{' '}
                        {field.required && <span className="text-red-600">*</span>}
                      </label>
                      <select
                        value={mapping[field.key]}
                        onChange={(e) =>
                          setMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className={`w-full px-2.5 py-1.5 text-xs bg-white border rounded-md focus:outline-none focus:border-[#0F2947] ${
                          field.required && !mapping[field.key]
                            ? 'border-amber-400'
                            : 'border-slate-300'
                        }`}
                      >
                        <option value="">
                          {field.key === 'code' ? '— Tự động cấp mã USSH —' : '— Chưa chọn cột —'}
                        </option>
                        {rawSheet.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Validation Summary */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                    <CheckCircle2 className="w-4 h-4" />
                    {validPreviews.length} dòng hợp lệ
                  </span>
                  {invalidCount > 0 && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-700">
                      <AlertTriangle className="w-4 h-4" />
                      {invalidCount} dòng thiếu thông tin (sẽ tự động bỏ qua)
                    </span>
                  )}
                </div>
                <span className="text-slate-500">
                  Trùng MSSV hoặc Gmail sẽ tự động cập nhật hồ sơ cũ.
                </span>
              </div>

              {/* Preview Table */}
              <div className="border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#071B33] text-white">
                    <tr>
                      <th className="py-2 px-3 text-center w-14">Dòng</th>
                      <th className="py-2 px-3 text-left">Họ và tên</th>
                      <th className="py-2 px-3 text-left">Gmail / Email</th>
                      <th className="py-2 px-3 text-left">MSSV</th>
                      <th className="py-2 px-3 text-left">Khoa</th>
                      <th className="py-2 px-3 text-left">Ngành</th>
                      <th className="py-2 px-3 text-right">Elo</th>
                      <th className="py-2 px-3 text-left">Kiểm tra</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {mappedPreviews.map((row) => (
                      <tr
                        key={row.rowIndex}
                        className={row.isValid ? 'hover:bg-slate-50' : 'bg-amber-50/60'}
                      >
                        <td className="py-2 px-3 text-center font-mono text-slate-400">
                          {row.rowIndex}
                        </td>
                        <td className="py-2 px-3 font-medium text-[#001427] whitespace-nowrap">
                          {row.data.fullName || '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-600 max-w-[180px] truncate">
                          {row.data.email || '—'}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                          {row.data.studentId || '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-600 max-w-[140px] truncate">
                          {row.data.faculty || '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-600 max-w-[140px] truncate">
                          {row.data.major || '—'}
                        </td>
                        <td className="py-2 px-3 font-mono text-right text-slate-600">
                          {row.data.elo ?? '—'}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {row.isValid ? (
                            <span className="text-emerald-700 font-medium">Hợp lệ</span>
                          ) : (
                            <span className="text-amber-800">{row.errors.join(', ')}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmImport()}
                disabled={importing || validPreviews.length === 0}
                className="px-5 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {importing
                  ? 'Đang nhập dữ liệu...'
                  : `Xác nhận nhập ${validPreviews.length} kỳ thủ hợp lệ`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Player Tournament History Modal */}
      {historyPlayer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/50 p-4">
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between">
              <div>
                <h2 className="text-xl font-bold text-[#F2DC9B]">{historyPlayer.fullName}</h2>
                <p className="text-xs text-slate-300 font-mono">
                  {historyPlayer.code}
                  {historyPlayer.studentId ? ` · MSSV ${historyPlayer.studentId}` : ''}
                  {historyPlayer.elo !== null ? ` · Elo ${historyPlayer.elo}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryPlayer(null)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 max-h-[70vh] overflow-y-auto">
              <h3 className="text-xs font-semibold text-slate-500 mb-3">Lịch sử tham gia giải đấu</h3>
              {historyLoading ? (
                <div className="py-6 text-center text-xs text-slate-400">Đang tải...</div>
              ) : historyRows.length === 0 ? (
                <div className="py-6 text-center text-sm text-slate-500">
                  Kỳ thủ chưa tham gia giải đấu nào.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {historyRows.map((item) => (
                    <div key={item.tournamentId} className="p-3.5 flex items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-medium text-[#001427]">{item.name}</p>
                        <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                          {item.date} · Vòng {item.currentRound}/{item.totalRounds}
                          {item.withdrawn ? ' · Đã rút lui' : ''}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <p className="text-sm font-bold text-[#001427]">
                          {item.score !== null ? `${item.score} điểm` : '—'}
                        </p>
                        <p className="text-xs text-[#8F6B22]">
                          {item.rank !== null ? `Hạng ${item.rank}` : 'Chưa xếp hạng'}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
