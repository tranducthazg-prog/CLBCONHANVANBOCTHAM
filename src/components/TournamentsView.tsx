import React, { useState } from 'react';
import { Plus, ArrowUp, ArrowDown, Trash2, ChevronRight, X } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  DEFAULT_TIEBREAK_ORDER,
  TIEBREAK_LABELS,
  type TiebreakCriterion,
  type TournamentDTO,
  type TournamentFormat,
  type Round1Seeding,
} from '../shared/types.ts';

interface TournamentsViewProps {
  tournaments: TournamentDTO[];
  loading: boolean;
  isAdmin: boolean;
  onSelectTournament: (id: number) => void;
  onRefresh: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  draft: { text: 'Chưa bốc thăm', cls: 'text-slate-500' },
  ongoing: { text: 'Đang diễn ra', cls: 'text-[#8F6B22] font-medium' },
  completed: { text: 'Hoàn tất', cls: 'text-emerald-700 font-medium' },
};

export function TournamentsView({
  tournaments,
  loading,
  isAdmin,
  onSelectTournament,
  onRefresh,
  onNotify,
}: TournamentsViewProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    name: '',
    date: new Date().toISOString().slice(0, 10),
    expectedPlayers: 16,
    totalRounds: 5,
    format: 'swiss_dutch' as TournamentFormat,
    round1Seeding: 'elo' as Round1Seeding,
    byePoints: 1,
    notes: '',
    tiebreakOrder: [...DEFAULT_TIEBREAK_ORDER] as TiebreakCriterion[],
  });

  const moveTiebreak = (idx: number, dir: -1 | 1) => {
    const next = [...form.tiebreakOrder];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setForm((f) => ({ ...f, tiebreakOrder: next }));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await authFetch('/api/tournaments', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tạo giải đấu.');
      onNotify('success', `Đã tạo giải đấu "${form.name}".`);
      setModalOpen(false);
      await onRefresh();
      if (data.tournament?.id) {
        onSelectTournament(data.tournament.id);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tạo giải đấu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, t: TournamentDTO) => {
    e.stopPropagation();
    if (!window.confirm(`Xác nhận xóa giải đấu "${t.name}" và toàn bộ dữ liệu liên quan?`)) return;
    try {
      const res = await authFetch(`/api/tournaments/${t.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể xóa giải đấu.');
      onNotify('success', `Đã xóa giải đấu "${t.name}".`);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi xóa giải đấu.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-3xl font-bold text-[#001427] tracking-tight">Giải đấu cờ vua</h1>
          <p className="text-sm text-slate-500 mt-1 tabular-nums">
            {tournaments.length} giải đấu được lưu trữ · Dữ liệu từng giải hoàn toàn độc lập
          </p>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="px-4 py-2.5 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg flex items-center gap-2 btn-transition whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo giải đấu mới</span>
          </button>
        )}
      </div>

      {/* Tournament List Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : tournaments.length === 0 ? (
          <div className="py-16 px-6 text-center">
            <h3 className="text-lg font-semibold text-[#001427]">Chưa có giải đấu nào</h3>
            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
              {isAdmin
                ? 'Tạo giải đấu đầu tiên theo hệ Thụy Sĩ (Dutch System), thêm kỳ thủ từ danh sách đã lưu và bắt đầu bốc thăm tự động.'
                : 'Hiện chưa có giải đấu nào được công bố.'}
            </p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="mt-5 px-5 py-2.5 text-xs font-semibold text-white bg-[#001427] hover:bg-[#0F2947] rounded-lg btn-transition cursor-pointer"
              >
                Tạo giải đấu đầu tiên
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {tournaments.map((t) => {
              const st = STATUS_LABEL[t.status] ?? STATUS_LABEL.draft;
              return (
                <div
                  key={t.id}
                  onClick={() => onSelectTournament(t.id)}
                  className="p-5 hover:bg-slate-50/90 btn-transition flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h2 className="text-lg font-bold text-[#001427] truncate">{t.name}</h2>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className={`text-xs whitespace-nowrap ${st.cls}`}>{st.text}</span>
                      {t.draftRoundNumber && isAdmin && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-xs text-amber-700 font-medium whitespace-nowrap">
                            Bản nháp vòng {t.draftRoundNumber} chờ xác nhận
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 tabular-nums">
                      Ngày {t.date}
                      <span aria-hidden="true" className="mx-1.5">·</span>
                      {t.format === 'swiss_dutch' ? 'Hệ Thụy Sĩ (Dutch System)' : 'Hệ Thụy Sĩ tiêu chuẩn'}
                      <span aria-hidden="true" className="mx-1.5">·</span>
                      {t.participantCount ?? 0} / {t.expectedPlayers} kỳ thủ
                      <span aria-hidden="true" className="mx-1.5">·</span>
                      Vòng {t.currentRound} / {t.totalRounds}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 self-end md:self-center">
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={(e) => void handleDelete(e, t)}
                        className="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 btn-transition cursor-pointer"
                        title="Xóa giải đấu"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F2947]">
                      Mở giải đấu
                      <ChevronRight className="w-4 h-4 text-[#B28A35]" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Tournament Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
          <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between shrink-0">
              <h2 className="text-xl font-bold text-[#F2DC9B]">Tạo giải đấu Thụy Sĩ mới</h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="p-6 space-y-5 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tên giải đấu <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="VD: Giải Cờ Vua USSH Mở Rộng Học Kỳ 1 - 2026"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ngày tổ chức <span className="text-red-600">*</span>
                  </label>
                  <input
                    required
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Số kỳ thủ dự kiến
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={512}
                      value={form.expectedPlayers}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, expectedPlayers: Number(e.target.value) || 8 }))
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Tổng số vòng
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={15}
                      value={form.totalRounds}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, totalRounds: Number(e.target.value) || 5 }))
                      }
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Phương pháp ghép cặp
                  </label>
                  <select
                    value={form.format}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, format: e.target.value as TournamentFormat }))
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0F2947]"
                  >
                    <option value="swiss_dutch">Hệ Thụy Sĩ — Dutch System (FIDE)</option>
                    <option value="swiss_standard">Hệ Thụy Sĩ tiêu chuẩn</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Xếp hạt giống vòng 1
                  </label>
                  <select
                    value={form.round1Seeding}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, round1Seeding: e.target.value as Round1Seeding }))
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0F2947]"
                  >
                    <option value="elo">Theo hệ số Elo giảm dần</option>
                    <option value="random">Bốc thăm ngẫu nhiên</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Điểm miễn đấu (Bye) khi lẻ người
                  </label>
                  <select
                    value={String(form.byePoints)}
                    onChange={(e) => setForm((f) => ({ ...f, byePoints: Number(e.target.value) }))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0F2947]"
                  >
                    <option value="1">1 điểm (chuẩn FIDE)</option>
                    <option value="0.5">0,5 điểm</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">
                  Thứ tự xét hệ số phụ (sắp xếp từ ưu tiên cao đến thấp)
                </label>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {form.tiebreakOrder.map((tb, idx) => (
                    <div key={tb} className="px-3.5 py-2 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-slate-400 w-4">{idx + 1}.</span>
                        <span className="font-medium text-[#001427]">{TIEBREAK_LABELS[tb]}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveTiebreak(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 text-slate-500 hover:text-[#001427] disabled:opacity-25 cursor-pointer"
                          title="Đưa lên"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveTiebreak(idx, 1)}
                          disabled={idx === form.tiebreakOrder.length - 1}
                          className="p-1 text-slate-500 hover:text-[#001427] disabled:opacity-25 cursor-pointer"
                          title="Đưa xuống"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ghi chú / Điều lệ</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="VD: Thời gian thi đấu 15p+10s, có mặt trước 15 phút..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Đang tạo...' : 'Tạo giải đấu'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
