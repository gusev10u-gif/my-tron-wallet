import { tg } from './telegram';
import type { EncryptedBlob } from './crypto';

export type Network = 'nile' | 'mainnet';

/** Отдельный ключ на каждую сеть: тестовая сид-фраза никогда не используется в основной сети. */
export function seedKey(network: Network): string {
  return network === 'mainnet' ? 'seed_mainnet_v1' : 'seed_v1';
}

export interface KeyStore {
  kind: 'secure' | 'dev-local';
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

function secureStore(): KeyStore | null {
  const ss = tg?.SecureStorage;
  if (!ss || !tg?.isVersionAtLeast('9.0')) return null;
  return {
    kind: 'secure',
    get: (k) => new Promise((res, rej) => ss.getItem(k, (err, v) => (err ? rej(err) : res(v ?? null)))),
    set: (k, v) =>
      new Promise((res, rej) => ss.setItem(k, v, (err, ok) => (err || !ok ? rej(err ?? new Error('not stored')) : res()))),
    remove: (k) => new Promise((res, rej) => ss.removeItem(k, (err) => (err ? rej(err) : res()))),
  };
}

/** Только для разработки в браузере (npm run dev). В сборке для Telegram не используется. */
function devStore(): KeyStore {
  return {
    kind: 'dev-local',
    get: async (k) => localStorage.getItem('dev_' + k),
    set: async (k, v) => localStorage.setItem('dev_' + k, v),
    remove: async (k) => localStorage.removeItem('dev_' + k),
  };
}

let cached: Promise<KeyStore | null> | undefined;

/** Возвращает хранилище ключей или null, если безопасного хранилища нет (тогда отправка отключена). */
export function getKeyStore(): Promise<KeyStore | null> {
  cached ??= (async () => {
    const s = secureStore();
    if (s) {
      try {
        await s.get('__probe');
        return s;
      } catch {
        // UNSUPPORTED — например, Telegram Desktop
      }
    }
    return import.meta.env.DEV ? devStore() : null;
  })();
  return cached;
}

export async function loadSeedBlob(store: KeyStore, network: Network): Promise<EncryptedBlob | null> {
  // Копия под вторым ключом остаётся, только если смена PIN оборвалась между удалением и записью.
  const v = (await store.get(seedKey(network))) ?? (await store.get(prevKey(network)).catch(() => null));
  return v ? (JSON.parse(v) as EncryptedBlob) : null;
}

export async function saveSeedBlob(store: KeyStore, blob: EncryptedBlob, network: Network) {
  const key = seedKey(network);
  await store.set(key, JSON.stringify(blob));
  const check = await store.get(key);
  if (check !== JSON.stringify(blob)) throw new Error('Не удалось сохранить ключ в защищённое хранилище');
}

const prevKey = (network: Network) => `${seedKey(network)}_prev`;

/**
 * Заменить зашифрованный сид (смена PIN). Пока новая запись не проверена, прежняя лежит рядом
 * под другим ключом: обрыв посередине не должен оставить телефон без ключа.
 */
export async function replaceSeedBlob(store: KeyStore, old: EncryptedBlob, next: EncryptedBlob, network: Network) {
  await store.set(prevKey(network), JSON.stringify(old));
  try {
    await saveSeedBlob(store, next, network);
  } catch (e) {
    await saveSeedBlob(store, old, network);
    await store.remove(prevKey(network)).catch(() => undefined);
    throw e;
  }
  await store.remove(prevKey(network)).catch(() => undefined);
}

export async function removeSeed(store: KeyStore, network: Network) {
  await store.remove(seedKey(network));
  await store.remove(prevKey(network)).catch(() => undefined);
}

// Счётчик неверных PIN (не секрет).
const FAIL_KEY = 'pin_failures';
export function getPinFailures(): { count: number; last: number } {
  try {
    return JSON.parse(localStorage.getItem(FAIL_KEY) ?? '') as { count: number; last: number };
  } catch {
    return { count: 0, last: 0 };
  }
}
export function setPinFailures(v: { count: number; last: number }) {
  localStorage.setItem(FAIL_KEY, JSON.stringify(v));
}
