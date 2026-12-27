import { X, ShieldCheck, LogIn } from 'lucide-react';
import { LOGO_URL } from '../lib/assets.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSignIn: () => Promise<void>;
  loading: boolean;
  error: string | null;
}

export function AuthModal({ open, onClose, onSignIn, loading, error }: AuthModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#001427]/60 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden">
        <div className="bg-[#001427] px-6 py-5 flex items-center justify-between border-b border-[#D1AA52]/40">
          <div className="flex items-center gap-3">
            <img
              src={LOGO_URL}
              alt="Logo USSH Chess Club"
              className="w-10 h-10 rounded-lg object-cover bg-[#001427]"
              referrerPolicy="no-referrer"
            />
            <div>
              <h2
                id="auth-modal-title"
                className="text-xl font-bold text-[#F2DC9B] tracking-wide leading-tight"
              >
                USSH Chess Club
              </h2>
              <p className="text-xs text-slate-300 mt-0.5">
                Xác thực tài khoản Google Workspace
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-300 hover:text-white rounded-lg hover:bg-white/10 btn-transition cursor-pointer"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="text-sm text-slate-600 leading-relaxed space-y-2">
            <p>
              Đăng nhập bằng tài khoản <span className="font-semibold text-[#001427]">Google / Gmail</span> đã được tài khoản chính{' '}
              <span className="font-mono font-semibold text-[#001427]">2656120064@hcmussh.edu.vn</span> cấp quyền truy cập (không cần nhập mật khẩu email trường).
            </p>
            <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-500">
              <div className="flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[#B28A35] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-700">Admin chính &amp; Admin phụ:</strong> Quản lý kỳ thủ, giải đấu, bốc thăm, kết quả. Chỉ email chính mới được cấp hoặc thu hồi quyền cho email khác.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <LogIn className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-700">Người xem:</strong> Theo dõi cặp đấu, điểm số, lịch sử thi đấu và bảng xếp hạng.
                </span>
              </div>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={onSignIn}
            disabled={loading}
            className="w-full py-3 px-4 rounded-lg bg-[#001427] hover:bg-[#0F2947] text-white text-sm font-medium flex items-center justify-center gap-3 btn-transition disabled:opacity-60 cursor-pointer"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
              <path
                fill="#4285F4"
                d="M23.74 12.27c0-.85-.07-1.47-.23-2.12H12v3.84h6.72c-.13 1.01-.85 2.53-2.46 3.55l3.73 2.89c2.22-2.05 3.75-5.06 3.75-8.16z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
              />
              <path
                fill="#34A853"
                d="M12 23c3.24 0 5.95-1.08 7.93-2.91l-3.73-2.89c-1.01.7-2.38 1.19-4.2 1.19-3.22 0-5.95-2.17-6.92-5.1L1.42 16.13C3.22 19.72 7.28 23 12 23z"
              />
            </svg>
            <span className="whitespace-nowrap">
              {loading ? 'Đang xác thực...' : 'Tiếp tục với tài khoản Google'}
            </span>
          </button>

          <p className="text-[11px] text-center text-slate-400">
            Hệ thống xác thực thông qua Google OAuth 2.0. Không lưu mật khẩu.
          </p>
        </div>
      </div>
    </div>
  );
}
