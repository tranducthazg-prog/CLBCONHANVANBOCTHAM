import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  UserPlus,
  UserMinus,
  Trash2,
  Shuffle,
  Check,
  X,
  ArrowLeftRight,
  Download,
  FileText,
  SlidersHorizontal,
  ArrowUp,
  ArrowDown,
  Search,
  AlertTriangle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { exportStandingsExcel, exportStandingsPdf } from '../lib/export.ts';
import {
  RESULT_LABELS,
  TIEBREAK_LABELS,
  type MatchDTO,
  type MatchResult,
  type PlayerDTO,
  type PlayerMatchHistory,
  type RoundDTO,
  type Round1Seeding,
  type StandingRow,
  type TiebreakCriterion,
  type TournamentDTO,
  type TournamentPlayerDTO,
} from '../shared/types.ts';

interface TournamentDetailViewProps {
  tournamentId: number;
  isAdmin: boolean;
  onBack: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

type DetailTab = 'players' | 'pairings' | 'standings' | 'history';

function fmtScore(val: number): string {
  return Number.isInteger(val) ? String(val) : val.toFixed(1).replace('.', ',');
}

export function TournamentDetailView({
  tournamentId,
  isAdmin,
  onBack,
  onNotify,
}: TournamentDetailViewProps) {
  const [loading, setLoading] = useState(true);
  const [tournament, setTournament] = useState<TournamentDTO | null>(null);
  const [participants, setParticipants] = useState<TournamentPlayerDTO[]>([]);
  const [rounds, setRounds] = useState<RoundDTO[]>([]);
  const [standings, setStandings] = useState<StandingRow[]>([]);
  const [standingsByRound, setStandingsByRound] = useState<Record<number, StandingRow[]>>({});

  const [tab, setTab] = useState<DetailTab>('pairings');
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [standingsRound, setStandingsRound] = useState<number>(0);
  const [standingsSearch, setStandingsSearch] = useState('');

  // Add players from DB modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [allPlayers, setAllPlayers] = useState<PlayerDTO[]>([]);
  const [playerSearch, setPlayerSearch] = useState('');
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<number[]>([]);

  // Pairing generation & preview
  const [generating, setGenerating] = useState(false);
  const [r1Seeding, setR1Seeding] = useState<Round1Seeding>('elo');
  const [pairingWarnings, setPairingWarnings] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  // Tiebreak settings modal
  const [tbModalOpen, setTbModalOpen] = useState(false);
  const [tbDraft, setTbDraft] = useState<TiebreakCriterion[]>([]);

  // History view
  const [historyPlayerId, setHistoryPlayerId] = useState<number | null>(null);
  const [historyItems, setHistoryItems] = useState<PlayerMatchHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadDetail = async (preserveRound = true) => {
    setLoading(true);
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải giải đấu.');
      setTournament(data.tournament);
      setParticipants(data.participants ?? []);
      setRounds(data.rounds ?? []);
      setStandings(data.standings ?? []);
      setStandingsByRound(data.standingsByRound ?? {});
      setR1Seeding(data.tournament.round1Seeding);

      const loadedRounds: RoundDTO[] = data.rounds ?? [];
      if (loadedRounds.length > 0) {
        const latest = loadedRounds[loadedRounds.length - 1].roundNumber;
        if (!preserveRound || !loadedRounds.some((r) => r.roundNumber === selectedRound)) {
          setSelectedRound(latest);
        }
      }
      const pubMax = data.tournament.currentRound ?? 0;
      setStandingsRound((prev) => (preserveRound && prev > 0 && prev <= pubMax ? prev : pubMax));

      if ((data.participants ?? []).length > 0 && !historyPlayerId) {
        setHistoryPlayerId(data.participants[0].playerId);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải giải đấu.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail(false);
  }, [tournamentId, isAdmin]);

  useEffect(() => {
    if (tab !== 'history' || !historyPlayerId) return;
    const loadHistory = async () => {
      setHistoryLoading(true);
      try {
        const res = await authFetch(`/api/tournaments/${tournamentId}/players/${historyPlayerId}/history`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Không thể tải lịch sử.');
        setHistoryItems(data.history ?? []);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Lỗi tải lịch sử.');
      } finally {
        setHistoryLoading(false);
      }
    };
    void loadHistory();
  }, [tab, historyPlayerId, tournamentId, rounds]);

  const openAddPlayersModal = async () => {
    setAddModalOpen(true);
    setSelectedPlayerIds([]);
    setPlayerSearch('');
    try {
      const res = await authFetch('/api/players?includeInactive=false');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải danh sách kỳ thủ.');
      setAllPlayers(data.players ?? []);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi tải kỳ thủ.');
    }
  };

  const existingPlayerIds = useMemo(
    () => new Set(participants.map((p) => p.playerId)),
    [participants],
  );

  const availablePlayers = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    return allPlayers.filter((p) => {
      if (existingPlayerIds.has(p.id)) return false;
      if (!q) return true;
      return (
        p.fullName.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.studentId ?? '').toLowerCase().includes(q)
      );
    });
  }, [allPlayers, existingPlayerIds, playerSearch]);

  const handleAddSelectedPlayers = async () => {
    if (selectedPlayerIds.length === 0) return;
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}/players`, {
        method: 'POST',
        body: JSON.stringify({ playerIds: selectedPlayerIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể thêm kỳ thủ.');
      onNotify('success', `Đã thêm ${selectedPlayerIds.length} kỳ thủ vào giải đấu.`);
      setAddModalOpen(false);
      void loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi thêm kỳ thủ.');
    }
  };

  const handleRemoveParticipant = async (tp: TournamentPlayerDTO) => {
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}/players/${tp.playerId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể xóa kỳ thủ khỏi giải.');
      onNotify('success', `Đã xóa ${tp.fullName} khỏi giải.`);
      void loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi xóa kỳ thủ.');
    }
  };

  const handleToggleWithdraw = async (tp: TournamentPlayerDTO) => {
    try {
      const res = await authFetch(
        `/api/tournaments/${tournamentId}/players/${tp.playerId}/withdraw`,
        {
          method: 'PATCH',
          body: JSON.stringify({ withdrawn: !tp.withdrawn }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể cập nhật trạng thái.');
      onNotify(
        'success',
        !tp.withdrawn
          ? `${tp.fullName} đã rút khỏi giải và sẽ không được ghép cặp ở các vòng tiếp theo.`
          : `${tp.fullName} đã quay lại danh sách thi đấu.`,
      );
      void loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi cập nhật trạng thái.');
    }
  };

  const handleGenerateRound = async () => {
    setGenerating(true);
    setPairingWarnings([]);
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}/rounds/generate`, {
        method: 'POST',
        body: JSON.stringify({
          round1Seeding: tournament?.currentRound === 0 ? r1Seeding : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tạo cặp đấu.');
      setPairingWarnings(data.warnings ?? []);
      setSelectedRound(data.roundNumber);
      setTab('pairings');
      onNotify('success', `Đã tạo bản xem trước cặp đấu vòng ${data.roundNumber}.`);
      await loadDetail(true);
      setSelectedRound(data.roundNumber);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi bốc thăm.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSwapColors = async (roundNumber: number, matchId: number) => {
    try {
      const res = await authFetch(
        `/api/tournaments/${tournamentId}/rounds/${roundNumber}/swap-colors/${matchId}`,
        { method: 'POST' },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể đổi màu quân.');
      await loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi đổi màu quân.');
    }
  };

  const handleConfirmRound = async (roundNumber: number) => {
    setConfirming(true);
    try {
      const res = await authFetch(
        `/api/tournaments/${tournamentId}/rounds/${roundNumber}/confirm`,
        { method: 'POST' },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể công bố cặp đấu.');
      onNotify('success', `Đã xác nhận và công bố cặp đấu vòng ${roundNumber}!`);
      setPairingWarnings([]);
      await loadDetail(true);
      setSelectedRound(roundNumber);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi công bố cặp đấu.');
    } finally {
      setConfirming(false);
    }
  };

  const handleDiscardDraft = async (roundNumber: number) => {
    try {
      const res = await authFetch(
        `/api/tournaments/${tournamentId}/rounds/${roundNumber}/draft`,
        { method: 'DELETE' },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể hủy bản nháp.');
      setPairingWarnings([]);
      onNotify('success', `Đã hủy bản nháp vòng ${roundNumber}.`);
      await loadDetail(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi hủy bản nháp.');
    }
  };

  const handleUpdateResult = async (match: MatchDTO, result: MatchResult) => {
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}/matches/${match.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ result }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể lưu kết quả.');
      await loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi lưu kết quả.');
    }
  };

  const openTiebreakModal = () => {
    if (!tournament) return;
    setTbDraft([...tournament.tiebreakOrder]);
    setTbModalOpen(true);
  };

  const moveTb = (idx: number, dir: -1 | 1) => {
    const next = [...tbDraft];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setTbDraft(next);
  };

  const handleSaveTiebreak = async () => {
    try {
      const res = await authFetch(`/api/tournaments/${tournamentId}`, {
        method: 'PUT',
        body: JSON.stringify({ tiebreakOrder: tbDraft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể cập nhật hệ số phụ.');
      setTbModalOpen(false);
      onNotify('success', 'Đã cập nhật thứ tự hệ số phụ và tính lại bảng xếp hạng.');
      await loadDetail(true);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi cập nhật hệ số phụ.');
    }
  };

  if (loading && !tournament) {
    return (
      <div className="space-y-4">
        <div className="h-10 bg-slate-200/70 rounded-lg animate-pulse w-1/3" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!tournament) {
    return (
      <div className="p-10 bg-white border border-slate-200 rounded-xl text-center">
        <p className="text-slate-600">Không tìm thấy giải đấu này.</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 px-4 py-2 text-xs font-medium bg-[#001427] text-white rounded-lg cursor-pointer"
        >
          Quay lại danh sách
        </button>
      </div>
    );
  }

  const activeRoundObj = rounds.find((r) => r.roundNumber === selectedRound);
  const currentRoundComplete =
    tournament.currentRound === 0 ||
    (rounds
      .find((r) => r.roundNumber === tournament.currentRound)
      ?.matches.every((m) => m.result !== 'pending') ??
      false);

  const hasDraft = rounds.some((r) => r.status === 'draft');
  const canGenerateNext =
    isAdmin &&
    !hasDraft &&
    tournament.currentRound < tournament.totalRounds &&
    currentRoundComplete &&
    participants.filter((p) => !p.withdrawn).length >= 2;

  const displayedStandings: StandingRow[] =
    standingsRound > 0 && standingsByRound[standingsRound]
      ? standingsByRound[standingsRound]
      : standings;

  const filteredStandings = displayedStandings.filter((s) => {
    const q = standingsSearch.trim().toLowerCase();
    if (!q) return true;
    return s.fullName.toLowerCase().includes(q) || s.code.toLowerCase().includes(q);
  });

  const nextRoundLabel =
    tournament.currentRound === 0 ? 'Bốc thăm vòng 1' : `Bốc thăm vòng ${tournament.currentRound + 1}`;

  const selectedHistoryPlayer = participants.find((p) => p.playerId === historyPlayerId);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-200 pb-4 space-y-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-[#001427] btn-transition cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Danh sách giải đấu
        </button>

        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-3xl font-bold text-[#001427] tracking-tight leading-tight">
              {tournament.name}
            </h1>
            <p className="text-xs text-slate-500 tabular-nums">
              Ngày {tournament.date}
              <span aria-hidden="true" className="mx-1.5">·</span>
              {tournament.format === 'swiss_dutch'
                ? 'Hệ Thụy Sĩ (Dutch System)'
                : 'Hệ Thụy Sĩ tiêu chuẩn'}
              <span aria-hidden="true" className="mx-1.5">·</span>
              {participants.filter((p) => !p.withdrawn).length} kỳ thủ đang thi đấu
              <span aria-hidden="true" className="mx-1.5">·</span>
              Vòng {tournament.currentRound} / {tournament.totalRounds}
            </p>
            {tournament.notes && (
              <p className="text-xs text-slate-600 pt-1 max-w-2xl">{tournament.notes}</p>
            )}
          </div>

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {tournament.currentRound === 0 && !hasDraft && (
                <select
                  value={r1Seeding}
                  onChange={(e) => setR1Seeding(e.target.value as Round1Seeding)}
                  className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                >
                  <option value="elo">Vòng 1: Hạt giống theo Elo</option>
                  <option value="random">Vòng 1: Bốc thăm ngẫu nhiên</option>
                </select>
              )}
              {canGenerateNext && (
                <button
                  type="button"
                  onClick={() => void handleGenerateRound()}
                  disabled={generating}
                  className="px-4 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg flex items-center gap-1.5 btn-transition whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>{generating ? 'Đang ghép cặp...' : nextRoundLabel}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* 4 Section Tabs */}
        <div className="flex items-center gap-6 pt-2 overflow-x-auto no-print">
          {(
            [
              { key: 'players', label: `A. Danh sách kỳ thủ (${participants.length})` },
              { key: 'pairings', label: 'B. Cặp đấu' },
              { key: 'standings', label: 'C. Bảng xếp hạng' },
              { key: 'history', label: 'D. Lịch sử thi đấu' },
            ] as Array<{ key: DetailTab; label: string }>
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`pb-2.5 text-sm font-medium border-b-2 btn-transition whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.key
                  ? 'border-[#D1AA52] text-[#001427] font-semibold'
                  : 'border-transparent text-slate-500 hover:text-[#001427]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* SECTION A: PARTICIPANTS */}
      {tab === 'players' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-slate-500 tabular-nums">
              {participants.filter((p) => !p.withdrawn).length} đang thi đấu ·{' '}
              {participants.filter((p) => p.withdrawn).length} đã rút lui
            </p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => void openAddPlayersModal()}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#001427] hover:bg-[#0F2947] rounded-lg flex items-center gap-1.5 btn-transition cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Chọn kỳ thủ từ kho</span>
              </button>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#071B33] text-white text-xs text-left">
                    <th className="py-3 px-4 font-semibold w-16 text-center">Hạt giống</th>
                    <th className="py-3 px-4 font-semibold">Mã KT</th>
                    <th className="py-3 px-4 font-semibold">Họ và tên</th>
                    <th className="py-3 px-4 font-semibold">Khoa / ngành</th>
                    <th className="py-3 px-4 font-semibold text-right">Elo</th>
                    <th className="py-3 px-4 font-semibold">Trạng thái</th>
                    {isAdmin && <th className="py-3 px-4 font-semibold text-right">Thao tác</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {participants.length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 7 : 6} className="py-12 text-center text-slate-500 text-sm">
                        Chưa có kỳ thủ nào tham gia giải này.
                        {isAdmin && ' Nhấn "Chọn kỳ thủ từ kho" để thêm từ danh sách đã lưu.'}
                      </td>
                    </tr>
                  ) : (
                    participants.map((tp, idx) => (
                      <tr key={tp.id} className={tp.withdrawn ? 'opacity-60 bg-slate-50' : 'hover:bg-slate-50'}>
                        <td className="py-2.5 px-4 font-mono text-xs text-center text-slate-500 tabular-nums">
                          {tp.seedNumber ?? idx + 1}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs font-medium text-[#0F2947]">
                          {tp.code}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-[#001427] whitespace-nowrap">
                          {tp.fullName}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-slate-500">
                          {[tp.faculty, tp.major].filter(Boolean).join(' · ') || '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-right tabular-nums">
                          {tp.elo ?? '—'}
                        </td>
                        <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                          <span className={tp.withdrawn ? 'text-red-700 font-medium' : 'text-emerald-700'}>
                            {tp.withdrawn ? 'Đã rút khỏi giải' : 'Đang thi đấu'}
                          </span>
                        </td>
                        {isAdmin && (
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleToggleWithdraw(tp)}
                                className="px-2.5 py-1 text-xs text-slate-600 hover:text-[#8F6B22] hover:bg-amber-50 rounded-md flex items-center gap-1 btn-transition cursor-pointer"
                                title={tp.withdrawn ? 'Cho quay lại giải' : 'Rút khỏi giải'}
                              >
                                <UserMinus className="w-3.5 h-3.5" />
                                <span>{tp.withdrawn ? 'Quay lại' : 'Rút lui'}</span>
                              </button>
                              {tournament.currentRound === 0 && !hasDraft && (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveParticipant(tp)}
                                  className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md btn-transition cursor-pointer"
                                  title="Xóa khỏi giải"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SECTION B: PAIRINGS & RESULTS */}
      {tab === 'pairings' && (
        <div className="space-y-4">
          {rounds.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl py-16 px-6 text-center space-y-2">
              <h3 className="text-lg font-semibold text-[#001427]">Chưa có cặp đấu nào</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                {participants.length < 2
                  ? 'Vui lòng chuyển sang mục "A. Danh sách kỳ thủ" để thêm ít nhất 2 kỳ thủ trước khi bốc thăm vòng 1.'
                  : isAdmin
                    ? 'Nhấn nút "Bốc thăm vòng 1" ở góc trên để hệ thống ghép cặp tự động theo hệ Thụy Sĩ.'
                    : 'Ban tổ chức chưa công bố cặp đấu vòng 1.'}
              </p>
            </div>
          ) : (
            <>
              {/* Round Selector Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                  {rounds.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSelectedRound(r.roundNumber)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md btn-transition whitespace-nowrap cursor-pointer ${
                        selectedRound === r.roundNumber
                          ? 'bg-white text-[#001427] shadow-sm font-semibold'
                          : 'text-slate-600 hover:text-[#001427]'
                      }`}
                    >
                      Vòng {r.roundNumber}
                      {r.status === 'draft' ? ' (Xem trước)' : ''}
                    </button>
                  ))}
                </div>

                {activeRoundObj && activeRoundObj.status === 'draft' && isAdmin && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleGenerateRound()}
                      disabled={generating}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      <span>Ghép lại</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDiscardDraft(activeRoundObj.roundNumber)}
                      className="px-3 py-2 text-xs font-medium text-red-600 bg-white border border-red-200 rounded-lg hover:bg-red-50 flex items-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Hủy bản nháp</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmRound(activeRoundObj.roundNumber)}
                      disabled={confirming}
                      className="px-4 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {confirming
                          ? 'Đang công bố...'
                          : `Xác nhận & công bố vòng ${activeRoundObj.roundNumber}`}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Draft Banner */}
              {activeRoundObj?.status === 'draft' && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  <p className="font-semibold">
                    Chế độ xem trước — Vòng {activeRoundObj.roundNumber} chưa được công bố cho Người xem.
                  </p>
                  <p>
                    Admin có thể kiểm tra từng cặp đấu, đổi màu Trắng/Đen ở từng bàn nếu cần, rồi nhấn
                    &ldquo;Xác nhận &amp; công bố&rdquo;.
                  </p>
                  {pairingWarnings.map((w, idx) => (
                    <p key={idx} className="flex items-start gap-1.5 pt-1 text-amber-800">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </p>
                  ))}
                </div>
              )}

              {/* Matches Table */}
              {activeRoundObj && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-[#071B33] text-white text-xs text-left">
                          <th className="py-3 px-4 font-semibold w-16 text-center">Bàn</th>
                          <th className="py-3 px-4 font-semibold">Kỳ thủ Trắng (W)</th>
                          <th className="py-3 px-4 font-semibold text-center w-48">Kết quả</th>
                          <th className="py-3 px-4 font-semibold">Kỳ thủ Đen (B)</th>
                          {isAdmin && activeRoundObj.status === 'draft' && (
                            <th className="py-3 px-4 font-semibold text-right w-28">Đổi màu</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeRoundObj.matches.map((m) => (
                          <tr key={m.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 font-mono text-xs text-center font-semibold text-slate-500 tabular-nums">
                              {m.boardNumber}
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-3.5 h-3.5 rounded-sm bg-white border border-slate-400 shrink-0"
                                  title="Quân Trắng"
                                />
                                <div>
                                  <p className="font-medium text-[#001427] leading-tight">
                                    {m.whiteName || '—'}
                                  </p>
                                  <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                                    {m.whiteCode}
                                    {m.whiteElo !== null ? ` · Elo ${m.whiteElo}` : ''}
                                  </p>
                                </div>
                              </div>
                            </td>

                            <td className="py-3 px-4 text-center">
                              {m.isBye ? (
                                <span className="text-xs font-medium text-[#8F6B22]">
                                  Miễn đấu (+{fmtScore(tournament.byePoints)} đ)
                                </span>
                              ) : activeRoundObj.status === 'draft' ? (
                                <span className="text-xs text-slate-400">Chờ công bố</span>
                              ) : isAdmin ? (
                                <div className="flex flex-col items-center gap-1.5">
                                  <div className="inline-flex items-center rounded-md border border-slate-200 overflow-hidden bg-white">
                                    {(
                                      [
                                        { val: '1-0', label: '1-0' },
                                        { val: '0.5-0.5', label: '½-½' },
                                        { val: '0-1', label: '0-1' },
                                      ] as Array<{ val: MatchResult; label: string }>
                                    ).map((opt) => (
                                      <button
                                        key={opt.val}
                                        type="button"
                                        onClick={() => void handleUpdateResult(m, opt.val)}
                                        className={`px-2.5 py-1 text-xs font-mono font-semibold btn-transition cursor-pointer ${
                                          m.result === opt.val
                                            ? 'bg-[#001427] text-[#F2DC9B]'
                                            : 'text-slate-600 hover:bg-slate-100'
                                        }`}
                                      >
                                        {opt.label}
                                      </button>
                                    ))}
                                  </div>
                                  <select
                                    value={m.result}
                                    onChange={(e) =>
                                      void handleUpdateResult(m, e.target.value as MatchResult)
                                    }
                                    className="text-[11px] text-slate-500 bg-transparent border border-slate-200 rounded px-1.5 py-0.5 focus:outline-none focus:border-[#0F2947] cursor-pointer"
                                  >
                                    <option value="pending">Chưa thi đấu</option>
                                    <option value="1-0">1-0 (Trắng thắng)</option>
                                    <option value="0.5-0.5">0,5-0,5 (Hòa)</option>
                                    <option value="0-1">0-1 (Đen thắng)</option>
                                    <option value="1-0F">1-0F (Đen vắng / bỏ cuộc)</option>
                                    <option value="0-1F">0-1F (Trắng vắng / bỏ cuộc)</option>
                                    <option value="0-0F">0-0F (Cả hai vắng mặt)</option>
                                  </select>
                                </div>
                              ) : (
                                <span className="font-mono text-sm font-semibold text-[#001427] tabular-nums">
                                  {RESULT_LABELS[m.result].split(' (')[0]}
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-4">
                              {m.isBye ? (
                                <span className="text-xs text-slate-400 italic">Lượt nghỉ (Bye)</span>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span
                                    className="w-3.5 h-3.5 rounded-sm bg-[#071B33] border border-[#071B33] shrink-0"
                                    title="Quân Đen"
                                  />
                                  <div>
                                    <p className="font-medium text-[#001427] leading-tight">
                                      {m.blackName || '—'}
                                    </p>
                                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                                      {m.blackCode}
                                      {m.blackElo !== null ? ` · Elo ${m.blackElo}` : ''}
                                    </p>
                                  </div>
                                </div>
                              )}
                            </td>

                            {isAdmin && activeRoundObj.status === 'draft' && (
                              <td className="py-3 px-4 text-right">
                                {!m.isBye && (
                                  <button
                                    type="button"
                                    onClick={() => void handleSwapColors(activeRoundObj.roundNumber, m.id)}
                                    className="px-2.5 py-1.5 text-xs font-medium text-[#0F2947] bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1 cursor-pointer"
                                    title="Hoán đổi Trắng / Đen"
                                  >
                                    <ArrowLeftRight className="w-3 h-3" />
                                    <span>Đổi màu</span>
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* SECTION C: STANDINGS */}
      {tab === 'standings' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 no-print">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={standingsSearch}
                  onChange={(e) => setStandingsSearch(e.target.value)}
                  placeholder="Tìm kỳ thủ trên BXH..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0F2947]"
                />
              </div>

              {tournament.currentRound > 0 && (
                <select
                  value={String(standingsRound)}
                  onChange={(e) => setStandingsRound(Number(e.target.value))}
                  className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0F2947]"
                >
                  {Array.from({ length: tournament.currentRound }, (_, i) => i + 1).map((rn) => (
                    <option key={rn} value={String(rn)}>
                      Sau vòng {rn}
                      {rn === tournament.currentRound ? ' (Mới nhất)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={openTiebreakModal}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Cấu hình hệ số phụ</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => exportStandingsExcel(tournament, displayedStandings, standingsRound)}
                disabled={displayedStandings.length === 0}
                className="px-3 py-1.5 text-xs font-medium text-[#001427] bg-white border border-[#001427]/25 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Xuất Excel</span>
              </button>
              <button
                type="button"
                onClick={() => void exportStandingsPdf(tournament, displayedStandings, standingsRound)}
                disabled={displayedStandings.length === 0}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#001427] hover:bg-[#0F2947] rounded-lg flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Xuất PDF</span>
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Thứ tự ưu tiên hệ số phụ:{' '}
            <span className="font-medium text-slate-700">
              {tournament.tiebreakOrder.map((tb) => TIEBREAK_LABELS[tb]).join(' → ')}
            </span>
          </p>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#071B33] text-white text-xs text-left">
                    <th className="py-3 px-3 font-semibold text-center w-14">Hạng</th>
                    <th className="py-3 px-3 font-semibold whitespace-nowrap">Mã KT</th>
                    <th className="py-3 px-3 font-semibold whitespace-nowrap">Họ và tên</th>
                    <th className="py-3 px-3 font-semibold text-right whitespace-nowrap">Điểm</th>
                    <th className="py-3 px-2 font-semibold text-center">T</th>
                    <th className="py-3 px-2 font-semibold text-center">H</th>
                    <th className="py-3 px-2 font-semibold text-center">B</th>
                    {tournament.tiebreakOrder.map((tb) => (
                      <th
                        key={tb}
                        className="py-3 px-3 font-semibold text-right whitespace-nowrap"
                        title={TIEBREAK_LABELS[tb]}
                      >
                        {tb === 'buchholz_cut1'
                          ? 'BH-1'
                          : tb === 'buchholz'
                            ? 'BH'
                            : tb === 'sonneborn_berger'
                              ? 'SB'
                              : tb === 'direct_encounter'
                                ? 'ĐK'
                                : 'Thắng'}
                      </th>
                    ))}
                    <th className="py-3 px-2 font-semibold text-center whitespace-nowrap">Trắng</th>
                    <th className="py-3 px-2 font-semibold text-center whitespace-nowrap">Đen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredStandings.length === 0 ? (
                    <tr>
                      <td
                        colSpan={9 + tournament.tiebreakOrder.length}
                        className="py-12 text-center text-sm text-slate-500"
                      >
                        Chưa có dữ liệu bảng xếp hạng.
                      </td>
                    </tr>
                  ) : (
                    filteredStandings.map((row) => (
                      <tr
                        key={row.playerId}
                        onClick={() => {
                          setHistoryPlayerId(row.playerId);
                          setTab('history');
                        }}
                        className={`hover:bg-slate-50 cursor-pointer ${row.withdrawn ? 'opacity-60' : ''}`}
                      >
                        <td
                          className={`py-2.5 px-3 font-mono text-xs text-center tabular-nums font-bold ${
                            row.rank === 1
                              ? 'text-[#8F6B22]'
                              : row.rank <= 3
                                ? 'text-[#0F2947]'
                                : 'text-slate-500 font-medium'
                          }`}
                        >
                          {row.rank}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs text-[#0F2947] whitespace-nowrap">
                          {row.code}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[#001427] whitespace-nowrap">
                          {row.fullName}
                          {row.withdrawn && (
                            <span className="ml-2 text-[11px] font-normal text-red-600">
                              (Rút lui)
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-sm font-bold text-right text-[#001427] tabular-nums">
                          {fmtScore(row.score)}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-xs text-center text-emerald-700 tabular-nums">
                          {row.wins}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-xs text-center text-slate-600 tabular-nums">
                          {row.draws}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-xs text-center text-slate-500 tabular-nums">
                          {row.losses}
                        </td>
                        {tournament.tiebreakOrder.map((tb) => (
                          <td
                            key={tb}
                            className="py-2.5 px-3 font-mono text-xs text-right text-slate-600 tabular-nums"
                          >
                            {fmtScore(row.tiebreakValues[tb] ?? 0)}
                          </td>
                        ))}
                        <td className="py-2.5 px-2 font-mono text-xs text-center text-slate-600 tabular-nums">
                          {row.whiteCount}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-xs text-center text-slate-600 tabular-nums">
                          {row.blackCount}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-[11px] text-slate-400">
            Chú thích: T = Thắng · H = Hòa · B = Thua · BH = Buchholz · BH-1 = Buchholz Cut-1 · SB = Sonneborn-Berger · ĐK = Đối kháng trực tiếp. Nhấp vào một kỳ thủ để xem lịch sử thi đấu.
          </p>
        </div>
      )}

      {/* SECTION D: PLAYER HISTORY */}
      {tab === 'history' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label className="text-xs font-semibold text-slate-600 whitespace-nowrap">
              Chọn kỳ thủ:
            </label>
            <select
              value={historyPlayerId ?? ''}
              onChange={(e) => setHistoryPlayerId(Number(e.target.value))}
              className="w-full sm:w-96 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
            >
              {participants.map((p) => (
                <option key={p.playerId} value={p.playerId}>
                  {p.code} — {p.fullName} {p.elo !== null ? `(Elo ${p.elo})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {selectedHistoryPlayer && (
              <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-[#001427]">
                    {selectedHistoryPlayer.fullName}
                  </h3>
                  <p className="text-xs font-mono text-slate-500">
                    {selectedHistoryPlayer.code}
                    {selectedHistoryPlayer.elo !== null ? ` · Elo ${selectedHistoryPlayer.elo}` : ''}
                    {selectedHistoryPlayer.faculty ? ` · ${selectedHistoryPlayer.faculty}` : ''}
                  </p>
                </div>
                <p className="text-xs font-mono font-semibold text-[#8F6B22] tabular-nums">
                  Tổng điểm:{' '}
                  {fmtScore(
                    historyItems.reduce((sum, item) => sum + item.scoreEarned, 0),
                  )}
                </p>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#071B33] text-white text-xs text-left">
                    <th className="py-3 px-4 font-semibold text-center w-20">Vòng</th>
                    <th className="py-3 px-4 font-semibold text-center w-20">Bàn</th>
                    <th className="py-3 px-4 font-semibold">Đối thủ</th>
                    <th className="py-3 px-4 font-semibold text-center w-28">Màu quân</th>
                    <th className="py-3 px-4 font-semibold text-center w-44">Kết quả</th>
                    <th className="py-3 px-4 font-semibold text-right w-24">Điểm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {historyLoading ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-xs text-slate-400">
                        Đang tải lịch sử...
                      </td>
                    </tr>
                  ) : historyItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                        Chưa có ván đấu nào được công bố cho kỳ thủ này.
                      </td>
                    </tr>
                  ) : (
                    historyItems.map((h) => (
                      <tr key={h.roundNumber}>
                        <td className="py-2.5 px-4 font-mono text-xs text-center tabular-nums">
                          {h.roundNumber}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-center text-slate-500 tabular-nums">
                          {h.boardNumber}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-[#001427]">
                          {h.opponentName}
                          {h.opponentCode && (
                            <span className="ml-2 text-xs font-mono text-slate-400 font-normal">
                              {h.opponentCode}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-center text-xs">
                          {h.color === 'white'
                            ? 'Trắng'
                            : h.color === 'black'
                              ? 'Đen'
                              : 'Miễn đấu'}
                        </td>
                        <td className="py-2.5 px-4 text-center text-xs font-mono">
                          {RESULT_LABELS[h.result]}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-xs font-bold text-[#001427] tabular-nums">
                          {h.result === 'pending' ? '—' : `+${fmtScore(h.scoreEarned)}`}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ADD PLAYERS FROM DB MODAL */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
          <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between shrink-0">
              <h2 className="text-xl font-bold text-[#F2DC9B]">Chọn kỳ thủ từ cơ sở dữ liệu</h2>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={playerSearch}
                  onChange={(e) => setPlayerSearch(e.target.value)}
                  placeholder="Tìm tên, mã kỳ thủ hoặc MSSV..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#0F2947]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (selectedPlayerIds.length === availablePlayers.length) {
                    setSelectedPlayerIds([]);
                  } else {
                    setSelectedPlayerIds(availablePlayers.map((p) => p.id));
                  }
                }}
                className="px-3 py-2 text-xs font-medium text-[#0F2947] bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
              >
                {selectedPlayerIds.length === availablePlayers.length && availablePlayers.length > 0
                  ? 'Bỏ chọn tất cả'
                  : `Chọn tất cả (${availablePlayers.length})`}
              </button>
            </div>

            <div className="overflow-y-auto flex-1 divide-y divide-slate-100">
              {availablePlayers.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  Không còn kỳ thủ hoạt động nào chưa tham gia giải.
                </div>
              ) : (
                availablePlayers.map((p) => {
                  const checked = selectedPlayerIds.includes(p.id);
                  return (
                    <label
                      key={p.id}
                      className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setSelectedPlayerIds((prev) =>
                              checked ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                            );
                          }}
                          className="w-4 h-4 accent-[#001427]"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#001427] truncate">
                            {p.fullName}
                          </p>
                          <p className="text-xs font-mono text-slate-400">
                            {p.code}
                            {p.studentId ? ` · ${p.studentId}` : ''}
                            {p.faculty ? ` · ${p.faculty}` : ''}
                            {p.major && p.major !== p.faculty ? ` / ${p.major}` : ''}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-mono text-slate-600 tabular-nums shrink-0">
                        {p.elo !== null ? `Elo ${p.elo}` : 'Chưa có Elo'}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void handleAddSelectedPlayers()}
                disabled={selectedPlayerIds.length === 0}
                className="px-5 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                Thêm {selectedPlayerIds.length} kỳ thủ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TIEBREAK CONFIGURATION MODAL */}
      {tbModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/55 p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="px-6 py-4 bg-[#001427] text-white flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#F2DC9B]">Thứ tự xét hệ số phụ</h2>
              <button
                type="button"
                onClick={() => setTbModalOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-500">
                Khi lưu, bảng xếp hạng của tất cả các vòng trong giải đấu này sẽ được tự động tính toán lại.
              </p>
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {tbDraft.map((tb, idx) => (
                  <div key={tb} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-slate-400 w-4">{idx + 1}.</span>
                      <span className="font-medium text-[#001427]">{TIEBREAK_LABELS[tb]}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveTb(idx, -1)}
                        disabled={idx === 0}
                        className="p-1 text-slate-500 hover:text-[#001427] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveTb(idx, 1)}
                        disabled={idx === tbDraft.length - 1}
                        className="p-1 text-slate-500 hover:text-[#001427] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTbModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveTiebreak()}
                  className="px-5 py-2 text-xs font-semibold text-[#001427] bg-[#D1AA52] hover:bg-[#C19A42] rounded-lg cursor-pointer"
                >
                  Lưu &amp; tính lại BXH
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
