import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Trophy, Users, LogIn, LogOut, Shield, Menu, X } from 'lucide-react';
import {
  auth,
  authFetch,
  getFirebaseAuthErrorMessage,
  logOut,
  signInWithGoogle,
} from './lib/firebase.ts';
import { LOGO_URL } from './lib/assets.ts';
import { isStaticGitHubPages } from './lib/localStore.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { AdminEmailsModal } from './components/AdminEmailsModal.tsx';
import { PlayersView } from './components/PlayersView.tsx';
import { TournamentsView } from './components/TournamentsView.tsx';
import { TournamentDetailView } from './components/TournamentDetailView.tsx';
import type { AuthUserDTO, TournamentDTO } from './shared/types.ts';

type NavSection = 'tournaments' | 'players';

export default function App() {
  const [section, setSection] = useState<NavSection>('tournaments');
  const [selectedTournamentId, setSelectedTournamentId] = useState<number | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [tournaments, setTournaments] = useState<TournamentDTO[]>([]);
  const [tournamentsLoading, setTournamentsLoading] = useState(true);

  const [user, setUser] = useState<AuthUserDTO | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  const syncPromiseRef = useRef<Promise<boolean> | null>(null);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const notify = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 4500);
  };

  const loadTournaments = async () => {
    setTournamentsLoading(true);
    try {
      const res = await authFetch('/api/tournaments');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tải danh sách giải đấu.');
      setTournaments(data.tournaments ?? []);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Lỗi tải dữ liệu.');
    } finally {
      setTournamentsLoading(false);
    }
  };

  const syncUserWithServer = (forceRefreshToken = false): Promise<boolean> => {
    if (syncPromiseRef.current) {
      return syncPromiseRef.current;
    }

    const promise = (async () => {
      try {
        const res = await authFetch('/api/auth/me', {}, forceRefreshToken);
        const rawText = await res.text();
        let data: { user?: AuthUserDTO; error?: string } = {};
        if (rawText) {
          try {
            data = JSON.parse(rawText) as { user?: AuthUserDTO; error?: string };
          } catch {
            data = {};
          }
        }

        if (!res.ok) {
          const message =
            data.error ||
            `Không thể xác thực tài khoản (HTTP ${res.status}). Vui lòng thử đăng nhập lại.`;
          setAuthError(message);
          notify('error', message);
          setUser(null);
          // Only force sign-out on explicit authorization rejection (domain restriction)
          if (res.status === 403 || res.status === 401) {
            await logOut();
          }
          return false;
        }

        if (!data.user) {
          setAuthError('Phản hồi xác thực từ máy chủ không hợp lệ.');
          setUser(null);
          return false;
        }

        setUser(data.user);
        setAuthError(null);
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Lỗi kết nối khi xác thực tài khoản.');
        setUser(null);
        return false;
      } finally {
        syncPromiseRef.current = null;
      }
    })();

    syncPromiseRef.current = promise;
    return promise;
  };

  const staticMode = isStaticGitHubPages();

  useEffect(() => {
    if (staticMode) {
      setUser({
        id: 1,
        uid: 'local-admin',
        email: 'admin@hcmussh.edu.vn',
        displayName: 'Ban tổ chức',
        role: 'admin',
      });
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setAuthReady(true);
        return;
      }
      void syncUserWithServer(false).finally(() => {
        setAuthReady(true);
      });
    });
    return () => unsub();
  }, [staticMode]);

  useEffect(() => {
    void loadTournaments();
  }, []);

  const handleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
      const ok = await syncUserWithServer(true);
      if (ok) {
        setAuthModalOpen(false);
        notify('success', 'Đăng nhập thành công.');
        void loadTournaments();
      }
    } catch (err) {
      const msg = getFirebaseAuthErrorMessage(err);
      if (msg) {
        setAuthError(msg);
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setUser(null);
    notify('success', 'Đã đăng xuất.');
  };

  const isAdmin = user?.role === 'admin';

  const navigate = (next: NavSection) => {
    setSection(next);
    setSelectedTournamentId(null);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-[#F5F7FA] text-[#0B192C]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-[#001427] text-white border-r border-[#0F2947]">
        <div className="px-5 py-6 border-b border-white/10 flex items-center gap-3">
          <img
            src={LOGO_URL}
            alt="USSH CHESS CLUB"
            className="w-11 h-11 rounded-lg object-cover shrink-0 bg-[#001427]"
            referrerPolicy="no-referrer"
          />
          <div className="min-w-0">
            <div className="font-club-serif text-lg font-bold text-[#F2DC9B] tracking-wide leading-none truncate">
              USSH CHESS CLUB
            </div>
            <p className="text-[11px] text-slate-400 mt-1 leading-tight">
              Hệ thống giải Thụy Sĩ
            </p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          <button
            type="button"
            onClick={() => navigate('tournaments')}
            className={`w-full px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 btn-transition cursor-pointer ${
              section === 'tournaments'
                ? 'bg-[#0F2947] text-[#F2DC9B]'
                : 'text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Trophy className="w-4 h-4 shrink-0" />
            <span>Giải đấu</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('players')}
            className={`w-full px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 btn-transition cursor-pointer ${
              section === 'players'
                ? 'bg-[#0F2947] text-[#F2DC9B]'
                : 'text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Users className="w-4 h-4 shrink-0" />
            <span>Quản lý kỳ thủ</span>
          </button>
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3">
          {authReady && user ? (
            <div className="space-y-2.5">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-white truncate">{user.displayName}</p>
                <p className="text-[11px] text-slate-400 truncate font-mono">{user.email}</p>
                <p className="text-[11px] text-[#E5C678] font-medium pt-0.5">
                  {user.role === 'admin' ? 'Vai trò: Admin' : 'Vai trò: Người xem'}
                </p>
              </div>
              {isAdmin && !staticMode && (
                <button
                  type="button"
                  onClick={() => setAdminModalOpen(true)}
                  className="w-full py-2 px-3 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 flex items-center justify-center gap-2 btn-transition cursor-pointer"
                >
                  <Shield className="w-3.5 h-3.5 text-[#E5C678]" />
                  <span>Phân quyền Admin</span>
                </button>
              )}
              {!staticMode && (
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="w-full py-2 px-3 rounded-lg border border-white/15 hover:bg-white/10 text-xs font-medium text-slate-200 flex items-center justify-center gap-2 btn-transition cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Đăng xuất</span>
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAuthError(null);
                setAuthModalOpen(true);
              }}
              className="w-full py-2.5 px-3 rounded-lg bg-[#D1AA52] hover:bg-[#C19A42] text-[#001427] text-xs font-semibold flex items-center justify-center gap-2 btn-transition cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>Đăng nhập @hcmussh</span>
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-64 max-w-[80vw] bg-[#001427] text-white flex flex-col z-50 h-full">
            <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <img
                  src={LOGO_URL}
                  alt="USSH CHESS CLUB"
                  className="w-9 h-9 rounded-lg object-cover"
                  referrerPolicy="no-referrer"
                />
                <span className="font-club-serif text-base font-bold text-[#F2DC9B]">
                  USSH Chess Club
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              <button
                type="button"
                onClick={() => navigate('tournaments')}
                className={`w-full px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 cursor-pointer ${
                  section === 'tournaments'
                    ? 'bg-[#0F2947] text-[#F2DC9B]'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                <Trophy className="w-4 h-4" />
                <span>Giải đấu</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('players')}
                className={`w-full px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 cursor-pointer ${
                  section === 'players'
                    ? 'bg-[#0F2947] text-[#F2DC9B]'
                    : 'text-slate-300 hover:bg-white/5'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>Quản lý kỳ thủ</span>
              </button>
            </nav>
            <div className="p-4 border-t border-white/10 space-y-2">
              {user ? (
                <>
                  <p className="text-xs font-medium truncate">{user.displayName}</p>
                  <p className="text-[11px] text-[#E5C678]">
                    {user.role === 'admin' ? 'Admin' : 'Người xem'}
                  </p>
                  {isAdmin && !staticMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        setAdminModalOpen(true);
                      }}
                      className="w-full py-2 text-xs bg-white/10 rounded-lg cursor-pointer"
                    >
                      Phân quyền Admin
                    </button>
                  )}
                  {!staticMode && (
                    <button
                      type="button"
                      onClick={() => void handleSignOut()}
                      className="w-full py-2 text-xs border border-white/20 rounded-lg cursor-pointer"
                    >
                      Đăng xuất
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setAuthModalOpen(true);
                  }}
                  className="w-full py-2.5 text-xs font-semibold bg-[#D1AA52] text-[#001427] rounded-lg cursor-pointer"
                >
                  Đăng nhập
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar (Mobile menu + Breadcrumb + Primary status) */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 hover:text-[#001427] rounded-lg cursor-pointer"
              aria-label="Mở menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-500 truncate whitespace-nowrap">
              <span className="font-semibold text-[#001427]">USSH CHESS CLUB</span>
              <span aria-hidden="true" className="mx-2 text-slate-300">/</span>
              <span>
                {section === 'players'
                  ? 'Quản lý kỳ thủ'
                  : selectedTournamentId
                    ? 'Chi tiết giải đấu'
                    : 'Danh sách giải đấu'}
              </span>
            </div>
          </div>

          <div className="shrink-0">
            {user ? (
              <span className="text-xs text-slate-600 whitespace-nowrap">
                {user.displayName}
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                <span className={isAdmin ? 'text-[#8F6B22] font-semibold' : 'text-slate-500'}>
                  {isAdmin ? 'Admin' : 'Người xem'}
                </span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setAuthModalOpen(true);
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#001427] hover:bg-[#0F2947] rounded-lg btn-transition whitespace-nowrap cursor-pointer"
              >
                Đăng nhập
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1280px] w-full mx-auto">
          {section === 'players' ? (
            <PlayersView isAdmin={isAdmin} onNotify={notify} />
          ) : selectedTournamentId !== null ? (
            <TournamentDetailView
              tournamentId={selectedTournamentId}
              isAdmin={isAdmin}
              onBack={() => {
                setSelectedTournamentId(null);
                void loadTournaments();
              }}
              onNotify={notify}
            />
          ) : (
            <TournamentsView
              tournaments={tournaments}
              loading={tournamentsLoading}
              isAdmin={isAdmin}
              onSelectTournament={(id) => setSelectedTournamentId(id)}
              onRefresh={loadTournaments}
              onNotify={notify}
            />
          )}
        </main>

        <footer className="px-4 sm:px-8 py-4 border-t border-slate-200/80 text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2 no-print">
          <span>USSH CHESS CLUB · Hệ thống tổ chức giải đấu cờ vua Thụy Sĩ</span>
          <span>Trường ĐH KHXH&amp;NV — ĐHQG-HCM</span>
        </footer>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-sm px-4 py-3 rounded-lg shadow-lg border text-xs font-medium leading-relaxed ${
            toast.type === 'success'
              ? 'bg-[#001427] text-[#F2DC9B] border-[#D1AA52]/50'
              : 'bg-red-50 text-red-800 border-red-200'
          }`}
        >
          {toast.message}
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSignIn={handleSignIn}
        loading={authLoading}
        error={authError}
      />

      <AdminEmailsModal
        open={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        onNotify={notify}
      />
    </div>
  );
}
