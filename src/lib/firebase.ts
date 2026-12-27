import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { handleFirestoreApiRequest, isStaticGitHubPages } from './firestoreStore.ts';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Keep persistence resilient across preview refreshes
void setPersistence(auth, browserLocalPersistence).catch(() => {});

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

export function getFirebaseAuthErrorMessage(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const rawMessage = err instanceof Error ? err.message : '';

  switch (code) {
    case 'auth/popup-closed-by-user':
      return '';
    case 'auth/cancelled-popup-request':
      return '';
    case 'auth/popup-blocked':
      return 'Trình duyệt đang chặn cửa sổ đăng nhập Google (popup). Vui lòng cho phép popup cho trang này hoặc mở ứng dụng ở tab mới rồi thử lại.';
    case 'auth/unauthorized-domain':
      return `Tên miền hiện tại (${window.location.hostname}) chưa được cấp phép xác thực Google. Vui lòng mở ứng dụng qua đường dẫn xem trước chính thức hoặc thêm tên miền vào Firebase Authorized Domains.`;
    case 'auth/operation-not-allowed':
      return 'Phương thức đăng nhập Google chưa được kích hoạt trong cấu hình xác thực.';
    case 'auth/network-request-failed':
      return 'Không thể kết nối tới máy chủ xác thực Google. Vui lòng kiểm tra kết nối mạng và thử lại.';
    case 'auth/web-storage-unsupported':
      return 'Trình duyệt đang chặn bộ nhớ lưu trữ phiên đăng nhập. Vui lòng tắt chế độ chặn cookie/storage bên thứ ba hoặc mở ứng dụng ở tab mới.';
    case 'auth/internal-error':
      return 'Xảy ra lỗi nội bộ từ cửa sổ đăng nhập Google. Vui lòng thử mở ứng dụng ở tab mới và đăng nhập lại.';
    default:
      if (rawMessage.includes('popup-closed-by-user') || rawMessage.includes('cancelled-popup-request')) {
        return '';
      }
      return code
        ? `Không thể xác thực tài khoản (${code}). Vui lòng thử lại hoặc mở ứng dụng ở tab mới.`
        : rawMessage || 'Đăng nhập Google thất bại. Vui lòng thử lại.';
  }
}

export async function authFetch(
  input: string,
  init: RequestInit = {},
  forceRefreshToken = false,
): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (isStaticGitHubPages()) {
    return handleFirestoreApiRequest(
      input,
      init,
      user ? { uid: user.uid, email: user.email, displayName: user.displayName } : null,
    );
  }
  const headers = new Headers(init.headers);
  if (user) {
    const token = await user.getIdToken(forceRefreshToken);
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
