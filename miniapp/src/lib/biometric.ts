import { tg } from './telegram';

/**
 * Вход и подпись по Face ID / отпечатку через Telegram BiometricManager.
 * PIN кладётся в биометрический токен: Telegram хранит его в защищённом хранилище телефона
 * (Keychain / Keystore) и отдаёт только после проверки лица или пальца.
 */
const ON_KEY = 'bio_on';
const ASKED_KEY = 'bio_asked';
const bm = () => (tg?.isVersionAtLeast('7.2') ? tg.BiometricManager : undefined);

let inited: Promise<void> | null = null;
function init(): Promise<void> {
  const m = bm();
  if (!m) return Promise.resolve();
  return (inited ??= new Promise((res) => (m.isInited ? res() : m.init(() => res()))));
}

export async function bioAvailable(): Promise<boolean> {
  await init();
  return !!bm()?.isBiometricAvailable;
}

export function bioLabel(): string {
  return bm()?.biometricType === 'finger' ? 'отпечаток' : 'Face ID';
}

export async function bioEnabled(): Promise<boolean> {
  await init();
  const m = bm();
  return !!m?.isBiometricAvailable && m.isBiometricTokenSaved && localStorage.getItem(ON_KEY) === '1';
}

export async function enableBio(pin: string): Promise<boolean> {
  await init();
  const m = bm();
  if (!m?.isBiometricAvailable) return false;
  const granted = m.isAccessGranted || (await new Promise<boolean>((r) => m.requestAccess({ reason: 'Входить в кошелёк и подписывать переводы без ввода PIN' }, r)));
  if (!granted) return false;
  const ok = await new Promise<boolean>((r) => m.updateBiometricToken(pin, r));
  if (ok) localStorage.setItem(ON_KEY, '1');
  return ok;
}

export async function disableBio() {
  await init();
  localStorage.removeItem(ON_KEY);
  await new Promise<boolean>((r) => bm()?.updateBiometricToken('', r) ?? r(true));
}

/** PIN после проверки лица/пальца или null (отмена). */
export async function pinByBio(reason: string): Promise<string | null> {
  if (!(await bioEnabled())) return null;
  return new Promise((r) => bm()!.authenticate({ reason }, (ok, token) => r(ok && token ? token : null)));
}

/** Предложить включить биометрию один раз — после первого входа по PIN. */
export function bioAsked() { return localStorage.getItem(ASKED_KEY) === '1'; }
export function setBioAsked() { localStorage.setItem(ASKED_KEY, '1'); }
