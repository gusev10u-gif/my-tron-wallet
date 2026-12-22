/* Минимальные типы Telegram.WebApp, которые нам нужны. */
type Cb<T> = (err: unknown, value?: T, canRestore?: boolean) => void;

export interface SecureStorageApi {
  setItem(key: string, value: string, cb?: Cb<boolean>): void;
  getItem(key: string, cb: Cb<string | null>): void;
  restoreItem(key: string, cb?: Cb<string>): void;
  removeItem(key: string, cb?: Cb<boolean>): void;
  clear(cb?: Cb<boolean>): void;
}

export interface BiometricManagerApi {
  isInited: boolean;
  isBiometricAvailable: boolean;
  isAccessGranted: boolean;
  isBiometricTokenSaved: boolean;
  biometricType?: 'finger' | 'face' | 'unknown';
  init(cb?: () => void): void;
  requestAccess(params: { reason?: string }, cb?: (granted: boolean) => void): void;
  authenticate(params: { reason?: string }, cb?: (ok: boolean, token?: string) => void): void;
  updateBiometricToken(token: string, cb?: (ok: boolean) => void): void;
}

export interface WebApp {
  initData: string;
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  isVersionAtLeast(v: string): boolean;
  ready(): void;
  expand(): void;
  close(): void;
  showAlert(msg: string, cb?: () => void): void;
  showConfirm(msg: string, cb: (ok: boolean) => void): void;
  openLink(url: string): void;
  openTelegramLink(url: string): void;
  disableVerticalSwipes?: () => void;
  setBackgroundColor?: (c: string) => void;
  setHeaderColor?: (c: string) => void;
  onEvent?: (e: string, cb: () => void) => void;
  offEvent?: (e: string, cb: () => void) => void;
  enableClosingConfirmation?: () => void;
  BackButton?: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void };
  HapticFeedback?: { notificationOccurred(t: 'error' | 'success' | 'warning'): void };
  SecureStorage?: SecureStorageApi;
  BiometricManager?: BiometricManagerApi;
  showScanQrPopup?: (p: { text?: string }, cb: (text: string) => boolean | void) => void;
  closeScanQrPopup?: () => void;
}

declare global {
  interface Window { Telegram?: { WebApp: WebApp } }
}

export const tg: WebApp | undefined = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

export const insideTelegram = () => !!tg?.initData;

export function haptic(t: 'error' | 'success' | 'warning') {
  tg?.HapticFeedback?.notificationOccurred(t);
}
